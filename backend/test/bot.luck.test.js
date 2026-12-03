// Luck section (spec 2026-12-01 "Luck section"): the chance to hit, roll recording (and that it never changes a
// game), the luck score, replay agreement, the luck run's jobs, gate and resume, and the report with and without
// luck data or roles.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
// arenaWorker first: it loads rollTap.js before gameManager.js, as the real workers do
const { arenaManager, handleJob } = require('../bot/arenaWorker');
const rollTap = require('../bot/rollTap');
const utils = require('../utils');
const { playGame, setupBattle, beginBattle, drawTeams } = require('../bot/play');
const { playMove } = require('../bot/moves');
const { DIAL_LEVELS, FULL, createBrain } = require('../bot/brain');
const { jobsFor, parseArgs, prepareRun, checkGates, runLong, dealSeedOf, replayCommand } = require('../bot/arena');
const { replayAgreement, favouredFrom, skillEdges, luckOf, luckSummary } = require('../bot/luck');
const { summarize, renderHtml, writeReport } = require('../bot/report');
const heroes = require('../heros.json');

const { chanceToHit, expectedDice, createRecorder, recording } = rollTap;
const { createRng } = require('../bot/rng');
const close = (a, b, eps = 1e-12) => Math.abs(a - b) < eps;

function quiet() {
  const { log, warn } = console;
  console.log = () => {};
  console.warn = () => {};
  return () => { console.log = log; console.warn = warn; };
}

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bot-luck-'));

test('chanceToHit: d20 + bonus against Defense, advantage, disadvantage and the auto-hit on a 1', () => {
  assert.ok(close(chanceToHit({ bonus: 5, defense: 15 }), 11 / 20)); // 10..20
  assert.ok(close(chanceToHit({ bonus: 5, defense: 15, adv: 'advantage' }), 1 - (9 * 9) / 400)); // not both under 10
  assert.ok(close(chanceToHit({ bonus: 5, defense: 15, adv: 'disadvantage' }), (11 * 11) / 400)); // both 10 or more
  assert.ok(close(chanceToHit({ bonus: 5, defense: 15, autoOnOne: true }), 12 / 20));
  assert.ok(close(chanceToHit({ bonus: 5, defense: 15, adv: 'advantage', autoOnOne: true }), 1 - 81 / 400 + 1 / 400)); // max is 1 only on 1 and 1
  assert.ok(close(chanceToHit({ bonus: 5, defense: 15, adv: 'disadvantage', autoOnOne: true }), 121 / 400 + 39 / 400)); // min is 1: 39 of 400
  assert.equal(chanceToHit({ bonus: 3, defense: 40 }), 0);
  assert.ok(close(chanceToHit({ bonus: 3, defense: 2 }), 1));
  assert.ok(close(expectedDice([6, 6, 8]), 3.5 + 3.5 + 4.5));
});

test('recorder: a roll is paired with the next Defense check; own-team rolls, odd rolls and crit damage are left out and counted', () => {
  const [a, b, c] = [{ name: 'Ninja' }, { name: 'Mech' }, { name: 'Medic' }];
  const game = { players: [{ team: [a, b] }, { team: [c] }], control: null };
  const rec = createRecorder(game);
  rec.onAttackRoll({ roll: 12, bonus: 4, total: 16, advantageInfo: null }, a);
  rec.onDefense(c, 14); // hit; chance: 10..20 of 20 = 11/20
  rec.onDefense(c, 14); // a second check with no roll waiting: ignored
  rec.onAttackRoll({ roll: 3, bonus: 4, total: 7, advantageInfo: { type: 'advantage' } }, c);
  rec.onDefense(a, 9); // seat 1 misses with advantage; chance: max >= 5
  rec.onAttackRoll({ roll: 9, bonus: 2, total: 11, advantageInfo: null }, b);
  rec.onDefense(a, 10); // Mech at its own team (Self Destruct): left out
  rec.onAttackRoll({ roll: 9, bonus: 2, total: 99, advantageInfo: null }, a);
  rec.onDefense(c, 10); // the total does not add up: left out as a mismatch
  rec.onAttackRoll({ roll: 9, bonus: 2, total: 11, advantageInfo: null }, a);
  rec.onAttackRoll({ roll: 9, bonus: 2, total: 11, advantageInfo: null }, a); // the first never met a Defense check
  rec.onDefense({ name: 'Stranger' }, 10); // a target in no team
  rec.onDamage({ rolls: [3, 5], sides: [6, 6] }, false, false, a);
  rec.onDamage({ rolls: [6, 6], sides: [6, 6] }, true, false, a); // crit: maximum, not rolled
  rec.onDamage({ rolls: [], sides: [] }, false, false, a); // fixed damage: no dice
  rec.onDamage({ rolls: [2], sides: [4] }, false, false, null); // no roller
  rec.onAttackRoll({ roll: 9, bonus: 2, total: 11, advantageInfo: null }, a);
  rec.close(); // a move ended with a roll still waiting
  const out = rec.summary();
  assert.equal(out.sides[0].toHit, 1);
  assert.equal(out.sides[0].hits, 1);
  assert.ok(close(out.sides[0].expectedHits, 11 / 20));
  assert.equal(out.sides[1].toHit, 1);
  assert.equal(out.sides[1].hits, 0);
  assert.ok(close(out.sides[1].expectedHits, 1 - 16 / 400));
  assert.deepEqual([out.sides[0].damageRolls, out.sides[0].damageRolled, out.sides[0].damageExpected], [1, 8, 7]);
  assert.deepEqual(out.excluded, { ownTeam: 1, unknownSide: 0, foreign: 1, unpaired: 2, mismatch: 1, critDamage: 1, otherDamage: 1 });
});

