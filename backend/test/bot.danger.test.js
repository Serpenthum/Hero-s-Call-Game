// Focus by danger (bot/danger.js, bot v2 Task 2): danger is what an enemy can do now (a Dismounted Dragon Rider, a
// Silenced hero and a Hoarder that has collected dice are read live), pickFocus finishes first, never wastes the
// focus on the tank, and always answers with one of its rows; and the quick routine without play options is still
// the v1 routine, move for move.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, resetDice, setD20 } = require('./support/battle');
const { setRandomSource } = require('../utils');
const { createRng } = require('../bot/rng');
const { copyGame, loadInto } = require('../bot/copyGame');
const { listCandidates, playMove, moveKey, sideToAct, turnsOf, TURN_CAP } = require('../bot/moves');
const { quickRoutine, settleIdle, focusTargets } = require('../bot/policies');
const { setupBattle, beginBattle } = require('../bot/play');
const { dangerOf, turnsToDown, pickFocus, pickAlly, pickAllyAbility, specialPlan } = require('../bot/danger');

afterEach(() => { setRandomSource(null); resetDice(); });

// Seat 0's focus rows at the start of its first turn (Ranger acts)
const rowsOf = (gm, game) => focusTargets(gm, game, 0, listCandidates(gm, game, 0));
const plainHit = { reducible: false }; // HP loss through the engine's own damage path (conditions, deaths)

test('dangerOf: a Dragon Rider at 8 health (Dismounted, ability gone) is less dangerous than at full health', () => {
  const gm = makeManager();
  const game = startBattle(gm, ['Ranger', 'Cleric', 'Fighter'], ['Dragon Rider', 'Medic', 'Warden']);
  const rider = hero(game, 1, 'Dragon Rider');
  const full = dangerOf(gm, game, rider);
  gm.dealDamage(game, rider, rider.HP - 8, null, plainHit);
  assert.equal(rider.currentHP, 8);
  assert.equal(rider.permanentDisables && rider.permanentDisables.abilities, true, 'the engine dismounted it');
  const dismounted = dangerOf(gm, game, rider);
  assert.ok(dismounted > 0, 'its basic attack still counts');
  assert.ok(full > dismounted, `full ${full} > dismounted ${dismounted}`);
});

test('dangerOf: Hoarder grows when an enemy is defeated (collected dice)', () => {
  const gm = makeManager();
  const game = startBattle(gm, ['Ranger', 'Cleric', 'Fighter'], ['Hoarder', 'Medic', 'Warden']);
  const hoarder = hero(game, 1, 'Hoarder');
  const before = dangerOf(gm, game, hoarder);
  gm.dealDamage(game, hero(game, 0, 'Cleric'), 99, null, plainHit);
  assert.equal(hero(game, 0, 'Cleric').currentHP, 0);
  assert.ok(hoarder.scalingBuffs && hoarder.scalingBuffs.collectedDice.length === 1, 'the engine gave it the dice');
  const after = dangerOf(gm, game, hoarder);
  assert.ok(after > before, `after ${after} > before ${before}`);
});

test('dangerOf: a Silenced hero is less dangerous than the same hero unsilenced; a fallen one is 0', () => {
  const gm = makeManager();
  const game = startBattle(gm, ['Ranger', 'Cleric', 'Fighter'], ['Dragon Rider', 'Medic', 'Warden']);
  const rider = hero(game, 1, 'Dragon Rider');
  rider.statusEffects.silenced = false;
  const open = dangerOf(gm, game, rider);
  rider.statusEffects.silenced = true;
  const silenced = dangerOf(gm, game, rider);
  assert.ok(open > silenced, `unsilenced ${open} > silenced ${silenced}`);
  rider.currentHP = 0;
  assert.equal(dangerOf(gm, game, rider), 0);
});

test('turnsToDown: at least 1, more for a tougher target, Infinity when the attacker has nothing to hurt with', () => {
  const gm = makeManager();
  const game = startBattle(gm, ['Ranger', 'Cleric', 'Fighter'], ['Dragon Rider', 'Medic', 'Warden']);
  const ranger = hero(game, 0, 'Ranger');
  const medic = hero(game, 1, 'Medic');
  medic.currentHP = 1;
  assert.equal(turnsToDown(gm, game, ranger, medic), 1);
  medic.currentHP = 20;
  // Warden: more health and more Defense than Medic
  assert.ok(turnsToDown(gm, game, ranger, hero(game, 1, 'Warden')) > turnsToDown(gm, game, ranger, medic));
  ranger.statusEffects.stun = { active: true };
  assert.equal(turnsToDown(gm, game, ranger, medic), Infinity);
});

