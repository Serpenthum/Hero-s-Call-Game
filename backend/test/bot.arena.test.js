// Arena runner (spec "Arena runner"): command-line flags, the code version stamp, and a worker thread that
// answers 'ready' and plays one speed-style job into a Record.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const { parseArgs, defaultSeed, codeVersion, versionOf, jobsFor, replayCommand, draftcheckResult } = require('../bot/arena');
const { FULL, V2_PLAY } = require('../bot/brain');

test('parseArgs: defaults', () => {
  assert.deepEqual(parseArgs(['speed']), {
    run: 'speed', games: null, seed: null, workers: Math.max(1, os.cpus().length - 1),
    fresh: false, only: null, a: null, b: null, gameTimeoutMin: 20
  });
});

// Made-up draftcheck records: `pairs` pairs of `match`, the team drafter (seat gameNo % 2) winning both games of
// the first `won` pairs and losing both of the rest. 1,000 pairs give a margin of about 0.03.
const draftRecords = (match, won, pairs = 1000) => {
  const records = [];
  for (let k = 0; k < pairs; k++) {
    for (const gameNo of [2 * k, 2 * k + 1]) {
      const team = gameNo % 2;
      records.push({ match, gameNo, pairNo: k, status: 'done', winner: k < won ? team : 1 - team });
    }
  }
  return records;
};

test('draftcheckResult: one result per match; passed on win rate v the strength list - margin > 50%, goal met at 60%', () => {
  const resultAt = won => draftcheckResult([...draftRecords('team v tables', won), ...draftRecords('team v random', 140, 200)],
    { codeVersion: 'abc1234+t00000000', date: 'd' });
  const near = (x, y, tol) => Math.abs(x - y) < tol;

  const clear = resultAt(560); // 0.56 +- 0.03: clearly better, short of the goal
  assert.equal(clear.codeVersion, 'abc1234+t00000000');
  assert.equal(clear.date, 'd');
  assert.deepEqual(clear.results.map(r => r.match), ['team v tables', 'team v random']);
  assert.deepEqual(Object.keys(clear.results[0]).sort(), ['games', 'margin', 'match', 'winRate']);
  assert.ok(near(clear.results[0].winRate, 0.56, 1e-9));
  assert.ok(near(clear.results[0].margin, 0.03, 0.005), `margin ${clear.results[0].margin}`);
  assert.equal(clear.results[0].games, 2000);
  assert.ok(near(clear.results[1].winRate, 0.7, 1e-9));
  assert.equal(clear.results[1].games, 400);
  assert.equal(clear.passed, true);
  assert.equal(clear.goalMet, false);

  const goal = resultAt(620); // 0.62 +- 0.03
  assert.ok(near(goal.results[0].winRate, 0.62, 1e-9));
  assert.ok(near(goal.results[0].margin, 0.03, 0.005));
  assert.equal(goal.passed, true);
  assert.equal(goal.goalMet, true);

  const within = resultAt(520); // 0.52 +- 0.03 reaches 50%: not clearly better
  assert.ok(near(within.results[0].winRate, 0.52, 1e-9));
  assert.ok(near(within.results[0].margin, 0.03, 0.005));
  assert.equal(within.passed, false);
  assert.equal(within.goalMet, false);

  // Only the strength-list match decides: a strong showing v random alone does not pass
  const randomOnly = draftcheckResult(draftRecords('team v random', 200, 200), { codeVersion: 'x', date: 'd' });
  assert.equal(randomOnly.results[0].games, 0);
  assert.equal(randomOnly.passed, false);
  assert.equal(randomOnly.goalMet, false);
});

test('defaultSeed: luck starts at 100001 (fresh games), every other run at 1', () => {
  assert.equal(defaultSeed('luck'), 100001);
  ['speed', 'versus', 'sanity', 'report', 'draftcheck', 'dial'].forEach(run => assert.equal(defaultSeed(run), 1));
  assert.equal(jobsFor('luck', { games: 2 })[0].seed, 100001);
  assert.equal(jobsFor('report', { games: 2 })[0].seed, 1);
});

