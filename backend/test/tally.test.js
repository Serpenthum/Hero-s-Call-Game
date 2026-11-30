// The tally: each side's counts and rare feats, read once from a finished battle's log.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { tallyBattle, creditedRows } = require('../tally');
const { hero, row, entry, reaction } = require('./support/logFixtures');
const { makeManager, startBattle, setD20, setRandom, resetDice } = require('./support/battle');

// Side 0 and side 1, three heroes each
const A = hero(0, 0, 'Ranger');
const B = hero(0, 1, 'Diplomat');
const C = hero(0, 2, 'Mech');
const X = hero(1, 0, 'Fighter');
const Y = hero(1, 1, 'Swordsman');
const Z = hero(1, 2, 'Brawler');

const team = hps => hps.map((hp, i) => ({ name: `Hero ${i}`, hp, maxHp: 20 }));
const tally = (log, extra = {}) => tallyBattle({
  log, teams: [team([5, 5, 5]), team([5, 5, 5])], winnerSide: null, fullWin: false, turnsTaken: [10, 10], ...extra
});
const attack = (actor, rows, extra = {}) => entry({ actor, action: 'Attack', kind: 'attack', rows, ...extra });
const poison = (target, amount, extra = {}) => entry({
  actor: target, action: 'Poison', kind: 'effect', when: 'end', rows: [row(target, 'hit', amount, extra)]
});
const killed = { killed: true };

