// Who to hit first (brain module: no Node-only features). Bot v2 plan, Task 2: the quick routine's "focus by
// danger" option (dial.play.focus = 'danger').
// dangerOf is the harm per turn an enemy can do NOW, read from the live hero object, not from its card alone: a
// hero whose ability is gone (Silenced, Stunned, abilities disabled for good) loses the ability's share, a hero that
// can't attack (Disarmed, Stunned, no basic attack) loses the attack's share, grown dice (collected from the fallen)
// count, and summons count by how many stand. turnsToDown is how many of the acting hero's turns the target takes
// to fall. pickFocus finishes what can be finished this turn, else takes the best trade: danger / turnsToDown.
// No hero is named here; the card numbers come from facts.js and the live numbers from the engine's own fields.
// Called in every playout turn, so cards are cached per hero name and nothing is copied.
const { cardOf } = require('./facts');

// My calls (a measured run decides whether danger focus is kept):
const CONTROL_HARM = 3; // a usable control ability (taunt, silence, disarm, take a turn) counts as this much harm
// Each standing Turret (1D4 damage), Med Bot (1D4 heal) or Totem (+1D4 on the next ability), read from the engine's
// own counters on the hero (statusEffects turret_count, med_bot_count, totem_count); a usable summon ability adds one
const SUMMON_DIE = 2.5;
// An activated special can be used once (isSpecialOn goes off after it, or it costs the hero itself): its effect is
// spread over this many turns rather than counted every turn
const SPECIAL_SPREAD = 3;

// Danger counts more than speed of the kill: score = danger^DANGER_POWER / turnsToDown. With the plain ratio
// (power 1) a Dismounted Dragon Rider at 8 health (ability gone, little damage) stayed the pick because it falls
// fast; the owner wants the routine to switch to a more dangerous enemy then (design doc, focus by danger). A kill
// available this turn still comes first, whatever the power.
const DANGER_POWER = 2;

// A player at the start of its turn: what a hero could do on its next turn, whatever its side did this turn.
// canHeroAttack / canHeroUseAbility read only these fields of the player.
const TURN_START = Object.freeze({
  hasUsedAttack: false, hasUsedAbility: false, usedAbilities: Object.freeze([]), usedAttacks: 0,
  monkAttacksRemaining: 1, twinSpellActive: false
});

const HEAL_TYPES = new Set(['heal', 'heal_to_full', 'conditional_heal']);
const asList = x => (Array.isArray(x) ? x : x ? [x] : []);

// The mean of a dice text with any number of groups and a flat bonus: '1D4 +1D6' -> 6, '2D4+1' -> 6, '—' -> 0
const diceCache = new Map();
function diceTotal(text) {
  if (typeof text === 'number') return text;
  if (typeof text !== 'string') return 0;
  let mean = diceCache.get(text);
  if (mean !== undefined) return mean;
  mean = 0;
  const rest = text.replace(/(\d+)\s*[dD]\s*(\d+)/g, (_, n, s) => {
    mean += Number(n) * (Number(s) + 1) / 2;
    return ' ';
  });
  for (const flat of rest.match(/[+-]\s*\d+/g) || []) mean += Number(flat.replace(/\s/g, ''));
  diceCache.set(text, mean);
  return mean;
}

// The healing of one ability: its heal effects' dice (a conditional heal at the mean of its two values; a heal to
// full counts nothing, it waits on a kill)
function abilityHeal(ability) {
  let total = 0;
  for (const e of [...asList(ability.primary_effects), ...asList(ability.secondary_effects)]) {
    if (!e || !HEAL_TYPES.has(e.type)) continue;
    if (e.value !== undefined) total += diceTotal(e.value);
    else if (e.value_true !== undefined || e.value_false !== undefined) {
      total += (diceTotal(e.value_true) + diceTotal(e.value_false)) / 2;
    }
  }
  return total;
}

// The damage of one ability that hits every enemy (target all_enemies). The card counts it once; danger counts it once
// per standing foe. Damage at a neighbour (adjacent_enemy_*) is already summed into the card's ability damage.
function abilityAllDamage(ability) {
  let total = 0;
  for (const e of [...asList(ability.primary_effects), ...asList(ability.secondary_effects)]) {
    if (e && (e.type === 'damage' || e.type === 'lifesteal_damage') && e.target === 'all_enemies') total += diceTotal(e.value);
  }
  return total;
}

// Per hero name: { card, attacks (basic attacks per turn), heal (best ability heal), allDamage (best every-enemy
// ability damage) }
const infoCache = new Map();
function infoOf(hero) {
  let info = infoCache.get(hero.name);
  if (info) return info;
  const card = cardOf(hero);
  const one = diceTotal(hero.BasicAttack);
  info = {
    card,
    attacks: card.noBasic || one <= 0 ? 0 : card.basicMean / one,
    heal: Math.max(0, ...asList(hero.Ability).map(abilityHeal)),
    allDamage: Math.max(0, ...asList(hero.Ability).map(abilityAllDamage))
  };
  infoCache.set(hero.name, info);
  return info;
}

const accuracyOf = hero => parseInt(hero.modifiedAccuracy !== undefined ? hero.modifiedAccuracy : hero.Accuracy, 10) || 0;
const defenseOf = hero => {
  const d = hero.modifiedDefense !== undefined ? hero.modifiedDefense : hero.Defense;
  return Math.max(0, Number(d) || 0);
};

