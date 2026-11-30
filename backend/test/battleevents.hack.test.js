// Battle event fields for Hacker (plan 2026-11-29-hacker.md, Task 7): `control` (Hack took a hero, it went back,
// or Hack missed) and `specialLost` (System Failure). Built the way gameServer's withBattleEvent builds them:
// sound notes are collected while the action runs, then turned into event fields.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice, select } = require('./support/battle');
const { snapshotBattle, buildBattleEvent } = require('../battleEvents');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const HACKERS = ['Hacker', 'Swordsman', 'Druid'];
const eventOf = (game, run, meta = { kind: 'ability' }) => {
  const before = snapshotBattle(game);
  game.soundNotes = [];
  const result = run();
  const event = buildBattleEvent(before, game, meta);
  delete game.soundNotes;
  return { result, event };
};
const hack = target => { select(gm, 'p0', target); return gm.useAbility('p0', 0, target); };

describe('control', () => {
  test('a Hack hit: control is one steal, with the stolen hero\'s and the Hacker\'s seats', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    const { event } = eventOf(game, () => hack('Paladin'));
    assert.deepEqual(event.control, [{ kind: 'steal', heroKey: 'p1:0', hackerKey: 'p0:0' }]);
  });

  test('a Hack miss: control is one miss', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    setD20(1);
    const { event } = eventOf(game, () => hack('Paladin'));
    assert.deepEqual(event.control, [{ kind: 'miss', heroKey: 'p1:0', hackerKey: 'p0:0' }]);
  });

  test("hacked but can't act: the steal and the return come in order in one event", () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hero(game, 1, 'Cleric').currentHP = 0;
    hero(game, 1, 'Warden').currentHP = 0;
    const { event } = eventOf(game, () => hack('Paladin'));
    assert.deepEqual(event.control, [
      { kind: 'steal', heroKey: 'p1:0', hackerKey: 'p0:0' },
      { kind: 'return', heroKey: 'p1:0', hackerKey: 'p0:0', reason: 'done' }
    ]);
  });

  test('Return control: one return with reason button', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Mech', 'Warden']);
    hack('Mech');
    const { result, event } = eventOf(game, () => gm.returnControl('p0'), { kind: 'tick' });
    assert.equal(result.success, true);
    assert.deepEqual(event.control, [{ kind: 'return', heroKey: 'p1:1', hackerKey: 'p0:0', reason: 'button' }]);
  });
});

describe('specialLost', () => {
  test("Hacker's death by a Fighter attack: specialLost names the Fighter's seat and Desperate Blows", () => {
    const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Hacker', 'Wizard', 'Warden']);
    hero(game, 1, 'Hacker').currentHP = 1;
    select(gm, 'p0', 'Hacker');
    const { event } = eventOf(game, () => gm.basicAttack('p0', 'Hacker'), { kind: 'attack' });
    assert.deepEqual(event.specialLost, [{ key: 'p0:0', special: 'Desperate Blows' }]);
    assert.ok((event.triggers || []).some(t => t.key === 'p1:0' && t.special === 'System Failure'));
  });
});

test('no Hacker in the match: no control or specialLost fields', () => {
  const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Paladin', 'Wizard', 'Warden']);
  select(gm, 'p0', 'Paladin');
  const { event } = eventOf(game, () => gm.basicAttack('p0', 'Paladin'), { kind: 'attack' });
  assert.equal('control' in event, false);
  assert.equal('specialLost' in event, false);
});