describe('counts', () => {
  test('damage counts enemy HP lost on your rows plus Poison on enemies', () => {
    const log = [attack(A, [row(X, 'hit', -5)], { actionId: 1 }), poison(X, -2)];
    const [mine, theirs] = tally(log);
    assert.equal(mine.counters.damage, 7);
    assert.equal(theirs.counters.damage, 0);
    assert.equal(creditedRows(log)[1].side, 0, 'the Poison tick is the poisoned hero\'s enemy\'s');
  });

  test('damage to your own heroes counts for nobody', () => {
    const recoil = attack(A, [row(X, 'hit', -3), row(A, 'hit', -2, { chips: [{ text: 'recoil', tone: 'bad' }] })], { actionId: 1 });
    const selfDestruct = entry({
      actor: C, action: 'Self Destruct', kind: 'special', actionId: 2, rows: [row(C, 'hit', -10, killed), row(Y, 'hit', -4)]
    });
    const [mine, theirs] = tally([recoil, selfDestruct]);
    assert.equal(mine.counters.damage, 7);
    assert.equal(theirs.counters.damage, 0);
    assert.equal(mine.counters.defeats, 0);
    assert.equal(theirs.counters.defeats, 0);
  });

  test('a defeat counts for the side that dealt the falling blow', () => {
    const blow = attack(A, [row(X, 'hit', -5, killed)], { actionId: 1 });
    const bash = attack(A, [row(Y, 'miss', null)], {
      actionId: 2, reactions: [reaction(hero(1, 1, 'Warden'), 'Retaliation', [row(A, 'hit', -4, killed)])]
    });
    const [mine, theirs] = tally([blow, bash]);
    assert.equal(mine.counters.defeats, 1);
    assert.equal(theirs.counters.defeats, 1, 'Retaliation defeated the attacker');
  });

  test('a Poison defeat counts for the poisoned hero\'s enemy', () => {
    const [mine, theirs] = tally([poison(X, -1, killed)]);
    assert.equal(mine.counters.defeats, 1);
    assert.equal(theirs.counters.defeats, 0);
  });

  test('a hero defeated by its own side counts for nobody', () => {
    const own = entry({ actor: B, action: 'Fireball', kind: 'ability', actionId: 1, rows: [row(Y, 'hit', -3), row(A, 'hit', -3, killed)] });
    const [mine, theirs] = tally([own]);
    assert.equal(mine.counters.defeats, 0);
    assert.equal(theirs.counters.defeats, 0);
  });

  test('a revived hero defeated again counts again', () => {
    const first = attack(A, [row(X, 'hit', -5, killed)], {
      actionId: 1, reactions: [reaction(hero(1, 1, 'Angel'), 'Resurrect', [row(X, 'heal', 4)])]
    });
    const second = attack(B, [row(X, 'hit', -4, killed)], { actionId: 2 });
    const [mine] = tally([first, second]);
    assert.equal(mine.counters.defeats, 2);
  });

  test('one fall in a turn change counts once, whatever rows marked it', () => {
    // battleLog marks every damaging row on a hero who fell; here Poison and Aura of Death in one turn change
    const aura = entry({
      actor: hero(0, 0, 'Reaper'), action: 'Aura of Death', kind: 'special', when: 'end', rows: [row(X, 'hit', -3, killed)]
    });
    const [mine, theirs] = tally([poison(X, -1, killed), aura]);
    assert.equal(mine.counters.defeats, 1);
    assert.equal(theirs.counters.defeats, 0);
  });

  test('defeat, revive, defeat counts 2', () => {
    const revive = entry({
      actor: hero(1, 1, 'Angel'), action: 'Attack', kind: 'attack', actionId: 2, rows: [row(A, 'hit', -2)],
      reactions: [reaction(hero(1, 1, 'Angel'), 'Resurrect', [row(X, 'heal', 5)])]
    });
    const log = [poison(X, -1, killed), revive, attack(A, [row(X, 'hit', -5, killed)], { actionId: 3 })];
    assert.equal(tally(log)[0].counters.defeats, 2);
    // Without the revive the second killing row is the same fall
    assert.equal(tally([log[0], log[2]])[0].counters.defeats, 1);
  });

  test('crits count your crit rows, Ace Up The Sleeve included', () => {
    const ace = { d20: 1, mod: 2, total: null, vs: 8, adv: null, rolls: null, why: null, auto: 'Ace Up The Sleeve', reasons: [], accBonuses: [] };
    const log = [
      attack(A, [row(X, 'crit', -6)], { actionId: 1 }),
      attack(hero(0, 2, 'Ace'), [row(Y, 'crit', -4, { roll: ace })], { actionId: 2 }),
      attack(X, [row(A, 'hit', -2)], { actionId: 3 })
    ];
    const [mine, theirs] = tally(log);
    assert.equal(mine.counters.crits, 2);
    assert.equal(theirs.counters.crits, 0);
  });

  test('heals count your heals on your own heroes, not revives and not heals on enemies', () => {
    const log = [
      entry({ actor: B, action: 'Peace Treaty', kind: 'ability', actionId: 1, rows: [row(A, 'heal', 3), row(X, 'heal', 3)] }),
      attack(X, [row(A, 'hit', -5, killed)], { actionId: 2, reactions: [reaction(hero(0, 1, 'Angel'), 'Resurrect', [row(A, 'heal', 4)])] }),
      attack(Y, [row(C, 'hit', -6, killed)], { actionId: 3, reactions: [reaction(C, 'Rebirth', [row(C, 'heal', 6)])] })
    ];
    const [mine, theirs] = tally(log);
    assert.equal(mine.counters.heals, 3);
    assert.equal(theirs.counters.heals, 0);
  });

  test('abilities count each use; Twin Spell\'s recast counts; Chrono Shift\'s ordered ability does not', () => {
    const sorcerer = hero(0, 0, 'Sorcerer');
    const timekeeper = hero(0, 1, 'Timekeeper');
    const log = [
      entry({ actor: sorcerer, action: 'Fireball', kind: 'ability', actionId: 1, reactions: [reaction(sorcerer, 'Twin Spell', [], { text: 'may cast again' })] }),
      entry({ actor: sorcerer, action: 'Fireball', kind: 'ability', actionId: 2 }),
      entry({ actor: timekeeper, action: 'Chrono Shift', kind: 'ability', actionId: 3 }),
      entry({ actor: C, action: 'Cleave', kind: 'ability', actionId: 3, orderedBy: { side: 0, slot: 1 } }),
      entry({ actor: C, action: 'Self Destruct', kind: 'special', actionId: 4 }),
      entry({ actor: X, action: 'Cleave', kind: 'ability', actionId: 5 })
    ];
    const [mine, theirs] = tally(log);
    assert.equal(mine.counters.abilities, 3);
    assert.equal(theirs.counters.abilities, 1);
  });

  test('in a mirror match each side gets only its own counts', () => {
    const mine0 = hero(0, 0, 'Ranger');
    const theirs0 = hero(1, 0, 'Ranger');
    const log = [
      attack(mine0, [row(theirs0, 'hit', -4)], { actionId: 1 }),
      attack(theirs0, [row(mine0, 'crit', -6, killed)], { actionId: 2 })
    ];
    const [mine, theirs] = tally(log);
    assert.equal(mine.counters.damage, 4);
    assert.equal(theirs.counters.damage, 6);
    assert.equal(mine.counters.defeats, 0);
    assert.equal(theirs.counters.defeats, 1);
    assert.equal(mine.counters.crits, 0);
    assert.equal(theirs.counters.crits, 1);
  });
});