test('pickFocus: the enemy at 1 health comes first while the acting hero still has its attack', () => {
  const gm = makeManager();
  const game = startBattle(gm, ['Ranger', 'Cleric', 'Fighter'], ['Dragon Rider', 'Medic', 'Hoarder']);
  hero(game, 1, 'Hoarder').currentHP = 1;
  assert.equal(game.players[0].hasUsedAttack, false);
  const rows = rowsOf(gm, game);
  assert.equal(rows.length, 3);
  assert.equal(pickFocus(gm, game, 0, rows).move.target, 'Hoarder');
});

test('pickFocus: Dragon Rider / Medic / Warden all full: never the Warden', () => {
  const gm = makeManager();
  const game = startBattle(gm, ['Ranger', 'Cleric', 'Fighter'], ['Dragon Rider', 'Medic', 'Warden']);
  const rows = rowsOf(gm, game);
  assert.deepEqual(rows.map(r => r.move.target).sort(), ['Dragon Rider', 'Medic', 'Warden']);
  assert.notEqual(pickFocus(gm, game, 0, rows).move.target, 'Warden');
});

// The owner's example (design doc): hit Dragon Rider first, and once it is low and has dismounted (no ability, little
// damage), switch to a more dangerous enemy, unless it can be finished this turn
test('pickFocus: a Dismounted Dragon Rider at 8 health it cannot finish loses the focus to a more dangerous enemy', () => {
  const gm = makeManager();
  const game = startBattle(gm, ['Ranger', 'Cleric', 'Fighter'], ['Dragon Rider', 'Warden', 'Wizard']);
  const rider = hero(game, 1, 'Dragon Rider');
  gm.dealDamage(game, rider, rider.HP - 8, null, plainHit);
  assert.equal(rider.currentHP, 8);
  assert.equal(rider.permanentDisables && rider.permanentDisables.abilities, true, 'the engine dismounted it');
  const ranger = hero(game, 0, 'Ranger');
  assert.ok(turnsToDown(gm, game, ranger, rider) > 1, 'Ranger cannot finish it this turn');
  const wizard = hero(game, 1, 'Wizard');
  assert.ok(dangerOf(gm, game, wizard) > dangerOf(gm, game, hero(game, 1, 'Warden')));
  assert.ok(dangerOf(gm, game, wizard) > dangerOf(gm, game, rider));
  assert.equal(pickFocus(gm, game, 0, rowsOf(gm, game)).move.target, 'Wizard');
});

// The plain ratio danger / turnsToDown kept the Dismounted Dragon Rider here (2.31 v 1.74); danger squared does not
test('pickFocus: danger counts more than a quick kill (Dismounted Dragon Rider v a full Barbarian)', () => {
  const gm = makeManager();
  const game = startBattle(gm, ['Ranger', 'Cleric', 'Fighter'], ['Dragon Rider', 'Warden', 'Barbarian']);
  gm.dealDamage(game, hero(game, 1, 'Dragon Rider'), hero(game, 1, 'Dragon Rider').HP - 8, null, plainHit);
  const two = rowsOf(gm, game).filter(r => r.move.target !== 'Warden');
  assert.equal(two.length, 2);
  assert.equal(pickFocus(gm, game, 0, two).move.target, 'Barbarian');
  // A kill this turn still comes first
  hero(game, 1, 'Dragon Rider').currentHP = 1;
  assert.equal(pickFocus(gm, game, 0, two).move.target, 'Dragon Rider');
});

