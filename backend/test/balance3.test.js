// Balance pass 3 (2026-12-03): Pyromancer HP 16, Dragon Rider dismounts below 11 HP, Reaper and Hoarder basic attack
// 1D6, Druid's Healing Word 1D6, Blood Hunter's Crimson Rite costs 1D4, Cleric's Guiding Bolt 1D6, Mech Defense 7,
// Diplomat: basic attack 1D6, Peace Treaty heals allies 2D6 and enemies 1D6, a lone neighbour attacks twice on
// Declare War.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice, select } = require('./support/battle');
const { snapshotBattle, buildBattleEvent } = require('../battleEvents');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const fresh = name => gm.resetHeroToOriginalState(gm.allHeroes.find(x => x.name === name));
const cardOf = name => gm.allHeroes.find(x => x.name === name);

describe('the new numbers on a fresh hero', () => {
  // [name, HP, Defense, Accuracy, BasicAttack]
  const STATS = [
    ['Pyromancer', 16, 5, '+1', '1D6'], // balance 4: Defense 5
    ['Reaper', 16, 6, '+1', '1D6'],
    ['Hoarder', 17, 6, '+2', '1D6'],
    ['Mech', 23, 7, '+2', '1D6'],
    ['Diplomat', 18, 7, '+3', '1D6']
  ];
  for (const [name, hp, defense, accuracy, basic] of STATS) {
    test(name, () => {
      const h = fresh(name);
      assert.deepEqual([h.HP, h.currentHP, h.Defense, h.Accuracy, h.BasicAttack], [hp, hp, defense, accuracy, basic]);
    });
  }

  test('card dice: the changed ones and the ones that stay', () => {
    assert.equal(cardOf('Reaper').Ability[0].primary_effects[0].value, '1D8', 'Soul Harvest stays 1D8');
    assert.equal(cardOf('Druid').Special.effects[0].value, '1D6', 'Healing Word 1D6');
    assert.equal(cardOf('Druid').Ability[0].primary_effects[0].value, '1D4', 'Wildshape stays 1D4');
    const rite = cardOf('Blood Hunter').Ability[0];
    assert.equal(rite.primary_effects[0].value, '3D4', 'Crimson Rite still deals 3D4');
    assert.equal(rite.secondary_effects[0].value, '1D4', 'and costs 1D4');
    assert.equal(cardOf('Cleric').Ability[0].primary_effects[0].value, '1D6', 'Guiding Bolt 1D6');
    assert.ok(cardOf('Mech').Ability[0].primary_effects.every(e => e.value === '1D6'), 'Charged Fist 1D6 since balance 5');
    assert.equal(cardOf('Dragon Rider').Special.condition, 'self_hp_lt_11');
    assert.deepEqual(cardOf('Diplomat').Special.effects, [{ type: 'heal', value: '2D6', enemy_value: '1D6', target: 'all_heroes' }]);
  });
});

