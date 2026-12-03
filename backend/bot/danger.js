// Who to hit first (brain module: no Node-only features). Bot v2 plan, Task 2: the quick routine's "focus by
// danger" option (dial.play.focus = 'danger').
// dangerOf is the harm per turn an enemy can do NOW, read from the live hero object, not from its card alone: a
// hero whose ability is gone (Silenced, Stunned, abilities disabled for good) loses the ability's share, a hero that
// can't attack (Disarmed, Stunned, no basic attack) loses the attack's share, grown dice (collected from the fallen)
// count, and summons count by how many stand. turnsToDown is how many of the acting hero's turns the target takes
// to fall. pickFocus finishes what can be finished this turn, else takes the best trade: danger / turnsToDown.
// No hero is named here; the card numbers come from facts.js and the live numbers from the engine's own fields.
// pickAlly (Task 3, dial.play.ally = 'best') gives an ability that asks for an ally to the ally it helps most, and
// pickAllyAbility makes a pending borrowed-ability pick (the engine's chronoPick moves) by expected damage.
// specialPlan (Task 4, dial.play.special = 'timed') says whether the acting hero's activated special pays now,
// later in the turn, or not this turn, from the special's effect type and the live game.
// Called in every playout turn, so cards are cached per hero name and nothing is copied.
const { cardOf, abilityDamage } = require('./facts');
const { classifyAbility, lostWithFallenFocus } = require('../abilityTargeting');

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
    let score = finish ? danger : Math.pow(danger, DANGER_POWER) / turnsToDown(gm, game, acting, hero);
    if (!Number.isFinite(score)) score = 0; // a hero with no currentHP gives NaN, which no later row would replace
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

// --- The right ally (Task 3) ---

const abilityEffectsOf = ability => [...asList(ability.primary_effects), ...asList(ability.secondary_effects)];
// The ability uses the chosen ally's own ability (the fact borrowsAbility, read per ability)
const borrows = ability => abilityEffectsOf(ability).some(e => e && e.type === 'command_ally' && e.action === 'use_ability');
// The ability heals the ally the player chooses
const healsChosen = ability => abilityEffectsOf(ability).some(e => e && HEAL_TYPES.has(e.type) && e.target === 'selected_ally');

// Per hero name and ability index: { mean (the card's damage, area once), all (damage on every enemy) }
const abilityCache = new Map();
function abilityNumbers(hero, index) {
  const key = `${hero.name}#${index}`;
  let n = abilityCache.get(key);
  if (n) return n;
  const ability = hero.Ability[index];
  const oneBasic = infoOf(hero).card.noBasic ? 0 : diceTotal(hero.BasicAttack);
  n = { mean: abilityDamage(ability, oneBasic).mean, all: abilityAllDamage(ability) };
  abilityCache.set(key, n);
  return n;
}

// Expected damage of `hero`'s ability `index` used on `focus`, area damage counted once per standing enemy
// (`foes`); no focus: every hit lands
function abilityDamageOn(hero, index, focus, foes) {
  const { mean, all } = abilityNumbers(hero, index);
  const damage = mean + all * Math.max(0, foes - 1);
  return focus ? damage * hitChance(accuracyOf(hero), defenseOf(focus)) : damage;
}

function standingFoes(gm, game, side) {
  let foes = 0;
  for (const foe of gm.standingTeam(game, 1 - side)) if (foe && foe.currentHP > 0) foes++;
  return foes;
}

// Whether `ally` can be ordered to use its ability now: not the acting hero, its ability usable at the start of a
// turn, and the engine's own refusal for an ordered ally (no nesting, Silenced, Stunned, abilities disabled) clear
function canBorrowFrom(gm, game, acting, ally, focus) {
  if (!ally || ally === acting || !(ally.currentHP > 0)) return false;
  if (!Array.isArray(ally.Ability) || ally.Ability.length === 0) return false;
  if (!gm.canHeroUseAbility(TURN_START, ally)) return false;
  return !(typeof gm.chronoShiftRefusal === 'function' && gm.chronoShiftRefusal(ally, focus, null, game));
}