test('recorder: a hero Hacker controls rolls for Hacker’s side', () => {
  const [hacker, stolen, x] = [{ name: 'Hacker' }, { name: 'Ninja' }, { name: 'Mech' }];
  const game = { players: [{ team: [hacker, x] }, { team: [stolen] }], control: { hackerSide: 0, hackerSlot: 0, heroSide: 1, heroSlot: 0 } };
  const rec = createRecorder(game);
  rec.onAttackRoll({ roll: 15, bonus: 0, total: 15, advantageInfo: null }, stolen);
  rec.onDefense(stolen, 10); // the stolen hero at its own team, for Hacker's side
  assert.equal(rec.summary().sides[0].toHit, 1);
  assert.equal(rec.summary().excluded.ownTeam, 0);
});

// A real battle: seat 0 goes first, its first hero acts first
function realBattle(gm, id, teams) {
  const game = setupBattle(gm, { gameId: id, teams });
  beginBattle(gm, game, { orders: teams, firstSide: 0 });
  return game;
}

test('in a real game: Ace’s natural 1 is an auto-hit, counted with its chance; a plain natural 1 misses', () => {
  const back = quiet();
  const gm = arenaManager();
  back();
  const restore = quiet();
  try {
    assert.equal(rollTap.state.effective, true);
    for (const [first, autoHit] of [['Ace', true], ['Ninja', false]]) {
      gm.games.clear();
      gm.playerGameMap.clear();
      const game = realBattle(gm, `tap-${first}`, [[first, 'Mech', 'Cleric'], ['Warden', 'Medic', 'Monk']]);
      const rec = createRecorder(game);
      const attacker = game.players[0].team[0];
      const target = game.players[1].team.find(h => h.name === 'Warden');
      utils.rig.value = 1;
      try {
        assert.equal(playMove(gm, game, 0, { type: 'focus', target: 'Warden' }).success, true);
        assert.equal(recording(rec, () => playMove(gm, game, 0, { type: 'attack' })).success, true);
      } finally {
        utils.rig.value = null;
      }
      const out = rec.summary();
      assert.equal(out.sides[0].toHit, 1, first);
      assert.equal(out.sides[0].hits, autoHit ? 1 : 0, first);
      const bonus = parseInt(attacker.modifiedAccuracy.replace('+', ''), 10) || 0;
      const want = chanceToHit({ bonus, defense: utils.calculateEffectiveDefense(target), autoOnOne: autoHit });
      assert.ok(close(out.sides[0].expectedHits, want), `${first}: ${out.sides[0].expectedHits} v ${want}`);
      assert.equal(out.excluded.mismatch, 0);
      assert.equal(out.excluded.unpaired, 0);
    }
  } finally {
    restore();
    gm.games.clear();
    gm.playerGameMap.clear();
  }
});

