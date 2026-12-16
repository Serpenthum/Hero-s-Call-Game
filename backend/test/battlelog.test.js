// The battle log as data: what each kind of action records.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice } = require('./support/battle');
const battleLog = require('../battleLog');

const FOES = ['Fighter', 'Swordsman', 'Brawler'];
let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const attack = (pid, target) => { gm.selectTarget(pid, target); return gm.basicAttack(pid, target); };
const ability = (pid, target, index = 0, ally = null) => { gm.selectTarget(pid, target); return gm.useAbility(pid, index, target, ally); };
const last = game => game.log[game.log.length - 1];
const chips = row => row.chips.map(c => c.text);
const reaction = (entry, name) => entry.reactions.find(r => r.action === name);

describe('basic attacks', () => {
  test('a hit records the roll, the defense it had to beat, and the damage', () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Cleric'], FOES);
    const result = attack('p0', 'Swordsman');
    const entry = last(game);
    assert.equal(entry.action, 'Attack');
    assert.deepEqual(entry.actor, { name: 'Reaper', side: 0, slot: 0 });
    assert.deepEqual(entry.rows[0].target, { name: 'Swordsman', side: 1, slot: 1 });
    assert.deepEqual(entry.rows[0].roll, {
      d20: 15, mod: 2, total: 17, vs: 7, adv: null, rolls: null, why: null, auto: null,
      reasons: [], accBonuses: [{ source: 'Bless', value: 1 }]
    });
    assert.equal(entry.rows[0].outcome, 'hit');
    assert.equal(entry.rows[0].amount, -4); // Reaper's 1D6 at 0.5
    assert.deepEqual(result.gameState.log, game.log, 'the result carries the log');
  });

  test('a miss has no amount', () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Swordsman'], FOES);
    setD20(2);
    attack('p0', 'Swordsman');
    assert.equal(last(game).rows[0].outcome, 'miss');
    assert.equal(last(game).rows[0].amount, null);
  });

  test('advantage names the special that gave it', () => {
    const game = startBattle(gm, ['Ranger', 'Fighter', 'Swordsman'], FOES);
    attack('p0', 'Swordsman');
    assert.equal(last(game).rows[0].roll.adv, 'advantage');
    assert.equal(last(game).rows[0].roll.why, 'Eagle Eye');
  });

  test('a bonus is explained next to the dice', () => {
    const game = startBattle(gm, ['Berserker', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Swordsman');
    assert.deepEqual(chips(last(game).rows[0]), ['Stack 1/3']);
    attack('p0', 'Swordsman');
    assert.deepEqual(last(game).rows[0].parts, [{ label: 'Bloodbath', value: 1 }]);
  });

  test('a kill marks the row and lists who fell', () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Swordsman'], FOES);
    hero(game, 1, 'Swordsman').currentHP = 1;
    attack('p0', 'Swordsman');
    assert.equal(last(game).rows[0].killed, true);
    assert.deepEqual(last(game).falls.map(f => f.name), ['Swordsman']);
  });
});