test('parseArgs: every flag', () => {
  const args = parseArgs([
    'report', '--games', '40', '--seed', '7', '--workers', '3', '--fresh', '--only', '5',
    '--a', '{"tries":64,"slip":0}', '--b', '{"tries":8,"slip":0.2,"earlyStop":true}', '--game-timeout-min', '45'
  ]);
  assert.deepEqual(args, {
    run: 'report', games: 40, seed: 7, workers: 3, fresh: true, only: 5,
    a: { tries: 64, slip: 0 }, b: { tries: 8, slip: 0.2, earlyStop: true }, gameTimeoutMin: 45
  });
});

test('parseArgs: unknown flags and bad numbers are refused', () => {
  assert.throws(() => parseArgs(['speed', '--fast']), /Unknown flag/);
  assert.throws(() => parseArgs(['speed', '--games', 'many']), /whole number/);
});

test('parseArgs: --play-a / --play-b build FULL dials with play options; unknown names and doubled seats are refused', () => {
  const args = parseArgs(['versus', '--play-a', 'focus,ally', '--play-b', 'none']);
  assert.deepEqual(args.a.play, { focus: 'danger', ally: 'best' });
  assert.deepEqual(args.b.play, {});
  assert.deepEqual(args.a, { tries: 256, slip: 0, earlyStop: true, play: { focus: 'danger', ally: 'best' } });
  assert.deepEqual(parseArgs(['versus', '--play-a', 'focus,ally,special,lines']).a.play,
    { focus: 'danger', ally: 'best', special: 'timed', lines: true });
  // Same dial as the JSON flag would give, so a --play-a game replays from its --a JSON
  assert.deepEqual(parseArgs(['versus', '--play-a', 'focus']).a,
    parseArgs(['versus', '--a', '{"tries":256,"slip":0,"earlyStop":true,"play":{"focus":"danger"}}']).a);
  assert.throws(() => parseArgs(['versus', '--play-a', 'wings']), /unknown play option/);
  assert.throws(() => parseArgs(['versus', '--play-a']), /needs a list/);
  assert.throws(() => parseArgs(['versus', '--a', '{"tries":4,"slip":0}', '--play-a', 'focus']), /set twice/);
  // --a / --b still work alongside the other seat's --play flag
  const mixed = parseArgs(['versus', '--a', '{"tries":4,"slip":0}', '--play-b', 'focus']);
  assert.deepEqual(mixed.a, { tries: 4, slip: 0 });
  assert.deepEqual(mixed.b.play, { focus: 'danger' });
  assert.equal(replayCommand('versus', { seed: 1, games: 8, a: args.a, b: args.b }, 3),
    `node bot/arena.js versus --seed 1 --games 8 --a '{"tries":256,"slip":0,"earlyStop":true,"play":{"focus":"danger","ally":"best"}}' ` +
    `--b '{"tries":256,"slip":0,"earlyStop":true,"play":{}}' --only 3`);
});

test('parseArgs: the play option bind sets bind: special on its seat only (Task 4b); FULL keeps no bind', () => {
  const args = parseArgs(['versus', '--play-a', 'focus,ally,special,bind', '--play-b', 'focus,ally,special']);
  assert.equal(args.a.play.bind, 'special');
  assert.equal(args.b.play.bind, undefined);
  assert.deepEqual(args.a.play, { focus: 'danger', ally: 'best', special: 'timed', bind: 'special' });
  assert.equal('play' in FULL, false); // FULL plays the old play (Task 6c): no play options at all, so no bind
  assert.equal('bind' in V2_PLAY, false);
});

