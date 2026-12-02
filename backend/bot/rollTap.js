// Roll recording for the luck run (bot module). Logging only: it never changes a roll, a rule or the random stream.
//
// Why not the battle log: a log row's `vs` is the target's Defense from the snapshot taken before the whole action,
// not at the moment of the roll; rolls with no row of their own (a roll the engine compared but did not report in
// its result) are missing; and an Ace auto-hit row has its total blanked. The chance to hit needs the exact bonus,
// advantage, Defense and auto-hit rule of each roll, so the numbers are taken where the engine makes them.
//
// How: gameManager.js takes calculateAttackRoll, calculateEffectiveDefense and calculateDamage from utils' export
// object when it is first loaded. install() (run when this file is first required) puts thin wrappers on that
// object, so this file must be required before gameManager.js: play.js, arenaWorker.js and arena.js require it
// first. The wrappers call the real function with the same arguments and return its result untouched; while no
// recorder is set (every game but the luck run's real moves, and every look-ahead try) they do nothing else.
//
// Every to-hit roll in the engine is calculateAttackRoll followed by `total >= calculateEffectiveDefense(target)`
// (the only thing in between is Ace's "Ace Up The Sleeve", which sets total to 999 on a natural 1). So a roll is
// paired with the next Defense lookup, which gives the target and its Defense at that moment.
const utils = require('../utils');

const GM_PATH = require.resolve('../gameManager');
const AUTO_HIT_TOTAL = 999; // what the engine sets an Ace Up The Sleeve total to

// bonusCaster: the attacker while gameManager.js rollArcaneArrowsBonus runs (it rolls its dice with no caster)
const state = { recorder: null, effective: null, bonusCaster: null };

// chanceToHit({ bonus, defense, adv, autoOnOne }) -> the chance that a d20 roll + bonus reaches defense.
// adv: 'advantage' (higher of two d20s), 'disadvantage' (lower of two) or null. autoOnOne: a chosen 1 hits anyway
// (Ace Up The Sleeve).
function chanceToHit({ bonus, defense, adv = null, autoOnOne = false }) {
  let p = 0;
  for (let r = 1; r <= 20; r++) {
    if (!((autoOnOne && r === 1) || r + bonus >= defense)) continue;
    p += adv === 'advantage' ? (2 * r - 1) / 400 : adv === 'disadvantage' ? (41 - 2 * r) / 400 : 1 / 20;
  }
  return p;
}

// expectedDice(sides) -> the average total of one roll of these dice (each die: (size + 1) / 2)
const expectedDice = sides => sides.reduce((sum, s) => sum + (s + 1) / 2, 0);

function emptySide() {
  return { toHit: 0, hits: 0, expectedHits: 0, damageRolls: 0, damageRolled: 0, damageExpected: 0 };
}

// wrapBonusRoll(): puts a thin wrapper on GameManager.prototype.rollArcaneArrowsBonus (once per thread, when the
// first recorder is made: gameManager.js is loaded by then). While a recorder is on it notes the attacker in
// state.bonusCaster for the length of the call; it passes the same arguments and returns the result untouched.
// If the engine method is ever renamed nothing is wrapped and those dice are counted as otherDamage again.
function wrapBonusRoll() {
  const loaded = require.cache[GM_PATH];
  const proto = loaded && loaded.exports && loaded.exports.prototype;
  const real = proto && proto.rollArcaneArrowsBonus;
  if (typeof real !== 'function' || real.rollTapWrapped) return;
  const wrapped = function rollArcaneArrowsBonus(attacker) {
    if (!state.recorder) return real.apply(this, arguments);
    const before = state.bonusCaster;
    state.bonusCaster = attacker || null;
    try {
      return real.apply(this, arguments);
    } finally {
      state.bonusCaster = before;
    }
  };
  wrapped.rollTapWrapped = true;
  proto.rollArcaneArrowsBonus = wrapped;
}