// playUnwrapped(jobs) -> Promise<{ effective, records }>: the jobs played in a fresh worker thread that loads
// gameManager.js BEFORE rollTap.js, so the engine keeps the real, unwrapped utils functions (state.effective false)
function playUnwrapped(jobs) {
  const { Worker } = require('worker_threads');
  const code = `
    const { workerData, parentPort } = require('worker_threads');
    console.log = () => {};
    console.warn = () => {};
    const B = workerData.backend;
    require(B + '/gameManager');
    const rollTap = require(B + '/bot/rollTap');
    const { arenaManager } = require(B + '/bot/arenaWorker');
    const { playGame } = require(B + '/bot/play');
    const { createBrain } = require(B + '/bot/brain');
    (async () => {
      const gm = arenaManager();
      const brain = createBrain({ heroes: require(B + '/heros.json'), tables: require(B + '/bot/tables.json') });
      const records = [];
      for (const { job, useBrain } of workerData.jobs) {
        gm.recordBattleLog = !!job.logged;
        records.push(await playGame(gm, job, { brain: useBrain ? brain : null }));
        gm.games.clear();
        gm.playerGameMap.clear();
      }
      parentPort.postMessage({ effective: rollTap.state.effective, records });
    })().catch(err => parentPort.postMessage({ error: String(err && err.stack || err) }));
  `;
  return new Promise((resolve, reject) => {
    const worker = new Worker(code, { eval: true, workerData: { backend: path.join(__dirname, '..'), jobs } });
    worker.once('message', message => {
      worker.terminate();
      if (message.error) reject(new Error(message.error));
      else resolve(message);
    });
    worker.once('error', reject);
  });
}

// Plays `moves` for seat 0 of a fresh battle (seat 0 first), the last one recorded with every d20 rigged to `d20`;
// returns the recorder's summary
function recordOne(gm, id, teams, moves, d20, prepare = () => {}) {
  gm.games.clear();
  gm.playerGameMap.clear();
  const game = realBattle(gm, id, teams);
  prepare(game);
  const rec = createRecorder(game);
  utils.rig.value = d20;
  try {
    moves.forEach((move, i) => {
      const play = () => playMove(gm, game, 0, move);
      const result = i === moves.length - 1 ? recording(rec, play) : play();
      assert.equal(result.success, true, `${move.type}: ${result.error}`);
    });
  } finally {
    utils.rig.value = null;
    gm.games.clear();
    gm.playerGameMap.clear();
  }
  return rec.summary();
}

test('Arcane Archer’s Arcane Arrows dice are credited to Arcane Archer’s side, not left out', () => {
  const back = quiet();
  const gm = arenaManager();
  try {
    const out = recordOne(gm, 'tap-arcane', [['Arcane Archer', 'Mech', 'Cleric'], ['Warden', 'Medic', 'Barbarian']],
      [{ type: 'focus', target: 'Warden' }, { type: 'attack' }], 15, game => {
        // A mark as if Arcane Archer had already damaged Warden
        const archer = game.players[0].team[0];
        const warden = game.players[1].team.find(h => h.name === 'Warden');
        archer.damagedEnemyIds = [...(archer.damagedEnemyIds || []), warden.id];
      });
    assert.equal(out.sides[0].toHit, 1);
    assert.equal(out.sides[0].hits, 1);
    assert.equal(out.sides[0].damageRolls, 2, 'the 1D4 attack and the 1D4 Arcane Arrows bonus');
    assert.equal(out.sides[0].damageExpected, 5);
    assert.equal(out.excluded.otherDamage, 0);
  } finally {
    back();
  }
});

