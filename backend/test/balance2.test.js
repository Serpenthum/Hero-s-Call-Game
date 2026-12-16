// Balance pass of 2026-12-02: 23 heroes' numbers, Shaman's Totem comes even on a miss, Engineer has up to 3 Turrets,
// Wizard's Arcane Shield blocks hits of more than 7.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice, select } = require('./support/battle');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

// The same hero uses its ability again in the same turn (Focus stays on the same enemy)
const again = game => { game.players[0].hasUsedAbility = false; game.players[0].usedAbilities = []; };
const lastEntry = (game, action) => game.log.filter(e => e.action === action).pop();

describe('Shaman: Elemental Strike summons its Totem hit or miss', () => {
  test('a miss gains a Totem and deals no damage; the next hit deals 1D4 per Totem, the earlier one too', () => {
    const game = startBattle(gm, ['Shaman', 'Fighter', 'Cleric'], ['Silencer', 'Warden', 'Brawler']);
    const shaman = hero(game, 0, 'Shaman');
    const silencer = hero(game, 1, 'Silencer');
    setD20(1);
    select(gm, 'p0', 'Silencer');
    const miss = gm.useAbility('p0', 0, 'Silencer');
    assert.equal(miss.success, true);
    assert.equal(shaman.statusEffects.totem_count, 1, 'the Totem comes on a miss');
    assert.equal(silencer.currentHP, silencer.HP, 'no damage on a miss');
    assert.ok(miss.results.some(r => r.type === 'summon' && r.totemCount === 1), 'the summon is in the results');
    assert.ok(miss.results.some(r => r.type === 'miss'), 'the miss is in the results');
    const missEntry = lastEntry(game, 'Elemental Strike');
    assert.equal(missEntry.rows[0].outcome, 'miss');
    assert.equal(missEntry.note, 'Totems 1/3', 'the log shows the new count on a miss');
    assert.equal(missEntry.totems, 1);

    again(game);
    setD20(18);
    setRandom(0.99); // every 1D4 is a 4
    gm.useAbility('p0', 0, 'Silencer');
    assert.equal(shaman.statusEffects.totem_count, 2);
    assert.equal(silencer.currentHP, silencer.HP - 8, 'two Totems: 2 x 1D4');
    assert.equal(lastEntry(game, 'Elemental Strike').totems, 2);
  });

  test('never more than 3 Totems, hit or miss', () => {
    const game = startBattle(gm, ['Shaman', 'Fighter', 'Cleric'], ['Silencer', 'Warden', 'Brawler']);
    const shaman = hero(game, 0, 'Shaman');
    const silencer = hero(game, 1, 'Silencer');
    shaman.statusEffects.totem_count = 3;
    setD20(1);
    select(gm, 'p0', 'Silencer');
    const miss = gm.useAbility('p0', 0, 'Silencer');
    assert.equal(shaman.statusEffects.totem_count, 3);
    assert.ok(!miss.results.some(r => r.type === 'summon'), 'no summon at 3');
    assert.equal(silencer.currentHP, silencer.HP);
    again(game);
    setD20(18);
    setRandom(0.99);
    gm.useAbility('p0', 0, 'Silencer');
    assert.equal(shaman.statusEffects.totem_count, 3);
    assert.equal(silencer.currentHP, silencer.HP - 12, 'three Totems: 3 x 1D4');
  });

  test('a strike the Monk deflects still summons the Totem, with no damage', () => {
    const game = startBattle(gm, ['Shaman', 'Fighter', 'Brawler'], ['Wizard', 'Monk', 'Warden']);
    setD20(5); // 5 + 2 hits Wizard (Defense 5) but is below the Monk's Defense 9
    select(gm, 'p0', 'Wizard');
    gm.useAbility('p0', 0, 'Wizard');
    assert.equal(game.players[1].monkDeflectUsed, true, 'precondition: deflected');
    assert.equal(hero(game, 0, 'Shaman').statusEffects.totem_count, 1);
    assert.equal(hero(game, 1, 'Wizard').currentHP, 15);
  });
});

