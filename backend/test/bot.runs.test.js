// The arena's long runs (spec "Arena runner" and "Sanity proof"): job lists, resume after a stop, the gates
// between runs, an engine throw in a real game, and the battle-log counts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  jobsFor, parseArgs, prepareRun, loadResults, checkGates, sanityStamp, playJobs, draftCodeVersion, runLong
} = require('../bot/arena');
const { arenaManager, handleJob } = require('../bot/arenaWorker');
const { drawTeams, logStats } = require('../bot/play');
const { createRng } = require('../bot/rng');
const { FULL } = require('../bot/brain');
const heroes = require('../heros.json');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bot-runs-'));
}

const meta = (over = {}) => ({ run: 'sanity', seed: 1, games: 1600, codeVersion: 'abc1234', startedAt: '2026-12-01T00:00:00.000Z', ...over });
const line = gameNo => JSON.stringify({ run: 'sanity', match: 'random', gameNo, pairNo: Math.floor(gameNo / 2), seed: 1 + gameNo, status: 'done', winner: 0 });

test('sanity: 1,600 battle jobs in four matches of 400; a pair shares deal seed and teams, swaps first side, keeps the brain seat', () => {
  const jobs = jobsFor('sanity', { seed: 1 });
  assert.equal(jobs.length, 1600);
  const names = heroes.map(h => h.name);
  jobs.forEach((job, gameNo) => {
    assert.equal(job.gameNo, gameNo);
    assert.equal(job.kind, 'battle');
    assert.equal(job.orders, 'brain');
    assert.equal(job.seed, 1 + gameNo);
    assert.equal(job.dealSeed, 1 + 2 * Math.floor(gameNo / 2));
    assert.equal(job.logged, gameNo % 10 === 0);
    assert.equal(job.match, ['random', 'tutorial', 'fast', 'self'][Math.floor(gameNo / 400)]);
    assert.equal(job.firstSide, gameNo % 2);
    const brainSeats = [0, 1].filter(s => job.sides[s].battle === 'brain');
    if (job.match === 'self') assert.deepEqual(brainSeats, [0, 1]);
    else {
      assert.deepEqual(brainSeats, [job.pairNo % 2]);
      assert.equal(job.sides[1 - job.pairNo % 2].battle, job.match);
    }
    brainSeats.forEach(s => assert.deepEqual(job.sides[s].dial, FULL));
  });
  for (let k = 0; k < 800; k++) {
    const [a, b] = [jobs[2 * k], jobs[2 * k + 1]];
    assert.equal(a.pairNo, k);
    assert.equal(b.pairNo, k);
    assert.equal(a.dealSeed, b.dealSeed);
    assert.deepEqual(drawTeams(names, createRng(a.dealSeed)), drawTeams(names, createRng(b.dealSeed)));
    assert.equal(a.firstSide, 1 - b.firstSide);
    assert.deepEqual(a.sides, b.sides);
  }
});

test('draftcheck and dial: draft games, the two seats swapped within a pair', () => {
  const check = jobsFor('draftcheck', { seed: 5 });
  assert.equal(check.length, 400);
  for (let k = 0; k < 200; k++) {
    const [a, b] = [check[2 * k], check[2 * k + 1]];
    assert.equal(a.kind, 'draft');
    assert.equal(a.dealSeed, b.dealSeed);
    assert.deepEqual(a.sides.map(s => s.draft), ['tables', 'random']);
    assert.deepEqual(b.sides.map(s => s.draft), ['random', 'tables']);
    assert.deepEqual(a.sides[0], b.sides[1]);
    assert.deepEqual(a.sides[1], b.sides[0]);
    [a, b].forEach(j => j.sides.forEach(s => { assert.equal(s.battle, 'brain'); assert.deepEqual(s.dial, FULL); }));
  }
  const dial = jobsFor('dial', {});
  assert.equal(dial.length, 3600);
  assert.equal(dial[0].match, 'level-1');
  assert.equal(dial[3599].match, 'level-9');
  assert.equal(dial[0].sides[0].dial.tries, 4);
  assert.deepEqual(dial[0].sides[1].dial, FULL);
  assert.deepEqual(dial[1].sides[0].dial, FULL);
  assert.ok(dial.every(j => j.kind === 'draft' && j.sides.every(s => s.draft === 'tables')));
});

test('report: --games battle games, FULL in both seats; negative counts are refused', () => {
  const jobs = jobsFor('report', { seed: 1, games: 6 });
  assert.equal(jobs.length, 6);
  assert.ok(jobs.every(j => j.sides.every(s => s.battle === 'brain' && s.dial.tries === FULL.tries) && j.orders === 'brain'));
  assert.equal(jobsFor('report', {}).length, 10000);
  assert.throws(() => parseArgs(['report', '--games', '-4']), /negative/);
  assert.throws(() => parseArgs(['sanity', '--only', '-1']), /negative/);
});

