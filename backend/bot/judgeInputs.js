// The judge's inputs (brain module: no Node-only features). Self-taught bot, Task 1; spec "The judge".
// createEncoder(heroes).encode(game, side) turns a board into fixed-length numbers, seen from `side`: its own
// three spots (mine), the other side's three (theirs) and a few numbers for the whole game (global). Everything is
// a fact read from the game state or the hero cards (cardOf): no opinion ("danger", "good target"), no hero names
// in the code. Numbers are scaled to about 0..1 and are always finite. Nothing in the game is changed.
//
// What the engine puts on a hero in battle (gameManager.js and utils.js applyStatusEffect, 2026-12-03), each read
// as two inputs: present, and turns left / 5 (or the amount it holds, scaled):
//   statusEffects key       | set in                                         | second input
//   ------------------------+------------------------------------------------+---------------------------------
//   poison                  | applyStatusEffect (apply_debuff poison)        | stacks / 10
//   taunt                   | applyStatusEffect, endTurn pendingTaunts       | duration / 5
//   silenced                | applyStatusEffect silence; First Pick          | duration / 5
//                           |   Disadvantage (applyFirstPlayerDisadvantage)  |
//   stun                    | applyStatusEffect stun                         | duration / 5
//   disableAttack           | applyStatusEffect disable_attack               | duration / 5
//   untargetable            | Vanish (processAfterDamageEffects)             | untargetableDuration / 5
//   vanishUsedThisRound     | Vanish                                         | (flag)
//   grantAdvantage          | apply_debuff grant_advantage                   | duration / 5
//   rideDownDebuff          | Cavalier's hits (basic attack and ability)     | (flag: lasts until full health)
//   cannotTargetWithAbility | apply_debuff cannot_target_owner_with_ability  | duration / 5
//   health_link             | apply_debuff health_link                       | duration / 5 (999 counts as 5)
//   windWallAC              | hit-confirmed trigger (ac_modifier on self)    | bonus / 5
//   statModifiers           | applyStatusEffect stat_modifier                | three pairs, one per stat: Defense,
//                           |   (keys 'Defense', 'accuracy')                 |   Accuracy, any other; change / 5
//   arcaneShieldAvailable   | applyPassiveEffects, death path                | (flag)
//   arcaneShieldUsed        | negate path, death path                        | (flag)
//   beast_active            | summon (conditional_action)                    | (flag)
//   totem_count             | summon                                         | count / 5
//   turret_count            | summon                                         | count / 5
//   med_bot_count           | summon                                         | count / 5
//   inspiration             | applyStatusEffect inspiration                  | amount / 5
//   damageStacks            | applyStatusEffect damage_stack                 | stacks / 3
//   armorReduction          | applyStatusEffect armor_reduction              | amount / 5
//   resurrectUsed           | Angel's revive (on the Angel)                  | (flag)
//   justResurrected         | Angel's revive (on the revived hero)           | (flag)
// Bookkeeping keys read with the ones above, never inputs of their own: statModifierDurations (turns left of each
// stat change: statModifierTurns), statModifierCasters, statModifierCasterIds, statModifierUnits,
// statModifierAbilities, untargetableAttackerId, untargetableAttacker, untargetableUntil, untargetableDuration.
// Any other key holding something (not 0, false, null, '' or {}) is an "other effect": one shared input, and the
// key is counted in encoder.unknownEffects. It never throws.
//
// Other hero fields read: currentHP, HP / maxHP, modifiedDefense, modifiedAccuracy, modifiedBasicAttack (current
// numbers after buffs and auras), permanentDisables.special (special used up), permanentDisables.abilities
// (ability locked for good), specialLost (special lost to System Failure), scalingBuffs.collectedDice,
// conditionalEffects (a conditional special switched on), permanentBuffs, companions, damagedEnemyIds (heroes an
// enemy has marked). passiveBuffs, sharedDefense, conditionalBuffs, permanentBuffs' numbers and Wind Wall are
// read through modifiedDefense / modifiedAccuracy / modifiedBasicAttack (updateHeroDisplayStats folds them in).
// Per-player turn flags (they belong to the hero acting now, so they go on its spot): hasUsedAttack, usedAttacks,
// hasUsedAbility, usedAbilities, twinSpellActive, monkAttacksRemaining, oneTwoPunchAttacksRemaining, focusLocked,
// pendingChronoPick, selectedTarget (the focused enemy, on that enemy's spot). monkDeflectUsed goes in global.
// Game fields read: phase, currentPlayerTurn, playerHeroIndex, turnsTaken, firstPlayerIndex, control (Hack:
// heroSide / heroSlot is the stolen hero, hackerSide / hackerSlot the Hacker, acted), pendingTaunts, and each
// player's isReady and initiativeRoll.
const { cardOf } = require('./facts');

