// Cleave-like abilities hit the hero in the very next slot: a fallen neighbour is never skipped over
// (David, 2026-12-13).
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice, select } = require('./support/battle');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const FOES = ['Reaper', 'Champion', 'Cleric'];
// [hero, focus, the hero on the far side of the middle one]
const CASES = [['Mech', 'Cleric', 'Reaper'], ['Fighter', 'Cleric', 'Reaper'], ['Elementalist', 'Reaper', 'Cleric']];

for (const [name, focus, far] of CASES) {
  for (const middleDead of [false, true]) {
    test(`${name}: middle hero ${middleDead ? 'fallen, no one extra is hit' : 'alive, it is hit'}`, () => {
      const game = startBattle(gm, [name, 'Druid', 'Paladin'], FOES);
      const middle = hero(game, 1, 'Champion');
      if (middleDead) middle.currentHP = 0;
      const was = middle.currentHP;
      select(gm, 'p0', focus);
      assert.equal(gm.useAbility('p0', 0, focus).success, true);
      const target = hero(game, 1, focus);
      assert.ok(target.currentHP < target.HP, 'the focus is hit');
      assert.equal(middle.currentHP < was, !middleDead);
      assert.equal(hero(game, 1, far).currentHP, hero(game, 1, far).HP, 'the far hero is untouched');
    });
  }
}

test("Incinerate's spread does not jump a hero that was already dead", () => {
  const game = startBattle(gm, ['Pyromancer', 'Druid', 'Paladin'], FOES);
  hero(game, 1, 'Champion').currentHP = 0;
  hero(game, 1, 'Cleric').currentHP = 1;
  select(gm, 'p0', 'Cleric');
  assert.equal(gm.useAbility('p0', 0, 'Cleric').success, true);
  assert.equal(hero(game, 1, 'Cleric').currentHP, 0);
  assert.equal(hero(game, 1, 'Reaper').currentHP, hero(game, 1, 'Reaper').HP);
});
