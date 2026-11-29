// Balance changes of 2026-11-29: Mech's Charged Fist taunts two enemies, Berserker stacks to 3, Bomber explodes for 1D4.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, resetDice } = require('./support/battle');

describe('balance 2026-11-29', () => {
  let gm;
  beforeEach(() => { gm = makeManager(); setD20(15); });
  afterEach(() => resetDice());

  test('Charged Fist taunts the target and the enemy on its left, and nobody else', () => {
    const game = startBattle(gm, ['Mech', 'Fighter', 'Swordsman'], ['Brawler', 'Fighter', 'Swordsman']);
    gm.selectTarget('p0', 'Fighter');
    gm.useAbility('p0', 0, 'Fighter');
    assert.equal(hero(game, 1, 'Fighter').statusEffects.taunt.target, 'Mech');
    assert.equal(hero(game, 1, 'Brawler').statusEffects.taunt.target, 'Mech');
    assert.ok(!hero(game, 1, 'Swordsman').statusEffects.taunt, 'the enemy on the right is not taunted');
    assert.equal(hero(game, 1, 'Brawler').currentHP, hero(game, 1, 'Brawler').HP, 'the enemy on the left takes no damage');
    const lost = hero(game, 1, 'Fighter').HP - hero(game, 1, 'Fighter').currentHP;
    assert.ok(lost >= 1 && lost <= 4, `1D4 damage, got ${lost}`);
    const entry = game.log[game.log.length - 1];
    const names = entry.rows.filter(r => (r.chips || []).some(c => c.text === 'Taunted by Mech')).map(r => r.target.name);
    assert.deepEqual(names.sort(), ['Brawler', 'Fighter'], 'the battle log shows both taunts');
  });

  test('Charged Fist on the leftmost enemy taunts only that enemy; a miss taunts nobody', () => {
    let game = startBattle(gm, ['Mech', 'Fighter', 'Swordsman'], ['Brawler', 'Fighter', 'Swordsman']);
    gm.selectTarget('p0', 'Brawler');
    gm.useAbility('p0', 0, 'Brawler');
    assert.equal(hero(game, 1, 'Brawler').statusEffects.taunt.target, 'Mech');
    assert.ok(!hero(game, 1, 'Fighter').statusEffects.taunt);

    setD20(2);
    game = startBattle(gm, ['Mech', 'Fighter', 'Swordsman'], ['Brawler', 'Fighter', 'Swordsman']);
    gm.selectTarget('p0', 'Fighter');
    gm.useAbility('p0', 0, 'Fighter');
    assert.ok(!hero(game, 1, 'Fighter').statusEffects.taunt);
    assert.ok(!hero(game, 1, 'Brawler').statusEffects.taunt);
  });

  test('Bloodbath stacks to 3 and stops there', () => {
    const game = startBattle(gm, ['Berserker', 'Fighter', 'Swordsman'], ['Brawler', 'Fighter', 'Swordsman']);
    const { applyStatusEffect } = require('../utils');
    const b = hero(game, 0, 'Berserker');
    for (let i = 0; i < 5; i++) applyStatusEffect(b, 'damage_stack', 1);
    assert.equal(b.statusEffects.damageStacks, 3);
  });
});