test('Declare War: the attack Diplomat orders Ace to make gets no Ace Up The Sleeve auto-hit (fails if processDiplomatAbility is renamed)', () => {
  const GameManager = require('../gameManager');
  assert.equal(typeof GameManager.prototype.processDiplomatAbility, 'function',
    'bot/rollTap.js finds the Declare War attack by this engine function name: update it there too');
  const back = quiet();
  const gm = arenaManager();
  try {
    // Every d20 a 1: Ace's natural 1 +2 misses Warden (Defense 11). With the name check broken the recorder would
    // expect an auto-hit (total 999) and file the roll as a mismatch.
    let game = null;
    const out = recordOne(gm, 'tap-declare', [['Diplomat', 'Ace', 'Cleric'], ['Warden', 'Medic', 'Barbarian']],
      [{ type: 'focus', target: 'Warden' }, { type: 'ability', index: 0 }], 1, g => {
        game = g;
        delete g.players[0].team[0].statusEffects.silenced; // First Pick Disadvantage would block the ability
      });
    assert.equal(out.excluded.mismatch, 0);
    // Ace is Diplomat's only neighbour, so it attacks twice (balance pass 3)
    assert.equal(out.sides[0].toHit, 2, 'Ace’s two ordered attacks');
    assert.equal(out.sides[0].hits, 0);
    const ace = game.players[0].team[1];
    const warden = game.players[1].team.find(h => h.name === 'Warden');
    const bonus = parseInt(String(ace.modifiedAccuracy).replace('+', ''), 10) || 0;
    const want = chanceToHit({ bonus, defense: utils.calculateEffectiveDefense(warden) });
    assert.ok(close(out.sides[0].expectedHits, 2 * want), `${out.sides[0].expectedHits} v ${2 * want}`);
  } finally {
    back();
  }
});

test('a game plays out identically on the unwrapped engine and with roll recording on (same seed, same winner, same turns)', async () => {
  const back = quiet();
  const gm = arenaManager();
  const brain = createBrain({ heroes, tables: require('../bot/tables.json') });
  try {
    const jobs = jobsFor('luck', { games: 6 });
    const cases = [
      // quick routine both seats, five seeds
      ...jobs.slice(0, 5).map(j => ({ job: { ...j, sides: j.sides.map(s => ({ ...s, battle: 'fast', dial: null })), orders: 'draw' }, brain: null })),
      // the look-ahead brain (a cheap level) in both seats: its tries must leave no trace in the recording
      { job: { ...jobs[5], sides: jobs[5].sides.map(s => ({ ...s, dial: { ...DIAL_LEVELS[3] } })) }, brain }
    ];
    // A quick-routine game with Arcane Archer in it, so the Arcane Arrows wrapper (rollTap.js wrapBonusRoll) is on
    // the path: the first deal seed that draws Arcane Archer
    const names = gm.heroes.map(h => h.name);
    let archerSeed = 1;
    while (!drawTeams(names, createRng(archerSeed)).flat().includes('Arcane Archer')) archerSeed++;
    cases.push({ job: { ...cases[0].job, gameNo: 90, pairNo: 45, seed: 777, dealSeed: archerSeed }, brain: null });
    const unwrapped = await playUnwrapped(cases.map(({ job, brain: b }) => ({ job: { ...job, rolls: false }, useBrain: !!b })));
    assert.equal(unwrapped.effective, false, 'the worker engine runs on the unwrapped functions');
    // Counts the Arcane Arrows bonus rolls made while a recorder is on (the spy sits over rollTap's wrapper)
    const GameManager = require('../gameManager');
    const inner = GameManager.prototype.rollArcaneArrowsBonus;
    let bonusRolls = 0;
    GameManager.prototype.rollArcaneArrowsBonus = function spy() {
      const bonus = inner.apply(this, arguments);
      if (rollTap.state.recorder && bonus > 0) bonusRolls++;
      return bonus;
    };
    let recordedRolls = 0;
    try {
      for (const [k, { job, brain: b }] of cases.entries()) {
        gm.recordBattleLog = !!job.logged;
        const on = await playGame(gm, { ...job, rolls: true }, { brain: b });
        gm.games.clear();
        gm.playerGameMap.clear();
        const off = unwrapped.records[k];
        assert.equal(off.status === 'error', false, `game ${job.gameNo}: ${off.error && off.error.message}`);
        assert.equal(on.status, off.status, `game ${job.gameNo}`);
        assert.equal(on.winner, off.winner, `game ${job.gameNo}`);
        assert.equal(on.turns, off.turns, `game ${job.gameNo}`);
        assert.deepEqual(on.moves, off.moves, `game ${job.gameNo}`);
        assert.deepEqual(on.teams, off.teams);
        assert.equal('rolls' in off, false, 'no rolls field without recording');
        const ex = on.rolls.excluded;
        assert.deepEqual([ex.foreign, ex.unpaired, ex.mismatch], [0, 0, 0], `game ${job.gameNo}: ${JSON.stringify(ex)}`);
        on.rolls.sides.forEach(s => {
          assert.ok(s.hits <= s.toHit && s.expectedHits >= 0 && s.expectedHits <= s.toHit);
          recordedRolls += s.toHit;
        });
      }
    } finally {
      GameManager.prototype.rollArcaneArrowsBonus = inner;
    }
    assert.ok(recordedRolls > 20, `rolls were recorded (${recordedRolls})`);
    assert.ok(bonusRolls > 0, 'an Arcane Arrows bonus was rolled with recording on');
  } finally {
    back();
    gm.games.clear();
    gm.playerGameMap.clear();
  }
});

