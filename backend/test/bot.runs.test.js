// The arena's long runs (spec "Arena runner" and "Sanity proof"): job lists, resume after a stop, the gates
// between runs, an engine throw in a real game, and the battle-log counts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  jobsFor, parseArgs, prepareRun, loadResults, checkGates, sanityStamp, playJobs, draftCodeVersion, runLong,
  dealSeedOf, runJobs, replayCommand
} = require('../bot/arena');
const { arenaManager, handleJob } = require('../bot/arenaWorker');
const { drawTeams, logStats } = require('../bot/play');
const { createRng } = require('../bot/rng');
const { FULL, V1_FULL, V2_PLAY } = require('../bot/brain');
const heroes = require('../heros.json');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bot-runs-'));
}

const meta = (over = {}) => ({ run: 'sanity', seed: 1, games: 2400, codeVersion: 'abc1234', startedAt: '2026-12-01T00:00:00.000Z', ...over });
const line = gameNo => JSON.stringify({ run: 'sanity', match: 'random', gameNo, pairNo: Math.floor(gameNo / 2), seed: 1 + gameNo, status: 'done', winner: 0 });

test('sanity: 2,400 battle jobs, four matches of 400 then v1 of 800; a pair shares deal seed and teams, swaps first side, keeps the brain seat', () => {
  const jobs = jobsFor('sanity', { seed: 1 });
  assert.equal(jobs.length, 2400);
  const names = heroes.map(h => h.name);
  jobs.forEach((job, gameNo) => {
    assert.equal(job.gameNo, gameNo);
    assert.equal(job.kind, 'battle');
    assert.equal(job.orders, 'brain');
    assert.equal(job.seed, 1 + gameNo);
    assert.equal(job.dealSeed, dealSeedOf(1, Math.floor(gameNo / 2)));
    assert.notEqual(job.dealSeed, job.seed);
    assert.equal(job.logged, gameNo % 10 === 0);
    assert.equal(job.match, ['random', 'tutorial', 'fast', 'self', 'v1', 'v1'][Math.floor(gameNo / 400)]);
    assert.equal(job.firstSide, gameNo % 2);
    const brainSeats = [0, 1].filter(s => job.sides[s].battle === 'brain');
    if (job.match === 'self') assert.deepEqual(brainSeats, [0, 1]);
    else if (job.match === 'v1') {
      // FULL (the v2 play) in the measured seat, the bot before v2 (no play key) in the other
      assert.deepEqual(brainSeats, [0, 1]);
      const seat = job.pairNo % 2;
      assert.deepEqual(job.sides[seat].dial, FULL);
      assert.deepEqual(job.sides[seat].dial.play, V2_PLAY);
      assert.deepEqual(job.sides[1 - seat].dial, V1_FULL);
      assert.equal('play' in job.sides[1 - seat].dial, false);
      job.sides.forEach(side => assert.equal(side.draft, 'random'));
    } else {
      assert.deepEqual(brainSeats, [job.pairNo % 2]);
      assert.equal(job.sides[1 - job.pairNo % 2].battle, job.match);
      assert.equal(job.sides[1 - job.pairNo % 2].dial, null);
    }
    if (job.match !== 'v1') brainSeats.forEach(s => assert.deepEqual(job.sides[s].dial, FULL));
    // A seat's dial is its own copy: nothing a game does to it reaches FULL
    brainSeats.forEach(s => assert.notEqual(job.sides[s].dial, FULL));
    if (job.sides[0].dial && job.sides[0].dial.play) assert.notEqual(job.sides[0].dial.play, FULL.play);
  });
  assert.equal(jobs.filter(j => j.match === 'v1').length, 800);
  assert.ok(jobs.slice(1600).every(j => j.match === 'v1'));
  assert.ok(jobs.slice(0, 1600).every(j => j.match !== 'v1'));
  for (let k = 0; k < 1200; k++) {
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
  // draftcheck: 1,200 games, 0-799 team v tables, 800-1,199 team v random; the team drafter in seat gameNo % 2
  const check = jobsFor('draftcheck', { seed: 5 });
  assert.equal(check.length, 1200);
  check.forEach((job, gameNo) => {
    const vTables = gameNo < 800;
    assert.equal(job.gameNo, gameNo);
    assert.equal(job.match, vTables ? 'team v tables' : 'team v random');
    assert.equal(job.kind, 'draft');
    assert.equal(job.sides[gameNo % 2].draft, 'team');
    assert.equal(job.sides[1 - gameNo % 2].draft, vTables ? 'tables' : 'random');
    job.sides.forEach(s => { assert.equal(s.battle, 'brain'); assert.deepEqual(s.dial, FULL); });
  });
  assert.equal(check.filter(j => j.match === 'team v tables').length, 800);
  assert.equal(check.filter(j => j.match === 'team v random').length, 400);
  for (let k = 0; k < 600; k++) {
    const [a, b] = [check[2 * k], check[2 * k + 1]];
    assert.equal(a.match, b.match);
    assert.equal(a.dealSeed, b.dealSeed);
    assert.deepEqual(a.sides[0], b.sides[1]);
    assert.deepEqual(a.sides[1], b.sides[0]);
  }
  assert.throws(() => jobsFor('draftcheck', { games: 400 }), /1200 games/);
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
    assert.deepEqual(left, Array.from({ length: 2390 }, (_, i) => 10 + i));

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

test('gates: report needs a passed sanity stamp on the same version; sanity and report refuse dirty code; draft runs need tables; draftcheck needs the team model', () => {
  const root = tempDir();
  try {
    const stampFile = path.join(root, 'sanity-stamp.json');
    const tablesFile = path.join(root, 'tables.json');
    const teamModelFile = path.join(root, 'teamModel.json');
    const gate = (run, version = 'abc1234') => () => checkGates(run, { version, outRoot: root, tablesFile, teamModelFile });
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
    // Tables but no team model: draftcheck is refused (it would measure the strength list against itself); dial
    // drafts from the tables only and runs
    assert.throws(gate('draftcheck', 'abc1234-dirty'), err => err.refusal === true && /teamModel\.json/.test(err.message));
    assert.doesNotThrow(gate('dial', 'abc1234-dirty'));
    fs.writeFileSync(teamModelFile, JSON.stringify({ codeVersion: 'x', date: null, games: 0, weights: {} }));
    assert.throws(gate('draftcheck', 'abc1234-dirty'), refused); // a model with no weights
    fs.writeFileSync(teamModelFile, JSON.stringify({ codeVersion: 'x', date: null, games: 0 }));
    assert.throws(gate('draftcheck', 'abc1234-dirty'), refused);
    fs.writeFileSync(teamModelFile, JSON.stringify({ codeVersion: 'x', date: null, games: 10, weights: { 'hero:Mech': 0.1 } }));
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

test('draft runs: the team model is hashed with the tables when it exists, and may be uncommitted', () => {
  const TABLES = 'backend/bot/tables.json';
  const MODEL = 'backend/bot/teamModel.json';
  const tables = JSON.stringify({ heroes: { Mech: { winRate: 0.5, games: 10 } }, pairs: {} }, null, 2);
  const model = JSON.stringify({ terms: { a: 0.1 } }, null, 2);
  const clean = draftCodeVersion('abc1234', [], tables);
  // No model file (null or left out): the same version as before the team model existed
  assert.equal(draftCodeVersion('abc1234', [], tables, null), clean);
  const withModel = draftCodeVersion('abc1234', [], tables, model);
  assert.match(withModel, /^abc1234\+t[0-9a-f]{8}$/);
  assert.notEqual(withModel, clean);
  assert.notEqual(draftCodeVersion('abc1234', [], tables, model.replace('0.1', '0.2')), withModel);
  assert.equal(draftCodeVersion('abc1234', [], tables, model.replace(/\n/g, '\r\n')), withModel); // line endings don't count
  assert.equal(draftCodeVersion('abc1234', [MODEL], tables, model), withModel);
  assert.equal(draftCodeVersion('abc1234', [TABLES, MODEL], tables, model), withModel);
  assert.throws(() => draftCodeVersion('abc1234', [MODEL, 'backend/bot/brain.js'], tables, model), err => err.refusal === true);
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
  for (let g = 0; g < 40; g++) add('tutorial', 400 + g, g % 20 < 13); // 65%: passes the 0.65 mark, not the old 0.75
  for (let g = 0; g < 40; g++) add('fast', 800 + g, g % 2 === 0); // 50%
  for (let g = 0; g < 40; g++) add('self', 1200 + g, g % 2 === 0);
  const stamp = sanityStamp(records, { codeVersion: 'abc1234', date: 'd' });
  const by = Object.fromEntries(stamp.results.map(r => [r.match, r]));
  assert.equal(by.random.winRate, 1);
  assert.equal(by.random.passMark, 0.9);
  assert.equal(by.random.passed, true);
  assert.equal(by.tutorial.winRate, 0.65);
  assert.equal(by.tutorial.passMark, 0.65);
  assert.equal(by.tutorial.passed, true);
  assert.equal(by.fast.passed, false);
  assert.equal(by.self.winRate, 0.5);
  assert.equal(by.self.passed, true);
  assert.equal(by.random.games, 40);
  assert.equal(stamp.passed, false);
  assert.equal(stamp.codeVersion, 'abc1234');
});

test('sanity stamp, v1 match: passes on win rate >= 50% - margin (not worse than v1)', () => {
  // 1,000 pairs, both games of a pair won (or lost) by the FULL seat (pairNo % 2): the margin is about 0.031
  const v1Records = wonPairs => {
    const records = [];
    for (let k = 0; k < 1000; k++) {
      const seat = k % 2;
      const winner = k < wonPairs ? seat : 1 - seat;
      for (const gameNo of [1600 + 2 * k, 1601 + 2 * k]) records.push({ match: 'v1', gameNo, pairNo: k, status: 'done', winner });
    }
    return records;
  };
  const v1Of = wonPairs => sanityStamp(v1Records(wonPairs), { codeVersion: 'abc1234', date: 'd' }).results.find(r => r.match === 'v1');
  const ahead = v1Of(510);
  assert.ok(Math.abs(ahead.winRate - 0.51) < 1e-9);
  assert.ok(Math.abs(ahead.margin - 0.03) < 0.005, `margin ${ahead.margin}`);
  assert.equal(ahead.passMark, 0.5);
  assert.equal(ahead.games, 2000);
  assert.equal(ahead.passed, true);
  const behindWithin = v1Of(480); // 48% + 3.1 points reaches 50%
  assert.ok(Math.abs(behindWithin.winRate - 0.48) < 1e-9);
  assert.ok(Math.abs(behindWithin.margin - 0.03) < 0.005);
  assert.equal(behindWithin.passed, true);
  const clearlyWorse = v1Of(450); // 45% + 3.1 points stays under 50%
  assert.ok(Math.abs(clearlyWorse.winRate - 0.45) < 1e-9);
  assert.ok(Math.abs(clearlyWorse.margin - 0.03) < 0.005);
  assert.equal(clearlyWorse.passed, false);
  // No v1 games at all: not passed
  assert.equal(sanityStamp([], { codeVersion: 'abc1234', date: 'd' }).results.find(r => r.match === 'v1').passed, false);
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

// ---- Seeds (final review C1) ----

const seatSeeds = seed => [0, 1].map(s => (seed ^ (0x9e3779b9 * (s + 1))) >>> 0);

test('deal seeds: in every run, never a game seed or a seat-stream seed of its pair, and shared by both games of a pair', () => {
  const dials = { a: { ...FULL }, b: { ...FULL } };
  for (const base of [1, 0, 7, -5, 4294967295]) {
    const lists = {
      speed: jobsFor('speed', { seed: base, games: 300 }),
      versus: jobsFor('versus', { seed: base, ...dials }),
      sanity: jobsFor('sanity', { seed: base }),
      report: jobsFor('report', { seed: base }),
      draftcheck: jobsFor('draftcheck', { seed: base }),
      dial: jobsFor('dial', { seed: base })
    };
    for (const [run, jobs] of Object.entries(lists)) {
      const gameSeeds = new Set(jobs.map(j => j.seed));
      const dealSeeds = new Set();
      for (const job of jobs) {
        assert.ok(!gameSeeds.has(job.dealSeed), `${run} seed ${base} game ${job.gameNo}: deal seed ${job.dealSeed} is a game seed`);
        const partner = jobs[job.gameNo ^ 1];
        assert.equal(partner.pairNo, job.pairNo);
        assert.equal(partner.dealSeed, job.dealSeed, `${run} game ${job.gameNo}: the pair's deal seeds differ`);
        for (const seed of [job.seed, partner.seed]) {
          assert.ok(!seatSeeds(seed).includes(job.dealSeed), `${run} game ${job.gameNo}: deal seed is a seat seed`);
        }
        assert.ok(!seatSeeds(job.seed).includes(job.seed));
        dealSeeds.add(job.dealSeed);
      }
      assert.equal(dealSeeds.size, jobs.length / 2, `${run}: every pair has its own deal seed`);
      if (base === 1) {
        // With the default seed no seat stream of any game starts from any game's dice seed either
        assert.ok(jobs.every(j => seatSeeds(j.seed).every(s => !gameSeeds.has(s))), `${run}: a seat seed is a game seed`);
      }
    }
  }
});

// The first three d20s of a game's dice (the two initiative rolls and the first battle roll in a battle game)
// against the list position of the first three heroes drawn: the deal must not leak into the dice.
// Returns, per parity (0 even games, 1 odd), per draw k: |mean d20 (hero k in the list's first half) - (second half)|
function dealDiceSpread(jobs, dealSeedFor) {
  const names = heroes.filter(h => !h.disabled).map(h => h.name);
  const half = names.length / 2;
  const spread = { 0: [], 1: [] };
  for (const parity of [0, 1]) {
    for (let k = 0; k < 3; k++) {
      const sums = [[0, 0], [0, 0]];
      for (const job of jobs.filter(j => j.gameNo % 2 === parity)) {
        const drawn = drawTeams(names, createRng(dealSeedFor(job))).flat();
        const dice = createRng(job.seed);
        let d20 = 0;
        for (let i = 0; i <= k; i++) d20 = Math.floor(dice() * 20) + 1;
        const cell = sums[names.indexOf(drawn[k]) < half ? 0 : 1];
        cell[0] += d20;
        cell[1]++;
      }
      spread[parity].push(Math.abs(sums[0][0] / sums[0][1] - sums[1][0] / sums[1][1]));
    }
  }
  return spread;
}

test('deal seeds: the first d20s of a game do not depend on which heroes were drawn, in even and odd games', () => {
  const jobs = jobsFor('report', { seed: 1, games: 4000 });
  const spread = dealDiceSpread(jobs, job => job.dealSeed);
  for (const parity of [0, 1]) {
    spread[parity].forEach((d, k) => assert.ok(d < 1.0, `${parity ? 'odd' : 'even'} games, draw ${k + 1}: d20 means differ by ${d.toFixed(2)}`));
  }
  // The guard sees the old rule (deal seed = base + 2 * pairNo): even games replayed the deal as their dice
  const old = dealDiceSpread(jobs, job => (1 + 2 * job.pairNo) >>> 0);
  assert.ok(old[0].every(d => d > 5), `old rule, even games: ${old[0].map(d => d.toFixed(2)).join(', ')}`);
  assert.ok(old[1].every(d => d < 1.0));
});

// ---- Sanity self match (final review I2) ----

test('sanity self: seat 0 is measured in every pair, so a seat-0 advantage shows', () => {
  const records = [];
  // Seat 0 wins 4 games in 5, whoever goes first
  for (let g = 0; g < 400; g++) {
    records.push({ match: 'self', gameNo: 1200 + g, pairNo: 600 + Math.floor(g / 2), status: 'done', winner: g % 5 === 4 ? 1 : 0 });
  }
  const self = sanityStamp(records, { codeVersion: 'abc1234', date: 'd' }).results.find(r => r.match === 'self');
  assert.ok(Math.abs(self.winRate - 0.8) < 1e-9, `self win rate ${self.winRate}`);
  assert.equal(self.passed, false);
  assert.equal(self.games, 400);
});

// ---- Worker pool: time limit and dead workers (final review I1) ----

const STUB_WORKER = path.join(__dirname, 'support', 'stubArenaWorker.js');
const stubJobs = stubs => stubs.map((stub, gameNo) => ({
  run: 'report', match: 'full', gameNo, pairNo: Math.floor(gameNo / 2), seed: 100 + gameNo, stub
}));
async function collect(jobs, opts) {
  const records = [];
  await runJobs(jobs, { workerFile: STUB_WORKER, ...opts }, r => records.push(r));
  return new Map(records.map(r => [r.gameNo, r]));
}

test('runJobs: a game over the time limit is saved as an error with its seed, and a new worker plays on', async () => {
  const got = await collect(stubJobs([null, 'hang', null, null, null]), { workers: 2, gameTimeoutMs: 300 });
  assert.deepEqual([...got.keys()].sort(), [0, 1, 2, 3, 4]);
  assert.equal(got.get(1).status, 'error');
  assert.equal(got.get(1).seed, 101);
  assert.match(got.get(1).error.message, /game 1 \(seed 101\) timed out after 300 ms/);
  [0, 2, 3, 4].forEach(n => assert.equal(got.get(n).status, 'done'));
  // Two hanging games on a single worker: each is cut off and its worker replaced in turn
  const one = await collect(stubJobs(['hang', 'hang', null]), { workers: 1, gameTimeoutMs: 200 });
  assert.deepEqual([0, 1, 2].map(n => one.get(n).status), ['error', 'error', 'done']);
});

test('runJobs: a worker that dies (uncaught error or non-zero exit) saves its game as an error and is replaced', async () => {
  const got = await collect(stubJobs([null, 'throw', null, 'exit', null, null]), { workers: 2, gameTimeoutMs: 0 });
  assert.deepEqual([...got.keys()].sort(), [0, 1, 2, 3, 4, 5]);
  assert.equal(got.get(1).status, 'error');
  assert.match(got.get(1).error.message, /game 1 \(seed 101\): its worker died: stub worker broke on game 1/);
  assert.equal(got.get(3).status, 'error');
  assert.match(got.get(3).error.message, /game 3 \(seed 103\): its worker exited with code 3/);
  [0, 2, 4, 5].forEach(n => assert.equal(got.get(n).status, 'done'));
});

test('runJobs: workers that keep dying give up the run with a clear message, after saving the games they held', async () => {
  const records = [];
  await assert.rejects(
    runJobs(stubJobs(Array(10).fill('throw')), { workerFile: STUB_WORKER, workers: 1 }, r => records.push(r)),
    /Arena workers keep dying: 6 in a row without a finished game/
  );
  assert.equal(records.length, 6);
  assert.ok(records.every(r => r.status === 'error'));
  // A finished game in between resets the count
  const mixed = await collect(stubJobs(['throw', 'throw', 'throw', 'throw', 'throw', null, 'throw', 'throw', null]), { workers: 1 });
  assert.equal(mixed.size, 9);
});

test('runJobs: stop() ends a pool whose games hang, once every worker has exited', async () => {
  const control = {};
  const records = [];
  const pool = runJobs(stubJobs(['hang', 'hang', 'hang']), { workerFile: STUB_WORKER, workers: 2, control, gameTimeoutMs: 0 }, r => records.push(r));
  setTimeout(() => control.stop(), 200);
  await pool; // settles only once every worker has exited
  assert.equal(records.length, 0);
});

test('a timed-out game is saved, so a resume does not play it again', async () => {
  const root = tempDir();
  const { log } = console;
  console.log = () => {};
  try {
    const jobs = stubJobs([null, null, 'hang', null]);
    const dir = path.join(root, 'report');
    const prep = prepareRun(dir, meta({ run: 'report', games: 4 }));
    const runner = (list, opts, onRecord) => runJobs(list, { ...opts, workerFile: STUB_WORKER }, onRecord);
    const outcome = await playJobs(jobs, dir, prep.done, { runner, signals: false, workers: 2, gameTimeoutMs: 250 });
    assert.deepEqual(outcome, { interrupted: false, missing: [] });
    const again = prepareRun(dir, meta({ run: 'report', games: 4 }));
    assert.equal(again.resumed, true);
    assert.deepEqual(jobs.filter(j => !again.done.has(j.gameNo)), []);
    assert.match(again.done.get(2).error.message, /timed out/);
  } finally {
    console.log = log;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('replayCommand: run, base seed, --games where the run takes it, --only; --game-timeout-min', () => {
  assert.equal(replayCommand('report', { seed: 9, games: 4000 }, 12), 'node bot/arena.js report --seed 9 --games 4000 --only 12');
  assert.equal(replayCommand('sanity', { seed: 1, games: 2400 }, 3), 'node bot/arena.js sanity --seed 1 --only 3');
  assert.equal(replayCommand('versus', { seed: 2, games: 40, a: { tries: 8 }, b: { tries: 4 } }, 5),
    'node bot/arena.js versus --seed 2 --games 40 --a \'{"tries":8}\' --b \'{"tries":4}\' --only 5');
  assert.equal(parseArgs(['report', '--game-timeout-min', '0']).gameTimeoutMin, 0);
  assert.equal(parseArgs(['report']).gameTimeoutMin, 20);
  assert.throws(() => parseArgs(['report', '--game-timeout-min', '-1']), /negative/);
});