describe('Engineer: up to 3 Turrets', () => {
  test('Call Turret reaches 3 and stops there; the log says n/3', () => {
    const game = startBattle(gm, ['Engineer', 'Fighter', 'Cleric'], ['Fighter', 'Swordsman', 'Brawler']);
    const engineer = hero(game, 0, 'Engineer');
    select(gm, 'p0', 'Swordsman');
    for (const n of [1, 2, 3]) {
      again(game);
      assert.equal(gm.useAbility('p0', 0, 'Swordsman').success, true);
      assert.equal(engineer.statusEffects.turret_count, n);
      assert.equal(game.log[game.log.length - 1].note, `Turrets ${n}/3`);
    }
    again(game);
    gm.useAbility('p0', 0, 'Swordsman');
    assert.equal(engineer.statusEffects.turret_count, 3, 'no fourth Turret');
  });

  test('3 Turrets fire 3 shots at the end of the turn', () => {
    const game = startBattle(gm, ['Engineer', 'Fighter', 'Cleric'], ['Fighter', 'Swordsman', 'Brawler']);
    hero(game, 0, 'Engineer').statusEffects.turret_count = 3;
    const swordsman = hero(game, 1, 'Swordsman'); // random 0.5 picks the middle enemy every time
    gm.endTurn('p0');
    assert.equal(game.log.filter(e => e.action === 'Turret').length, 3);
    assert.equal(swordsman.currentHP, swordsman.HP - 9, 'three shots of 3 (1D4 at 0.5)');
  });

  test('Protective Gear with 3 Turrets gives one up and blocks the hit', () => {
    const game = startBattle(gm, ['Engineer', 'Fighter', 'Cleric'], ['Fighter', 'Swordsman', 'Brawler']);
    const engineer = hero(game, 0, 'Engineer');
    engineer.statusEffects.turret_count = 3;
    const out = gm.dealDamage(game, engineer, 5, hero(game, 1, 'Fighter'), { source: 'test', isAttack: true });
    assert.equal(out.dealt, 0);
    assert.equal(engineer.statusEffects.turret_count, 2);
    assert.equal(engineer.currentHP, engineer.HP);
  });
});

describe('Wizard: Arcane Shield blocks a hit of more than 7', () => {
  for (const [damage, blocked] of [[6, false], [7, false], [8, true]]) {
    test(`a hit of ${damage} is ${blocked ? 'blocked' : 'taken'}`, () => {
      const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Wizard', 'Ninja', 'Angel']);
      const wizard = hero(game, 1, 'Wizard');
      const out = gm.dealDamage(game, wizard, damage, hero(game, 0, 'Fighter'), { source: 'test' });
      assert.equal(out.dealt, blocked ? 0 : damage);
      assert.equal(wizard.currentHP, blocked ? 15 : 15 - damage);
      assert.equal(!!wizard.statusEffects.arcaneShieldUsed, blocked, 'the shield is spent only on a block');
    });
  }
});

describe('the new numbers on a fresh hero', () => {
  // [name, HP, Defense, Accuracy, BasicAttack]; rows marked "pass 3" carry balance pass 3's numbers (2026-12-03),
  // rows marked "balance 4" balance 4's (2026-12-16)
  const STATS = [
    ['Diplomat', 18, 7, '+3', '1D6'], // pass 3: basic attack 1D6
    ['Engineer', 16, 6, '+2', '1D6'],
    ['Hacker', 15, 4, '+3', '1D8'], // balance 4: HP 15
    ['Beast Tamer', 19, 6, '+2', '1D6'], // balance 4: HP 19
    ['Ranger', 16, 7, '+2', '1D8'], // balance 4: Accuracy +2
    ['Hoarder', 17, 6, '+2', '1D6'], // pass 3: basic attack 1D6
    ['Mech', 23, 7, '+2', '1D6'], // pass 3: Defense 7
    ['Silencer', 17, 6, '+2', '1D6'], // balance 4: HP 17
    ['Pyromancer', 16, 5, '+1', '1D6'], // pass 3: HP 16; balance 4: Defense 5
    ['Brawler', 17, 7, '+2', '2D4'],
    ['Reaper', 16, 6, '+1', '1D6'], // pass 3: basic attack 1D6
    ['Assassin', 17, 9, '+3', '—'],
    ['Cavalier', 19, 8, '+2', '1D6'],
    ['Timekeeper', 18, 6, '+2', '2D4'],
    ['Blood Hunter', 20, 6, '+3', '—'],
    ['Cleric', 20, 10, '+2', '1D4'], // balance 4: HP 20
    ['Arcane Archer', 18, 6, '+3', '1D4'],
    ['Bomber', 15, 5, '+1', '1D6'],
    ['Fighter', 17, 8, '+2', '1D6'],
    ['Swordsman', 16, 8, '+1', '1D8'],
    ['Druid', 18, 6, '+2', '1D6']
  ];
  for (const [name, hp, defense, accuracy, basic] of STATS) {
    test(name, () => {
      const h = gm.resetHeroToOriginalState(gm.allHeroes.find(x => x.name === name));
      assert.deepEqual([h.HP, h.currentHP, h.Defense, h.Accuracy, h.modifiedAccuracy, h.BasicAttack],
        [hp, hp, defense, accuracy, accuracy, basic]);
    });
  }

  test('ability dice and caps', () => {
    const ability = name => gm.allHeroes.find(x => x.name === name).Ability[0];
    assert.equal(ability('Hoarder').primary_effects[0].value, '1D6');
    assert.equal(ability('Silencer').primary_effects[0].value, '1D4');
    assert.equal(ability('Engineer').primary_effects[0].max, 3);
    assert.equal(gm.allHeroes.find(x => x.name === 'Wizard').Special.trigger, 'on_take_damage_gt_7');
  });
});