test('the worker handles a luck job: its record carries the rolls', async () => {
  const back = quiet();
  const gm = arenaManager();
  try {
    const [job] = jobsFor('luck', { games: 2 });
    const quick = { ...job, sides: job.sides.map(s => ({ ...s, battle: 'fast', dial: null })), orders: 'draw' };
    const record = await handleJob(gm, null, quick);
    assert.equal(record.status === 'done' || record.status === 'unfinished', true);
    assert.equal(record.rolls.sides.length, 2);
  } finally {
    back();
  }
});

// A luck record: per seat [toHit, hits, expectedHits, damageRolls, damageRolled, damageExpected]
function luckRec(gameNo, winner, seat0, seat1, over = {}) {
  const side = ([toHit, hits, expectedHits, damageRolls = 0, damageRolled = 0, damageExpected = 0]) =>
    ({ toHit, hits, expectedHits, damageRolls, damageRolled, damageExpected });
  return {
    run: 'luck', match: 'full', gameNo, pairNo: Math.floor(gameNo / 2), seed: 100001 + gameNo, kind: 'battle',
    teams: [['A', 'B', 'C'], ['D', 'E', 'F']], firstSide: gameNo % 2, status: 'done', winner, turns: 10,
    rolls: { sides: [side(seat0), side(seat1)], excluded: { ownTeam: 1, unknownSide: 0, foreign: 0, unpaired: 0, mismatch: 0, critDamage: 2, otherDamage: 0 } },
    ...over
  };
}

test('luck score: hits minus expected hits, damage rolled minus expected, per seat', () => {
  const luck = luckOf(luckRec(0, 0, [10, 8, 6.5, 6, 30, 27], [12, 5, 7.25, 4, 10, 14]));
  assert.deepEqual(luck.hit, [1.5, -2.25]);
  assert.deepEqual(luck.damage, [3, -4]);
  assert.equal(luckOf({ rolls: null }), null);
});

test('luck summary: miss rate, luckier side, four equal bands, upsets with the fair ratings, and a plain verdict', () => {
  const records = [
    luckRec(0, 0, [10, 8, 6, 0, 0, 0], [10, 6, 6]), // luck +2 v 0, gap 2: luckier seat 0 won
    luckRec(1, 0, [10, 7, 6], [10, 6, 6]), // +1 v 0, gap 1: luckier won
    luckRec(2, 1, [10, 9, 6], [10, 6, 6]), // +3 v 0, gap 3: luckier lost
    luckRec(3, 1, [10, 6, 6], [10, 10, 6]), // 0 v +4, gap 4: luckier won
    luckRec(4, 0, [10, 6, 6], [10, 6, 6]), // equal luck: left out of the luckier rate
    luckRec(5, null, [10, 6, 6], [10, 6, 6], { status: 'unfinished' }) // left out entirely
  ];
  const fit = { strengths: { A: 1, B: 0, C: 0, D: 0, E: 0, F: 0 }, first: 0 }; // seat 0 is always the favourite
  const L = luckSummary(records, fit);
  assert.equal(L.games, 5);
  assert.equal(L.toHit, 100);
  assert.equal(L.hits, 8 + 6 + 7 + 6 + 9 + 6 + 6 + 10 + 6 + 6);
  assert.ok(close(L.missRate, 1 - L.hits / 100));
  assert.ok(close(L.expectedMissRate, 0.4));
  assert.equal(L.luckier.games, 4);
  assert.equal(L.luckier.even, 1);
  // pair units: pair 0 (games 0, 1) = 1, pair 1 (games 2, 3) = 0.5 -> 0.75
  assert.ok(close(L.luckier.winRate, 0.75));
  assert.deepEqual(L.bands.map(b => [b.from, b.to, b.games, b.winRate]), [[1, 1, 1, 1], [2, 2, 1, 1], [3, 3, 1, 0], [4, 4, 1, 1]]);
  // Upsets: seat 1 (the underdog) won games 2 and 3 of 5; it was luckier only in game 3
  assert.equal(L.upsets.games, 5);
  assert.equal(L.upsets.underdogWins, 2);
  assert.equal(L.upsets.luckierShare, 0.5);
  assert.equal(L.excluded.ownTeam, 6, 'excluded counts summed over every record');
  assert.equal(L.excluded.critDamage, 12);
  assert.match(L.verdict, /Dice luck decides a lot of games: the side that hit more often than expected won 75% of games\. The weaker team won .*%/);
  assert.equal(luckSummary([luckRec(0, 0, [1, 1, 1], [1, 1, 1], { rolls: undefined })], fit), null, 'no rolls: no summary');
  assert.equal(luckSummary(records, null).upsets, null, 'no fit: no upsets');
});