test('pickFocus: under a Taunt, with a Vanished enemy, and with one row, it answers with a row of `targets`', () => {
  const gm = makeManager();
  const game = startBattle(gm, ['Ranger', 'Cleric', 'Fighter'], ['Dragon Rider', 'Medic', 'Warden']);
  const ranger = hero(game, 0, 'Ranger');
  ranger.statusEffects.taunt = { target: 'Warden', duration: 1 };
  const taunted = rowsOf(gm, game);
  assert.ok(taunted.includes(pickFocus(gm, game, 0, taunted)));

  const rider = hero(game, 1, 'Dragon Rider');
  rider.statusEffects.untargetable = true;
  rider.statusEffects.untargetableAttackerId = 'someone else';
  const vanished = rowsOf(gm, game);
  assert.ok(!vanished.some(r => r.move.target === 'Dragon Rider'), 'focusTargets skips the Vanished enemy');
  const pick = pickFocus(gm, game, 0, vanished);
  assert.ok(vanished.includes(pick));

  const one = [vanished[vanished.length - 1]];
  assert.equal(pickFocus(gm, game, 0, one), one[0]);
});

test('quickRoutine with play { focus: "danger" } focuses the pickFocus row and draws no rng for it', () => {
  const gm = makeManager();
  const game = startBattle(gm, ['Ranger', 'Cleric', 'Fighter'], ['Dragon Rider', 'Medic', 'Warden']);
  const candidates = listCandidates(gm, game, 0);
  let draws = 0;
  const rng = () => { draws++; return 0.5; };
  const move = quickRoutine(gm, game, 0, candidates, rng, {}, { focus: 'danger' });
  assert.equal(move.type, 'focus');
  assert.equal(move, pickFocus(gm, game, 0, focusTargets(gm, game, 0, candidates)).move);
  assert.equal(draws, 0);
});

// v1, captured with the routine before the play options were added (2026-12-02): seed 7, these teams, seat 0
// first, quickRoutine in both seats; each entry is '<seat> <moveKey>' of an accepted move. Re-captured 2026-12-03
// for balance pass 2 (Hoarder 16 -> 17 and Ranger 17 -> 16 health change the fewest-HP focus): the bot code of
// 39fe9f5 (before the play options) on today's engine and heros.json plays these same moves
// Balance 4 (2026-12-16): Medic's Triage names the ally it heals, so Medic's ability move is now 'ability:0:Medic'
const V1_TEAMS = [['Dragon Rider', 'Medic', 'Warden'], ['Hoarder', 'Ranger', 'Cleric']];
const V1_MOVES = [
  '0 focus:Ranger', '0 attack', '1 focus:Medic', '1 ability:0:', '1 attack', '0 focus:Ranger', '0 ability:0:Medic',
  '0 attack', '1 focus:Medic', '1 ability:0:', '1 attack', '0 focus:Ranger', '0 ability:0:', '0 attack',
  '1 focus:Medic', '1 ability:0:', '1 attack', '0 focus:Ranger', '0 ability:0:', '0 attack', '1 focus:Medic',
  '1 ability:0:', '1 attack', '0 focus:Hoarder', '0 ability:0:', '0 attack', '1 focus:Warden', '1 ability:0:',
  '1 attack', '0 focus:Hoarder', '0 ability:0:', '0 attack', '1 focus:Warden', '1 ability:0:', '1 attack',
  '0 focus:Hoarder', '0 attack', '0 endTurn', '1 focus:Warden', '1 ability:0:', '0 focus:Hoarder', '0 ability:0:',
  '1 focus:Dragon Rider', '1 ability:0:', '1 attack', '0 focus:Cleric', '0 ability:0:', '0 attack',
  '1 focus:Dragon Rider', '1 ability:0:', '1 attack', '0 focus:Cleric', '0 ability:0:'
];

// One seeded game with quickRoutine in both seats; `extra` is the play argument list ([] = none passed)
function v1Game(extra) {
  const gm = makeManager();
  setRandomSource(createRng(7));
  const rng = createRng((7 ^ 0xa5a5a5a5) >>> 0);
  const game = setupBattle(gm, { gameId: 'v1-seed-7', teams: V1_TEAMS });
  beginBattle(gm, game, { orders: V1_TEAMS, firstSide: 0 });
  const memos = [{}, {}];
  const keys = [];
  for (;;) {
    settleIdle(gm, game);
    if (game.phase !== 'battle' || turnsOf(game) >= TURN_CAP) break;
    const side = sideToAct(gm, game);
    let candidates = listCandidates(gm, game, side);
    for (;;) {
      const move = quickRoutine(gm, game, side, candidates, rng, memos[side], ...extra);
      const result = playMove(gm, game, side, move);
      if (result && result.success) { keys.push(`${side} ${moveKey(move)}`); break; }
      candidates = candidates.filter(c => c !== move);
    }
  }
  assert.equal(game.phase, 'ended');
  return keys;
}

