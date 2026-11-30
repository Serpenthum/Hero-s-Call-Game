// Cases added in the pre-live run (plan 2026-11-29-hacker.md, Task 13) that the per-task tests did not cover.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice, select } = require('./support/battle');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

function hack(targetName) {
  select(gm, 'p0', targetName);
  return gm.useAbility('p0', 0, targetName);
}

test("Hacker dies mid-control to a stolen Mech's Self Destruct: control ends, the turn passes, the Mech's special is lost", () => {
  const game = startBattle(gm, ['Hacker', 'Swordsman', 'Druid'], ['Paladin', 'Mech', 'Warden']);
  const hacker = hero(game, 0, 'Hacker');
  const mech = hero(game, 1, 'Mech');
  hacker.currentHP = 1;
  assert.equal(hack('Mech').success, true);
  assert.ok(game.control);
  select(gm, 'p0', 'Paladin');
  const boom = gm.activateSpecial('p0');
  assert.equal(boom.success, true, boom.error);
  assert.ok(hacker.currentHP <= 0, 'Self Destruct killed Hacker');
  assert.ok(!game.control, 'control ended');
  assert.equal(boom.controlEffects.length, 1, 'control ends exactly once');
  assert.equal(boom.controlEffects[0].reason, 'hacker_fell');
  assert.equal(game.phase, 'battle');
  assert.equal(game.currentPlayerTurn, 1, "Hacker fell, so his turn ended (C14)");
  assert.equal(mech.permanentDisables.special, true, 'Self Destruct is used up for its owner (rule 6)');
  assert.deepEqual(mech.specialLost, { by: hacker.id, special: 'Self Destruct' }, 'System Failure: the Mech killed Hacker (C18)');
  const next = gm.getCurrentTurnInfo(game);
  assert.equal(next.player.id, 'p1');
  assert.equal(gm.getActingHero(game, next), next.hero);
  assert.equal(next.player.hasUsedAttack, false);
  assert.equal(next.player.hasUsedAbility, false);
});

test("the stolen hero's owner can't act while Hacker controls it", () => {
  const game = startBattle(gm, ['Hacker', 'Swordsman', 'Druid'], ['Fighter', 'Cleric', 'Wizard']);
  hack('Fighter');
  assert.equal(gm.getCurrentTurnInfo(game).hero.name, 'Hacker');
  assert.equal(gm.selectTarget('p1', 'Hacker').success, false, 'the stolen hero\'s owner cannot act');
  assert.equal(gm.basicAttack('p1', 'Hacker').success, false);
  assert.equal(gm.returnControl('p1').success, false);
});