test('replay agreement: share of pairs the same side won twice, and the rough favourite figure', () => {
  const g = (gameNo, winner, over = {}) => ({ run: 'report', match: 'full', gameNo, pairNo: Math.floor(gameNo / 2), status: 'done', winner, ...over });
  const records = [
    g(0, 0), g(1, 0), // same
    g(2, 1), g(3, 1), // same
    g(4, 0), g(5, 1), // split
    g(6, 'tie'), g(7, 0), // a tie: left out, counted
    g(8, 0), g(9, null, { status: 'error' }), // one finished game: left out
    g(10, 1), g(11, 1) // same
  ];
  const r = replayAgreement(records);
  assert.equal(r.pairs, 4);
  assert.equal(r.ties, 1);
  assert.equal(r.agreement, 0.75);
  assert.ok(close(r.favoured, (1 + Math.sqrt(0.5)) / 2));
  assert.ok(close(r.favoured ** 2 + (1 - r.favoured) ** 2, 0.75));
  assert.equal(favouredFrom(0.5), 0.5);
  assert.equal(favouredFrom(0.3), 0.5);
  assert.equal(favouredFrom(1), 1);
  assert.ok(close(favouredFrom(0.82), 0.9));
});

test('skill edges: from the sanity stamp (quick routine, tutorial) and draftcheck, each optional', () => {
  const stamp = { codeVersion: 'abc', date: 'd', results: [{ match: 'fast', winRate: 0.77, margin: 0.04, games: 400 }, { match: 'tutorial', winRate: 0.67, margin: 0.05, games: 398 }] };
  const draft = { codeVersion: 'abc+t1', date: 'e', winRate: 0.65, margin: 0.05, games: 399 };
  assert.deepEqual(skillEdges(stamp, draft).map(e => e.winRate), [0.77, 0.67, 0.65]);
  assert.deepEqual(skillEdges(null, null), []);
  assert.equal(skillEdges(null, draft).length, 1);
  // The bot v2 draftcheck: one edge per match, team drafter v the strength list, then v random
  const v2 = {
    codeVersion: 'def+t2', date: 'f', passed: true, goalMet: false,
    results: [{ match: 'team v tables', games: 798, winRate: 0.56, margin: 0.03 }, { match: 'team v random', games: 400, winRate: 0.7, margin: 0.04 }]
  };
  const edges = skillEdges(stamp, v2);
  assert.deepEqual(edges.map(e => e.winRate), [0.77, 0.67, 0.56, 0.7]);
  assert.deepEqual(edges.slice(2).map(e => e.label), ['Team drafter v strength-list drafter', 'Team drafter v drafting at random']);
  assert.deepEqual(edges.slice(2).map(e => [e.games, e.margin, e.codeVersion, e.date]), [[798, 0.03, 'def+t2', 'f'], [400, 0.04, 'def+t2', 'f']]);
});