test('quickRoutine with no play argument, and with {}, is still the v1 routine move for move', () => {
  assert.deepEqual(v1Game([]), V1_MOVES);
  assert.deepEqual(v1Game([{}]), V1_MOVES);
});

test('pickFocus: a row whose hero has no currentHP (NaN score) coming first does not keep the focus', () => {
  const gm = makeManager();
  const game = startBattle(gm, ['Ranger', 'Cleric', 'Fighter'], ['Dragon Rider', 'Medic', 'Warden']);
  const real = rowsOf(gm, game).find(r => r.move.target === 'Dragon Rider');
  const ghost = { move: { type: 'focus', target: 'Ghost' }, hero: { name: 'Ghost', Defense: 12, statusEffects: {} } };
  assert.equal(pickFocus(gm, game, 0, [ghost, real]), real);
});

// The right ally (bot v2 Task 3): play { ally: 'best' }
// Seat 0's Timekeeper acts first with the Ranger as its focus; its Chrono Shift moves name each standing ally
function chronoGame(gm, allies) {
  const game = startBattle(gm, ['Timekeeper', ...allies], ['Warden', 'Ranger', 'Cleric']);
  assert.equal(gm.selectTarget('p0', 'Ranger').success, true);
  const moves = listCandidates(gm, game, 0).filter(c => c.type === 'ability' && c.index === 0);
  return { game, timekeeper: hero(game, 0, 'Timekeeper'), moves };
}

test('pickAlly: Chrono Shift goes to Dragon Rider over Medic (and never to the Timekeeper itself)', () => {
  const gm = makeManager();
  const { game, timekeeper, moves } = chronoGame(gm, ['Medic', 'Dragon Rider']);
  assert.deepEqual(moves.map(m => m.ally), ['Timekeeper', 'Medic', 'Dragon Rider']);
  assert.equal(pickAlly(gm, game, 0, timekeeper, 0, moves).ally, 'Dragon Rider');
  // Through the quick routine, with no rng drawn for the ally
  let draws = 0;
  const rng = () => { draws++; return 0; };
  const move = quickRoutine(gm, game, 0, moves, rng, {}, { ally: 'best' });
  assert.equal(move.ally, 'Dragon Rider');
  assert.equal(draws, 0, 'one ability index: the shuffle draws nothing, and the ally is not drawn');
});

test('pickAlly: with Dragon Rider Dismounted, Chrono Shift goes to the other ally with a usable ability', () => {
  const gm = makeManager();
  const { game, timekeeper, moves } = chronoGame(gm, ['Dragon Rider', 'Medic']);
  const rider = hero(game, 0, 'Dragon Rider');
  gm.dealDamage(game, rider, rider.HP - 8, null, plainHit);
  assert.equal(rider.permanentDisables && rider.permanentDisables.abilities, true, 'the engine dismounted it');
  assert.equal(pickAlly(gm, game, 0, timekeeper, 0, moves).ally, 'Medic');
});

test('pickAllyAbility: the pending Chrono Shift pick is the ally ability with the most expected damage', () => {
  const gm = makeManager();
  const { game, moves } = chronoGame(gm, ['Medic', 'Blood Hunter']);
  const hunter = moves.find(m => m.ally === 'Blood Hunter');
  assert.equal(gm.useAbility('p0', 0, 'Ranger', hunter.ally).success, true);
  assert.deepEqual(game.players[0].pendingChronoPick, { ally: 'Blood Hunter' });
  const picks = listCandidates(gm, game, 0).filter(c => c.type === 'chronoPick');
  assert.deepEqual(picks.map(p => p.index), [0, 1]);
  // Crimson Rite (3D4) over Sanguine Renewal (1D4), whatever the list order
  assert.equal(pickAllyAbility(gm, game, 0, picks).index, 0);
  assert.equal(pickAllyAbility(gm, game, 0, picks.slice().reverse()).index, 0);
  const rng = () => { throw new Error('no rng draw expected'); };
  const move = quickRoutine(gm, game, 0, listCandidates(gm, game, 0), rng, {}, { ally: 'best' });
  assert.equal(move.type, 'chronoPick');
  assert.equal(move.index, 0);
});