describe('abilities', () => {
  test('a status the ability applies is a chip on its row', () => {
    const game = startBattle(gm, ['Assassin', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Fighter');
    assert.deepEqual(chips(last(game).rows[0]), ['Poison 1']);
  });

  test('an area ability is one entry with a row per target', () => {
    const game = startBattle(gm, ['Wizard', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Fighter');
    assert.equal(game.log.length, 1);
    assert.deepEqual(last(game).rows.map(r => r.target.name), FOES);
  });

  test('recoil and lifesteal show on the hero that used the ability', () => {
    let game = startBattle(gm, ['Barbarian', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Swordsman');
    let self = last(game).rows.find(r => r.target.name === 'Barbarian');
    assert.equal(self.amount, -6);
    assert.deepEqual(chips(self), ['recoil']);

    game = startBattle(gm, ['Warlock', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Warlock').currentHP = 5;
    ability('p0', 'Swordsman');
    self = last(game).rows.find(r => r.target.name === 'Warlock');
    assert.equal(self.amount, 4);
  });

  test('a heal on an ally is its own row', () => {
    const game = startBattle(gm, ['Paladin', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Fighter').currentHP = 5;
    ability('p0', 'Swordsman');
    const healed = last(game).rows.find(r => r.target.name === 'Fighter' && r.target.side === 0);
    assert.equal(healed.amount, 3);
  });

  test('a self-buff reads as one row on the hero', () => {
    const game = startBattle(gm, ['Druid', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Druid').currentHP = 10;
    ability('p0', 'Swordsman');
    assert.equal(last(game).rows.length, 1);
    assert.equal(last(game).rows[0].amount, 3);
    assert.equal(last(game).rows[0].target.name, 'Druid');
  });

  test('a summon is a note with the count', () => {
    const game = startBattle(gm, ['Engineer', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Swordsman');
    assert.equal(last(game).note, 'Turrets 1/3');
  });

  test('in a mirror match the row names the enemy copy', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Brawler'], ['Swordsman', 'Fighter', 'Brawler']);
    ability('p0', 'Fighter');
    assert.ok(last(game).rows.every(r => r.target.side === 1));
    assert.ok(last(game).rows.every(r => r.amount === -4));
  });

  test("an ally ordered by Timekeeper gets its own entry", () => {
    const game = startBattle(gm, ['Timekeeper', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Swordsman', 0, 'Fighter');
    const [order, act] = game.log;
    assert.equal(order.action, 'Chrono Shift');
    assert.equal(act.actor.name, 'Fighter');
    assert.equal(act.note, 'ordered by Timekeeper');
    assert.equal(act.rows[0].roll.auto, null, 'the ally really rolls: no Auto-hit label');
    assert.equal(act.rows[0].roll.vs, 8, 'the roll shows the defense it had to beat');
  });

  test('Timekeeper never rolls for Chrono Shift: only the ordered ally does', () => {
    const { rig } = require('../utils');
    const game = startBattle(gm, ['Timekeeper', 'Cleric', 'Wizard'], FOES);
    setD20(2); // a roll Timekeeper used to miss with
    const before = rig.rolls;
    ability('p0', 'Swordsman', 0, 'Wizard');
    assert.equal(rig.rolls - before, 3, 'Fireball rolls once per enemy and nothing else rolls');
    const [order, act] = game.log;
    assert.equal(order.action, 'Chrono Shift');
    assert.ok(order.rows.every(r => !r.roll), 'no roll on Timekeeper');
    assert.equal(act.actor.name, 'Wizard');
    assert.equal(act.rows.length, 3);
    assert.ok(act.rows.every(r => r.outcome === 'miss' && r.roll.d20 === 2));
  });

  test('ordered Cleave, Thunderclap and Charged Fist also roll against the neighbour', () => {
    for (const [ally, neighbour] of [['Fighter', 'Fighter'], ['Elementalist', 'Brawler'], ['Mech', 'Fighter']]) {
      const game = startBattle(gm, ['Timekeeper', 'Cleric', ally], FOES);
      ability('p0', 'Swordsman', 0, ally);
      const act = game.log[1];
      assert.equal(act.actor.name, ally);
      assert.deepEqual(act.rows.map(r => r.target.name), ['Swordsman', neighbour], ally);
      assert.ok(act.rows.every(r => r.roll && r.outcome === 'hit'), ally);
    }
  });

  test('Haste gives an ordered ally next to Timekeeper advantage, with one ability or several', () => {
    for (const ally of ['Fighter', 'Blood Hunter']) {
      const game = startBattle(gm, ['Timekeeper', ally, 'Cleric'], FOES);
      ability('p0', 'Swordsman', 0, ally);
      if (game.players[0].pendingChronoPick) gm.useTimekeeperSelectedAbility('p0', 'Swordsman', ally, 0);
      const act = game.log.find(e => e.actor.name === ally);
      assert.equal(act.rows[0].roll.adv, 'advantage', ally);
    }
  });
});

describe('reactions', () => {
  test('specials that answer a basic attack are recorded', () => {
    let game = startBattle(gm, ['Ninja', 'Fighter', 'Swordsman'], FOES, { firstPlayer: 1 });
    attack('p1', 'Ninja');
    assert.ok(reaction(last(game), 'Vanish'));

    game = startBattle(gm, ['Warden', 'Fighter', 'Swordsman'], FOES, { firstPlayer: 1 });
    setD20(2);
    attack('p1', 'Warden');
    assert.equal(reaction(last(game), 'Retaliation').rows[0].amount, -4);
  });

  test('a blocked hit reads as blocked', () => {
    const game = startBattle(gm, ['Wizard', 'Fighter', 'Swordsman'], ['Brawler', 'Swordsman', 'Fighter'], { firstPlayer: 1 });
    setRandom(0.99);
    attack('p1', 'Wizard');
    assert.equal(last(game).rows[0].outcome, 'blocked');
    assert.ok(reaction(last(game), 'Arcane Shield'));
    // The damage it rolled comes with it, so the board can roll it before the shield breaks
    assert.deepEqual(last(game).rows[0].dice, [4, 4]);
    assert.deepEqual(last(game).rows[0].sides, [4, 4]);
  });

  test('a deflected ability reads as deflected, with the counter', () => {
    const game = startBattle(gm, ['Wizard', 'Monk', 'Swordsman'], FOES, { firstPlayer: 1 });
    setD20(5);
    ability('p1', 'Wizard');
    assert.equal(last(game).rows[0].outcome, 'deflected');
    assert.equal(reaction(last(game), 'Deflect').rows[0].amount, -3);
  });

  test('Health Link passes damage on', () => {
    const game = startBattle(gm, ['Angel', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Swordsman');
    assert.deepEqual(chips(last(game).rows[0]), ['Linked']);
    gm.endTurn('p0');
    attack('p1', 'Angel');
    assert.equal(reaction(last(game), 'Health Link').rows[0].amount, -4);
  });

  test('Resurrect is recorded once and never again', () => {
    const game = startBattle(gm, ['Fighter', 'Angel', 'Swordsman'], FOES, { firstPlayer: 1 });
    hero(game, 0, 'Fighter').currentHP = 1;
    attack('p1', 'Fighter');
    assert.ok(reaction(last(game), 'Resurrect'));
    assert.deepEqual(last(game).falls, []);
    gm.endTurn('p1');
    attack('p0', 'Brawler');
    assert.equal(game.log.filter(e => reaction(e, 'Resurrect')).length, 1);
  });

  test('silent passives are recorded when they change', () => {
    let game = startBattle(gm, ['Dragon Rider', 'Fighter', 'Swordsman'], FOES, { firstPlayer: 1 });
    hero(game, 0, 'Dragon Rider').currentHP = 10;
    attack('p1', 'Dragon Rider');
    assert.ok(reaction(last(game), 'Dismount'));

    game = startBattle(gm, ['Fighter', 'Hoarder', 'Champion'], FOES, { firstPlayer: 1 });
    hero(game, 0, 'Fighter').currentHP = 1;
    attack('p1', 'Fighter');
    assert.ok(reaction(last(game), 'Collect Weapons'));
    assert.ok(reaction(last(game), 'Last Stand'));
  });

  test("Bomber's Explosion names Bomber once", () => {
    const game = startBattle(gm, ['Bomber', 'Fighter', 'Swordsman'], FOES, { firstPlayer: 1 });
    hero(game, 0, 'Bomber').currentHP = 1;
    attack('p1', 'Bomber');
    const boom = reaction(last(game), 'Explosion');
    assert.equal(boom.actor.name, 'Bomber');
    assert.equal(boom.rows[0].amount, -3);
  });
});

describe('turn changes', () => {
  test('end-of-turn effects are entries of their own', () => {
    const game = startBattle(gm, ['Druid', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Fighter').currentHP = 5;
    gm.endTurn('p0');
    assert.equal(last(game).action, 'Healing Word');
    assert.equal(last(game).when, 'end');
    assert.equal(last(game).rows[0].amount, 4); // 1D6 at 0.5
  });

  test('poison ticks name the poisoned hero', () => {
    const game = startBattle(gm, ['Assassin', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Fighter');
    gm.endTurn('p0');
    gm.endTurn('p1');
    const tick = game.log.find(e => e.action === 'Poison');
    assert.equal(tick.actor.name, 'Fighter');
    assert.equal(tick.rows[0].amount, -1);
  });

  test('a turn with nothing to report adds nothing, and the turn number moves on', () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Swordsman'], FOES);
    attack('p0', 'Swordsman');
    gm.endTurn('p0');
    assert.equal(game.log.length, 1);
    attack('p1', 'Reaper');
    assert.equal(game.log[0].turn.n, 0);
    assert.equal(game.log[1].turn.n, 1);
    assert.equal(game.log[1].turn.side, 1);
  });

  test('a hero that dies from its own recoil is logged before the turn it ends', () => {
    const game = startBattle(gm, ['Blood Hunter', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Blood Hunter').currentHP = 2;
    ability('p0', 'Swordsman');
    assert.equal(game.log[0].action, 'Crimson Rite');
    assert.deepEqual(game.log[0].falls.map(f => f.name), ['Blood Hunter']);
    assert.deepEqual(game.log.map(e => e.id).sort((a, b) => a - b), game.log.map((e, i) => i + 1));
  });
});

describe('activated specials', () => {
  test('Self Destruct is one entry and Mech appears once', () => {
    const game = startBattle(gm, ['Mech', 'Fighter', 'Swordsman'], FOES);
    gm.selectTarget('p0', 'Swordsman');
    gm.activateSpecial('p0');
    const entry = game.log[0];
    assert.equal(entry.action, 'Self Destruct');
    assert.equal(entry.actor.name, 'Mech');
    assert.equal(entry.rows.filter(r => r.target.name === 'Mech').length, 1);
    assert.equal(entry.rows.length, 6);
  });

  test('Peace Treaty heals everyone in one entry', () => {
    const game = startBattle(gm, ['Diplomat', 'Fighter', 'Swordsman'], FOES);
    game.players.forEach(p => p.team.forEach(h => { h.currentHP = 5; }));
    gm.selectTarget('p0', 'Swordsman');
    gm.activateSpecial('p0');
    assert.equal(game.log.length, 1);
    assert.equal(game.log[0].action, 'Peace Treaty');
    const rows = game.log[0].rows;
    assert.equal(rows.length, 6);
    // Allies 2D6 (4 + 4), enemies 1D6 (4), balance pass 3
    rows.forEach(r => assert.equal(r.amount, r.target.side === 0 ? 8 : 4, `${r.target.name} side ${r.target.side}`));
  });
});

describe('data for the tally', () => {
  const at = h => ({ side: h.side, slot: h.slot });

  test('a Poison chip says how much was gained and who gave it', () => {
    const game = startBattle(gm, ['Plague Spreader', 'Fighter', 'Swordsman'], FOES);
    hero(game, 1, 'Swordsman').statusEffects.poison = 2;
    ability('p0', 'Swordsman'); // damage dice 3 (setRandom 0.5 on 1D4)
    const row = last(game).rows.find(r => r.target.name === 'Swordsman' && r.target.side === 1);
    const chip = row.chips.find(c => c.tone === 'poison');
    assert.deepEqual(chip, { text: 'Poison 5', tone: 'poison', gained: 3, by: { side: 0, slot: 0 } });
  });

  test("Poison Aura's stacks go to the Shroomguard, not to the hero that hit it", () => {
    const game = startBattle(gm, ['Plague Spreader', 'Fighter', 'Swordsman'], ['Shroomguard', 'Swordsman', 'Brawler']);
    // Aura of Death at the battle's start already hit Shroomguard once; start everyone from 0 Poison
    game.players.forEach(p => p.team.forEach(h => { h.statusEffects.poison = 0; }));
    ability('p0', 'Shroomguard'); // 3 damage: the aura gives everyone 1, then Poison Touch gives 3
    const entry = last(game);
    const row = entry.rows.find(r => r.target.name === 'Shroomguard');
    const chip = row.chips.find(c => c.tone === 'poison');
    assert.deepEqual(chip, { text: 'Poison 4', tone: 'poison', gained: 3, by: { side: 0, slot: 0 } });
    const aura = reaction(entry, 'Poison Aura');
    assert.deepEqual(aura.actor, { name: 'Shroomguard', side: 1, slot: 0 });
    assert.equal(aura.text, 'everyone gains 1 Poison');
    assert.equal(aura.poisonGiven.length, 6, 'every hero got 1 stack from the aura');
    assert.ok(aura.poisonGiven.every(g => g.gained === 1));
    assert.deepEqual(aura.poisonGiven.find(g => g.side === 1 && g.slot === 0), { side: 1, slot: 0, gained: 1 });
  });

  test("rows carry the target's HP before and entries the actor's", () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Swordsman'], FOES);
    const swordsman = hero(game, 1, 'Swordsman');
    swordsman.HP = 12;
    swordsman.currentHP = 10;
    const reaper = hero(game, 0, 'Reaper');
    const reaperHp = reaper.currentHP;
    const reaperMax = reaper.HP;
    attack('p0', 'Swordsman');
    const entry = last(game);
    assert.equal(entry.rows[0].hpBefore, 10);
    assert.equal(entry.rows[0].maxHpBefore, 12);
    assert.equal(entry.actorHpBefore, reaperHp);
    assert.equal(entry.actorMaxHp, reaperMax);
  });

  test('every advantage reason is listed', () => {
    const game = startBattle(gm, ['Ranger', 'Fighter', 'Swordsman'], FOES);
    hero(game, 1, 'Swordsman').statusEffects.rideDownDebuff = { source: 'Cavalier', maxHP: 17 };
    attack('p0', 'Swordsman');
    const roll = last(game).rows[0].roll;
    assert.deepEqual([...roll.reasons].sort(), ['Eagle Eye', 'Ride Down']);
    assert.equal(roll.why, 'Eagle Eye, Ride Down', 'why is the joined text, as today');
  });

  test('a hit records Bless', () => {
    let game = startBattle(gm, ['Fighter', 'Cleric', 'Swordsman'], FOES);
    attack('p0', 'Swordsman');
    assert.deepEqual(last(game).rows[0].roll.accBonuses, [{ source: 'Bless', value: 1 }]);

    game = startBattle(gm, ['Fighter', 'Reaper', 'Swordsman'], FOES);
    attack('p0', 'Swordsman');
    assert.deepEqual(last(game).rows[0].roll.accBonuses, []);
  });

  test('ordered entries say who ordered them', () => {
    let game = startBattle(gm, ['Timekeeper', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Swordsman', 0, 'Fighter');
    const [order, act] = game.log;
    assert.equal(order.orderedBy, null);
    assert.deepEqual(act.orderedBy, at(order.actor));
    assert.deepEqual(act.orderedBy, { side: 0, slot: 0 });

    game = startBattle(gm, ['Diplomat', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Swordsman');
    const ordered = game.log.filter(e => e.action === 'Attack' && e.actor.name !== 'Diplomat');
    assert.ok(ordered.length > 0, 'Declare War made an ally attack');
    ordered.forEach(e => assert.deepEqual(e.orderedBy, { side: 0, slot: 0 }));

    game = startBattle(gm, ['Reaper', 'Fighter', 'Swordsman'], FOES);
    attack('p0', 'Swordsman');
    assert.equal(last(game).orderedBy, null);
  });

  test('Elemental Strike records its Totems', () => {
    let game = startBattle(gm, ['Shaman', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Shaman').statusEffects.totem_count = 3;
    ability('p0', 'Swordsman');
    assert.equal(game.log.find(e => e.action === 'Elemental Strike').totems, 3);

    game = startBattle(gm, ['Shaman', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Shaman').statusEffects.totem_count = 0;
    ability('p0', 'Swordsman');
    assert.equal(game.log.find(e => e.action === 'Elemental Strike').totems, 1);
  });

  test('Collect Weapons records the sets collected', () => {
    const game = startBattle(gm, ['Fighter', 'Hoarder', 'Champion'], FOES);
    hero(game, 1, 'Swordsman').currentHP = 1;
    attack('p0', 'Swordsman');
    assert.equal(last(game).rows[0].killed, true);
    assert.equal(reaction(last(game), 'Collect Weapons').sets, 1);
  });

  test('Poison cleansed shows on an ally that already has a row', () => {
    const base = (name, side, slot, hp, poison) => ({
      name, side, slot, hp, maxHp: 19, def: 6, se: { poison }, scaling: {}, permanent: {}, conditional: {}, damageBuffs: [], accBuffs: []
    });
    const snap = heroes => ({ heroes: Object.fromEntries(heroes.map(h => [`${h.side}:${h.slot}`, h])), twinSpell: [false, false], length: 0 });
    const before = snap([
      base('Shroomguard', 0, 0, 19, 0), base('Fighter', 0, 1, 10, 2), base('Cleric', 0, 2, 19, 0),
      base('Brawler', 1, 0, 18, 0), base('Swordsman', 1, 1, 17, 0), base('Reaper', 1, 2, 17, 0)
    ]);
    const after = snap([
      base('Shroomguard', 0, 0, 19, 0), base('Fighter', 0, 1, 13, 0), base('Cleric', 0, 2, 19, 0),
      base('Brawler', 1, 0, 15, 0), base('Swordsman', 1, 1, 17, 0), base('Reaper', 1, 2, 17, 0)
    ]);
    const result = {
      results: [
        { type: 'ability_comprehensive', caster: 'Shroomguard', target: 'Brawler', damage: 3, attackRoll: 15, attackTotal: 17, hit: true },
        { type: 'ability_comprehensive', caster: 'Shroomguard', target: 'Fighter', healing: 3 }
      ]
    };
    const entries = battleLog.build({ players: [] }, 'ability', before, result, { actorKey: '0:0', abilityName: 'Cleansing Spores', after });
    const ally = entries[0].rows.filter(r => r.target.side === 0 && r.target.slot === 1);
    assert.equal(ally.length, 1, 'the ally has one row');
    assert.equal(ally[0].amount, 3);
    assert.ok(chips(ally[0]).includes('Poison cleansed'));
  });

  test('the new fields change nothing players see', () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Cleric'], FOES);
    attack('p0', 'Swordsman');
    const entry = last(game);
    const row = entry.rows[0];
    assert.equal(entry.action, 'Attack');
    assert.equal(entry.note, null);
    assert.equal(row.outcome, 'hit');
    assert.equal(row.amount, -4);
    assert.deepEqual(chips(row), []);
    assert.equal(row.roll.why, null);
    const { reasons, accBonuses, ...drawn } = row.roll;
    assert.deepEqual(drawn, { d20: 15, mod: 2, total: 17, vs: 7, adv: null, rolls: null, why: null, auto: null });
  });
});

describe('actions, heroes standing and turns', () => {
  test('all entries of one action share an actionId', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Brawler'], ['Warden', 'Swordsman', 'Brawler']);
    hero(game, 0, 'Fighter').currentHP = 1;
    setD20(2); // a miss against Defense 11: Retaliation answers and defeats the Fighter
    attack('p0', 'Warden');
    const act = game.log.filter(e => e.when === null);
    const entry = act.find(e => e.action === 'Attack');
    assert.ok(reaction(entry, 'Retaliation'), 'precondition: Retaliation answered');
    assert.deepEqual(entry.falls.map(f => f.name), ['Fighter'], 'precondition: the Fighter was defeated');
    assert.equal(typeof entry.actionId, 'number');
    assert.ok(act.every(e => e.actionId === entry.actionId), 'one id for the whole action');
    setD20(15);
    attack('p1', 'Swordsman');
    assert.ok(last(game).actionId > entry.actionId, 'the next action has a higher id');
  });

  test('start- and end-of-turn entries have no actionId', () => {
    const game = startBattle(gm, ['Druid', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Fighter').currentHP = 5;
    gm.endTurn('p0');
    assert.equal(last(game).action, 'Healing Word');
    assert.equal(last(game).when, 'end');
    assert.equal(last(game).actionId, null);
  });

  test('each entry says how many heroes stand on each side', () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Swordsman'], FOES);
    hero(game, 1, 'Swordsman').currentHP = 1;
    attack('p0', 'Swordsman');
    assert.equal(last(game).rows[0].killed, true, 'precondition: one enemy defeated');
    assert.deepEqual(last(game).standing, [3, 2]);
    assert.ok(game.log.every(e => Array.isArray(e.standing) && e.standing.length === 2));
  });

  test('turnsTaken counts each side\'s turns, the one in progress included', () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Swordsman'], FOES);
    assert.deepEqual(game.turnsTaken, [1, 0]);
    gm.endTurn('p0');
    assert.deepEqual(game.turnsTaken, [1, 1]);
    gm.endTurn('p1');
    assert.deepEqual(game.turnsTaken, [2, 1]);
  });

  test("a Mech's Self Destruct hands the turn over and counts it", () => {
    const game = startBattle(gm, ['Mech', 'Fighter', 'Swordsman'], FOES);
    assert.deepEqual(game.turnsTaken, [1, 0]);
    gm.selectTarget('p0', 'Swordsman');
    gm.activateSpecial('p0'); // the Mech is defeated by its own blast; the turn passes without endTurn
    assert.equal(hero(game, 0, 'Mech').currentHP, 0, 'precondition: the Mech fell');
    assert.equal(game.currentPlayerTurn, 1, 'precondition: side 1 is up');
    assert.deepEqual(game.turnsTaken, [1, 1]);
  });
});

describe('blocked reactions', () => {
  test('a Turret shot that Protective Gear stopped reads as blocked', () => {
    const game = startBattle(gm, ['Engineer', 'Fighter', 'Swordsman'], ['Fighter', 'Engineer', 'Brawler']);
    hero(game, 0, 'Engineer').statusEffects.turret_count = 1;
    hero(game, 1, 'Engineer').statusEffects.turret_count = 1; // random 0.5 picks the middle enemy, this Engineer
    gm.endTurn('p0');
    const shot = game.log.find(e => e.action === 'Turret');
    assert.equal(shot.rows[0].target.side, 1);
    assert.equal(shot.rows[0].outcome, 'blocked');
    assert.equal(shot.rows[0].amount, 0);
    assert.ok(game.log.some(e => e.action === 'Protective Gear'), 'the Engineer sacrificed a Turret');
  });

  test('a Turret shot that lands shows the damage taken', () => {
    const game = startBattle(gm, ['Engineer', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Engineer').statusEffects.turret_count = 1;
    gm.endTurn('p0'); // 1D4 = 3 on the Swordsman
    const shot = game.log.find(e => e.action === 'Turret');
    assert.equal(shot.rows[0].outcome, 'hit');
    assert.equal(shot.rows[0].amount, -3);
    assert.equal(shot.rows[0].taken, -3);
  });
});

describe('a Bribed Engineer', () => {
  // The enemy Hoarder has bribed the Engineer (p0's first hero), which has one Turret
  function bribedEngineer() {
    const game = startBattle(gm, ['Engineer', 'Fighter', 'Swordsman'], ['Fighter', 'Hoarder', 'Brawler']);
    const engineer = hero(game, 0, 'Engineer');
    const hoarder = hero(game, 1, 'Hoarder');
    engineer.statusEffects.turret_count = 1;
    engineer.statusEffects.cannotTargetWithAbility = { owner: 'Hoarder', ownerId: hoarder.id, duration: 1, source: 'Hoarder' };
    return { game, hoarder };
  }

  test('its Turrets shoot another enemy, never the Hoarder that bribed it', () => {
    const { game, hoarder } = bribedEngineer();
    const before = hoarder.currentHP;
    gm.endTurn('p0'); // random 0.5 would pick the middle enemy, the Hoarder; it picks among the others
    assert.equal(hoarder.currentHP, before);
    const shot = game.log.find(e => e.action === 'Turret');
    assert.ok(shot, 'the Turret fired');
    assert.ok(shot.rows.every(r => !(r.target.side === 1 && r.target.slot === 1)), 'not at the Hoarder');
  });

  test('with only the Hoarder left its Turrets do not fire', () => {
    const { game, hoarder } = bribedEngineer();
    hero(game, 1, 'Fighter').currentHP = 0;
    hero(game, 1, 'Brawler').currentHP = 0;
    const before = hoarder.currentHP;
    gm.endTurn('p0');
    assert.equal(hoarder.currentHP, before);
    assert.ok(!game.log.some(e => e.action === 'Turret'), 'no Turret row');
  });
});