test('luck run: 1,000 paired games by default from seed 100001, FULL brain both seats, every roll saved', () => {
  const jobs = jobsFor('luck', {});
  assert.equal(jobs.length, 1000);
  jobs.forEach((job, gameNo) => {
    assert.equal(job.run, 'luck');
    assert.equal(job.kind, 'battle');
    assert.equal(job.orders, 'brain');
    assert.equal(job.rolls, true);
    assert.equal(job.seed, 100001 + gameNo);
    assert.equal(job.dealSeed, dealSeedOf(100001, Math.floor(gameNo / 2)));
    assert.equal(job.firstSide, gameNo % 2);
    job.sides.forEach(s => { assert.equal(s.battle, 'brain'); assert.deepEqual(s.dial, FULL); assert.equal(s.draft, 'random'); });
  });
  assert.equal(jobsFor('luck', { games: 20, seed: 7 }).length, 20);
  assert.equal(jobsFor('luck', { games: 20, seed: 7 })[0].seed, 7);
  assert.throws(() => jobsFor('luck', { games: 3 }), /even/);
  assert.equal(replayCommand('luck', { seed: 100001, games: 1000 }, 12), 'node bot/arena.js luck --seed 100001 --games 1000 --only 12');
  assert.equal(parseArgs(['luck']).seed, null, 'the run picks its own default seed');
});