test('pickAlly: a heal on a chosen ally goes to the ally missing the most health', () => {
  const gm = makeManager();
  const game = startBattle(gm, ['Cleric', 'Ranger', 'Fighter'], ['Warden', 'Medic', 'Dragon Rider']);
  const cleric = hero(game, 0, 'Cleric');
  // No enabled hero heals a chosen ally today: give the Cleric's ability such a heal (this game's copy only)
  cleric.Ability[0].secondary_effects = [{ type: 'heal', value: '1D6', target: 'selected_ally' }];
  assert.equal(gm.selectTarget('p0', 'Warden').success, true);
  const ranger = hero(game, 0, 'Ranger');
  const fighter = hero(game, 0, 'Fighter');
  ranger.currentHP = ranger.HP - 9;
  fighter.currentHP = fighter.HP - 2;
  cleric.currentHP = cleric.HP - 1;
  const moves = listCandidates(gm, game, 0).filter(c => c.type === 'ability' && c.index === 0);
  assert.deepEqual(moves.map(m => m.ally), ['Cleric', 'Ranger', 'Fighter']);
  assert.equal(pickAlly(gm, game, 0, cleric, 0, moves).ally, 'Ranger');
  fighter.currentHP = fighter.HP - 12;
  assert.equal(pickAlly(gm, game, 0, cleric, 0, moves).ally, 'Fighter');
});

// Specials at the right time (bot v2 Task 4): play { special: 'timed' }
// The move types seat `side` plays in the current turn with the quick routine (refused moves dropped and asked
// again, as in a playout), dice and routine seeded
function turnMoves(gm, game, side, play, seed = 1) {
  setRandomSource(createRng(seed));
  const rng = createRng(seed + 1);
  const memo = {};
  const start = turnsOf(game);
  const types = [];
  while (game.phase === 'battle' && turnsOf(game) === start) {
    let candidates = listCandidates(gm, game, side);
    for (;;) {
      const move = quickRoutine(gm, game, side, candidates, rng, memo, play);
      const result = playMove(gm, game, side, move);
      if (result && result.success) { types.push(move.type); break; }
      candidates = candidates.filter(c => c !== move);
    }
  }
  return types;
}

const TIMED = { special: 'timed' };
const mechGame = gm => startBattle(gm, ['Mech', 'Cleric', 'Fighter'], ['Medic', 'Warden', 'Hacker']);
const diplomatGame = gm => startBattle(gm, ['Diplomat', 'Fighter', 'Cleric'], ['Medic', 'Warden', 'Hacker']);

// The owner: Mech uses its attack and ability first, then Self Destruct, and only when low enough to fall anyway
test('timed special: Mech at 5 health plays ability, attack, then Self Destruct', () => {
  for (const seed of [1, 2, 3]) {
    const gm = makeManager();
    const game = mechGame(gm);
    const mech = hero(game, 0, 'Mech');
    mech.currentHP = 5;
    assert.equal(specialPlan(gm, game, 0, mech, listCandidates(gm, game, 0)), 'later', 'attack and ability still listed');
    const types = turnMoves(gm, game, 0, TIMED, seed).filter(t => t !== 'focus');
    assert.deepEqual(types, ['ability', 'attack', 'special'], `seed ${seed}`);
    assert.equal(mech.currentHP, 0);
  }
});

test('timed special: Mech at 20 health keeps Self Destruct this turn', () => {
  for (const seed of [1, 2, 3]) {
    const gm = makeManager();
    const game = mechGame(gm);
    hero(game, 0, 'Mech').currentHP = 20;
    const types = turnMoves(gm, game, 0, TIMED, seed);
    assert.ok(!types.includes('special'), `seed ${seed}: ${types}`);
    assert.deepEqual(types.filter(t => t !== 'focus'), ['ability', 'attack', 'endTurn']);
  }
});

// The owner: Diplomat uses Peace Treaty first, then its ability and attack, when its side gains more
test('timed special: Diplomat with allies at 6 and 7 health and enemies at full uses Peace Treaty first', () => {
  const gm = makeManager();
  const game = diplomatGame(gm);
  hero(game, 0, 'Fighter').currentHP = 6;
  hero(game, 0, 'Cleric').currentHP = 7;
  const types = turnMoves(gm, game, 0, TIMED);
  // The engine wants a focus before any action, so the focus comes first; the special is the first action
  assert.equal(types[0], 'focus');
  assert.deepEqual(types.slice(1), ['special', 'ability', 'attack', 'endTurn']);
});

