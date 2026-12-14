// Crusher and Planar (docs/superpowers/specs/2026-12-13-crusher-planar-design.md)
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice, select } = require('./support/battle');

let gm;
beforeEach(() => { gm = makeManager(); setRandom(0.5); });
afterEach(() => resetDice());

// The first hero of p0 uses its only ability on `target`; returns the HP each enemy lost
function cast(game, target, ally = null) {
  const before = game.players[1].team.map(h => h.currentHP);
  select(gm, 'p0', target);
  const result = gm.useAbility('p0', 0, target, ally);
  assert.equal(result.success, true, result.error);
  return game.players[1].team.map((h, i) => before[i] - h.currentHP);
}
const isSilenced = h => !!(h.statusEffects.silenced && h.statusEffects.silenced.active);

describe('Crusher', () => {
  const foes = ['Mech', 'Paladin', 'Silencer']; // Defense 7, 10, 6
  test('Pummel adds 1D6 when the roll, Accuracy included, is at least double the Defense', () => {
    setD20(12); // 14 = 2 x 7
    assert.deepEqual(cast(startBattle(gm, ['Crusher', 'Fighter', 'Druid'], foes), 'Mech'), [7, 0, 0]);
    setD20(11);
    assert.deepEqual(cast(startBattle(gm, ['Crusher', 'Fighter', 'Druid'], foes), 'Mech'), [3, 0, 0]);
  });

  test("Dark Pact's +1 counts once on a Pummel with the extra die", () => {
    setD20(12);
    assert.deepEqual(cast(startBattle(gm, ['Crusher', 'Warlock', 'Druid'], foes), 'Mech'), [8, 0, 0]);
  });

  test('Crush the Weak: advantage on attacks and abilities below 7 Defense only', () => {
    const game = startBattle(gm, ['Crusher', 'Fighter', 'Druid'], ['Mech', 'Bomber', 'Silencer']); // Defense 7, 5, 6
    const crusher = hero(game, 0, 'Crusher');
    const advantage = (name, isAbility) => gm.hasAdvantageDisadvantage(crusher, hero(game, 1, name), isAbility, game).advantage;
    for (const isAbility of [true, false]) {
      assert.equal(advantage('Bomber', isAbility), true);
      assert.equal(advantage('Mech', isAbility), false);
    }
    assert.equal(advantage('Silencer', false), true);
    assert.equal(advantage('Silencer', true), false, 'Anti-Magic Field cancels it out on abilities');
  });
});

describe('Planar', () => {
  const team = ['Planar', 'Swordsman', 'Druid'];
  const foes = ['Paladin', 'Mech', 'Bomber'];

  test('Plane of Silence hurts and Silences the target and the enemy on its right', () => {
    const game = startBattle(gm, team, foes);
    setD20(19);
    assert.deepEqual(cast(game, 'Paladin'), [4, 4, 0]);
    assert.deepEqual(game.players[1].team.map(isSilenced), [true, true, false]);
    assert.equal(hero(game, 0, 'Planar').modifiedAccuracy, '+1');
  });

  test('a separate roll for each: only the enemy that was hit is Silenced', () => {
    const game = startBattle(gm, team, foes);
    setD20(8); // misses Paladin (10), hits Mech (7)
    assert.deepEqual(cast(game, 'Paladin'), [0, 4, 0]);
    assert.deepEqual(game.players[1].team.map(isSilenced), [false, true, false]);
    assert.equal(hero(game, 0, 'Planar').modifiedAccuracy, '+2');
  });

  test('a fallen neighbour is not skipped over', () => {
    const game = startBattle(gm, team, foes);
    hero(game, 1, 'Mech').currentHP = 0;
    setD20(19);
    assert.deepEqual(cast(game, 'Paladin'), [4, 0, 0]);
  });

  test('two misses give +2, on top of Bless, and the next battle starts at its own +1', () => {
    const game = startBattle(gm, ['Planar', 'Cleric', 'Druid'], foes);
    setD20(2);
    cast(game, 'Paladin');
    const planar = hero(game, 0, 'Planar');
    assert.equal(planar.modifiedAccuracy, '+4');
    assert.ok(game.log.some(e => (e.reactions || []).some(r => r.action === 'Plane Walker')), 'logged');
    assert.equal(gm.resetHeroToOriginalState(planar).modifiedAccuracy, '+1');
  });

  test('no basic attack', () => {
    startBattle(gm, team, foes);
    select(gm, 'p0', 'Paladin');
    assert.equal(gm.basicAttack('p0', 'Paladin').success, false);
  });

  test('stolen by Hacker, it hits its old team and still gains from misses', () => {
    const game = startBattle(gm, ['Hacker', 'Swordsman', 'Druid'], ['Planar', 'Mech', 'Bomber']);
    setD20(19);
    cast(game, 'Planar');
    setD20(2);
    cast(game, 'Mech');
    assert.equal(hero(game, 1, 'Planar').modifiedAccuracy, '+3');
  });

  test('ordered by Timekeeper, it rolls for both enemies', () => {
    const game = startBattle(gm, ['Timekeeper', 'Planar', 'Druid'], foes);
    setD20(19);
    assert.deepEqual(cast(game, 'Paladin', 'Planar'), [4, 4, 0]);
  });
});
