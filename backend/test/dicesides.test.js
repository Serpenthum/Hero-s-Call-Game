// Die sizes beside the dice: the roll helpers report them, the battle log carries them (the site draws real dice).
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice } = require('./support/battle');
const { rollDiceString, calculateDamage } = require('../utils');

const FOES = ['Fighter', 'Swordsman', 'Brawler'];
let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const ability = (pid, target, index = 0) => { gm.selectTarget(pid, target); return gm.useAbility(pid, index, target); };
const last = game => game.log[game.log.length - 1];
// With Math.random at 0.5 every die lands on half its size plus one, so the values show the sizes are right
const matchesSizes = row => row.dice.every((d, i) => d === row.sides[i] / 2 + 1);

// Counts Math.random calls (each die rolled is one call)
function counting(fn) {
  let calls = 0;
  setRandom(() => { calls++; return 0.5; });
  const out = fn();
  return { out, calls };
}

describe('roll helpers', () => {
  test('a dice string reports the size of each die', () => {
    assert.deepEqual(rollDiceString('2D6+1'), { total: 9, rolls: [4, 4], sides: [6, 6], isCritical: false });
    assert.deepEqual(rollDiceString('3').sides, []);
    assert.deepEqual(rollDiceString('—').sides, []);
  });

  test('a crit fills the sizes it maximised', () => {
    const roll = calculateDamage('1D8+1', true);
    assert.deepEqual(roll.rolls, [8]);
    assert.deepEqual(roll.sides, [8]);
  });

  test("Champion's Last Stand adds a D6 per point, Hoarder's collected dice their own size", () => {
    const caster = { scalingBuffs: { damage: 2, collectedDice: [{ dice: '1D4', from: 'Thief' }, { dice: '1D8', from: 'Knight' }] } };
    const { out, calls } = counting(() => calculateDamage('1D6', false, false, caster, true));
    assert.deepEqual(out.sides, [6, 6, 6, 4, 8]);
    assert.deepEqual(out.rolls, [4, 4, 4, 3, 5]);
    assert.equal(calls, 5, 'one random call per die, as before');
    const crit = calculateDamage('1D6', true, false, caster, true);
    assert.deepEqual(crit.rolls, [6, 6, 6, 4, 8]);
    assert.deepEqual(crit.sides, crit.rolls);
  });

  test('damage advantage keeps the sizes of the better roll', () => {
    const roll = rollDiceString('2D4', true);
    assert.equal(roll.sides.length, roll.rolls.length);
    assert.deepEqual(roll.sides, [4, 4]);
  });
});