describe('rare feats from one action', () => {
  test('r_two_one_action when one action defeats two enemies', () => {
    const engineer = hero(0, 1, 'Engineer');
    const log = [
      attack(A, [row(X, 'hit', -5, killed)], { actionId: 5 }),
      entry({ actor: engineer, action: 'Turret', kind: 'special', actionId: 5, reactions: [reaction(engineer, 'Turret', [row(Y, 'hit', -2, killed)])] })
    ];
    const [mine, theirs] = tally(log);
    assert.equal(mine.counters.defeats, 2);
    assert.ok(mine.feats.includes('r_two_one_action'));
    assert.ok(!mine.feats.includes('r_three_one_action'));
    assert.deepEqual(theirs.feats, []);
    // The same two defeats in two actions are not the feat
    const apart = [attack(A, [row(X, 'hit', -5, killed)], { actionId: 5 }), attack(B, [row(Y, 'hit', -5, killed)], { actionId: 6 })];
    assert.ok(!tally(apart)[0].feats.includes('r_two_one_action'));
  });

  test('r_three_one_action when it defeats all three', () => {
    const log = [entry({
      actor: B, action: 'Fireball', kind: 'ability', actionId: 7,
      rows: [row(X, 'hit', -5, killed), row(Y, 'hit', -5, killed), row(Z, 'hit', -5, killed)]
    })];
    const [mine] = tally(log);
    assert.equal(mine.counters.defeats, 3);
    assert.ok(mine.feats.includes('r_three_one_action'));
    assert.ok(mine.feats.includes('r_two_one_action'), 'three defeats also meet "defeat 2 enemies with one action"');
  });

  test('turn effects are never one action', () => {
    const [mine] = tally([poison(X, -1, killed), poison(Y, -1, killed)]);
    assert.equal(mine.counters.defeats, 2);
    assert.ok(!mine.feats.includes('r_two_one_action'));
    assert.ok(!mine.feats.includes('r_three_one_action'));
  });

  test('r_full_hp_crit when a crit defeats an enemy that had full HP', () => {
    const full = attack(A, [row(X, 'crit', -20, { killed: true, hpBefore: 18, maxHpBefore: 18 })], { actionId: 1 });
    assert.ok(tally([full])[0].feats.includes('r_full_hp_crit'));
    const hurt = attack(A, [row(X, 'crit', -20, { killed: true, hpBefore: 10, maxHpBefore: 18 })], { actionId: 1 });
    assert.ok(!tally([hurt])[0].feats.includes('r_full_hp_crit'));
  });
});