test('resume: games 0-9 saved and a cut-off 11th line leave exactly games 10.. to play, on a clean file', () => {
  const root = tempDir();
  try {
    const dir = path.join(root, 'sanity');
    prepareRun(dir, meta());
    const file = path.join(dir, 'results.jsonl');
    fs.writeFileSync(file, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(line).join('\n') + '\n' + line(10).slice(0, 25));

    const again = prepareRun(dir, meta({ startedAt: 'later' }));
    assert.equal(again.resumed, true);
    assert.equal(again.meta.startedAt, '2026-12-01T00:00:00.000Z');
    assert.equal(again.dropped, 1);
    const left = jobsFor('sanity', { seed: 1 }).filter(j => !again.done.has(j.gameNo)).map(j => j.gameNo);
    assert.equal(left[0], 10);
    assert.deepEqual(left, Array.from({ length: 1590 }, (_, i) => 10 + i));

    // The cut-off line is gone, so the next record starts on its own line
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.endsWith('\n'));
    assert.equal(text.split('\n').filter(Boolean).length, 10);
    fs.appendFileSync(file, line(10) + '\n');
    assert.equal(loadResults(file).done.size, 11);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a run with a different code version refuses without --fresh; --fresh moves it aside', () => {
  const root = tempDir();
  try {
    const dir = path.join(root, 'sanity');
    prepareRun(dir, meta());
    fs.appendFileSync(path.join(dir, 'results.jsonl'), line(0) + '\n');
    assert.throws(() => prepareRun(dir, meta({ codeVersion: 'def5678' })), err => err.refusal && /--fresh/.test(err.message));
    assert.throws(() => prepareRun(dir, meta({ seed: 2 })), /--fresh/);

    const now = new Date('2026-12-01T10:20:30.000Z');
    const fresh = prepareRun(dir, meta({ codeVersion: 'def5678' }), { fresh: true, now });
    assert.equal(fresh.resumed, false);
    assert.equal(fresh.done.size, 0);
    assert.equal(fresh.movedTo, `${dir}-old-2026-12-01T10-20-30-000Z`);
    assert.ok(fs.existsSync(path.join(fresh.movedTo, 'results.jsonl')));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).codeVersion, 'def5678');
    assert.equal(fs.readFileSync(path.join(dir, 'results.jsonl'), 'utf8'), '');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('gates: report needs a passed sanity stamp on the same version; sanity and report refuse dirty code; draft runs need tables', () => {
  const root = tempDir();
  try {
    const stampFile = path.join(root, 'sanity-stamp.json');
    const tablesFile = path.join(root, 'tables.json');
    const gate = (run, version = 'abc1234') => () => checkGates(run, { version, outRoot: root, tablesFile });
    const refused = err => err.refusal === true;

    assert.throws(gate('report'), refused); // no stamp
    fs.writeFileSync(stampFile, JSON.stringify({ codeVersion: 'abc1234', date: 'd', passed: false, results: [] }));
    assert.throws(gate('report'), refused); // failed stamp
    fs.writeFileSync(stampFile, JSON.stringify({ codeVersion: 'def5678', date: 'd', passed: true, results: [] }));
    assert.throws(gate('report'), refused); // another version
    fs.writeFileSync(stampFile, JSON.stringify({ codeVersion: 'abc1234', date: 'd', passed: true, results: [] }));
    assert.doesNotThrow(gate('report'));
    assert.doesNotThrow(gate('sanity'));

    assert.throws(gate('sanity', 'abc1234-dirty'), refused);
    assert.throws(gate('report', 'abc1234-dirty'), refused);

    fs.writeFileSync(tablesFile, JSON.stringify({ heroes: {}, pairs: {} }));
    assert.throws(gate('draftcheck'), refused);
    assert.throws(gate('dial'), refused);
    fs.writeFileSync(tablesFile, JSON.stringify({ heroes: { Mech: { winRate: 0.5, games: 10 } }, pairs: {} }));
    assert.doesNotThrow(gate('draftcheck', 'abc1234-dirty'));
    assert.doesNotThrow(gate('dial', 'abc1234-dirty'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('draft runs: refused when a file other than tables.json is uncommitted; the version names the tables', () => {
  const TABLES = 'backend/bot/tables.json';
  const tables = JSON.stringify({ heroes: { Mech: { winRate: 0.5, games: 10 } }, pairs: {} }, null, 2);
  assert.throws(() => draftCodeVersion('abc1234', ['backend/gameManager.js'], tables), err => err.refusal && /gameManager/.test(err.message));
  assert.throws(() => draftCodeVersion('abc1234', [TABLES, 'backend/bot/brain.js'], tables), err => err.refusal === true);
  const clean = draftCodeVersion('abc1234', [], tables);
  assert.match(clean, /^abc1234\+t[0-9a-f]{8}$/);
  assert.equal(draftCodeVersion('abc1234', [TABLES], tables), clean); // only the tables uncommitted: allowed
  assert.equal(draftCodeVersion('abc1234', [], tables.replace(/\n/g, '\r\n')), clean); // line endings don't count
  assert.notEqual(draftCodeVersion('abc1234', [TABLES], tables.replace('0.5', '0.6')), clean);
});

test('draft runs: resume refused after tables.json changes, allowed when nothing changed', () => {
  const root = tempDir();
  try {
    const dir = path.join(root, 'dial');
    const tables = JSON.stringify({ heroes: { Mech: { winRate: 0.5, games: 10 } }, pairs: {} });
    const metaFor = text => meta({ run: 'dial', games: 3600, codeVersion: draftCodeVersion('abc1234', [], text) });
    prepareRun(dir, metaFor(tables));
    fs.appendFileSync(path.join(dir, 'results.jsonl'), line(0) + '\n');

    const same = prepareRun(dir, metaFor(tables));
    assert.equal(same.resumed, true);
    assert.equal(same.done.size, 1);

    const changed = tables.replace('0.5', '0.7');
    assert.throws(() => prepareRun(dir, metaFor(changed)), err => err.refusal && /codeVersion/.test(err.message));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('report: a stop with no game saved writes no report and leaves the tables alone', async () => {
  const root = tempDir();
  const { log } = console;
  const exitCode = process.exitCode;
  const tablesFile = path.join(__dirname, '..', 'bot', 'tables.json');
  const before = fs.readFileSync(tablesFile, 'utf8');
  console.log = () => {};
  try {
    fs.writeFileSync(path.join(root, 'sanity-stamp.json'), JSON.stringify({ codeVersion: 'abc1234', date: 'd', passed: true, results: [] }));
    const runner = async () => {}; // stopped before any game came back
    await runLong(parseArgs(['report', '--games', '4', '--workers', '1']), { outRoot: root, codeVersion: 'abc1234', runner, signals: false });
    assert.equal(fs.readFileSync(tablesFile, 'utf8'), before);
    assert.equal(fs.existsSync(path.join(root, 'report', 'report.json')), false);
    assert.equal(fs.readFileSync(path.join(root, 'report', 'results.jsonl'), 'utf8'), '');
  } finally {
    console.log = log;
    process.exitCode = exitCode; // the stopped run sets exit code 1; that is not a test failure
    // Put the committed tables back if a regression wrote them (the assertion above has already failed then)
    if (fs.readFileSync(tablesFile, 'utf8') !== before) fs.writeFileSync(tablesFile, before);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('sanity stamp: brain-seat win rates as fractions against the pass marks', () => {
  const records = [];
  const add = (match, gameNo, brainWins) => {
    const pairNo = Math.floor(gameNo / 2);
    records.push({ match, gameNo, pairNo, status: 'done', winner: brainWins ? pairNo % 2 : 1 - pairNo % 2 });
  };
  for (let g = 0; g < 40; g++) add('random', g, true);
  for (let g = 0; g < 40; g++) add('tutorial', 400 + g, g % 4 !== 0); // 75%
  for (let g = 0; g < 40; g++) add('fast', 800 + g, g % 2 === 0); // 50%
  for (let g = 0; g < 40; g++) add('self', 1200 + g, g % 2 === 0);
  const stamp = sanityStamp(records, { codeVersion: 'abc1234', date: 'd' });
  const by = Object.fromEntries(stamp.results.map(r => [r.match, r]));
  assert.equal(by.random.winRate, 1);
  assert.equal(by.random.passMark, 0.9);
  assert.equal(by.random.passed, true);
  assert.equal(by.tutorial.winRate, 0.75);
  assert.equal(by.tutorial.passed, true);
  assert.equal(by.fast.passed, false);
  assert.equal(by.self.winRate, 0.5);
  assert.equal(by.self.passed, true);
  assert.equal(by.random.games, 40);
  assert.equal(stamp.passed, false);
  assert.equal(stamp.codeVersion, 'abc1234');
});

test('an engine throw in a real game is recorded with its seed, and the next job still runs and is saved', async () => {
  const { log, warn } = console;
  console.log = () => {};
  console.warn = () => {};
  const gm = arenaManager(); // after the silencing: the manager logs the heroes it loaded
  const root = tempDir();
  try {
    const jobs = jobsFor('speed', { seed: 11, games: 2 });
    const realEndTurn = gm.endTurn;
    let calls = 0;
    gm.endTurn = function () {
      if (calls++ === 0) gm.endTurn = realEndTurn; // only the first game's first end of turn throws
      throw new Error('engine says no');
    };
    // In-process runner with the worker's own job handler
    const runner = async (list, opts, onRecord) => {
      for (const job of list) onRecord(await handleJob(gm, null, job));
    };
    const dir = path.join(root, 'speed');
    const prep = prepareRun(dir, meta({ run: 'speed', games: 2 }));
    const outcome = await playJobs(jobs, dir, prep.done, { runner, signals: false });
    assert.deepEqual(outcome, { interrupted: false, missing: [] });

    const saved = loadResults(path.join(dir, 'results.jsonl')).done;
    assert.equal(saved.get(0).status, 'error');
    assert.equal(saved.get(0).seed, jobs[0].seed);
    assert.match(saved.get(0).error.message, /engine says no/);
    assert.ok(['done', 'unfinished'].includes(saved.get(1).status), `game 1 ${saved.get(1).status}`);
    assert.equal(saved.get(1).seed, jobs[1].seed);
  } finally {
    console.log = log;
    console.warn = warn;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('playJobs plays a game again when its record never came back, and never saves a game twice', async () => {
  const root = tempDir();
  const { log } = console;
  console.log = () => {}; // playJobs prints its progress and replay passes
  try {
    const jobs = jobsFor('report', { seed: 1, games: 4 });
    const dir = path.join(root, 'report');
    const prep = prepareRun(dir, meta({ run: 'report', games: 4 }));
    const fake = job => ({ run: job.run, match: job.match, gameNo: job.gameNo, pairNo: job.pairNo, seed: job.seed, status: 'done', winner: 0 });
    let passes = 0;
    const runner = async (list, opts, onRecord) => {
      passes++;
      for (const job of list) {
        if (passes === 1 && job.gameNo === 2) continue; // a worker left holding game 2
        onRecord(fake(job));
        onRecord(fake(job)); // a duplicate is ignored
      }
    };
    const outcome = await playJobs(jobs, dir, prep.done, { runner, signals: false });
    assert.equal(passes, 2);
    assert.deepEqual(outcome.missing, []);
    const lines = fs.readFileSync(path.join(dir, 'results.jsonl'), 'utf8').split('\n').filter(Boolean);
    assert.deepEqual(lines.map(l => JSON.parse(l).gameNo).sort(), [0, 1, 2, 3]);

    // A game that never comes back at all is reported missing, not treated as played
    const dir2 = path.join(root, 'report2');
    const prep2 = prepareRun(dir2, meta({ run: 'report', games: 4 }));
    const never = async (list, opts, onRecord) => { list.filter(j => j.gameNo !== 3).forEach(j => onRecord(fake(j))); };
    const outcome2 = await playJobs(jobs, dir2, prep2.done, { runner: never, signals: false });
    assert.deepEqual(outcome2.missing, [3]);
  } finally {
    console.log = log;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('logStats: specials, reactions and ability hits and misses by hero and action', () => {
  const actor = (name, side, slot) => ({ name, side, slot });
  const log = [
    {
      kind: 'ability', actor: actor('Ranger', 0, 1), action: 'Piercing Shot',
      rows: [{ outcome: 'hit' }, { outcome: 'crit' }, { outcome: 'deflected' }, { outcome: 'heal' }],
      reactions: [{ actor: actor('Monk', 1, 0), action: 'Deflect', rows: [] }]
    },
    {
      kind: 'special', actor: actor('Champion', 1, 2), action: 'Last Stand', rows: [{ outcome: 'heal' }],
      reactions: [{ actor: actor('Monk', 1, 0), action: 'Deflect', rows: [] }, { actor: actor('Paladin', 0, 0), action: 'Retaliation', rows: [] }]
    }
  ];
  assert.deepEqual(logStats(log), {
    specials: { 'Champion|Last Stand': 1 },
    reactions: { 'Monk|Deflect': 2, 'Paladin|Retaliation': 1 },
    abilityRows: { 'Ranger|Piercing Shot': { hit: 2, miss: 1 } }
  });
  assert.deepEqual(logStats([]), { specials: {}, reactions: {}, abilityRows: {} });
});
