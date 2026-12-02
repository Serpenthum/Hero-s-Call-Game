// Arena runner (spec "Arena runner"): command-line flags, the code version stamp, and a worker thread that
// answers 'ready' and plays one speed-style job into a Record.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const { parseArgs, defaultSeed, codeVersion, jobsFor } = require('../bot/arena');

test('parseArgs: defaults', () => {
  assert.deepEqual(parseArgs(['speed']), {
    run: 'speed', games: null, seed: null, workers: Math.max(1, os.cpus().length - 1),
    fresh: false, only: null, a: null, b: null, gameTimeoutMin: 20
  });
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

test('codeVersion: short commit, maybe -dirty', () => {
  assert.match(codeVersion(), /^[0-9a-f]{7,}(-dirty)?$/);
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