describe('full-win feats', () => {
  const win = (log, teams0, extra = {}) => tally(log, { teams: [team(teams0), team([0, 0, 0])], winnerSide: 0, fullWin: true, ...extra });

  test('r_all_alive: all three standing at the end, a revived one included', () => {
    const revived = attack(X, [row(A, 'hit', -5, killed)], { actionId: 1, reactions: [reaction(hero(0, 1, 'Angel'), 'Resurrect', [row(A, 'heal', 4)])] });
    assert.ok(win([revived], [4, 5, 2])[0].feats.includes('r_all_alive'));
    assert.ok(!win([], [4, 0, 2])[0].feats.includes('r_all_alive'));
  });

  test('r_one_hp: a hero at exactly 1 HP', () => {
    assert.ok(win([], [1, 5, 0])[0].feats.includes('r_one_hp'));
    assert.ok(!win([], [2, 5, 0])[0].feats.includes('r_one_hp'));
  });

  test('r_eight_turns: the winner took 8 turns or fewer', () => {
    assert.ok(win([], [5, 5, 0], { turnsTaken: [8, 8] })[0].feats.includes('r_eight_turns'));
    assert.ok(!win([], [5, 5, 0], { turnsTaken: [9, 8] })[0].feats.includes('r_eight_turns'));
  });

  test('r_last_vs_three: one hero left while the enemy had all three, then the win', () => {
    const lowPoint = attack(X, [row(B, 'hit', -5, killed)], { actionId: 1, standing: [1, 3] });
    const [mine, theirs] = win([lowPoint], [5, 0, 0]);
    assert.ok(mine.feats.includes('r_last_vs_three'));
    assert.ok(!theirs.feats.includes('r_last_vs_three'));
    const notAllThree = attack(X, [row(B, 'hit', -5, killed)], { actionId: 1, standing: [1, 2] });
    assert.ok(!win([notAllThree], [5, 0, 0])[0].feats.includes('r_last_vs_three'));
  });

  test('win_one_left counts 1 when exactly one hero stands', () => {
    assert.equal(win([], [6, 0, 0])[0].counters.win_one_left, 1);
    assert.equal(win([], [6, 6, 0])[0].counters.win_one_left, 0);
  });

  test('a win by surrender gives none of the full-win feats', () => {
    const log = [
      attack(X, [row(B, 'hit', -5, killed)], { actionId: 1, standing: [1, 3] }),
      attack(A, [row(X, 'crit', -20, { killed: true, hpBefore: 18, maxHpBefore: 18 }), row(Y, 'hit', -5, killed), row(Z, 'hit', -5, killed)], { actionId: 2 })
    ];
    const surrender = { fullWin: false, turnsTaken: [3, 3] };
    const [mine] = win(log, [1, 0, 0], surrender);
    ['r_one_hp', 'r_eight_turns', 'r_last_vs_three'].forEach(id => assert.ok(!mine.feats.includes(id), id));
    assert.equal(mine.counters.win_one_left, 0);
    assert.ok(!win(log, [5, 5, 5], surrender)[0].feats.includes('r_all_alive'));
    // What happened in the battle still counts
    assert.ok(mine.feats.includes('r_full_hp_crit'));
    assert.ok(mine.feats.includes('r_two_one_action'));
    assert.ok(mine.feats.includes('r_three_one_action'));
  });

  test('a tie gives no win feats to either side', () => {
    const log = [attack(X, [row(B, 'hit', -1)], { actionId: 1, standing: [1, 3] }), attack(A, [row(Y, 'hit', -1)], { actionId: 2, standing: [3, 1] })];
    const sides = tally(log, { teams: [team([1, 1, 1]), team([1, 1, 1])], winnerSide: null, fullWin: false, turnsTaken: [3, 3] });
    sides.forEach(side => {
      ['r_all_alive', 'r_one_hp', 'r_eight_turns', 'r_last_vs_three'].forEach(id => assert.ok(!side.feats.includes(id), id));
      assert.equal(side.counters.win_one_left, 0);
    });
  });
});