test('parseArgs: --tries / --tries-a / --tries-b replace tries in the versus dials; mixes, 0 and other runs are refused', () => {
  const both = parseArgs(['versus', '--tries', '128', '--play-a', 'focus', '--play-b', 'none']);
  assert.equal(both.a.tries, 128);
  assert.equal(both.b.tries, 128);
  assert.deepEqual(both.a.play, { focus: 'danger' });
  assert.deepEqual(both.b.play, {});
  for (const dial of [both.a, both.b]) {
    assert.equal(dial.slip, 0);
    assert.equal(dial.earlyStop, true);
  }
  const split = parseArgs(['versus', '--play-a', 'focus', '--play-b', 'focus', '--tries-a', '128', '--tries-b', '256']);
  assert.equal(split.a.tries, 128);
  assert.equal(split.b.tries, 256);
  // Only tries flags: each seat is FULL (the old play: no play key, no v2 option) with those tries
  assert.deepEqual(parseArgs(['versus', '--tries', '64']).a, { tries: 64, slip: 0, earlyStop: true });
  assert.deepEqual(parseArgs(['versus', '--tries', '64']).b, { tries: 64, slip: 0, earlyStop: true });
  const only128 = parseArgs(['versus', '--tries', '128']);
  for (const dial of [only128.a, only128.b]) {
    assert.equal(dial.tries, 128);
    assert.equal('play' in dial, false, 'no v2 option');
  }
  assert.notEqual(only128.a, FULL);
  // A seat set by --a keeps its own dial, with the new tries
  assert.deepEqual(parseArgs(['versus', '--a', '{"tries":4,"slip":0.2}', '--tries-a', '16']).a, { tries: 16, slip: 0.2 });
  // The replay command carries the replaced tries
  assert.match(replayCommand('versus', { seed: 1, games: 8, a: both.a, b: both.b }, 0),
    /--a '\{"tries":128,"slip":0,"earlyStop":true,"play":\{"focus":"danger"\}\}' --b '\{"tries":128,/);
  assert.throws(() => parseArgs(['versus', '--tries', '128', '--tries-a', '64']), /--tries sets both seats/);
  assert.throws(() => parseArgs(['versus', '--tries', '0']), /at least 1/);
  assert.throws(() => parseArgs(['report', '--tries', '128']), /versus only/);
});

test('parseArgs: with FULL on the old play, --play-a focus,ally,special is the v2 set and --play-b none has no v2 option', () => {
  assert.equal('play' in FULL, false);
  const args = parseArgs(['versus', '--play-a', 'focus,ally,special', '--play-b', 'none']);
  assert.deepEqual(args.a.play, V2_PLAY);
  assert.deepEqual(args.a, { tries: 256, slip: 0, earlyStop: true, play: { focus: 'danger', ally: 'best', special: 'timed' } });
  assert.deepEqual(args.b.play, {});
  assert.deepEqual(args.b, { tries: 256, slip: 0, earlyStop: true, play: {} });
  const focus = parseArgs(['versus', '--play-b', 'focus']);
  assert.deepEqual(focus.b.play, { focus: 'danger' });
  assert.equal('play' in FULL, false, 'FULL itself is untouched');
});

test('codeVersion: short commit, maybe -dirty', () => {
  assert.match(codeVersion(), /^[0-9a-f]{7,}(-dirty)?$/);
});

test('codeVersion: without tables, an uncommitted tables.json or teamModel.json does not make the code dirty', () => {
  const TABLES = 'backend/bot/tables.json';
  const MODEL = 'backend/bot/teamModel.json';
  assert.equal(versionOf('abc1234', [MODEL], { withTables: false }), 'abc1234');
  assert.equal(versionOf('abc1234', [TABLES, MODEL], { withTables: false }), 'abc1234');
  assert.equal(versionOf('abc1234', [MODEL, 'backend/bot/brain.js'], { withTables: false }), 'abc1234-dirty');
  assert.equal(versionOf('abc1234', [MODEL]), 'abc1234-dirty', 'with the tables counted, the model counts too');
  assert.equal(versionOf('abc1234', []), 'abc1234');
});

// Rejects after `ms` instead of hanging when the worker never answers
function withTimeout(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`worker gave no ${what} within ${ms / 1000} s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const WORKER_WAIT_MS = 60000;

// Sends `message` (if any) and resolves with the worker's next message of `type`
function nextMessage(worker, type, message) {
  let onMessage;
  let onError;
  const answer = new Promise((resolve, reject) => {
    onMessage = (msg) => {
      if (!msg || msg.type !== type) return;
      resolve(msg);
    };
    onError = reject;
    worker.on('message', onMessage);
    worker.once('error', onError);
    if (message) worker.postMessage(message);
  });
  return withTimeout(answer, WORKER_WAIT_MS, `'${type}'`).finally(() => {
    worker.off('message', onMessage);
    worker.off('error', onError);
  });
}

test('worker: ready, then a speed-style job comes back as a record, then it stops', async () => {
  const worker = new Worker(path.join(__dirname, '..', 'bot', 'arenaWorker.js'));
  const exited = new Promise(resolve => worker.once('exit', resolve));
  try {
    await nextMessage(worker, 'ready', { type: 'init' });

    const job = jobsFor('speed', { seed: 1, games: 1 })[0];
    assert.deepEqual(job.sides.map(s => s.battle), ['random', 'random']);
    assert.equal(job.orders, 'draw');
    assert.equal(job.logged, false);

    const { record } = await nextMessage(worker, 'result', { type: 'job', job });
    assert.ok(['done', 'unfinished', 'error'].includes(record.status), `status ${record.status}`);
    assert.equal(record.gameNo, job.gameNo);
    assert.equal(record.seed, job.seed);
    assert.equal(record.teams.length, 2);
    record.teams.forEach(team => {
      assert.equal(team.length, 3);
      team.forEach(name => assert.equal(typeof name, 'string'));
    });
    assert.equal(new Set(record.teams.flat()).size, 6);

    worker.postMessage({ type: 'stop' });
    assert.equal(await withTimeout(exited, WORKER_WAIT_MS, 'exit'), 0);
  } finally {
    await worker.terminate();
  }
});

// ---- --bot judge (self-taught bot Task 9) ----
const fs = require('fs');
const {
  runLong, sanityStamp, checkGates, checkJudgeModel, judgeDialOf, JUDGE_SANITY_MATCHES, JUDGE_PASS_MARKS
} = require('../bot/arena');
const { JUDGE_TRIES } = require('../bot/judgeBrain');

const isJudge = (side, dial) => side.battle === 'brain' && side.dial && side.dial.judge === dial.judge &&
  side.dial.tries === dial.tries && side.dial.depth === dial.depth && side.dial.slip === 0 && side.dial.earlyStop === true;
const isFull = side => side.battle === 'brain' && side.dial && side.dial.judge === undefined && side.dial.tries === FULL.tries;

test('parseArgs: --bot judge defaults to the current model at depth move; old args keep their shape', () => {
  const args = parseArgs(['sanity', '--bot', 'judge']);
  assert.equal(args.bot, 'judge');
  assert.equal(args.judge, 'current');
  assert.equal(args.depth, 'move');
  const named = parseArgs(['--bot', 'judge', '--judge', 'gen-3', '--depth', 'reply', 'report']);
  assert.deepEqual([named.run, named.judge, named.depth], ['report', 'gen-3', 'reply']);
  assert.equal('bot' in parseArgs(['sanity']), false);
  assert.equal('bot' in parseArgs(['sanity', '--bot', 'full']), false);
});

test('parseArgs: --bot judge is refused for dial, luck, versus and speed, and with bad values', () => {
  for (const run of ['dial', 'luck', 'versus', 'speed']) {
    assert.throws(() => parseArgs([run, '--bot', 'judge']), /offered for sanity, habits, draftcheck, report only/);
  }
  assert.throws(() => parseArgs(['sanity', '--depth', 'turn']), /go with --bot judge/);
  assert.throws(() => parseArgs(['sanity', '--judge', 'gen-3']), /go with --bot judge/);
  assert.throws(() => parseArgs(['sanity', '--bot', 'judge', '--depth', 'deep']), /--depth/);
  assert.throws(() => parseArgs(['sanity', '--bot', 'smart']), /--bot needs judge or full/);
  assert.throws(() => parseArgs(['sanity', '--bot', 'judge', '--judge', '../x']), /--judge needs a model name/);
});

test('judgeDialOf: the equal-time tries of the depth, no slip, early stop', () => {
  for (const depth of ['move', 'turn', 'reply']) {
    assert.deepEqual(judgeDialOf({ judge: 'current', depth }), { judge: 'current', tries: JUDGE_TRIES[depth], depth, slip: 0, earlyStop: true });
  }
});

test('jobsFor sanity --bot judge: random, tutorial, full (800) and self; no fast; the judge in the measured seat', () => {
  const dial = judgeDialOf({ judge: 'current', depth: 'turn' });
  const jobs = jobsFor('sanity', { bot: 'judge', judge: 'current', depth: 'turn' });
  assert.equal(jobs.length, 2000);
  const counts = {};
  jobs.forEach(j => { counts[j.match] = (counts[j.match] || 0) + 1; });
  assert.deepEqual(counts, { random: 400, tutorial: 400, full: 800, self: 400 });
  assert.deepEqual(JUDGE_SANITY_MATCHES.map(m => m.match), ['random', 'tutorial', 'full', 'self']);
  for (const j of jobs) {
    assert.equal(j.run, 'sanity-judge');
    assert.equal(j.orders, 'brain');
    assert.equal(j.firstSide, j.gameNo % 2);
    const seat = j.match === 'self' ? 0 : j.pairNo % 2;
    assert.ok(isJudge(j.sides[seat], dial), `game ${j.gameNo}: the judge sits in seat ${seat}`);
    const other = j.sides[1 - seat];
    if (j.match === 'self') assert.ok(isJudge(other, dial));
    else if (j.match === 'full') assert.ok(isFull(other), `game ${j.gameNo}: FULL is the rival`);
    else assert.deepEqual(other, { battle: j.match, dial: null, draft: 'random' });
  }
  // the old sanity is unchanged
  const old = jobsFor('sanity', {});
  assert.deepEqual([...new Set(old.map(j => j.match))], ['random', 'tutorial', 'fast', 'self']);
  assert.ok(old.every(j => j.run === 'sanity' && j.sides.every(s => s.battle !== 'brain' || isFull(s))));
});

test('jobsFor habits / report --bot judge: the judge in both seats; habits traced; own run names', () => {
  const dial = judgeDialOf({ judge: 'gen-3', depth: 'move' });
  const habits = jobsFor('habits', { bot: 'judge', judge: 'gen-3', depth: 'move' });
  assert.equal(habits.length, 1000);
  assert.equal(habits[0].seed, 200001, 'the same games as the old habits run');
  assert.ok(habits.every(j => j.run === 'habits-judge' && j.trace === true && j.sides.every(s => isJudge(s, dial))));
  const report = jobsFor('report', { bot: 'judge', judge: 'gen-3', depth: 'move', games: 4 });
  assert.equal(report.length, 4);
  assert.ok(report.every(j => j.run === 'report-judge' && !j.trace && j.sides.every(s => isJudge(s, dial))));
  assert.equal(jobsFor('report', { bot: 'judge', judge: 'current', depth: 'move' }).length, 10000);
});

test('jobsFor draftcheck --bot judge: the judge plays every battle; the rival drafts from the tables with FULL, then at random', () => {
  const dial = judgeDialOf({ judge: 'current', depth: 'move' });
  const jobs = jobsFor('draftcheck', { bot: 'judge', judge: 'current', depth: 'move' });
  assert.equal(jobs.length, 1200);
  jobs.forEach(j => {
    assert.equal(j.kind, 'draft');
    assert.equal(j.run, 'draftcheck-judge');
    const judgeSeat = j.sides[j.gameNo % 2];
    const rival = j.sides[1 - (j.gameNo % 2)];
    assert.ok(isJudge(judgeSeat, dial) && judgeSeat.draft === 'team');
    assert.ok(isJudge(rival, dial), 'the rival battles with the judge');
    if (j.gameNo < 800) {
      assert.equal(j.match, 'judge v tables');
      assert.equal(rival.draft, 'tables');
      assert.deepEqual(rival.draftDial, FULL);
    } else {
      assert.equal(j.match, 'judge v random');
      assert.equal(rival.draft, 'random');
      assert.equal(rival.draftDial, undefined);
    }
  });
});

test('sanityStamp with the judge marks: full passes only when win rate - margin > 50%', () => {
  const records = [];
  const matches = JUDGE_SANITY_MATCHES.map(m => m.match);
  // 400 pairs of 'full', the judge (seat pairNo % 2) winning both games of the first `won`
  const full = won => Array.from({ length: 800 }, (_, gameNo) => {
    const pairNo = Math.floor(gameNo / 2);
    return { match: 'full', gameNo, pairNo, status: 'done', winner: pairNo < won ? pairNo % 2 : 1 - (pairNo % 2) };
  });
  const result = won => sanityStamp([...records, ...full(won)], { codeVersion: 'v', date: 'd' }, { matches, marks: JUDGE_PASS_MARKS })
    .results.find(r => r.match === 'full');
  assert.equal(result(260).passed, true, '65% clears 50% by more than the margin');
  assert.equal(result(204).passed, false, '51% is inside the margin');
});

test('replayCommand: a judge game replays with its bot, model and depth', () => {
  assert.equal(replayCommand('habits', { seed: 200001, games: 1000, bot: 'judge', judge: 'gen-3', depth: 'turn' }, 5),
    'node bot/arena.js habits --seed 200001 --games 1000 --bot judge --judge gen-3 --depth turn --only 5');
  assert.equal(replayCommand('habits', { seed: 200001, games: 1000 }, 5), 'node bot/arena.js habits --seed 200001 --games 1000 --only 5');
});

test('checkJudgeModel: refuses a missing model; checkGates: the judge report needs its own stamp, the judge draftcheck waits for play.js', () => {
  assert.throws(() => checkJudgeModel({ judge: 'current' }, { judges: {} }), /no judge model yet/);
  assert.throws(() => checkJudgeModel({ judge: 'gen-9' }, { judges: {} }), /no judge model 'gen-9'/);
  assert.equal(checkJudgeModel({ judge: 'random' }, { judges: { random: {} } }), 'random');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-judge-gates-'));
  try {
    const full = 'abc1234+jrandom.move';
    // an old stamp that passed does not let the judge report start
    fs.writeFileSync(path.join(root, 'sanity-stamp.json'), JSON.stringify({ codeVersion: 'abc1234', passed: true }));
    assert.throws(() => checkGates('report', { version: 'abc1234', outRoot: root, judge: full }), /sanity --bot judge first/);
    fs.writeFileSync(path.join(root, 'sanity-stamp-judge.json'), JSON.stringify({ codeVersion: 'abc1234+jrandom.turn', passed: true }));
    assert.throws(() => checkGates('report', { version: 'abc1234', outRoot: root, judge: full }), /Run sanity --bot judge again/);
    fs.writeFileSync(path.join(root, 'sanity-stamp-judge.json'), JSON.stringify({ codeVersion: full, passed: true }));
    checkGates('report', { version: 'abc1234', outRoot: root, judge: full });
    assert.throws(() => checkGates('report', { version: 'abc1234-dirty', outRoot: root, judge: full }), /uncommitted/);
    // the judge's draftcheck needs the tables (its rival drafts from them) but no team model
    const tablesFile = path.join(root, 'tables.json');
    const teamModelFile = path.join(root, 'teamModel.json'); // never written
    assert.throws(() => checkGates('draftcheck', { version: null, outRoot: root, judge: 'random', tablesFile, teamModelFile }), /has no heroes/);
    fs.writeFileSync(tablesFile, JSON.stringify({ heroes: { Monk: { winRate: 0.5, games: 10 } } }));
    checkGates('draftcheck', { version: null, outRoot: root, judge: 'random', tablesFile, teamModelFile });
    assert.throws(() => checkGates('draftcheck', { version: null, outRoot: root, tablesFile, teamModelFile }), /Fit the team model/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('runLong --bot judge: sanity, report and habits write only to their -judge folders and the judge stamp', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-judge-runs-'));
  try {
    const team = [['Monk', 'Cleric', 'Mech'], ['Angel', 'Champion', 'Piercer']];
    // Every game done; the judge seat wins (both seats judge: seat 0 in even pairs)
    const runner = async (list, opts, onRecord) => {
      for (const j of list) {
        const judgeSeat = j.sides.findIndex(s => s.dial && s.dial.judge);
        const winner = j.sides.every(s => s.dial && s.dial.judge) ? j.pairNo % 2 : judgeSeat;
        onRecord({ run: j.run, match: j.match, gameNo: j.gameNo, pairNo: j.pairNo, seed: j.seed, kind: j.kind, sides: j.sides,
          teams: team, bans: [null, null], picks: [[], []], firstSide: j.firstSide, status: 'done', winner, turns: 20,
          error: null, moves: [{}, {}], brain: { decisions: 0, tries: 0, tryErrors: 0, realRefusals: 0, ms: 0 }, log: null,
          ...(j.trace ? { trace: [] } : {}) });
      }
    };
    const tablesFile = path.join(root, 'tables.json');
    const env = { outRoot: root, codeVersion: 'abc1234', runner, signals: false, judges: { random: {} }, tablesFile };
    const judge = ['--bot', 'judge', '--judge', 'random', '--workers', '1'];
    await runLong(parseArgs(['sanity', ...judge]), env);
    const stamp = JSON.parse(fs.readFileSync(path.join(root, 'sanity-stamp-judge.json'), 'utf8'));
    assert.equal(stamp.codeVersion, 'abc1234+jrandom.move');
    assert.deepEqual(stamp.results.map(r => r.match), ['random', 'tutorial', 'full', 'self']);
    assert.equal(stamp.passed, true);
    await runLong(parseArgs(['report', ...judge, '--games', '4']), env);
    await runLong(parseArgs(['habits', ...judge, '--games', '4']), env);
    const files = fs.readdirSync(root).sort();
    assert.deepEqual(files, ['habits-judge', 'report-judge', 'sanity-judge', 'sanity-stamp-judge.json']);
    assert.ok(!fs.existsSync(tablesFile), 'the tables file the old report rewrites is never written');
    assert.ok(fs.existsSync(path.join(root, 'report-judge', 'tables-judge.json')));
    assert.ok(fs.existsSync(path.join(root, 'report-judge', 'report.html')));
    assert.ok(fs.existsSync(path.join(root, 'habits-judge', 'habits.json')));
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'report-judge', 'meta.json'), 'utf8')).run, 'report-judge');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// A stand-in brain that notes every dial it is asked with: the first candidate before the battle (go second when it
// may choose), endTurn in the battle
function notingBrain(gm, calls) {
  const { listCandidates } = require('../bot/moves');
  return {
    stats: { decisions: 0, tries: 0, tryErrors: 0, lastExplored: false },
    resetStats() {},
    decide(board, side, dial) {
      calls.push({ phase: board.phase, side, dial });
      if (board.phase === 'battle') return { type: 'endTurn' };
      const candidates = listCandidates(gm, board, side);
      return candidates.find(m => m.type === 'goFirst' && m.value === false) || candidates[0];
    }
  };
}

test('playGame: a seat draftDial is used for the ban and picks only; without one a seat drafts as before; goFirst saved', async () => {
  const { arenaManager } = require('../bot/arenaWorker');
  const { playGame } = require('../bot/play');
  const { log, warn } = console;
  console.log = () => {};
  console.warn = () => {};
  try {
    const gm = arenaManager();
    gm.getOwnedHeroes = async () => gm.heroes;
    const play = async (job) => {
      const calls = [];
      const record = await playGame(gm, job, { brain: notingBrain(gm, calls) });
      gm.games.clear();
      gm.playerGameMap.clear();
      assert.notEqual(record.status, 'error', record.error && record.error.message);
      return { record, calls };
    };

    // The judge's draftcheck, game 0: the judge in seat 0, the rival (draftDial FULL) in seat 1
    const { record, calls } = await play(jobsFor('draftcheck', { bot: 'judge', judge: 'random', depth: 'move' })[0]);
    const rivalDraft = calls.filter(c => c.side === 1 && c.phase === 'draft');
    const rivalElse = calls.filter(c => c.side === 1 && c.phase !== 'draft');
    assert.ok(rivalDraft.length >= 1 && rivalElse.length >= 1);
    rivalDraft.forEach(c => assert.deepEqual(c.dial, FULL, 'the rival bans and picks with FULL (the strength list)'));
    rivalElse.forEach(c => assert.equal(c.dial.judge, 'random', `the rival's ${c.phase} is the judge's`));
    calls.filter(c => c.side === 0).forEach(c => assert.equal(c.dial.judge, 'random'));
    calls.filter(c => c.side === 0 && c.phase === 'draft').forEach(c => assert.equal(c.dial.drafter, 'team'));
    assert.ok(record.goFirst && [0, 1].includes(record.goFirst.side), 'the go-first choice is saved');
    assert.equal(record.goFirst.value, false);
    assert.equal(record.firstSide, 1 - record.goFirst.side, 'it went second');

    // The old draftcheck: no draftDial, the seat's own dial (team drafter: with drafter 'team') as before
    const old = await play(jobsFor('draftcheck', {})[0]);
    old.calls.filter(c => c.side === 1 && c.phase === 'draft').forEach(c => assert.deepEqual(c.dial, FULL));
    old.calls.filter(c => c.side === 0 && c.phase === 'draft').forEach(c => assert.deepEqual(c.dial, { ...FULL, drafter: 'team' }));

    // A battle game makes no go-first choice, so its record has none
    const battle = await play(jobsFor('report', { games: 2 })[0]);
    assert.equal('goFirst' in battle.record, false);
    assert.equal(battle.calls.some(c => c.phase === 'initiative'), false);
  } finally {
    console.log = log;
    console.warn = warn;
  }
});