describe('Dragon Rider dismounts below 11 HP', () => {
  test('at 11 HP it is still mounted; at 10 it loses 3 Defense and its ability, for good', () => {
    const game = startBattle(gm, ['Dragon Rider', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    const rider = hero(game, 0, 'Dragon Rider');
    const warden = hero(game, 1, 'Warden');
    gm.dealDamage(game, rider, rider.HP - 11, warden, { source: 'test', isAttack: true });
    assert.equal(rider.currentHP, 11);
    assert.ok(!rider.permanentBuffs?.Dismount, 'not yet at 11');
    assert.ok(!rider.permanentDisables?.abilities);
    gm.dealDamage(game, rider, 1, warden, { source: 'test', isAttack: true });
    assert.equal(rider.currentHP, 10);
    assert.ok(rider.permanentBuffs?.Dismount, 'dismounted at 10');
    assert.equal(rider.permanentDisables.abilities, true);
    rider.currentHP = rider.HP;
    gm.checkHPConditions(game, rider);
    assert.equal(rider.permanentDisables.abilities, true, 'healing does not undo it');
  });
});

describe('the changed rolls in play', () => {
  test('Crimson Rite: 3D4 on the target, 1D4 on Blood Hunter', () => {
    setRandom(0.99); // every die rolls its top face
    const game = startBattle(gm, ['Blood Hunter', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    const hunter = hero(game, 0, 'Blood Hunter');
    const warden = hero(game, 1, 'Warden');
    select(gm, 'p0', 'Warden');
    assert.equal(gm.useAbility('p0', 0, 'Warden').success, true);
    assert.equal(warden.currentHP, warden.HP - 12);
    assert.equal(hunter.currentHP, hunter.HP - 4, 'one D4 of recoil');
    const recoil = game.log[game.log.length - 1].rows.find(r => r.recoil);
    assert.deepEqual([recoil.dice, recoil.sides], [[4], [4]]);
  });

  test("Healing Word heals 1D6 at the end of Druid's turn", () => {
    setRandom(0.99);
    const game = startBattle(gm, ['Druid', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    hero(game, 0, 'Fighter').currentHP = 3;
    gm.endTurn('p0');
    assert.equal(hero(game, 0, 'Fighter').currentHP, 9);
  });

  test('Guiding Bolt deals 1D6', () => {
    setRandom(0.99);
    const game = startBattle(gm, ['Cleric', 'Fighter', 'Swordsman'], ['Warden', 'Fighter', 'Cleric']);
    const warden = hero(game, 1, 'Warden');
    select(gm, 'p0', 'Warden');
    gm.useAbility('p0', 0, 'Warden');
    assert.equal(warden.currentHP, warden.HP - 6);
  });

  for (const name of ['Reaper', 'Hoarder', 'Diplomat']) {
    test(`${name}'s basic attack deals 1D6`, () => {
      setRandom(0.99);
      const game = startBattle(gm, [name, 'Fighter', 'Swordsman'], ['Warden', 'Fighter', 'Cleric']);
      const warden = hero(game, 1, 'Warden');
      select(gm, 'p0', 'Warden');
      gm.basicAttack('p0', 'Warden');
      assert.equal(warden.currentHP, warden.HP - 6);
    });
  }
});

describe('Peace Treaty: allies 2D6, enemies 1D6', () => {
  test('Diplomat and its allies roll 2D6 each, every enemy 1D6, one entry', () => {
    setRandom(0.99);
    const game = startBattle(gm, ['Diplomat', 'Fighter', 'Swordsman'], ['Warden', 'Fighter', 'Cleric']);
    game.players.forEach(p => p.team.forEach(h => { h.currentHP = 3; }));
    select(gm, 'p0', 'Warden');
    assert.equal(gm.activateSpecial('p0').success, true);
    game.players[0].team.forEach(h => assert.equal(h.currentHP, 15, `${h.name} (ally) +12`));
    game.players[1].team.forEach(h => assert.equal(h.currentHP, 9, `${h.name} (enemy) +6`));
    const entry = game.log[game.log.length - 1];
    assert.equal(entry.action, 'Peace Treaty');
    assert.equal(entry.rows.length, 6);
    entry.rows.forEach(row => {
      const ally = row.target.side === 0;
      assert.deepEqual(row.sides, ally ? [6, 6] : [6], row.target.name);
      assert.equal(row.amount, ally ? 12 : 6, row.target.name);
    });
  });

  test("a stolen Diplomat heals Hacker's team and itself 2D6, its old team 1D6 (rule 5)", () => {
    setRandom(0.99);
    const game = startBattle(gm, ['Hacker', 'Swordsman', 'Druid'], ['Paladin', 'Diplomat', 'Warden']);
    game.players.forEach(p => p.team.forEach(h => { h.currentHP = 3; }));
    select(gm, 'p0', 'Diplomat');
    assert.equal(gm.useAbility('p0', 0, 'Diplomat').success, true);
    assert.ok(game.control, 'precondition: Diplomat is controlled');
    select(gm, 'p0', 'Warden');
    assert.equal(gm.activateSpecial('p0').success, true);
    assert.equal(hero(game, 0, 'Hacker').currentHP, Math.min(hero(game, 0, 'Hacker').HP, 15));
    assert.equal(hero(game, 0, 'Swordsman').currentHP, 15);
    assert.equal(hero(game, 0, 'Druid').currentHP, 15);
    assert.equal(hero(game, 1, 'Diplomat').currentHP, 15, 'Diplomat itself is an ally');
    assert.equal(hero(game, 1, 'Paladin').currentHP, 9);
    assert.equal(hero(game, 1, 'Warden').currentHP, 9);
  });
});

describe('Declare War: a lone neighbour attacks twice', () => {
  const declareWar = (game, target) => { select(gm, 'p0', target); return gm.useAbility('p0', 0, target); };
  const ordered = result => result.results.filter(r => r.type === 'attack' && r.commandedBy === 'Diplomat');
  const middle = team => {
    const game = startBattle(gm, team, ['Warden', 'Wizard', 'Silencer']);
    game.playerHeroIndex[0] = 1; // the Diplomat acts
    hero(game, 0, 'Diplomat').statusEffects.silenced = false;
    return game;
  };

  test('Diplomat on the edge: its one neighbour makes two attacks, two rolls, two log entries', () => {
    const game = startBattle(gm, ['Diplomat', 'Fighter', 'Cleric'], ['Warden', 'Wizard', 'Silencer']);
    const wizard = hero(game, 1, 'Wizard');
    const result = declareWar(game, 'Wizard');
    assert.equal(result.success, true);
    assert.deepEqual(ordered(result).map(a => [a.attacker, a.hit, a.damage]), [['Fighter', true, 4], ['Fighter', true, 4]]);
    assert.equal(wizard.currentHP, wizard.HP - 8);
    const entries = game.log.filter(e => e.orderedBy);
    assert.deepEqual(entries.map(e => [e.actor.name, e.action, e.note]),
      [['Fighter', 'Attack', 'ordered by Diplomat'], ['Fighter', 'Attack', 'ordered by Diplomat']]);
  });

  test('Diplomat in the middle: each neighbour attacks once, as before', () => {
    const game = middle(['Fighter', 'Diplomat', 'Cleric']);
    const result = declareWar(game, 'Wizard');
    assert.deepEqual(ordered(result).map(a => a.attacker), ['Fighter', 'Cleric']);
  });

  test('Diplomat in the middle with one neighbour fallen: the other attacks twice', () => {
    const game = middle(['Fighter', 'Diplomat', 'Cleric']);
    hero(game, 0, 'Fighter').currentHP = 0;
    const result = declareWar(game, 'Wizard');
    assert.deepEqual(ordered(result).map(a => a.attacker), ['Cleric', 'Cleric']);
  });

  test('no living neighbour: nobody attacks, as before', () => {
    const game = startBattle(gm, ['Diplomat', 'Fighter', 'Cleric'], ['Warden', 'Wizard', 'Silencer']);
    hero(game, 0, 'Fighter').currentHP = 0;
    const result = declareWar(game, 'Wizard');
    assert.equal(result.success, true);
    assert.equal(ordered(result).length, 0);
    assert.ok(result.results.some(r => r.type === 'ability_effect' && r.message === 'No adjacent allies to command'));
  });

  for (const [why, set] of [
    ['disarmed', h => { h.statusEffects.disableAttack = { active: true, duration: 1 }; }],
    ['stunned', h => { h.statusEffects.stun = { active: true, duration: 1 }; }]
  ]) {
    test(`a ${why} lone neighbour makes neither attack and is reported once`, () => {
      const game = startBattle(gm, ['Diplomat', 'Fighter', 'Cleric'], ['Warden', 'Wizard', 'Silencer']);
      set(hero(game, 0, 'Fighter'));
      const result = declareWar(game, 'Wizard');
      assert.equal(ordered(result).length, 0);
      assert.equal(hero(game, 1, 'Wizard').currentHP, hero(game, 1, 'Wizard').HP);
      assert.deepEqual(result.results.filter(r => r.type === 'attack_prevented').map(r => r.message),
        [`Fighter is ${why} and cannot attack`]);
    });
  }

  test('a lone neighbour with no basic attack makes neither attack and is reported once', () => {
    const game = startBattle(gm, ['Diplomat', 'Assassin', 'Cleric'], ['Warden', 'Wizard', 'Silencer']);
    const result = declareWar(game, 'Wizard');
    assert.equal(ordered(result).length, 0);
    assert.deepEqual(result.results.filter(r => r.type === 'attack_prevented').map(r => r.message),
      ['Assassin has no basic attack']);
  });

  test('a target that falls to the first attack takes nothing from the second, as in the two-neighbour case', () => {
    // Today's two-neighbour case: the second neighbour still rolls, and it reads as a miss with no damage
    let game = middle(['Fighter', 'Diplomat', 'Cleric']);
    hero(game, 1, 'Wizard').currentHP = 1;
    let result = declareWar(game, 'Wizard');
    assert.deepEqual(ordered(result).map(a => [a.attacker, a.hit, a.damage]), [['Fighter', true, 4], ['Cleric', false, 0]]);

    game = startBattle(gm, ['Diplomat', 'Fighter', 'Cleric'], ['Warden', 'Wizard', 'Silencer']);
    const wizard = hero(game, 1, 'Wizard');
    wizard.currentHP = 1;
    result = declareWar(game, 'Wizard');
    assert.deepEqual(ordered(result).map(a => [a.attacker, a.hit, a.damage]), [['Fighter', true, 4], ['Fighter', false, 0]]);
    assert.equal(wizard.currentHP, 0);
    assert.deepEqual(game.log.flatMap(e => (e.falls || []).map(f => f.name)), ['Wizard'], 'it falls once');
  });

  test('a neighbour that falls to Retaliation after its first attack makes no second one', () => {
    setD20(2); // misses Warden: Retaliation answers with 1D6 (4)
    const game = startBattle(gm, ['Diplomat', 'Fighter', 'Cleric'], ['Warden', 'Wizard', 'Silencer']);
    const fighter = hero(game, 0, 'Fighter');
    fighter.currentHP = 1;
    const result = declareWar(game, 'Warden');
    assert.equal(fighter.currentHP, 0);
    assert.deepEqual(ordered(result).map(a => a.attacker), ['Fighter']);
  });

  test('each of the two attacks can draw its own Retaliation', () => {
    setD20(2);
    const game = startBattle(gm, ['Diplomat', 'Fighter', 'Cleric'], ['Warden', 'Wizard', 'Silencer']);
    const fighter = hero(game, 0, 'Fighter');
    const result = declareWar(game, 'Warden');
    assert.equal(ordered(result).length, 2);
    assert.equal(fighter.currentHP, fighter.HP - 8);
  });

  test('a Chrono Shift order: Diplomat on the edge has its lone neighbour attack twice', () => {
    const game = startBattle(gm, ['Timekeeper', 'Fighter', 'Diplomat'], ['Warden', 'Wizard', 'Silencer']);
    const wizard = hero(game, 1, 'Wizard');
    select(gm, 'p0', 'Wizard');
    assert.equal(gm.useAbility('p0', 0, 'Wizard', 'Diplomat').success, true);
    assert.equal(wizard.currentHP, wizard.HP - 8, "two of Fighter's 1D6 (4 each)");
  });

  test('the battle event lists both attacks of the lone neighbour, in order', () => {
    setD20(20);
    const game = startBattle(gm, ['Diplomat', 'Ranger', 'Monk'], ['Barbarian', 'Wizard', 'Warden']);
    game.soundNotes = [];
    const before = snapshotBattle(game);
    select(gm, 'p0', 'Barbarian');
    assert.equal(gm.useAbility('p0', 0, 'Barbarian').success, true);
    const event = buildBattleEvent(before, game, { kind: 'ability', actorPlayerId: 'p0', actorHeroIndex: 0 });
    assert.deepEqual(event.commands.map(c => [c.name, c.key, c.kind]), [['Ranger', 'p0:1', 'attack'], ['Ranger', 'p0:1', 'attack']]);
  });
});
