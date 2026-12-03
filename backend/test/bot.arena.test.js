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