// The chance a d20 + bonus reaches `defense` (the engine hits on total >= Defense; a 20 is no automatic hit)
function hitChance(bonus, defense) {
  const faces = 21 - defense + bonus;
  return faces <= 0 ? 0 : faces >= 20 ? 1 : faces / 20;
}

// The live basic attack: grown dice (collected from the fallen, Last Stand stacks) are in modifiedBasicAttack
const basicDice = hero => diceTotal(hero.modifiedBasicAttack !== undefined ? hero.modifiedBasicAttack : hero.BasicAttack);
const summonsOf = hero => {
  const s = hero.statusEffects;
  return s ? (s.turret_count || 0) + (s.med_bot_count || 0) : 0;
};
const totemsOf = hero => (hero.statusEffects && hero.statusEffects.totem_count) || 0;

// dangerOf(gm, game, hero) -> the harm per turn `hero` can do now, against the standing heroes it fights. 0 for a
// fallen hero or one with no one to fight.
function dangerOf(gm, game, hero) {
  if (!hero || !(hero.currentHP > 0)) return 0;
  const side = gm.sideOf(game, hero);
  if (side !== 0 && side !== 1) return 0;
  // Its targets: how many stand (area damage hits each) and their mean live Defense
  let foes = 0;
  let defense = 0;
  for (const foe of gm.standingTeam(game, 1 - side)) {
    if (!foe || foe === hero || !(foe.currentHP > 0)) continue;
    foes++;
    defense += defenseOf(foe);
  }
  if (foes === 0) return 0;
  const { card, attacks, heal, allDamage } = infoOf(hero);
  const hit = hitChance(accuracyOf(hero), defense / foes);
  let harm = SUMMON_DIE * summonsOf(hero);
  if (attacks > 0 && gm.canHeroAttack(TURN_START, hero)) harm += basicDice(hero) * attacks * hit;
  if (gm.canHeroUseAbility(TURN_START, hero)) {
    const damage = card.abilityMean + SUMMON_DIE * totemsOf(hero);
    harm += (damage + allDamage * (foes - 1)) * hit + heal;
    if (card.controls) harm += CONTROL_HARM;
    if (card.summons) harm += SUMMON_DIE; // one more helper standing from next turn on
  }
  // An activated special, while it can still be used (spread, see SPECIAL_SPREAD); one that heals everyone counts
  // per standing ally, one that hits everyone per standing foe. A special that only weakens the hero itself is no harm.
  const special = card.activatedSpecial;
  if (special && !card.specialIsDrawback && gm.canHeroActivateSpecial(hero)) {
    let reach = 1;
    if (special.all) {
      reach = foes;
      if (special.kind === 'heal') {
        reach = 0;
        for (const ally of gm.standingTeam(game, side)) if (ally && ally.currentHP > 0) reach++;
      }
    }
    harm += special.mean * reach / SPECIAL_SPREAD;
  }
  return harm;
}

// Expected damage `attacker` does to `target` with what `player` still has this turn (TURN_START: a whole turn)
function damageTo(gm, attacker, target, player) {
  const { card, attacks } = infoOf(attacker);
  let damage = 0;
  if (attacks > 0 && gm.canHeroAttack(player, attacker)) {
    damage += basicDice(attacker) * (player.hasUsedAttack ? 1 : attacks);
  }
  if (gm.canHeroUseAbility(player, attacker)) {
    damage += (card.abilityMean + SUMMON_DIE * totemsOf(attacker)) * (player.hasUsedAbility ? 0.5 : 1);
  }
  return damage * hitChance(accuracyOf(attacker), defenseOf(target));
}

// turnsToDown(gm, game, attacker, target) -> the target's live health over the attacker's expected damage per turn
// against its live Defense; at least 1; Infinity when the attacker can't hurt it (or either is missing)
function turnsToDown(gm, game, attacker, target) {
  if (!attacker || !target) return Infinity;
  const damage = damageTo(gm, attacker, target, TURN_START);
  if (!(damage > 0)) return Infinity;
  return Math.max(1, target.currentHP / damage);
}

const hpOf = hero => (hero ? hero.currentHP : Infinity);

// pickFocus(gm, game, side, targets) -> one of `targets` (focusTargets rows { move, hero }). A target the acting hero
// can finish this turn (expected damage of its remaining attack and ability >= its health) comes first, the most
// dangerous of those; else the highest danger^DANGER_POWER / turnsToDown. Ties: lowest health, then list order. Draws no rng.
function pickFocus(gm, game, side, targets) {
  if (targets.length === 1) return targets[0];
  const acting = gm.getActingHero(game);
  const player = game.players[side];
  let best = null;
  let bestFinish = false;
  let bestScore = 0;
  let bestHp = 0;
  for (const row of targets) {
    const hero = row.hero;
    const hp = hpOf(hero);
    const danger = hero ? dangerOf(gm, game, hero) : 0;
    const finish = !!(hero && acting && player && damageTo(gm, acting, hero, player) >= hero.currentHP);
    const score = finish ? danger : Math.pow(danger, DANGER_POWER) / turnsToDown(gm, game, acting, hero);
    const better = best === null ||
      (finish !== bestFinish ? finish : score !== bestScore ? score > bestScore : hp < bestHp);
    if (better) {
      best = row;
      bestFinish = finish;
      bestScore = score;
      bestHp = hp;
    }
  }
  return best;
}

module.exports = { dangerOf, turnsToDown, pickFocus, hitChance, CONTROL_HARM, SUMMON_DIE, SPECIAL_SPREAD, DANGER_POWER };
