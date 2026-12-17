// Poison in the battle event (2026-12-17): the stacks that landed, and a hero immune to Poison shrugging it off.
// Poison immunity (Mech) holds against every source, not only Shroomguard's Poison Aura.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice } = require('./support/battle');
const { applyStatusEffect } = require('../utils');
const { snapshotBattle, buildBattleEvent } = require('../battleEvents');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(resetDice);

describe('poison in the battle event', () => {
  test('new stacks are named with how many landed and the total', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Assassin', 'Plague Spreader', 'Mech']);
    const fighter = hero(game, 0, 'Fighter');
    applyStatusEffect(fighter, 'poison', 2);
    const before = snapshotBattle(game);
    applyStatusEffect(fighter, 'poison', 3);
    const event = buildBattleEvent(before, game, { kind: 'ability' });
    assert.deepEqual(event.poisons, [{ key: 'p0:0', added: 3, total: 5 }]);
    assert.equal(event.poisonImmune, undefined);
    const quiet = buildBattleEvent(snapshotBattle(game), game, { kind: 'tick' });
    assert.equal(quiet.poisons, undefined, 'no field when none landed');
  });

  test('a hero immune to Poison takes no stacks and the event says it shrugged them off', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Assassin', 'Plague Spreader', 'Mech']);
    const mech = hero(game, 1, 'Mech');
    const before = snapshotBattle(game);
    applyStatusEffect(mech, 'poison', 4);
    assert.equal(mech.statusEffects.poison || 0, 0);
    const event = buildBattleEvent(before, game, { kind: 'ability' });
    assert.equal(event.poisons, undefined);
    assert.deepEqual(event.poisonImmune, ['p1:2']);
  });

  test("Assassin's Poison Strike does not poison Mech", () => {
    const game = startBattle(gm, ['Assassin', 'Swordsman', 'Cleric'], ['Mech', 'Fighter', 'Cleric']);
    const mech = hero(game, 1, 'Mech');
    assert.equal(gm.selectTarget('p0', 'Mech').success, true);
    const before = snapshotBattle(game);
    const result = gm.useAbility('p0', 0, 'Mech');
    assert.equal(result.success, true);
    assert.ok(mech.currentHP < mech.HP, 'the strike still hurts');
    assert.equal(mech.statusEffects.poison || 0, 0, 'no Poison on Mech');
    assert.deepEqual(buildBattleEvent(before, game, { kind: 'ability' }).poisonImmune, ['p1:0']);
  });
});
