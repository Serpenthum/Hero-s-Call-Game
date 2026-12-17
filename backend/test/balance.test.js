// Balance changes of 2026-11-29: Mech's Charged Fist hits and taunts two enemies, Berserker stacks to 3.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, resetDice } = require('./support/battle');

describe('balance 2026-11-29', () => {
  let gm;
  beforeEach(() => { gm = makeManager(); setD20(15); });
  afterEach(() => resetDice());

  test('Charged Fist rolls against the target and the enemy on its left: each one hit takes 1D6 (balance 5) and is taunted', () => {
    const game = startBattle(gm, ['Mech', 'Fighter', 'Swordsman'], ['Brawler', 'Fighter', 'Swordsman']);
    gm.selectTarget('p0', 'Fighter');
    gm.useAbility('p0', 0, 'Fighter');
    for (const name of ['Fighter', 'Brawler']) {
      const h = hero(game, 1, name);
      assert.equal(h.statusEffects.taunt.target, 'Mech', name + ' is taunted');
      const lost = h.HP - h.currentHP;
      assert.ok(lost >= 1 && lost <= 6, name + ' takes 1D6, got ' + lost);
    }
    const right = hero(game, 1, 'Swordsman');
    assert.ok(!right.statusEffects.taunt, 'the enemy on the right is not taunted');
    assert.equal(right.currentHP, right.HP);
    const entry = game.log[game.log.length - 1];
    const names = entry.rows.filter(r => (r.chips || []).some(c => c.text === 'Taunted by Mech')).map(r => r.target.name);
    assert.deepEqual(names.sort(), ['Brawler', 'Fighter'], 'the battle log shows both taunts');
  });

  test('Charged Fist: an enemy the roll misses takes nothing and is not taunted, the other still is', () => {
    // 5 + Mech's 2 Accuracy = 7: hits the Bomber (Defense 5) on the left, misses the Dragon Rider (Defense 9)
    setD20(5);
    const game = startBattle(gm, ['Mech', 'Fighter', 'Swordsman'], ['Bomber', 'Dragon Rider', 'Swordsman']);
    gm.selectTarget('p0', 'Dragon Rider');
    gm.useAbility('p0', 0, 'Dragon Rider');
    const rider = hero(game, 1, 'Dragon Rider');
    const bomber = hero(game, 1, 'Bomber');
    assert.ok(!rider.statusEffects.taunt, 'the missed target is not taunted');
    assert.equal(rider.currentHP, rider.HP);
    assert.equal(bomber.statusEffects.taunt.target, 'Mech');
    assert.ok(bomber.currentHP < bomber.HP);
  });

  test('Charged Fist on the leftmost enemy hits only that enemy', () => {
    const game = startBattle(gm, ['Mech', 'Fighter', 'Swordsman'], ['Brawler', 'Fighter', 'Swordsman']);
    gm.selectTarget('p0', 'Brawler');
    gm.useAbility('p0', 0, 'Brawler');
    assert.equal(hero(game, 1, 'Brawler').statusEffects.taunt.target, 'Mech');
    assert.ok(!hero(game, 1, 'Fighter').statusEffects.taunt);
    assert.equal(hero(game, 1, 'Fighter').currentHP, hero(game, 1, 'Fighter').HP);
  });

  test('Bloodbath stacks to 3 and stops there', () => {
    const game = startBattle(gm, ['Berserker', 'Fighter', 'Swordsman'], ['Brawler', 'Fighter', 'Swordsman']);
    const { applyStatusEffect } = require('../utils');
    const b = hero(game, 0, 'Berserker');
    for (let i = 0; i < 5; i++) applyStatusEffect(b, 'damage_stack', 1);
    assert.equal(b.statusEffects.damageStacks, 3);
  });
});
