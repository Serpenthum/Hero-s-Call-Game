// Summons in the battle event (2026-12-17): a Turret, Totem or the Beast arriving, each Turret shot at the turn's
// end, a Turret given up to Protective Gear, summons lost with their owner, what each Totem rolled, and what
// plays before the first turn.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice } = require('./support/battle');
const { snapshotBattle, buildBattleEvent, openingEffects } = require('../battleEvents');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(resetDice);

// Runs an action the way the server does: notes are collected while it runs, then the event is built
function eventOf(game, meta, run) {
  const before = snapshotBattle(game);
  game.soundNotes = [];
  const result = run();
  const event = buildBattleEvent(before, game, meta);
  delete game.soundNotes;
  return { event, result };
}

describe('summons in the battle event', () => {
  test('Call Turret names the new Turret and the count', () => {
    const game = startBattle(gm, ['Engineer', 'Swordsman', 'Cleric'], ['Fighter', 'Monk', 'Ranger']);
    hero(game, 0, 'Engineer').statusEffects.turret_count = 1;
    assert.equal(gm.selectTarget('p0', 'Fighter').success, true);
    const { event, result } = eventOf(game, { kind: 'ability' }, () => gm.useAbility('p0', 0, 'Fighter'));
    assert.equal(result.success, true);
    assert.deepEqual(event.summons, [{ key: 'p0:0', kind: 'turret', count: 2, added: 1 }]);
    assert.equal(event.summonsLost, undefined);
  });

  test('every Turret shot at the turn end is listed in order with the HP it took', () => {
    const game = startBattle(gm, ['Engineer', 'Swordsman', 'Cleric'], ['Fighter', 'Monk', 'Ranger']);
    hero(game, 0, 'Engineer').statusEffects.turret_count = 3;
    const hpBefore = game.players[1].team.map(h => h.currentHP);
    const { event } = eventOf(game, { kind: 'tick' }, () => gm.endTurn('p0'));
    const turrets = (event.triggers || []).find(t => t.special === 'Turrets');
    assert.ok(turrets, 'the Turrets are a trigger of the turn change');
    assert.equal(turrets.key, 'p0:0');
    assert.equal(turrets.hits.length, 3, 'one hit per Turret, also on the same hero');
    const lostBy = {};
    turrets.hits.forEach(hit => { lostBy[hit.key] = (lostBy[hit.key] || 0) + hit.lost; });
    game.players[1].team.forEach((h, i) => {
      assert.equal(hpBefore[i] - h.currentHP, lostBy[`p1:${i}`] || 0, `${h.name} lost what its shots took`);
    });
  });

  test('a Turret never shoots a hero an earlier Turret already defeated', () => {
    const game = startBattle(gm, ['Engineer', 'Swordsman', 'Cleric'], ['Fighter', 'Monk', 'Ranger']);
    hero(game, 0, 'Engineer').statusEffects.turret_count = 3;
    game.players[1].team.forEach(h => { h.currentHP = 1; });
    const { event } = eventOf(game, { kind: 'tick' }, () => gm.endTurn('p0'));
    const hits = event.triggers.find(t => t.special === 'Turrets').hits;
    assert.equal(new Set(hits.map(h => h.key)).size, hits.length, 'each shot found a living enemy');
    assert.ok(hits.every(h => h.lost === 1));
  });

  test('Protective Gear names the Turret given up, and it is not counted as lost', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Engineer', 'Monk', 'Ranger']);
    const engineer = hero(game, 1, 'Engineer');
    engineer.statusEffects.turret_count = 2;
    assert.equal(gm.selectTarget('p0', 'Engineer').success, true);
    const { event } = eventOf(game, { kind: 'attack' }, () => gm.basicAttack('p0', 'Engineer'));
    assert.equal(engineer.currentHP, engineer.HP, 'the hit was blocked');
    assert.equal(engineer.statusEffects.turret_count, 1);
    assert.deepEqual(event.turretSacrifices, ['p1:0']);
    assert.equal(event.summonsLost, undefined);
  });

  test('summons go with their owner', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Shaman', 'Monk', 'Ranger']);
    const shaman = hero(game, 1, 'Shaman');
    shaman.statusEffects.totem_count = 2;
    shaman.currentHP = 1;
    assert.equal(gm.selectTarget('p0', 'Shaman').success, true);
    const { event } = eventOf(game, { kind: 'attack' }, () => gm.basicAttack('p0', 'Shaman'));
    assert.ok(shaman.currentHP <= 0);
    assert.deepEqual(event.summonsLost, [{ key: 'p1:0', kind: 'totem', count: 2 }]);
  });

  test('Elemental Strike says what each Totem rolled and names the new Totem', () => {
    const game = startBattle(gm, ['Shaman', 'Swordsman', 'Cleric'], ['Fighter', 'Monk', 'Ranger']);
    hero(game, 0, 'Shaman').statusEffects.totem_count = 2;
    assert.equal(gm.selectTarget('p0', 'Fighter').success, true);
    const { event, result } = eventOf(game, { kind: 'ability' }, () => gm.useAbility('p0', 0, 'Fighter'));
    assert.equal(result.success, true);
    assert.deepEqual(event.summons, [{ key: 'p0:0', kind: 'totem', count: 3, added: 1 }]);
    assert.equal(event.totemDice.length, 3, 'one die per Totem');
    assert.ok(event.totemDice.every(d => d >= 1));
  });

  test('Call Beast names the Beast', () => {
    const game = startBattle(gm, ['Beast Tamer', 'Swordsman', 'Cleric'], ['Fighter', 'Monk', 'Ranger']);
    assert.equal(gm.selectTarget('p0', 'Fighter').success, true);
    const { event } = eventOf(game, { kind: 'ability' }, () => gm.useAbility('p0', 0, 'Fighter'));
    assert.deepEqual(event.summons, [{ key: 'p0:0', kind: 'beast', count: 1, added: 1 }]);
  });
});