test('timed special: Diplomat with everyone at full health keeps Peace Treaty', () => {
  const gm = makeManager();
  const game = diplomatGame(gm);
  assert.equal(specialPlan(gm, game, 0, hero(game, 0, 'Diplomat'), listCandidates(gm, game, 0)), 'no');
  const types = turnMoves(gm, game, 0, TIMED);
  assert.ok(!types.includes('special'), `${types}`);
});

// A drawback special lost to System Failure is no lost harm: the Dragon Rider then keeps its ability below 11 health
test('dangerOf: a drawback special lost (Dismount) does not lower danger', () => {
  const gm = makeManager();
  const game = startBattle(gm, ['Ranger', 'Cleric', 'Fighter'], ['Dragon Rider', 'Medic', 'Warden']);
  const rider = hero(game, 1, 'Dragon Rider');
  const before = dangerOf(gm, game, rider);
  assert.equal(gm.loseSpecial(game, rider, null).lost, true);
  assert.equal(dangerOf(gm, game, rider), before);
  gm.dealDamage(game, rider, rider.HP - 8, null, plainHit);
  assert.equal(rider.currentHP, 8);
  assert.equal(dangerOf(gm, game, rider), before, 'no Dismount: ability kept');
});

// "It would fall anyway" pays only if my side goes on without it (Task 4 review): a last Mech, or a blast that is
// expected to finish my last allies, keeps the special when it cannot finish the enemies
test('specialPlan: Mech at low health keeps Self Destruct when no hero of mine is expected to stand after it', () => {
  const afterActions = [{ type: 'special' }, { type: 'endTurn' }]; // attack and ability used
  const gm = makeManager();
  const game = mechGame(gm);
  const mech = hero(game, 0, 'Mech');
  mech.currentHP = 5;
  assert.equal(specialPlan(gm, game, 0, mech, afterActions), 'now', 'with allies standing it would blast');
  for (const name of ['Cleric', 'Fighter']) gm.dealDamage(game, hero(game, 0, name), 99, null, plainHit);
  assert.equal(game.phase, 'battle');
  assert.equal(specialPlan(gm, game, 0, mech, afterActions), 'no', 'Mech alone');

  const gm2 = makeManager();
  const game2 = mechGame(gm2);
  const mech2 = hero(game2, 0, 'Mech');
  mech2.currentHP = 5;
  hero(game2, 0, 'Cleric').currentHP = 2;
  hero(game2, 0, 'Fighter').currentHP = 2;
  assert.equal(specialPlan(gm2, game2, 0, mech2, afterActions), 'no', 'the blast would finish my last allies');
});

// Review of Task 4b: listing does not check a fallen focus, so after Mech's attack finishes its focus its
// single-target damaging ability stays listed though the engine refuses it. specialPlan waits only for a playable
// action, so the blast is not put off all turn (the quick routine with special 'timed' gets this too).
test('specialPlan: Mech whose attack finished its focus does not wait for its refused ability', () => {
  setD20(20);
  const gm = makeManager();
  const game = mechGame(gm);
  hero(game, 1, 'Medic').currentHP = 1;
  const focus = listCandidates(gm, game, 0).find(c => c.type === 'focus' && c.target === 'Medic');
  assert.ok(playMove(gm, game, 0, focus).success);
  const mech = hero(game, 0, 'Mech');
  mech.currentHP = 4;
  assert.equal(specialPlan(gm, game, 0, mech, listCandidates(gm, game, 0)), 'later', 'focus standing: attack first');
  const attack = listCandidates(gm, game, 0).find(c => c.type === 'attack');
  assert.ok(playMove(gm, game, 0, attack).success);
  resetDice();
  assert.equal(gm.isFocusFallen(game, game.players[0]), true);
  const listed = listCandidates(gm, game, 0);
  assert.deepEqual(listed.map(moveKey), ['ability:0:', 'special', 'endTurn']);
  const other = makeManager(); // a copy in its own manager, so the board itself stays registered
  const ability = playMove(other, loadInto(other, copyGame(game)), 0, listed[0]);
  assert.equal(ability.success, false, 'the engine refuses the listed ability');
  assert.equal(specialPlan(gm, game, 0, mech, listed), 'now');
});