const INPUT_VERSION = 2; // bump on any change to the layout below

const SUDDEN_DEATH_START = 40; // gameManager.js SUDDEN_DEATH_START (not required: the engine is Node-side)

const asNumber = v => {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};
const flag = v => (v ? 1 : 0);
const isOn = v => v !== undefined && v !== null && v !== false && v !== 0 && v !== '' &&
  !(typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
// silenced, stun and disableAttack are `true` or { active, duration }
const isActive = v => v === true || (!!v && typeof v === 'object' && v.active === true);
const durationOf = v => (v && typeof v === 'object' ? Math.min(asNumber(v.duration), 5) : 0);
// Average of a whole dice string: every NdM group and every flat +N / -N term. The engine writes buffed basic
// attacks as groups ('1D6 +1D8', '2D6 +2', '1D6 +1D8 +2'); facts.diceMean reads only the first group.
// '—', '' or no number -> 0; a plain number -> itself.
function diceTotal(text) {
  if (typeof text === 'number') return Number.isFinite(text) ? text : 0;
  if (typeof text !== 'string') return 0;
  let total = 0;
  const term = /([+-]?)\s*(\d+(?:\.\d+)?)(?:[dD](\d+))?/g;
  let m;
  while ((m = term.exec(text)) !== null) {
    const sign = m[1] === '-' ? -1 : 1;
    const n = Number(m[2]);
    total += sign * (m[3] !== undefined ? n * (Number(m[3]) + 1) / 2 : n);
  }
  return Number.isFinite(total) ? total : 0;
}
// Sum of the statModifiers changes whose stat name passes `test`
const statSum = (mods, test) => (mods && typeof mods === 'object'
  ? Object.entries(mods).filter(([stat]) => test(stat)).reduce((s, [, v]) => s + asNumber(v), 0) : 0);
const isDefenseStat = stat => /^(defense|ac)$/i.test(stat);
const isAccuracyStat = stat => /^accuracy$/i.test(stat);
const maxValue = obj => (obj && typeof obj === 'object' ? Math.max(0, ...Object.values(obj).map(asNumber)) : 0);

// Each effect: [input name, statusEffects key, read] where read(value, all of statusEffects) -> [present, second input]
const EFFECTS = [
  ['poison', 'poison', v => [asNumber(v) > 0, asNumber(v) / 10]],
  ['taunt', 'taunt', v => [isOn(v), durationOf(v) / 5]],
  ['silenced', 'silenced', v => [isActive(v), durationOf(v) / 5]],
  ['stun', 'stun', v => [isActive(v), durationOf(v) / 5]],
  ['disableAttack', 'disableAttack', v => [isActive(v), durationOf(v) / 5]],
  ['untargetable', 'untargetable', (v, se) => [v === true, Math.min(asNumber(se.untargetableDuration), 5) / 5]],
  ['vanishUsedThisRound', 'vanishUsedThisRound', v => [v === true, flag(v === true)]],
  ['grantAdvantage', 'grantAdvantage', v => [isOn(v), durationOf(v) / 5]],
  ['rideDownDebuff', 'rideDownDebuff', v => [isOn(v), flag(isOn(v))]],
  ['cannotTargetWithAbility', 'cannotTargetWithAbility', v => [isOn(v), durationOf(v) / 5]],
  ['health_link', 'health_link', v => [isOn(v), durationOf(v) / 5]],
  ['windWallAC', 'windWallAC', v => [isOn(v), (v && typeof v === 'object' ? asNumber(v.bonus) : 0) / 5]],
  ['statDefense', 'statModifiers', v => [statSum(v, isDefenseStat) !== 0, statSum(v, isDefenseStat) / 5]],
  ['statAccuracy', 'statModifiers', v => [statSum(v, isAccuracyStat) !== 0, statSum(v, isAccuracyStat) / 5]],
  ['statOther', 'statModifiers', v => {
    const other = statSum(v, stat => !isDefenseStat(stat) && !isAccuracyStat(stat));
    return [other !== 0, other / 5];
  }],
  ['arcaneShieldAvailable', 'arcaneShieldAvailable', v => [v === true, flag(v === true)]],
  ['arcaneShieldUsed', 'arcaneShieldUsed', v => [v === true, flag(v === true)]],
  ['beast_active', 'beast_active', v => [v === true, flag(v === true)]],
  ['totem_count', 'totem_count', v => [asNumber(v) > 0, asNumber(v) / 5]],
  ['turret_count', 'turret_count', v => [asNumber(v) > 0, asNumber(v) / 5]],
  ['med_bot_count', 'med_bot_count', v => [asNumber(v) > 0, asNumber(v) / 5]],
  ['inspiration', 'inspiration', v => [asNumber(v) !== 0, asNumber(v) / 5]],
  ['damageStacks', 'damageStacks', v => [asNumber(v) > 0, asNumber(v) / 3]],
  ['armorReduction', 'armorReduction', v => [asNumber(v) !== 0, asNumber(v) / 5]],
  ['resurrectUsed', 'resurrectUsed', v => [v === true, flag(v === true)]],
  ['justResurrected', 'justResurrected', v => [v === true, flag(v === true)]]
];
const EFFECT_KEYS = new Set(EFFECTS.map(([, key]) => key));
const BOOKKEEPING_KEYS = new Set([
  'statModifierDurations', 'statModifierCasters', 'statModifierCasterIds', 'statModifierUnits',
  'statModifierAbilities', 'untargetableAttackerId', 'untargetableAttacker', 'untargetableUntil',
  'untargetableDuration'
]);

// cardOf's yes/no facts, in a fixed order
const CARD_FLAGS = ['abilityArea', 'healsSelf', 'healsAllies', 'hurtsSelf', 'hurtsAllies', 'controls', 'summons',
  'defenseBonus', 'neighbour', 'borrowsAbility', 'noBasic', 'gainsFromDeaths', 'specialIsDrawback',
  'removesKillerSpecial'];

// The names of a slot's inputs, in order (the layout; slotSize is its length)
const SLOT_NAMES = [
  'present', 'alive', 'healthShare', 'health', 'fullHealth',
  'cardDefense', 'cardAccuracy', 'cardBasic', 'cardAbility', ...CARD_FLAGS.map(k => 'card_' + k),
  'activated', 'activatedHeals', 'activatedHurts', 'activatedAll', 'activatedSelfDestruct', 'activatedMean',
  'activatedEnemyMean',
  'defenseNow', 'accuracyNow', 'basicNow', 'collectedDice', 'conditionalOn', 'permanentBuff', 'companions',
  'spotLeft', 'spotMiddle', 'spotRight',
  'specialUsed', 'specialLost', 'abilityLocked',
  'actsNow', 'turnHero', 'nextOnItsSide',
  'attacked', 'attacksUsed', 'usedAbility', 'abilitiesUsed', 'twinSpellActive', 'monkAttacksLeft',
  'punchAttacksLeft', 'focusLocked', 'chronoPickPending',
  'focused', 'underControl', 'controlling', 'controlActed', 'marked', 'tauntedOnto', 'tauntQueued',
  ...EFFECTS.flatMap(([name]) => [name, name + 'Amount']),
  'statModifierTurns', 'silencedFirstPick', 'otherEffect'
];
const GLOBAL_NAMES = [
  'myTurn', 'beforeBattle', 'inBattle', 'turn', 'turnsToSuddenDeath', 'firstKnown', 'iGoFirst',
  'initiativeKnown', 'iWonInitiative', 'myOrderSet', 'theirOrderSet', 'controlOn', 'iControl',
  'myDeflectUsed', 'theirDeflectUsed'
];

// Keep a number finite and near 0..1 (a stray value can't blow up the net)
const clean = v => {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return n > 3 ? 3 : n < -3 ? -3 : n;
};

const sameHero = (a, b) => !!a && !!b && (a === b || (a.id !== undefined && a.id === b.id));
const named = (hero, key) => !!hero && key !== undefined && key !== null && (key === hero.name || key === hero.id);

// The turn hero and the acting hero, read the way getCurrentTurnInfo / getActingHero do, without changing game
function turnHeroes(game) {
  if (game.phase !== 'battle') return { turnSide: null, turnHero: null, acting: null };
  const turnSide = game.currentPlayerTurn;
  const player = game.players && game.players[turnSide];
  const turnHero = player ? nextAlive(player.team, (game.playerHeroIndex || [])[turnSide]) : null;
  let acting = turnHero;
  const control = game.control;
  if (control && control.hackerSide === turnSide) {
    const stolen = controlledHero(game);
    if (stolen) acting = stolen;
  }
  return { turnSide: turnHero ? turnSide : null, turnHero, acting };
}

// The first living hero from `index` on, wrapping round (the hero a side plays next)
function nextAlive(team, index) {
  if (!Array.isArray(team) || team.length === 0) return null;
  const start = Number.isInteger(index) && index >= 0 && index < team.length ? index : 0;
  for (let i = 0; i < team.length; i++) {
    const hero = team[(start + i) % team.length];
    if (hero && hero.currentHP > 0) return hero;
  }
  return null;
}

function controlledHero(game) {
  const c = game.control;
  if (!c) return null;
  const team = (game.players[c.heroSide] && game.players[c.heroSide].team) || [];
  const hero = team[c.heroSlot];
  return hero && (!c.heroId || hero.id === c.heroId) ? hero : (team.find(h => h && h.id === c.heroId) || null);
}

function controllingHacker(game) {
  const c = game.control;
  if (!c) return null;
  const team = (game.players[c.hackerSide] && game.players[c.hackerSide].team) || [];
  const hero = team[c.hackerSlot];
  return hero && (!c.hackerId || hero.id === c.hackerId) ? hero : (team.find(h => h && h.id === c.hackerId) || null);
}

// createEncoder(heroes) -> { heroNames, slotSize, globalSize, slotNames, globalNames, unknownEffects, encode }
function createEncoder(heroes) {
  const heroNames = [...new Set((heroes || []).map(h => h && h.name).filter(n => typeof n === 'string'))];
  const indexOf = new Map(heroNames.map((name, i) => [name, i]));
  const cards = new Map(); // name -> card, or null when its card can't be read
  for (const h of heroes || []) {
    if (!h || cards.has(h.name)) continue;
    try { cards.set(h.name, cardOf(h)); } catch (e) { cards.set(h.name, null); }
  }
  const unknownEffects = {}; // effect key -> times met

  // A hero's card: from the list given, else read from the hero in the game once (never throws)
  const cardFor = hero => {
    if (cards.has(hero.name)) return cards.get(hero.name);
    let card = null;
    try { card = cardOf(hero); } catch (e) { card = null; }
    cards.set(hero.name, card);
    return card;
  };

  const slotSize = SLOT_NAMES.length;
  const globalSize = GLOBAL_NAMES.length;

  function encodeSlot(game, side, spot, ctx) {
    const team = (game.players[side] && game.players[side].team) || [];
    const hero = team[spot];
    const x = new Float32Array(slotSize);
    if (!hero || typeof hero !== 'object') return { hero: -1, x };
    const out = [];
    const put = v => out.push(clean(v));

    const full = asNumber(hero.maxHP) || asNumber(hero.HP);
    const now = hero.currentHP === undefined ? full : asNumber(hero.currentHP);
    put(1);
    put(flag(now > 0));
    put(full > 0 ? Math.max(0, now) / full : 0);
    put(Math.max(0, now) / 30);
    put(full / 30);

    const card = cardFor(hero);
    put(card ? card.defense / 15 : 0);
    put(card ? card.accuracy / 5 : 0);
    put(card ? card.basicMean / 15 : 0);
    put(card ? card.abilityMean / 15 : 0);
    for (const k of CARD_FLAGS) put(card ? flag(card[k] === true) : 0);
    const special = card && card.activatedSpecial;
    put(flag(special));
    put(flag(special && special.kind === 'heal'));
    put(flag(special && special.kind === 'damage'));
    put(flag(special && special.all));
    put(flag(special && special.selfDestruct));
    put(special ? special.mean / 15 : 0);
    put(special ? special.enemyMean / 15 : 0);

    // Current numbers, after buffs, auras and stat changes
    const defenseNow = hero.modifiedDefense !== undefined ? hero.modifiedDefense : hero.Defense;
    const accuracyNow = hero.modifiedAccuracy !== undefined ? hero.modifiedAccuracy : hero.Accuracy;
    const basicNow = hero.modifiedBasicAttack !== undefined ? hero.modifiedBasicAttack : hero.BasicAttack;
    put(asNumber(defenseNow) / 15);
    put(asNumber(accuracyNow) / 5);
    put(diceTotal(basicNow) / 15);
    const collected = hero.scalingBuffs && hero.scalingBuffs.collectedDice;
    put((Array.isArray(collected) ? collected.length : 0) / 5);
    put(flag(hero.conditionalEffects && Object.values(hero.conditionalEffects).some(Boolean)));
    put(flag(isOn(hero.permanentBuffs)));
    put((Array.isArray(hero.companions) ? hero.companions.length : 0) / 3);

    for (let s = 0; s < 3; s++) put(flag(s === spot));

    const disables = hero.permanentDisables || {};
    put(flag(disables.special));
    put(flag(hero.specialLost));
    put(flag(disables.abilities));

    // Whose turn and what the acting hero has done this turn
    const acts = sameHero(hero, ctx.acting);
    put(flag(acts));
    put(flag(sameHero(hero, ctx.turnHero)));
    put(flag(game.phase === 'battle' && sameHero(hero, nextAlive(team, (game.playerHeroIndex || [])[side]))));
    const turnPlayer = ctx.turnSide === null ? null : game.players[ctx.turnSide];
    const p = acts && turnPlayer ? turnPlayer : {};
    put(flag(p.hasUsedAttack));
    put(asNumber(p.usedAttacks) / 2);
    put(flag(p.hasUsedAbility));
    put((Array.isArray(p.usedAbilities) ? p.usedAbilities.length : 0) / 2);
    put(flag(p.twinSpellActive));
    put(asNumber(p.monkAttacksRemaining) / 2);
    put(asNumber(p.oneTwoPunchAttacksRemaining) / 2);
    put(flag(p.focusLocked));
    put(flag(p.pendingChronoPick));

    // The side to act has focused this hero; Hack control; marks and taunts aimed at this hero
    put(flag(turnPlayer && named(hero, turnPlayer.selectedTarget)));
    put(flag(sameHero(hero, ctx.stolen)));
    put(flag(sameHero(hero, ctx.hacker)));
    put(flag(sameHero(hero, ctx.stolen) && game.control.acted));
    put(flag(ctx.enemiesOf(side).some(h => Array.isArray(h.damagedEnemyIds) && h.damagedEnemyIds.includes(hero.id))));
    put(ctx.allHeroes.filter(h => h.statusEffects && h.statusEffects.taunt &&
      named(hero, h.statusEffects.taunt.target)).length / 3);
    put(flag((game.pendingTaunts || []).some(t => t && t.targetPlayerIndex === side &&
      (t.targetId ? t.targetId === hero.id : t.target === hero.name))));

    // Status effects
    const se = hero.statusEffects && typeof hero.statusEffects === 'object' ? hero.statusEffects : {};
    for (const [, key, read] of EFFECTS) {
      let pair;
      try { pair = read(se[key], se); } catch (e) { pair = [false, 0]; }
      put(flag(pair[0]));
      put(pair[1]);
    }
    put(Math.min(maxValue(se.statModifierDurations), 5) / 5);
    put(flag(se.silenced && typeof se.silenced === 'object' && se.silenced.source === 'First Pick Disadvantage'));
    let other = 0;
    for (const [key, v] of Object.entries(se)) {
      if (EFFECT_KEYS.has(key) || BOOKKEEPING_KEYS.has(key) || !isOn(v)) continue;
      other++;
      unknownEffects[key] = (unknownEffects[key] || 0) + 1;
    }
    put(other / 3);

    if (out.length !== slotSize) throw new Error(`judgeInputs: slot has ${out.length} inputs, layout says ${slotSize}`);
    x.set(out);
    return { hero: indexOf.has(hero.name) ? indexOf.get(hero.name) : -1, x };
  }

  // encode(game, side) -> { mine: Slot[3], theirs: Slot[3], global: Float32Array(globalSize) }. A game with no
  // players list, or a side other than 0 or 1, is a caller's mistake and throws.
  function encode(game, side) {
    if (!game || typeof game !== 'object' || !Array.isArray(game.players)) {
      throw new Error('judgeInputs.encode: no game (expected a game or board with a players list)');
    }
    if (side !== 0 && side !== 1) throw new Error(`judgeInputs.encode: side must be 0 or 1, got ${side}`);
    const players = game.players;
    const teamOf = s => ((players[s] && players[s].team) || []).filter(h => h && typeof h === 'object');
    const allHeroes = [...teamOf(0), ...teamOf(1)];
    const turn = turnHeroes(game);
    const ctx = {
      ...turn,
      stolen: game.control ? controlledHero(game) : null,
      hacker: game.control ? controllingHacker(game) : null,
      allHeroes,
      enemiesOf: s => teamOf(1 - s)
    };
    const other = 1 - side;
    const mine = [0, 1, 2].map(spot => encodeSlot(game, side, spot, ctx));
    const theirs = [0, 1, 2].map(spot => encodeSlot(game, other, spot, ctx));

    const phase = game.phase;
    const inBattle = phase === 'battle' || phase === 'ended';
    const turnsTaken = Array.isArray(game.turnsTaken) ? asNumber(game.turnsTaken[0]) + asNumber(game.turnsTaken[1]) : 0;
    const first = game.firstPlayerIndex;
    const me = players[side] || {};
    const them = players[other] || {};
    const rolled = Number.isFinite(me.initiativeRoll) && Number.isFinite(them.initiativeRoll);
    const g = [
      flag(phase === 'battle' && turn.turnSide === side),
      flag(!inBattle),
      flag(inBattle),
      Math.min(turnsTaken, 2 * SUDDEN_DEATH_START) / SUDDEN_DEATH_START,
      Math.max(0, SUDDEN_DEATH_START - turnsTaken) / SUDDEN_DEATH_START,
      flag(inBattle && (first === 0 || first === 1)),
      flag(inBattle && first === side),
      flag(rolled),
      flag(rolled && me.initiativeRoll > them.initiativeRoll),
      flag(me.isReady === true),
      flag(them.isReady === true),
      flag(game.control),
      flag(game.control && game.control.hackerSide === side),
      flag(me.monkDeflectUsed),
      flag(them.monkDeflectUsed)
    ];
    const global = new Float32Array(globalSize);
    global.set(g.map(clean));
    return { mine, theirs, global };
  }

  return { heroNames, slotSize, globalSize, slotNames: SLOT_NAMES.slice(), globalNames: GLOBAL_NAMES.slice(),
    unknownEffects, encode };
}

module.exports = { INPUT_VERSION, createEncoder, EFFECTS: EFFECTS.map(([name]) => name), diceTotal, SLOT_NAMES, GLOBAL_NAMES };