describe('what plays before the first turn', () => {
  test("Shaman's Totemic Bond and Cleric's Bless, in seat order, with the gem each changes", () => {
    const game = startBattle(gm, ['Engineer', 'Shaman', 'Beast Tamer'], ['Ranger', 'Monk', 'Cleric']);
    const openers = openingEffects(game, (h, type) => gm.getTargetsForEffect(game, h, type));
    assert.deepEqual(openers, [
      { key: 'p0:1', name: 'Shaman', special: 'Totemic Bond', tone: 'buff', gem: 'defense', delta: 1, targets: ['p0:0', 'p0:1', 'p0:2'] },
      { key: 'p1:2', name: 'Cleric', special: 'Bless', tone: 'buff', gem: 'accuracy', delta: 1, targets: ['p1:0', 'p1:1', 'p1:2'] }
    ]);
  });

  test('a debuff on the enemy team, adjacent allies, and none for a team without such specials', () => {
    const game = startBattle(gm, ['Fighter', 'Reaper', 'Swordsman'], ['Warlock', 'Monk', 'Ranger']);
    const openers = openingEffects(game, (h, type) => gm.getTargetsForEffect(game, h, type));
    assert.deepEqual(openers, [
      { key: 'p0:1', name: 'Reaper', special: 'Aura of Dread', tone: 'debuff', gem: 'defense', delta: -1, targets: ['p1:0', 'p1:1', 'p1:2'] },
      { key: 'p1:0', name: 'Warlock', special: 'Dark Pact', tone: 'buff', gem: 'attack', delta: 1, targets: ['p1:1'] }
    ]);
    const plain = startBattle(makeManager(), ['Fighter', 'Swordsman', 'Monk'], ['Ranger', 'Assassin', 'Mech']);
    assert.deepEqual(openingEffects(plain, () => []), []);
  });
});