describe('a real battle', () => {
  test('real: the log of a real battle tallies the blow that ended it', () => {
    const gm = makeManager();
    setD20(15);
    setRandom(0.5);
    try {
      const game = startBattle(gm, ['Reaper', 'Ranger', 'Cleric'], ['Fighter', 'Swordsman', 'Brawler']);
      game.players[1].team.forEach(h => { h.currentHP = 1; });
      const hit = (pid, target) => { gm.selectTarget(pid, target); return gm.basicAttack(pid, target); };
      hit('p0', 'Fighter');
      gm.endTurn('p0');
      gm.endTurn('p1');
      hit('p0', 'Swordsman');
      gm.endTurn('p0');
      gm.endTurn('p1');
      hit('p0', 'Brawler');
      assert.equal(game.phase, 'ended', 'precondition: the last blow won the battle');
      const teams = game.players.map(p => p.team.map(h => ({ name: h.name, hp: h.currentHP, maxHp: h.HP })));
      const [mine, theirs] = tallyBattle({ log: game.log, teams, winnerSide: 0, fullWin: true, turnsTaken: game.turnsTaken });
      assert.equal(mine.counters.defeats, 3);
      assert.equal(theirs.counters.defeats, 0);
    } finally {
      resetDice();
    }
  });
});


// ---- Hacker (plan Task 8): what a hero did under control is credited to Hacker's side, and to no hero of its own ----
describe('Hacker: credit for a controlled hero', () => {
  const { heroTally } = require('../tallyHeroes');
  const { tallyLegacy } = require('../looks');
  const H = hero(0, 0, 'Hacker');
  const DR = hero(1, 0, 'Dragon Rider'); // stolen by H
  const FOE = hero(1, 1, 'Foe');
  const teams = [
    [{ name: 'Hacker', hp: 10, maxHp: 14 }, { name: 'Ally', hp: 10, maxHp: 20 }, { name: 'Ally 2', hp: 10, maxHp: 20 }],
    [{ name: 'Dragon Rider', hp: 10, maxHp: 22 }, { name: 'Foe', hp: 0, maxHp: 20 }, { name: 'Foe 2', hp: 10, maxHp: 20 }]
  ];
  const hackEntry = entry({ actor: H, action: 'Hack', kind: 'ability', rows: [row(DR, 'hit', null)], actionId: 1 });
  const breath = { ...entry({ actor: DR, action: 'Fire Breath', kind: 'ability', rows: [row(FOE, 'hit', -6, killed)], actionId: 2 }), controlledBy: H };
  const input = { log: [hackEntry, breath], teams, winnerSide: null, fullWin: false, turnsTaken: [5, 5] };

  test("damage, defeats and abilities go to Hacker's side, none to the stolen hero's", () => {
    const [mine, theirs] = tallyBattle(input);
    assert.equal(mine.counters.damage, 6);
    assert.equal(mine.counters.defeats, 1);
    assert.equal(mine.counters.abilities, 2, 'Hack plus the controlled ability');
    assert.equal(theirs.counters.damage, 0);
    assert.equal(theirs.counters.defeats, 0);
    assert.equal(theirs.counters.abilities, 0);
  });

  test("the stolen hero's career gets nothing; Hacker's counts the defeat", () => {
    assert.equal(heroTally(input, 1).counters['hero:Dragon Rider'] || 0, 0);
    assert.equal(heroTally(input, 0).counters['hero:Hacker'], 1);
    const [mine] = tallyBattle(input);
    assert.equal(mine.counters['hero:Hacker'], 1);
  });

  test("Hacker's own basic-attack kill is not a hacked defeat", () => {
    const own = entry({ actor: H, action: 'Attack', kind: 'attack', rows: [row(FOE, 'hit', -4, killed)], actionId: 3 });
    assert.equal(heroTally({ ...input, log: [own] }, 0).counters['hero:Hacker'] || 0, 0);
  });

  test("the stolen hero's legacy gets nothing", () => {
    const [mine, theirs] = tallyLegacy(input);
    assert.equal(theirs['Dragon Rider'].defeats, 0);
    assert.equal(mine.Hacker.defeats, 0);
  });
});