test('luck run gate: refuses uncommitted code, needs no sanity stamp; a stopped run resumes', () => {
  const root = tempDir();
  try {
    assert.throws(() => checkGates('luck', { version: 'abc1234-dirty', outRoot: root }), err => err.refusal === true);
    assert.doesNotThrow(() => checkGates('luck', { version: 'abc1234', outRoot: root }));
    const dir = path.join(root, 'luck');
    const meta = { run: 'luck', seed: 100001, games: 1000, codeVersion: 'abc1234', startedAt: 'then' };
    prepareRun(dir, meta);
    fs.appendFileSync(path.join(dir, 'results.jsonl'), JSON.stringify(luckRec(0, 0, [1, 1, 1], [1, 1, 1])) + '\n');
    const again = prepareRun(dir, { ...meta, startedAt: 'now' });
    assert.equal(again.resumed, true);
    assert.equal(again.done.size, 1);
    assert.equal(jobsFor('luck', {}).filter(j => !again.done.has(j.gameNo))[0].gameNo, 1);
    assert.throws(() => prepareRun(dir, { ...meta, codeVersion: 'def5678' }), /--fresh/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Report-run records for the report tests: random-looking teams of real heroes
function reportRecs(n) {
  const names = heroes.filter(h => !h.disabled).map(h => h.name);
  return Array.from({ length: n }, (_, gameNo) => {
    const pair = Math.floor(gameNo / 2);
    const pick = k => names[(pair * 7 + k * 5) % names.length];
    return {
      run: 'report', match: 'full', gameNo, pairNo: pair, seed: 1 + gameNo, kind: 'battle',
      teams: [[pick(0), pick(1), pick(2)], [pick(3), pick(4), pick(5)]], firstSide: gameNo % 2,
      status: 'done', winner: (gameNo * 13) % 3 === 0 ? 1 : 0, turns: 12, error: null,
      moves: [{}, {}], brain: { decisions: 0, tries: 0, tryErrors: 0, realRefusals: 0, ms: 0 }, log: null
    };
  });
}

test('luck run end to end (stand-in games): results saved in luck/, the report rebuilt with the luck section, tables untouched', async () => {
  const root = tempDir();
  const back = quiet();
  const exitCode = process.exitCode;
  const tablesFile = path.join(__dirname, '..', 'bot', 'tables.json');
  const before = fs.readFileSync(tablesFile, 'utf8');
  try {
    const reportDir = path.join(root, 'report');
    fs.mkdirSync(reportDir);
    fs.writeFileSync(path.join(reportDir, 'meta.json'), JSON.stringify({ run: 'report', seed: 1, games: 40, codeVersion: 'abc1234' }));
    fs.writeFileSync(path.join(reportDir, 'results.jsonl'), reportRecs(40).map(r => JSON.stringify(r) + '\n').join(''));
    // Stand-in for the workers: each job comes back as a luck record with made-up rolls
    const runner = async (list, opts, onRecord) => {
      for (const job of list) onRecord(luckRec(job.gameNo, job.gameNo % 3 === 0 ? 1 : 0, [10, 7, 6.5, 5, 20, 22], [10, 6, 6.5, 5, 25, 22]));
    };
    await runLong(parseArgs(['luck', '--games', '8', '--workers', '1']), { outRoot: root, codeVersion: 'abc1234', runner, signals: false });
    const saved = fs.readFileSync(path.join(root, 'luck', 'results.jsonl'), 'utf8').split('\n').filter(Boolean);
    assert.equal(saved.length, 8);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'luck', 'meta.json'), 'utf8')).seed, 100001);
    const html = fs.readFileSync(path.join(reportDir, 'report.html'), 'utf8');
    assert.match(html, /<h2>Luck<\/h2>/);
    assert.match(html, /Misses \(8 games with every roll saved\)/);
    assert.match(html, /<h2>Team shapes<\/h2>/);
    assert.equal(fs.readFileSync(tablesFile, 'utf8'), before);
  } finally {
    back();
    process.exitCode = exitCode;
    if (fs.readFileSync(tablesFile, 'utf8') !== before) fs.writeFileSync(tablesFile, before);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the report still renders with no luck run and no roles file: heroes under "none", and how to run the rest', () => {
  const root = tempDir();
  try {
    const dir = path.join(root, 'report');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ run: 'report', seed: 1, games: 40, codeVersion: 'abc1234' }));
    fs.writeFileSync(path.join(dir, 'results.jsonl'), reportRecs(40).map(r => JSON.stringify(r) + '\n').join(''));
    const { report } = writeReport(dir, { tablesFile: null, outRoot: root, rolesFile: path.join(root, 'no-roles.json') });
    assert.equal(report.meta.codeVersion, 'abc1234', 'labelled with the code the games were played on');
    assert.equal(report.luck.run, null);
    assert.ok(report.missingRoles.length > 0);
    assert.deepEqual(report.roles.map(r => r.role), ['none']);
    const html = fs.readFileSync(path.join(dir, 'report.html'), 'utf8');
    assert.match(html, /counted under role “none”/);
    assert.match(html, /Misses are not measured yet\. From the backend folder run <code>node bot\/arena\.js luck<\/code>/);
    assert.match(html, /Same team won both games of a pair/);
    assert.doesNotMatch(html, /https?:\/\//, 'still links to nothing outside');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a luck folder: not finished while games are missing (never --fresh); "no usable games" only for a complete run', () => {
  const root = tempDir();
  try {
    const dir = path.join(root, 'report');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'results.jsonl'), reportRecs(10).map(r => JSON.stringify(r) + '\n').join(''));
    const html = () => fs.readFileSync(path.join(dir, 'report.html'), 'utf8');
    const luckDir = path.join(root, 'luck');
    fs.mkdirSync(luckDir);
    const meta = games => fs.writeFileSync(path.join(luckDir, 'meta.json'), JSON.stringify({ run: 'luck', seed: 100001, games, codeVersion: 'abc1234' }));
    // Started, nothing saved yet
    meta(1000);
    writeReport(dir, { tablesFile: null, outRoot: root });
    assert.match(html(), /The luck run is not finished: 0 of 1,000 games saved, none of them usable yet/);
    assert.doesNotMatch(html(), /--fresh|produced no usable games|Misses are not measured yet/);
    // Two games saved, none finished with its rolls: still not finished
    const broken = luckRec(0, null, [1, 1, 1], [1, 1, 1], { status: 'error', rolls: null });
    const noRolls = luckRec(1, 0, [1, 1, 1], [1, 1, 1], { rolls: undefined });
    fs.writeFileSync(path.join(luckDir, 'results.jsonl'), [broken, noRolls].map(r => JSON.stringify(r) + '\n').join(''));
    writeReport(dir, { tablesFile: null, outRoot: root });
    assert.match(html(), /The luck run is not finished: 2 of 1,000 games saved/);
    assert.doesNotMatch(html(), /--fresh/);
    // The same two games are the whole run: complete, and none usable
    meta(2);
    const { report } = writeReport(dir, { tablesFile: null, outRoot: root });
    assert.equal(report.luck.run.saved, 2);
    assert.equal(report.luck.run.summary, null);
    assert.match(html(), /The luck run produced no usable games: 2 games were saved/);
    assert.doesNotMatch(html(), /Misses are not measured yet|is not finished/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('summarize with luck records but no report games still renders', () => {
  const report = summarize([], { luck: { records: [luckRec(0, 0, [10, 7, 6], [10, 6, 6])], meta: { games: 1000, codeVersion: 'x' } } });
  const html = renderHtml(report);
  assert.match(html, /The luck run is not finished: 1 of 1,000 games saved/);
});