// pickAlly(gm, game, side, acting, abilityIndex, allyMoves) -> one of `allyMoves` (ability moves naming an ally).
// An ability that uses the ally's ability: the ally whose best ability does the most expected damage on the
// current focus (an ally that can't be ordered never wins over one that can); a heal on a chosen ally: the ally
// missing the most health; any other ally effect: the ally with the highest dangerOf. Ties: list order. Draws no rng.
function pickAlly(gm, game, side, acting, abilityIndex, allyMoves) {
  if (allyMoves.length === 1) return allyMoves[0];
  const ability = acting && Array.isArray(acting.Ability) ? acting.Ability[abilityIndex] : null;
  const kind = !ability ? 'other' : borrows(ability) ? 'borrow' : healsChosen(ability) ? 'heal' : 'other';
  const player = game.players[side];
  const focus = kind === 'borrow' ? gm.focusedHero(game, player) : null;
  const foes = kind === 'borrow' ? standingFoes(gm, game, side) : 0;
  let best = null;
  let bestScore = -Infinity;
  for (const move of allyMoves) {
    const ally = acting ? gm.findAllyHeroByName(game, acting, move.ally) : null;
    let score = -Infinity;
    if (kind === 'borrow') {
      if (canBorrowFrom(gm, game, acting, ally, focus)) {
        score = 0;
        for (let i = 0; i < ally.Ability.length; i++) score = Math.max(score, abilityDamageOn(ally, i, focus, foes));
      }
    } else if (ally) {
      score = kind === 'heal' ? (Number(ally.HP) || 0) - (Number(ally.currentHP) || 0) : dangerOf(gm, game, ally);
    }
    if (Number.isNaN(score)) score = -Infinity;
    if (best === null || score > bestScore) {
      best = move;
      bestScore = score;
    }
  }
  return best;
}

// pickAllyAbility(gm, game, side, picks) -> one of `picks` (chronoPick moves, all for one ally): the ally ability
// with the highest expected damage on the focus. Ties: list order. Draws no rng.
function pickAllyAbility(gm, game, side, picks) {
  if (picks.length === 1) return picks[0];
  const acting = gm.getActingHero(game);
  const ally = acting ? gm.findAllyHeroByName(game, acting, picks[0].ally) : null;
  if (!ally || !Array.isArray(ally.Ability)) return picks[0];
  const focus = gm.focusedHero(game, game.players[side]);
  const foes = standingFoes(gm, game, side);
  let best = picks[0];
  let bestScore = -Infinity;
  for (const move of picks) {
    const score = ally.Ability[move.index] ? abilityDamageOn(ally, move.index, focus, foes) : -Infinity;
    if (score > bestScore) {
      best = move;
      bestScore = score;
    }
  }
  return best;
}

// --- Specials at the right time (Task 4) ---

// Who an activated special's heal reaches, read from its heal effects' targets (per hero name):
// 'both' (both sides), 'team' (all my heroes), 'self', or 'one' (a single hero of mine)
const HEAL_BOTH_TARGETS = new Set(['all_heroes', 'all_others']);
const healReachCache = new Map();
function healReachOf(hero) {
  let reach = healReachCache.get(hero.name);
  if (reach) return reach;
  const special = asList(hero.Special).find(s => typeof s.category === 'string' && s.category.startsWith('activated'));
  const targets = special ? asList(special.effects).filter(e => e && HEAL_TYPES.has(e.type)).map(e => e.target) : [];
  reach = targets.some(t => HEAL_BOTH_TARGETS.has(t)) ? 'both'
    : targets.includes('all_allies') ? 'team'
    : targets.length > 0 && targets.every(t => t === 'self') ? 'self' : 'one';
  healReachCache.set(hero.name, reach);
  return reach;
}

const isUp = h => !!h && h.currentHP > 0;
// How much of a heal of `mean` one hero can take (the engine heals up to its HP)
const healRoom = (h, mean) => (isUp(h) ? Math.min(mean, Math.max(0, (Number(h.HP) || 0) - h.currentHP)) : 0);

// What the enemies are expected to take off `hero` before its next turn, if they focus it: one enemy turn follows
// each of my side's turns, and my side takes one turn per standing hero before `hero` acts again; each enemy turn
// is counted at the standing enemies' mean expected damage on it (a whole turn each)
function lossBeforeNextTurn(gm, game, side, hero) {
  let mine = 0;
  for (const h of game.players[side].team) if (isUp(h)) mine++;
  let enemies = 0;
  let damage = 0;
  for (const e of game.players[1 - side].team) {
    if (!isUp(e) || e === hero) continue;
    enemies++;
    damage += damageTo(gm, e, hero, TURN_START);
  }
  return enemies === 0 ? 0 : Math.max(1, mine) * damage / enemies;
}

// Whether an attack or ability candidate is one the engine would play now. Listing does not check a fallen focus
// (canHeroAttack / canHeroUseAbility don't), but the engine refuses a basic attack then (basicAttack:
// focusError(game, player, true)) and a single-target damaging ability (useAbility: lostWithFallenFocus and
// isFocusFallen); a self or area ability still plays. Without this a hero whose first action finished its focus
// waited for a dead action all turn. Read-only engine calls; with the focus standing (or not yet set) every listed
// action counts, as before.
function hasPlayableAction(gm, game, side, acting, candidates) {
  const actions = candidates.filter(c => c.type === 'attack' || c.type === 'ability');
  if (actions.length === 0) return false;
  const player = game.players[side];
  if (!player.selectedTarget || !gm.isFocusFallen(game, player)) return true;
  return actions.some(c => c.type === 'ability' && acting && acting.Ability && acting.Ability[c.index] &&
    !lostWithFallenFocus(classifyAbility(acting.Ability[c.index], acting)));
}