describe('battle log rows', () => {
  test('every row has sides, parallel to its dice', () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Cleric'], FOES);
    gm.selectTarget('p0', 'Swordsman');
    gm.basicAttack('p0', 'Swordsman');
    const row = last(game).rows[0];
    assert.ok(row.dice.length > 0);
    assert.equal(row.sides.length, row.dice.length);
    assert.ok(matchesSizes(row));
    game.log.forEach(entry => entry.rows.forEach(r => assert.ok('sides' in r)));
  });

  test("a rolled heal from an ability carries its dice", () => {
    const game = startBattle(gm, ['Paladin', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Fighter').currentHP = 5;
    ability('p0', 'Swordsman');
    const healed = last(game).rows.find(r => r.target.name === 'Fighter' && r.target.side === 0);
    assert.equal(healed.outcome, 'heal');
    assert.ok(healed.dice && healed.dice.length > 0, 'heal row has dice');
    assert.equal(healed.sides.length, healed.dice.length);
    assert.ok(matchesSizes(healed));
  });

  test('Healing Word at the end of the turn shows its D6', () => {
    const game = startBattle(gm, ['Druid', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Fighter').currentHP = 5;
    gm.endTurn('p0');
    const row = last(game).rows[0];
    assert.equal(last(game).action, 'Healing Word');
    assert.deepEqual(row.dice, [4]);
    assert.deepEqual(row.sides, [6]);
  });

  // The dice alternate between the lowest and the highest face, so heroes that roll separately show different dice
  const differ = rows => new Set(rows.map(row => row.dice.join('+'))).size > 1;

  test('Peace Treaty: every healed hero shows its own roll', () => {
    const game = startBattle(gm, ['Diplomat', 'Fighter', 'Swordsman'], FOES);
    game.players.forEach(p => p.team.forEach(h => { h.currentHP = 3; }));
    setRandom([0, 0, 0.99, 0.99]);
    gm.selectTarget('p0', 'Swordsman');
    gm.activateSpecial('p0');
    const rows = game.log[0].rows;
    assert.equal(rows.length, 6);
    // Allies roll 2D6, enemies 1D6 (balance pass 3)
    rows.forEach(row => {
      const ally = row.target.side === 0;
      assert.deepEqual(row.sides, ally ? [6, 6] : [6]);
      assert.equal(row.dice.length, ally ? 2 : 1);
    });
    assert.ok(differ(rows), 'one roll per hero, not one for all');
  });

  test('Aura of Death: every hero it hurts shows its own roll', () => {
    const game = startBattle(gm, ['Fighter', 'Plague Spreader', 'Swordsman'], FOES);
    gm.endTurn('p0');
    setRandom([0, 0.99]);
    gm.endTurn('p1');
    const entry = game.log.find(e => e.action === 'Aura of Death');
    assert.ok(entry, 'the aura is in the log');
    assert.equal(entry.rows.length, 5);
    entry.rows.forEach(row => assert.deepEqual(row.sides, [4]));
    assert.ok(differ(entry.rows), 'one roll per hero, not one for all');
    entry.rows.forEach(row => assert.equal(row.amount, -row.dice[0]));
  });

  test('Endless Burn: the Pyromancer and each enemy show their own roll', () => {
    const game = startBattle(gm, ['Pyromancer', 'Fighter', 'Swordsman'], FOES);
    setRandom([0, 0.99]);
    gm.endTurn('p0');
    const entry = game.log.find(e => e.action === 'Endless Burn');
    assert.ok(entry, 'the burn is in the log');
    assert.equal(entry.rows.length, 4);
    entry.rows.forEach(row => assert.deepEqual(row.sides, [4]));
    assert.ok(differ(entry.rows), 'one roll per hero, not one for all');
    entry.rows.forEach(row => assert.equal(row.amount, -row.dice[0]));
  });

  test('Incinerate: the spread to the neighbours shows its damage dice', () => {
    const game = startBattle(gm, ['Pyromancer', 'Fighter', 'Swordsman'], FOES);
    hero(game, 1, 'Swordsman').currentHP = 1;
    ability('p0', 'Swordsman');
    const entry = game.log.find(e => e.action === 'Incinerate');
    const spread = entry.rows.filter(row => row.target.name !== 'Swordsman' && row.target.side === 1);
    assert.equal(spread.length, 2);
    spread.forEach(row => {
      assert.deepEqual(row.sides, [6]);
      assert.deepEqual(row.dice, [4]);
    });
  });

  test('bonus dice show beside the base dice (Volley on a marked enemy, Piercing Strike on high Defense)', () => {
    // Volley with no enemy marked: its 1D6 alone
    let game = startBattle(gm, ['Arcane Archer', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Swordsman');
    let row = game.log.find(e => e.action === 'Volley').rows[0];
    assert.deepEqual(row.sides, [6]);
    assert.deepEqual(row.dice, [4]);
    // On a marked enemy: its 1D4 and the Arcane Arrows 1D4
    game = startBattle(gm, ['Arcane Archer', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Arcane Archer').damagedEnemyIds = [hero(game, 1, 'Swordsman').id];
    ability('p0', 'Swordsman');
    row = game.log.find(e => e.action === 'Volley').rows[0];
    assert.deepEqual(row.sides, [4, 4]);
    assert.deepEqual(row.dice, [3, 3]);

    game = startBattle(gm, ['Piercer', 'Fighter', 'Swordsman'], FOES);
    hero(game, 1, 'Swordsman').Defense = 12;
    hero(game, 1, 'Swordsman').modifiedDefense = 12;
    setD20(20);
    ability('p0', 'Swordsman');
    row = game.log.find(e => e.action === 'Piercing Strike').rows[0];
    assert.deepEqual(row.sides, [4, 6]);
  });

  test("Elemental Strike shows one D4 per Totem", () => {
    const game = startBattle(gm, ['Shaman', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Shaman').statusEffects.totem_count = 3;
    ability('p0', 'Swordsman');
    const entry = game.log.find(e => e.action === 'Elemental Strike');
    const row = entry.rows.find(r => r.dice);
    assert.deepEqual(row.sides, [4, 4, 4]);
    assert.deepEqual(row.dice, [3, 3, 3]);
  });

  test('rows with no dice have no sizes', () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Swordsman'], FOES);
    setD20(2);
    gm.selectTarget('p0', 'Swordsman');
    gm.basicAttack('p0', 'Swordsman');
    assert.equal(last(game).rows[0].dice, null);
    assert.equal(last(game).rows[0].sides, null);
  });
});

describe('round two: Deflect, Retaliation, Command Beast, who a heal lands on', () => {
  const attack = (pid, target) => { gm.selectTarget(pid, target); return gm.basicAttack(pid, target); };
  const reaction = (entry, name) => entry.reactions.find(r => r.action === name);

  test("a deflected attack: a Deflected roll on the hero it was aimed at, Deflect's D4 on the attacker", () => {
    const game = startBattle(gm, ['Wizard', 'Monk', 'Swordsman'], FOES, { firstPlayer: 1 });
    setD20(5);
    attack('p1', 'Wizard');
    const entry = last(game);
    assert.deepEqual(entry.rows[0].target, { name: 'Wizard', side: 0, slot: 0 });
    assert.equal(entry.rows[0].outcome, 'deflected');
    assert.equal(entry.rows[0].roll.d20, 5);
    assert.equal(entry.rows[0].dice, null);
    const deflect = reaction(entry, 'Deflect');
    assert.deepEqual(deflect.actor, { name: 'Monk', side: 0, slot: 1 });
    assert.deepEqual(deflect.rows[0].target, { name: 'Fighter', side: 1, slot: 0 });
    assert.deepEqual(deflect.rows[0].dice, [3]);
    assert.deepEqual(deflect.rows[0].sides, [4]);
  });

  test("Retaliation shows the Warden's D6", () => {
    const game = startBattle(gm, ['Warden', 'Fighter', 'Swordsman'], FOES, { firstPlayer: 1 });
    setD20(2);
    attack('p1', 'Warden');
    const row = reaction(last(game), 'Retaliation').rows[0];
    assert.equal(row.target.name, 'Fighter');
    assert.deepEqual(row.dice, [4]);
    assert.deepEqual(row.sides, [6]);
  });

  test("Command Beast: its roll and its 2D8", () => {
    const game = startBattle(gm, ['Beast Tamer', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Beast Tamer').statusEffects.beast_active = true;
    ability('p0', 'Swordsman');
    const row = last(game).rows[0];
    assert.equal(last(game).action, 'Command Attack');
    assert.equal(row.roll.d20, 15);
    assert.deepEqual(row.dice, [5, 5]);
    assert.deepEqual(row.sides, [8, 8]);
  });

  test("Vitality Drain: its damage dice on the target, and the same dice on the Warlock's heal", () => {
    let game = startBattle(gm, ['Warlock', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Warlock').currentHP = 3;
    ability('p0', 'Swordsman');
    let rows = last(game).rows;
    const hit = rows.find(r => r.target.name === 'Swordsman');
    assert.deepEqual(hit.dice, [4]);
    assert.deepEqual(hit.sides, [6]);
    const healed = rows.find(r => r.outcome === 'heal');
    assert.equal(healed.target.name, 'Warlock');
    assert.equal(healed.amount, 4);
    assert.deepEqual(healed.dice, [4]);
    assert.deepEqual(healed.sides, [6]);
    assert.deepEqual(healed.drainedFrom, { name: 'Swordsman', side: 1, slot: 1 });
    assert.notEqual(healed.dice, hit.dice, 'a copy, not the same array');

    // Capped by max HP: the heal row says what it regained, the dice what was rolled
    game = startBattle(gm, ['Warlock', 'Fighter', 'Swordsman'], FOES);
    const warlock = hero(game, 0, 'Warlock');
    warlock.currentHP = warlock.HP - 1;
    ability('p0', 'Swordsman');
    rows = last(game).rows;
    const capped = rows.find(r => r.outcome === 'heal');
    assert.equal(capped.amount, 1);
    assert.deepEqual(capped.dice, [4]);

    // Already at full HP: no heal, no heal dice
    game = startBattle(gm, ['Warlock', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Swordsman');
    assert.ok(!last(game).rows.some(r => r.target.name === 'Warlock' && r.dice));

    // A miss drains nothing
    game = startBattle(gm, ['Warlock', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Warlock').currentHP = 3;
    setD20(2);
    ability('p0', 'Swordsman');
    assert.ok(!last(game).rows.some(r => r.target.name === 'Warlock' && r.dice));
  });

  test('every rolled heal sits on the hero that was healed', () => {
    // Divine Smite: only the Fighter is hurt, so it is the one healed
    let game = startBattle(gm, ['Paladin', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Fighter').currentHP = 5;
    ability('p0', 'Swordsman');
    let heals = last(game).rows.filter(r => r.outcome === 'heal');
    assert.deepEqual(heals.map(r => [r.target.name, r.target.side, r.dice]), [['Fighter', 0, [3]]]);

    // Druid's self heal
    game = startBattle(gm, ['Druid', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Druid').currentHP = 3;
    ability('p0', 'Swordsman');
    heals = last(game).rows.filter(r => r.outcome === 'heal');
    assert.deepEqual(heals.map(r => [r.target.name, r.dice]), [['Druid', [3]]]);

    // Champion's Inspiring Crowd (1D6 below 11 HP)
    game = startBattle(gm, ['Champion', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Champion').currentHP = 3;
    ability('p0', 'Swordsman');
    heals = last(game).rows.filter(r => r.outcome === 'heal');
    assert.deepEqual(heals.map(r => [r.target.name, r.dice, r.sides]), [['Champion', [4], [6]]]);

    // Triage: its 2D4 on the picked ally
    game = startBattle(gm, ['Medic', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Fighter').currentHP = 3;
    gm.selectTarget('p0', 'Swordsman');
    gm.useAbility('p0', 0, 'Swordsman', 'Fighter');
    const triage = game.log.find(e => e.action === 'Triage');
    assert.deepEqual(triage.rows.map(r => [r.target.name, r.target.side, r.dice, r.sides]), [['Fighter', 0, [3, 3], [4, 4]]]);

    // Healing Word: the hurt ally
    game = startBattle(gm, ['Druid', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Fighter').currentHP = 5;
    gm.endTurn('p0');
    assert.deepEqual(last(game).rows.map(r => [r.target.name, r.target.side, r.dice]), [['Fighter', 0, [4]]]);
  });
});

describe('Sanguine Renewal', () => {
  const renewal = () => { gm.selectTarget('p0', 'Swordsman'); return gm.useAbility('p0', 1, 'Swordsman'); };

  test("works like Vitality Drain: its D4 on the target, the same die on Blood Hunter's heal", () => {
    let game = startBattle(gm, ['Blood Hunter', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Blood Hunter').currentHP = 3;
    renewal();
    assert.equal(last(game).action, 'Sanguine Renewal');
    let rows = last(game).rows;
    const hit = rows.find(r => r.target.name === 'Swordsman');
    assert.deepEqual([hit.dice, hit.sides], [[3], [4]]);
    const healed = rows.find(r => r.outcome === 'heal');
    assert.equal(healed.target.name, 'Blood Hunter');
    assert.equal(healed.amount, 3);
    assert.deepEqual([healed.dice, healed.sides], [[3], [4]]);
    assert.deepEqual(healed.drainedFrom, { name: 'Swordsman', side: 1, slot: 1 });

    // Already at full HP: no heal dice
    game = startBattle(gm, ['Blood Hunter', 'Fighter', 'Swordsman'], FOES);
    renewal();
    assert.ok(!last(game).rows.some(r => r.target.name === 'Blood Hunter' && r.dice));

    // A miss: no heal dice
    game = startBattle(gm, ['Blood Hunter', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Blood Hunter').currentHP = 3;
    setD20(2);
    renewal();
    rows = last(game).rows;
    assert.ok(!rows.some(r => r.target.name === 'Blood Hunter' && r.dice));
  });

  test('other heals carry no drainedFrom', () => {
    const game = startBattle(gm, ['Paladin', 'Fighter', 'Swordsman'], FOES);
    hero(game, 0, 'Fighter').currentHP = 5;
    ability('p0', 'Swordsman');
    assert.ok(last(game).rows.every(r => !r.drainedFrom));
  });
});

describe('recoil', () => {
  const recoilRow = game => last(game).rows.find(r => r.recoil);

  test("Reckless Swing: its 2D6 on the target, its 2D4 recoil on Barbarian, marked as recoil", () => {
    const game = startBattle(gm, ['Barbarian', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Swordsman');
    const rows = last(game).rows;
    const hit = rows.find(r => r.target.name === 'Swordsman');
    assert.deepEqual([hit.dice, hit.sides, hit.recoil], [[4, 4], [6, 6], undefined]);
    const recoil = recoilRow(game);
    assert.deepEqual(recoil.target, { name: 'Barbarian', side: 0, slot: 0 });
    assert.equal(recoil.amount, -6);
    assert.deepEqual([recoil.dice, recoil.sides], [[3, 3], [4, 4]]);
    assert.ok(recoil.chips.some(c => c.text === 'recoil'));
  });

  test("Crimson Rite: its 3D4 on the target, its 1D4 recoil on Blood Hunter", () => {
    const game = startBattle(gm, ['Blood Hunter', 'Fighter', 'Swordsman'], FOES);
    ability('p0', 'Swordsman');
    assert.deepEqual(last(game).rows.find(r => r.target.name === 'Swordsman').sides, [4, 4, 4]);
    const recoil = recoilRow(game);
    assert.equal(recoil.target.name, 'Blood Hunter');
    assert.deepEqual([recoil.dice, recoil.sides], [[3], [4]]);
  });

  test('a miss costs nothing: no recoil row, no recoil dice', () => {
    const game = startBattle(gm, ['Barbarian', 'Fighter', 'Swordsman'], FOES);
    setD20(2);
    ability('p0', 'Swordsman');
    assert.equal(last(game).rows[0].outcome, 'miss');
    assert.equal(recoilRow(game), undefined);
    assert.ok(!last(game).rows.some(r => r.target.name === 'Barbarian'));
  });

  test('other damage on the acting hero is not marked as recoil', () => {
    const game = startBattle(gm, ['Warden', 'Fighter', 'Swordsman'], FOES, { firstPlayer: 1 });
    setD20(2);
    gm.selectTarget('p1', 'Warden');
    gm.basicAttack('p1', 'Warden');
    const all = [...last(game).rows, ...last(game).reactions.flatMap(r => r.rows)];
    assert.ok(all.every(r => !r.recoil));
  });
});

describe('turn clock', () => {
  test('a turn lasts 40 s unless a test sets it', () => {
    assert.equal(require('../gameServer').DEFAULT_TURN_TIME_MS, 40000);
  });
});