// createRecorder(game) -> a recorder for one real game. summary() -> Record['rolls']:
// { sides: [seat 0, seat 1] each { toHit, hits, expectedHits, damageRolls, damageRolled, damageExpected },
//   excluded: { ownTeam, unknownSide, foreign, unpaired, mismatch, critDamage, otherDamage } }
// Left out of the luck numbers, and counted: ownTeam (a roll at the roller's own team: Mech's Self Destruct),
// unknownSide (a roller on neither team), foreign (a target not in this game: should never happen), unpaired (a
// roll with no Defense check after it), mismatch (a roll whose numbers do not add up as the rules say: should
// never happen), critDamage (a critical hit's damage: maximum, not rolled), otherDamage (damage with advantage, or
// with no roller; Arcane Arrows bonus dice are credited to their attacker, see wrapBonusRoll).
// Not seen at all: damage dice rolled with utils.rollDiceString instead of calculateDamage (specials' own damage,
// e.g. a special's damage after its to-hit roll, damage to a killer, area damage, Engineer turrets). A hit that
// Monk's Deflect then stops still counts as a hit (the roll did reach the Defense).
function createRecorder(game) {
  wrapBonusRoll();
  const sides = [emptySide(), emptySide()];
  const excluded = { ownTeam: 0, unknownSide: 0, foreign: 0, unpaired: 0, mismatch: 0, critDamage: 0, otherDamage: 0 };
  let pending = null;

  // The side a hero fights for: a hero Hacker controls fights for Hacker's side
  const sideOfHero = (hero) => {
    if (!hero) return null;
    const c = game.control;
    if (c && game.players[c.heroSide] && game.players[c.heroSide].team[c.heroSlot] === hero) return c.hackerSide;
    const side = game.players.findIndex(p => (p.team || []).includes(hero));
    return side === -1 ? null : side;
  };

  return {
    onAttackRoll(roll, caster) {
      if (pending) excluded.unpaired++;
      // Ace Up The Sleeve applies to Ace's own attacks and abilities (also when ordered by Timekeeper or controlled
      // by Hacker), but not to the basic attack Diplomat's Declare War orders. That attack is recognised by the
      // engine function's name in the call stack, so renaming gameManager.js processDiplomatAbility breaks this
      // check; a test in test/bot.luck.test.js ("Declare War") fails if that happens.
      const aceRule = !!(caster && caster.name === 'Ace' && utils.isSpecialOn(caster)) &&
        !/processDiplomatAbility/.test(new Error().stack || '');
      pending = roll && typeof roll === 'object' ? { roll, caster, aceRule } : null;
    },
    onDefense(target, defense) {
      if (!pending) return;
      const { roll, caster, aceRule } = pending;
      pending = null;
      const targetSide = game.players.findIndex(p => (p.team || []).includes(target));
      if (targetSide === -1) { excluded.foreign++; return; }
      const side = sideOfHero(caster);
      if (side === null) { excluded.unknownSide++; return; }
      if (side === targetSide) { excluded.ownTeam++; return; }
      const chosen = roll.roll;
      const auto = aceRule && chosen === 1;
      const adv = roll.advantageInfo ? roll.advantageInfo.type : null;
      const sane = Number.isInteger(chosen) && chosen >= 1 && chosen <= 20 && Number.isFinite(roll.bonus) &&
        Number.isFinite(defense) && (auto ? roll.total === AUTO_HIT_TOTAL : roll.total === chosen + roll.bonus) &&
        (adv === null || adv === 'advantage' || adv === 'disadvantage');
      if (!sane) { excluded.mismatch++; return; }
      const s = sides[side];
      s.toHit++;
      if (roll.total >= defense) s.hits++;
      s.expectedHits += chanceToHit({ bonus: roll.bonus, defense, adv, autoOnOne: aceRule });
    },
    onDamage(result, isCritical, advantage, caster) {
      const rolls = result && Array.isArray(result.rolls) ? result.rolls : [];
      const sizes = result && Array.isArray(result.sides) ? result.sides : [];
      if (rolls.length === 0) return; // fixed damage: no dice
      if (isCritical) { excluded.critDamage++; return; }
      // Arcane Archer's Arcane Arrows bonus is rolled with no caster (gameManager.js rollArcaneArrowsBonus) and
      // joins the attacker's own damage roll, so it is credited to that attacker (see wrapBonusRoll)
      const side = sideOfHero(caster || state.bonusCaster);
      if (advantage || side === null || sizes.length !== rolls.length) { excluded.otherDamage++; return; }
      const s = sides[side];
      s.damageRolls++;
      s.damageRolled += rolls.reduce((sum, d) => sum + d, 0);
      s.damageExpected += expectedDice(sizes);
    },
    // Called when a real move is over: a roll still waiting for its Defense check never got one
    close() {
      if (pending) excluded.unpaired++;
      pending = null;
    },
    summary() {
      return { sides: sides.map(s => ({ ...s })), excluded: { ...excluded } };
    }
  };
}

// install() -> state. Wraps the three functions once per thread. state.effective is false when gameManager.js was
// loaded first (its copies are then the unwrapped ones, and nothing could be recorded).
function install() {
  if (utils.__rollTapState) return utils.__rollTapState;
  state.effective = !require.cache[GM_PATH];
  const real = {
    attack: utils.calculateAttackRoll,
    defense: utils.calculateEffectiveDefense,
    damage: utils.calculateDamage
  };
  utils.calculateAttackRoll = function calculateAttackRoll(accuracy, advantage, disadvantage, caster) {
    const roll = real.attack.apply(this, arguments);
    if (state.recorder) state.recorder.onAttackRoll(roll, caster);
    return roll;
  };
  utils.calculateEffectiveDefense = function calculateEffectiveDefense(hero) {
    const defense = real.defense.apply(this, arguments);
    if (state.recorder) state.recorder.onDefense(hero, defense);
    return defense;
  };
  utils.calculateDamage = function calculateDamage(damageStr, isCritical, advantage, caster) {
    const result = real.damage.apply(this, arguments);
    if (state.recorder) state.recorder.onDamage(result, !!isCritical, !!advantage, caster || null);
    return result;
  };
  Object.defineProperty(utils, '__rollTapState', { value: state, enumerable: false });
  return state;
}

install();

// recording(recorder, fn) -> fn(): runs fn with the recorder on, then closes it
function recording(recorder, fn) {
  if (!recorder) return fn();
  state.recorder = recorder;
  try {
    return fn();
  } finally {
    state.recorder = null;
    recorder.close();
  }
}

module.exports = { state: utils.__rollTapState, chanceToHit, expectedDice, createRecorder, recording };