// A special that costs the hero itself and hits every hero (each its own hit roll, as the engine does). Waits for
// the attack and the ability; then pays only if it does more expected damage to the enemies than to my other
// heroes and the hero would likely fall before its next turn anyway, or the blast is expected to win the game.
// A stolen hero (Hacker's control) blasting is an enemy gone as well: its own health counts as damage to them.
function selfDestructPlan(gm, game, side, acting, candidates, mean) {
  if (hasPlayableAction(gm, game, side, acting, candidates)) return 'later';
  const accuracy = accuracyOf(acting);
  const mineActing = game.players[side].team.includes(acting);
  let toFoes = mineActing ? 0 : acting.currentHP;
  let toMine = 0;
  let foesLeft = 0;
  let mineLeft = 0;
  for (let s = 0; s < 2; s++) {
    for (const h of game.players[s].team) {
      if (!isUp(h) || h === acting) continue;
      const expected = mean * hitChance(accuracy, defenseOf(h));
      const taken = Math.min(expected, h.currentHP);
      const stands = expected < h.currentHP;
      if (s === side) {
        toMine += taken;
        if (stands) mineLeft++;
      } else {
        toFoes += taken;
        if (stands) foesLeft++;
      }
    }
  }
  if (!(toFoes - toMine > 0)) return 'no';
  if (!mineActing) return 'now';
  if (foesLeft === 0 && mineLeft > 0) return 'now'; // expected to end the game in my favour
  // "It would fall anyway" only pays if my side goes on without it: mineLeft counts my other heroes expected to
  // still stand after the blast, so a last hero, or a blast that finishes my last allies, waits instead
  return mineLeft > 0 && acting.currentHP <= lossBeforeNextTurn(gm, game, side, acting) ? 'now' : 'no';
}

// A heal special pays when the health it can fill is at least its mean; one that heals both sides counts only
// what my side gains beyond the other side's gain (each enemy at enemyMean, Peace Treaty's smaller enemy heal)
function healPlan(game, side, acting, mean, enemyMean = mean) {
  const reach = healReachOf(acting);
  const roomOf = (s, m = mean) => game.players[s].team.reduce((sum, h) => sum + healRoom(h, m), 0);
  let room;
  if (reach === 'both') room = roomOf(side) - roomOf(1 - side, enemyMean);
  else if (reach === 'team') room = roomOf(side);
  else if (reach === 'self') room = healRoom(acting, mean);
  else room = Math.max(0, ...game.players[side].team.map(h => healRoom(h, mean)));
  return room >= mean ? 'now' : 'no';
}

// specialPlan(gm, game, side, acting, candidates) -> 'now' | 'later' | 'no' for the acting hero's activated special
// (dial.play.special = 'timed'), judged from the special's effect type (facts.js activatedSpecial) and the live
// game: a self-destruct after the attack and the ability, and only when it pays (selfDestructPlan); a heal when
// it fills enough (healPlan); damage without a cost, or any other effect, at once. Draws no rng.
// A drawback special (one that only weakens its hero) is never activated and never counted by dangerOf, so losing
// it to an enemy that removes its killer's special costs nothing here: who finishes that enemy is the look-ahead's call.
function specialPlan(gm, game, side, acting, candidates) {
  const special = acting ? infoOf(acting).card.activatedSpecial : null;
  if (!special) return 'no';
  if (special.selfDestruct) return selfDestructPlan(gm, game, side, acting, candidates, special.mean);
  if (special.kind === 'heal') return healPlan(game, side, acting, special.mean, special.enemyMean);
  // Damage without a cost, and 'other': 'now'. For 'other' this is the brief's "on the first turn it is listed",
  // with no memo needed: the engine marks every activated special used for the battle once it is played
  // (activateSpecial sets permanentDisables.special, which canHeroActivateSpecial reads, whatever its frequency
  // field says), so the special is listed again only if it was never played; the only way it is listed and not
  // played is an engine refusal, and then the next listing is still its first use
  return 'now';
}

// specialLeadsTurn(hero) -> true when the hero's activated special is one the rest of its turn builds on (a heal
// without a self-destruct, specialPlan's healPlan kind): with dial.play.bind (brain.js) a 'now' for it comes
// before the ability and the attack
function specialLeadsTurn(hero) {
  const special = hero ? infoOf(hero).card.activatedSpecial : null;
  return !!special && !special.selfDestruct && special.kind === 'heal';
}

module.exports = {
  dangerOf, turnsToDown, pickFocus, pickAlly, pickAllyAbility, specialPlan, specialLeadsTurn, hitChance,
  CONTROL_HARM, SUMMON_DIE, SPECIAL_SPREAD, DANGER_POWER
};
