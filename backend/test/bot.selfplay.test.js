// Self-play (bot/selfplay.js, self-taught bot Task 5): positions saved by play.js, samples from a record, one small
// play + learn round, and the gate's rule.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const heroList = require('../heros.json');
const { setRandomSource } = require('../utils');
const { createRng } = require('../bot/rng');
const { arenaManager } = require('../bot/arenaWorker');
const { createBrain } = require('../bot/brain');
const { createEncoder } = require('../bot/judgeInputs');
const { newModel, createJudge } = require('../bot/judge');
const { loadModel } = require('../bot/judgeTrain');
const { playGame } = require('../bot/play');
const { samplesOf, keptPositions, readSamples, selfPlayJobs, play, learn, gate, gateRule, gateResult, parseArgs } = require('../bot/selfplay');

afterEach(() => { setRandomSource(null); });

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bot-selfplay-'));
const quiet = () => {};

// A saved position with made-up numbers
function position(side, explored = false) {
  const slot = hero => ({ hero, x: [0, 1, 0.5] });
  return { mine: [slot(0), slot(1), slot(2)], theirs: [slot(3), slot(4), slot(-1)], global: [1, 0], side, explored };
}

function record(fields) {
  return { gameNo: 0, pairNo: 0, seed: 11, status: 'done', winner: 0, positions: [position(0), position(1), position(0, true)], ...fields };
}

test('a finished game gives samples with result 1 for the winner side and 0 for the loser', () => {
  const samples = samplesOf(record({ winner: 1 }));
  assert.deepEqual(samples.map(s => s.result), [0, 1, 0]); // the explored position is kept
  assert.ok(samples.every(s => s.game === 11), 'game id defaults to the seed');
  assert.deepEqual(samplesOf(record({ winner: 0 }), 'g7').map(s => [s.result, s.game]), [[1, 'g7'], [0, 'g7'], [1, 'g7']]);
  assert.deepEqual(samples[0].mine, position(0).mine);
});

test('a tie gives 0.5; an unfinished or error record gives no samples', () => {
  assert.deepEqual(samplesOf(record({ winner: 'tie' })).map(s => s.result), [0.5, 0.5, 0.5]);
  assert.deepEqual(samplesOf(record({ status: 'unfinished', winner: null })), []);
  assert.deepEqual(samplesOf(record({ status: 'error', winner: null })), []);
  assert.deepEqual(samplesOf(record({ positions: undefined })), []);
});

test('positions are recorded for both seats and the start of battle', async () => {
  const { log, warn } = console;
  console.log = quiet; console.warn = quiet;
  try {
    const gm = arenaManager();
    gm.getOwnedHeroes = async () => gm.heroes;
    const encoder = createEncoder(heroList);
    const judge = createJudge(newModel({
      heroNames: encoder.heroNames, slotSize: encoder.slotSize, globalSize: encoder.globalSize, rng: createRng(0)
    }), heroList);
    const makeBrain = () => createBrain({ heroes: heroList, tables: { heroes: {}, pairs: {} }, judges: { random: judge } });
    const jobs = selfPlayJobs({ model: 'random', games: 4, seed: 7, tries: 4, depth: 'move', explore: 0.3 });
    for (const job of [jobs[0], jobs[2]]) { // a battle-only game and a draft
      const withPositions = await playGame(gm, job, { brain: makeBrain(), encoder });
      gm.games.clear(); gm.playerGameMap.clear();
      const without = await playGame(gm, { ...job, positions: false }, { brain: makeBrain() });
      gm.games.clear(); gm.playerGameMap.clear();
      assert.equal(withPositions.status, 'done', `${job.kind}: ${withPositions.error && withPositions.error.message}`);
      const p = withPositions.positions;
      assert.deepEqual([p[0].side, p[1].side, p[0].explored, p[1].explored], [0, 1, false, false], 'start of battle, both sides');
      assert.deepEqual([...new Set(p.slice(2).map(x => x.side))].sort(), [0, 1], 'decisions of both seats');
      assert.ok(p.some(x => x.explored), 'explore 0.3 explores some moves');
      // Forced moves (one candidate) are not saved, so there are fewer battle positions than battle decisions
      assert.ok(p.length - 2 < withPositions.brain.decisions, `${p.length - 2} v ${withPositions.brain.decisions}`);
      for (const x of p) {
        assert.ok(Array.isArray(x.global) && Array.isArray(x.mine[0].x), 'plain arrays');
        assert.equal(x.mine[0].x.length, encoder.slotSize);
        assert.ok(Number.isInteger(x.mine[0].hero));
        assert.ok(x.global.every(v => Math.round(v * 1e4) / 1e4 === v), 'at most 4 decimals');
      }
      // Recording changes nothing in the game, and without job.positions the record has no positions field
      assert.ok(!('positions' in without));
      const strip = r => JSON.stringify({ ...r, positions: undefined, brain: { ...r.brain, ms: 0 } });
      assert.equal(strip(withPositions), strip(without));
    }
  } finally {
    console.log = log; console.warn = warn;
  }
});

test('play then learn on 40 random-model games writes a loadable model under 2 MB', async () => {
  const dir = path.join(tempDir(), 'round');
  const file = path.join(tempDir(), 'model.json');
  const played = await play(parseArgs(['play', '--model', 'random', '--games', '40', '--seed', '3', '--out', dir,
    '--tries', '4', '--keep', '6', '--workers', '2']), { log: quiet });
  assert.equal(played.errors, 0);
  assert.ok(played.positions > 40);
  assert.ok(fs.readdirSync(dir).includes('positions-0.jsonl'));
  const lines = fs.readFileSync(path.join(dir, 'positions-0.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 40);
  const kinds = lines.map(l => JSON.parse(l).kind);
  assert.equal(kinds.filter(k => k === 'battle').length, 20);
  assert.equal(kinds.filter(k => k === 'draft').length, 20);
  assert.ok(lines.every(l => JSON.parse(l).positions.length <= 2 + 6), '--keep 6: the two starts and 6 others at most');

  const learned = await learn(parseArgs(['learn', '--from', dir, '--base', 'none', '--out', file, '--generation', '1',
    '--epochs', '2']), { log: quiet });
  assert.ok(learned.holdout > 0 && Number.isFinite(learned.holdoutLoss));
  assert.ok(learned.bestEpoch >= 1 && learned.bestEpoch <= learned.epochsRun);
  // The same files and flags again: the same model, byte for byte (games are read in gameNo order, not file order)
  const file2 = path.join(tempDir(), 'model.json');
  await learn(parseArgs(['learn', '--from', dir, '--base', 'none', '--out', file2, '--generation', '1', '--epochs', '2']),
    { log: quiet });
  assert.equal(fs.readFileSync(file2, 'utf8'), fs.readFileSync(file, 'utf8'));
  assert.ok(fs.statSync(file).size < 2 * 1024 * 1024);
  const model = loadModel(file);
  assert.equal(model.generation, 1);
  createJudge(model, heroList); // usable as a judge for today's heroes
  await assert.rejects(play(parseArgs(['play', '--model', 'random', '--games', '2', '--out', dir]), { log: quiet }),
    /already holds positions/);
});

test('gate prints REJECTED and exits 3 when a model plays itself (win rate inside the margin)', async () => {
  // A stand-in runner: each pair's two games split one win each (as a model against itself would, on average)
  const runJobs = async (jobs, opts, onRecord) => {
    for (const job of jobs) onRecord({ ...job, status: 'done', winner: (job.gameNo + job.pairNo) % 2 === 0 ? 0 : 1 });
  };
  const lines = [];
  const code = await gate(parseArgs(['gate', '--a', 'm', '--b', 'm', '--games', '20', '--seed', '1', '--workers', '1']),
    { runJobs, log: line => lines.push(line) });
  assert.equal(code, 3);
  assert.equal(lines[lines.length - 1], 'REJECTED');
  assert.ok(lines.some(l => l.startsWith('--a win rate 50.00%')), lines.join('\n'));
  // The same games all won by --a: ACCEPTED
  const allA = async (jobs, opts, onRecord) => {
    for (const job of jobs) onRecord({ ...job, status: 'done', winner: job.pairNo % 2 });
  };
  const out = [];
  assert.equal(await gate(parseArgs(['gate', '--a', 'm', '--b', 'n', '--games', '20']), { runJobs: allA, log: l => out.push(l) }), 0);
  assert.equal(out[out.length - 1], 'ACCEPTED');
});

test('the gate rule: accepted only when winRate - margin > 0.5', () => {
  assert.equal(gateRule(0.6, 0.05), true);
  assert.equal(gateRule(0.55, 0.05), false); // exactly 0.5 is not enough
  assert.equal(gateRule(0.54, 0.05), false);
  assert.equal(gateRule(0.9, 0), true);
  // gateResult counts pairs as versus does: --a in seat pairNo % 2, ties 0.5, unfinished and errors left out
  const r = gateResult([
    { pairNo: 0, status: 'done', winner: 0 }, { pairNo: 0, status: 'done', winner: 'tie' },
    { pairNo: 1, status: 'done', winner: 0 }, { pairNo: 1, status: 'error', winner: null },
    { pairNo: 2, status: 'unfinished', winner: null }
  ]);
  assert.equal(r.pairs, 2);
  assert.equal(r.winRate, (0.75 + 0) / 2);
  assert.equal(r.accepted, false);
});

test('keptPositions keeps the two starts and `keep` others, the same ones for the same game, in game order', () => {
  const positions = Array.from({ length: 30 }, (_, i) => ({ ...position(i % 2), n: i }));
  const game = { seed: 99, positions };
  const kept = keptPositions(game, 5);
  assert.equal(kept.length, 7);
  assert.deepEqual(kept.slice(0, 2).map(p => p.n), [0, 1]);
  const ns = kept.slice(2).map(p => p.n);
  assert.deepEqual(ns, ns.slice().sort((a, b) => a - b));
  assert.ok(ns.every(n => n >= 2));
  assert.deepEqual(keptPositions({ seed: 99, positions }, 5), kept);
  assert.notDeepEqual(keptPositions({ seed: 100, positions }, 5).map(p => p.n), kept.map(p => p.n));
  assert.equal(keptPositions(game, 100).length, 30, 'fewer than keep: all of them');
  assert.equal(keptPositions(game, null).length, 30);
  assert.deepEqual(keptPositions({ seed: 1, positions: [] }, 5), []);
});

// A folder of positions files written by hand
function writeRound(lines, { playJson = true } = {}) {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'positions-0.jsonl'), lines.join('\n') + '\n');
  if (playJson) fs.writeFileSync(path.join(dir, 'play.json'), '{}');
  return dir;
}
const line = (gameNo, winner) => JSON.stringify(record({ gameNo, seed: 1000 + gameNo, winner }));

test('readSamples puts games in gameNo order whatever order the file has', async () => {
  const dir = writeRound([line(2, 0), line(0, 1), line(1, 'tie')]);
  const { samples, games, used, skipped } = await readSamples([dir]);
  assert.deepEqual([games, used, skipped], [3, 3, 0]);
  assert.deepEqual([...new Set(samples.map(s => s.game))], ['0:0', '0:1', '0:2']);
  assert.ok(samples[0].global instanceof Float32Array && samples[0].mine[0].x instanceof Float32Array, 'packed');
  assert.deepEqual(Array.from(samples[0].mine[0].x), [0, 1, 0.5]);
});

test('readSamples skips a cut-off last line, throws on a bad line elsewhere, warns without play.json', async () => {
  const cut = writeRound([line(0, 0), line(1, 1).slice(0, 40)]);
  const ok = await readSamples([cut]);
  assert.deepEqual([ok.games, ok.skipped], [1, 1]);
  const broken = writeRound([line(0, 0), '{ not json', line(1, 1)]);
  await assert.rejects(readSamples([broken]), /positions-0\.jsonl line 2 is not valid JSON/);
  const warnings = [];
  await readSamples([writeRound([line(0, 0)], { playJson: false })], w => warnings.push(w));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /play did not finish/);
});

// ---- The round driver (Task 7): driveRounds with stand-in steps, a store in memory and a made-up clock ----

const { driveRounds, roundSeed, isDraftPair, unitsResult, windowOf, makeSteps, fileStore } = require('../bot/selfplay');

const ROUND_OPTS = { rounds: 3, games: 100, gateGames: 1600, keep: 2, hours: 60, seed: 1 };
const copy = x => (x === null || x === undefined ? null : JSON.parse(JSON.stringify(x)));

// A store in memory: what driveRounds saved last, every save, and the rounds.log lines
function memoryStore(start = null) {
  const store = { saved: copy(start), saves: [], lines: [] };
  store.load = () => copy(store.saved);
  store.save = (state) => { store.saved = copy(state); store.saves.push(copy(state)); };
  store.log = line => store.lines.push(line);
  return store;
}

// Stand-in steps. verdicts: one per gate batch, 'win' (all pairs to --a), 'lose' or 'even' (inside the margin).
// minutesPerStep: what each step adds to the made-up clock.
function standInSteps(verdicts, clock, minutesPerStep = 10) {
  const calls = [];
  let next = 0;
  const units = v => Array.from({ length: 800 }, (_, k) => (v === 'win' ? 1 : v === 'lose' ? 0 : k % 2));
  const step = (name, answer) => async (args) => {
    calls.push({ ...copy(args), step: name });
    clock.ms += minutesPerStep * 60000;
    return answer(args);
  };
  const steps = {
    play: step('play', a => ({ games: a.games })),
    learn: step('learn', () => ({ holdoutLoss: 0.6, baseLoss: 0.7, bestEpoch: 2 })),
    gate: step('gate', (a) => {
      if (next >= verdicts.length) throw new Error('more gate batches than the test planned');
      return { units: units(verdicts[next++]), games: a.games, unfinished: 0, errors: 0 };
    }),
    accept: step('accept', () => undefined),
    discard: step('discard', () => undefined),
    prune: async dirs => calls.push({ step: 'prune', dirs: copy(dirs) })
  };
  return { steps, calls, of: name => calls.filter(c => c.step === name) };
}

const madeUpClock = () => {
  const clock = { ms: 0 };
  clock.now = () => clock.ms;
  return clock;
};

test('accepted round advances the generation and resets failuresInARow', async () => {
  const clock = madeUpClock();
  const store = memoryStore({ generation: 2, accepted: 'gen-2', failuresInARow: 2, hoursUsed: 1, nextAttempt: 4,
    positionDirs: ['gen-2-1'], round: null, history: [] });
  const s = standInSteps(['win'], clock);
  const got = await driveRounds({ ...ROUND_OPTS, rounds: 1 }, s.steps, store, { now: clock.now, log: quiet });
  assert.equal(got.code, 0);
  assert.equal(store.saved.generation, 3);
  assert.equal(store.saved.accepted, 'gen-3');
  assert.equal(store.saved.failuresInARow, 0);
  assert.equal(store.saved.nextAttempt, 1);
  assert.equal(store.saved.round, null);
  // the candidate is gated under its own name against the accepted model, then saved as gen-3
  assert.deepEqual(s.of('play').map(c => [c.dir, c.model, c.games]), [['gen-3-4', 'gen-2', 100]]);
  assert.deepEqual(s.of('learn').map(c => [c.from, c.base, c.cand, c.generation]), [[['gen-2-1', 'gen-3-4'], 'gen-2', 'cand-3-4', 3]]);
  assert.deepEqual(s.of('gate').map(c => [c.a, c.b, c.games]), [['cand-3-4', 'gen-2', 1600]]);
  assert.deepEqual(s.of('accept').map(c => [c.cand, c.name]), [['cand-3-4', 'gen-3']]);
  assert.equal(s.of('discard').length, 0);
  // one plain line in rounds.log, and the run time counted (4 steps of 10 minutes)
  assert.equal(store.lines.length, 1);
  assert.match(store.lines[0], /^gen 3: 100 games, holdout loss 0\.600 \(was 0\.700\), gate 100\.0% ±0\.0 over 1,600 games \(0 unfinished, 0 errors\): ACCEPTED, 40 min$/);
  assert.ok(Math.abs(store.saved.hoursUsed - (1 + 40 / 60)) < 1e-9);
  assert.equal(store.saved.history.length, 1);
  // every step's seed differs
  const seeds = [...s.of('play'), ...s.of('learn'), ...s.of('gate')].map(c => c.seed);
  assert.equal(new Set(seeds).size, seeds.length);
});

test('rejected round retries once with double the games, then stops with code 3', async () => {
  const clock = madeUpClock();
  const store = memoryStore();
  const s = standInSteps(['lose', 'lose'], clock);
  const printed = [];
  const got = await driveRounds(ROUND_OPTS, s.steps, store, { now: clock.now, log: l => printed.push(l) });
  assert.equal(got.code, 3);
  assert.deepEqual(s.of('play').map(c => [c.dir, c.model, c.games]), [['gen-1-1', 'random', 100], ['gen-1-2', 'random', 200]]);
  // the retry trains on the rejected try's positions too, as a new candidate name
  assert.deepEqual(s.of('learn').map(c => [c.from, c.cand]), [[['gen-1-1'], 'cand-1-1'], [['gen-1-1', 'gen-1-2'], 'cand-1-2']]);
  assert.deepEqual(s.of('discard').map(c => c.cand), ['cand-1-1', 'cand-1-2']);
  assert.equal(s.of('accept').length, 0);
  assert.notEqual(s.of('play')[0].seed, s.of('play')[1].seed);
  assert.equal(store.saved.generation, 0);
  assert.equal(store.saved.accepted, 'random');
  assert.equal(store.saved.failuresInARow, 1);
  assert.equal(store.saved.round, null);
  assert.equal(store.lines.length, 2);
  assert.match(store.lines[1], /^gen 1 \(retry\): 200 games, .*REJECTED/);
  assert.match(printed[printed.length - 1], /rejected twice/);
});

test('three failures in a row stop with code 4', async () => {
  const clock = madeUpClock();
  const store = memoryStore({ generation: 1, accepted: 'gen-1', failuresInARow: 2, hoursUsed: 5, nextAttempt: 5,
    positionDirs: ['gen-2-3', 'gen-2-4'], round: null, history: [] });
  const s = standInSteps(['lose', 'lose'], clock);
  const printed = [];
  const got = await driveRounds(ROUND_OPTS, s.steps, store, { now: clock.now, log: l => printed.push(l) });
  assert.equal(got.code, 4);
  assert.equal(store.saved.failuresInARow, 3);
  assert.match(printed[printed.length - 1], /stop rule: 3 rounds in a row with no accepted model/);
  // started again, it stops at once without playing
  const again = standInSteps([], clock);
  const printed2 = [];
  const got2 = await driveRounds(ROUND_OPTS, again.steps, store, { now: clock.now, log: l => printed2.push(l) });
  assert.equal(got2.code, 4);
  assert.equal(again.calls.length, 0);
  assert.match(printed2[printed2.length - 1], /rounds in a row with no accepted model/);
});

test('hoursUsed past the limit stops with code 4 before a new round starts', async () => {
  const clock = madeUpClock();
  // the first round takes 4 steps of 30 minutes: 59.5 + 2 = 61.5 hours, past 60, so no second round
  const store = memoryStore({ ...{ generation: 0, accepted: 'random', failuresInARow: 0, nextAttempt: 1, positionDirs: [],
    round: null, history: [] }, hoursUsed: 59.5 });
  const s = standInSteps(['win'], clock, 30);
  const printed = [];
  const got = await driveRounds(ROUND_OPTS, s.steps, store, { now: clock.now, log: l => printed.push(l) });
  assert.equal(got.code, 4);
  assert.equal(s.of('play').length, 1, 'the round under way finishes; the next one does not start');
  assert.equal(store.saved.generation, 1);
  assert.equal(store.saved.round, null);
  assert.ok(store.saved.hoursUsed >= 61.5 - 1e-9);
  assert.match(printed[printed.length - 1], /stop rule: the time limit is used up/);
  // already past it: nothing is played
  const none = standInSteps([], clock);
  assert.equal((await driveRounds(ROUND_OPTS, none.steps, store, { now: clock.now, log: quiet })).code, 4);
  assert.equal(none.calls.length, 0);
});

test('a run resumed from state.json continues at the saved generation', async () => {
  // A run stopped during learn: play is done and saved, so the games are not played again
  const clock = madeUpClock();
  const first = memoryStore();
  const s1 = standInSteps(['win'], clock);
  s1.steps.learn = async () => { throw new Error('stopped'); };
  await assert.rejects(driveRounds(ROUND_OPTS, s1.steps, first, { now: clock.now, log: quiet }), /stopped/);
  const midRound = first.saved;
  assert.equal(midRound.round.generation, 1);
  assert.ok(midRound.round.play, 'play was saved before learn ran');
  assert.equal(midRound.round.learn, null);

  const s2 = standInSteps(['win', 'win'], clock);
  const resumed = memoryStore(midRound);
  const got = await driveRounds({ ...ROUND_OPTS, rounds: 2 }, s2.steps, resumed, { now: clock.now, log: quiet });
  assert.equal(got.code, 0);
  assert.equal(s2.of('play').length, 1, 'only the second round plays');
  assert.equal(s2.of('play')[0].dir, 'gen-2-1');
  assert.deepEqual(s2.of('learn').map(c => [c.cand, c.seed]), [['cand-1-1', midRound.round.seeds.learn], ['cand-2-1', roundSeed(1, 2, 1, 'learn')]]);
  assert.equal(resumed.saved.generation, 2);
  assert.equal(resumed.saved.accepted, 'gen-2');

  // A state saved between rounds: the next round is generation + 1 against the accepted model
  const s3 = standInSteps(['win'], clock);
  const between = memoryStore({ generation: 4, accepted: 'gen-4', failuresInARow: 0, hoursUsed: 3, nextAttempt: 1,
    positionDirs: ['gen-3-1', 'gen-4-1'], round: null, history: [] });
  await driveRounds({ ...ROUND_OPTS, rounds: 1 }, s3.steps, between, { now: clock.now, log: quiet });
  assert.deepEqual(s3.of('play').map(c => [c.dir, c.model]), [['gen-5-1', 'gen-4']]);
  assert.deepEqual(s3.of('prune').map(c => c.dirs), [['gen-3-1']], 'positions older than --keep 2 generations are removed');
  assert.equal(between.saved.generation, 5);
});

test('a gate inside the margin at the first batch plays a second batch and judges on both', async () => {
  const clock = madeUpClock();
  const store = memoryStore();
  const s = standInSteps(['even', 'win'], clock);
  await driveRounds({ ...ROUND_OPTS, rounds: 1 }, s.steps, store, { now: clock.now, log: quiet });
  const gates = s.of('gate');
  assert.equal(gates.length, 2);
  assert.notEqual(gates[0].seed, gates[1].seed);
  assert.match(store.lines[0], /gate 75\.0% ±[\d.]+ over 3,200 games \(0 unfinished, 0 errors\): ACCEPTED/);
  const joined = unitsResult([...Array.from({ length: 800 }, (_, k) => k % 2), ...Array(800).fill(1)]);
  assert.ok(Math.abs(store.saved.history[0].winRate - joined.winRate) < 1e-12);
});

test('roundSeed differs by generation, attempt and step, and is the same for the same numbers', () => {
  const seeds = [];
  for (const g of [1, 2]) for (const a of [1, 2]) for (const step of ['play', 'learn', 'gate1', 'gate2']) seeds.push(roundSeed(1, g, a, step));
  assert.equal(new Set(seeds).size, seeds.length);
  assert.equal(roundSeed(1, 3, 2, 'play'), roundSeed(1, 3, 2, 'play'));
  assert.notEqual(roundSeed(1, 3, 2, 'play'), roundSeed(2, 3, 2, 'play'));
});

test('draft share: 0.5 is every odd pair (as before), 0.25 one pair in four, 0 none', () => {
  const drafts = share => Array.from({ length: 8 }, (_, p) => (isDraftPair(p, share) ? 'd' : 'b')).join('');
  assert.equal(drafts(0.5), 'bdbdbdbd');
  assert.equal(drafts(0.25), 'bbbdbbbd');
  assert.equal(drafts(0), 'bbbbbbbb');
  assert.equal(drafts(1), 'dddddddd');
  const jobs = selfPlayJobs({ model: 'random', games: 8, seed: 1, tries: 4, depth: 'move', explore: 0 });
  assert.deepEqual(jobs.map(j => j.kind), ['battle', 'battle', 'draft', 'draft', 'battle', 'battle', 'draft', 'draft']);
});

test('a learn that keeps epoch 0 (no better than the base) is rejected without a gate, and counts as a rejection', async () => {
  const clock = madeUpClock();
  const store = memoryStore({ generation: 1, accepted: 'gen-1', failuresInARow: 0, hoursUsed: 0, nextAttempt: 1,
    positionDirs: ['gen-1-1'], round: null, history: [] });
  const s = standInSteps([], clock); // no gate batch is planned: a gate call throws
  s.steps.learn = async (a) => { s.calls.push({ ...copy(a), step: 'learn' }); return { holdoutLoss: 0.65, baseLoss: 0.65, bestEpoch: 0 }; };
  const got = await driveRounds({ ...ROUND_OPTS, rounds: 1 }, s.steps, store, { now: clock.now, log: quiet });
  assert.equal(got.code, 3, 'try and retry both kept epoch 0: rejected twice');
  assert.equal(s.of('gate').length, 0);
  assert.deepEqual(s.of('discard').map(c => c.cand), ['cand-2-1', 'cand-2-2']);
  assert.deepEqual(s.of('play').map(c => c.games), [100, 200], 'the retry still doubles the games');
  assert.equal(store.lines.length, 2);
  assert.match(store.lines[0], /^gen 2: 100 games, holdout loss 0\.650 \(was 0\.650\), no better than the last version on unseen games: REJECTED without a gate, \d+ min$/);
  assert.equal(store.saved.history[0].gated, false);
  assert.equal(store.saved.history[0].winRate, null);
  assert.equal(store.saved.failuresInARow, 1);
});

test('a gate batch with over 2% errors stops the run with code 1, not kept; started again it replays the batch', async () => {
  const clock = madeUpClock();
  const store = memoryStore();
  const s = standInSteps([], clock);
  const seeds = [];
  s.steps.gate = async (a) => { seeds.push(a.seed); return { units: Array(800).fill(1), games: a.games, unfinished: 2, errors: 33 }; }; // 33 > 32
  const printed = [];
  const got = await driveRounds(ROUND_OPTS, s.steps, store, { now: clock.now, log: l => printed.push(l) });
  assert.equal(got.code, 1);
  assert.match(printed[printed.length - 1], /33 of 1600 games .* ended in an error .* a bug.*plays it again on the same seed/);
  assert.equal(store.saved.round.gate1, null, 'the failing batch is not kept');
  assert.deepEqual(store.saved.round.gateErrorStops, [{ batch: 'gate1', errors: 33, unfinished: 2, games: 1600 }]);
  assert.equal(s.of('accept').length, 0, 'no verdict on a broken gate');
  // the bug fixed: started again, the batch is played again on the same seed, and the round goes on
  const fixed = standInSteps([], clock);
  fixed.steps.gate = async (a) => { seeds.push(a.seed); return { units: Array(800).fill(1), games: a.games, unfinished: 0, errors: 0 }; };
  const again = await driveRounds({ ...ROUND_OPTS, rounds: 1 }, fixed.steps, store, { now: clock.now, log: quiet });
  assert.equal(again.code, 0);
  assert.equal(seeds.length, 2);
  assert.equal(seeds[0], seeds[1]);
  assert.equal(fixed.of('play').length + fixed.of('learn').length, 0, 'play and learn are not done again');
  assert.equal(store.saved.generation, 1);
  // 32 errors (2%) is still allowed
  const ok = standInSteps([], clock);
  ok.steps.gate = async a => ({ units: Array(800).fill(1), games: a.games, unfinished: 0, errors: 32 });
  const store2 = memoryStore();
  assert.equal((await driveRounds({ ...ROUND_OPTS, rounds: 1 }, ok.steps, store2, { now: clock.now, log: quiet })).code, 0);
  assert.match(store2.lines[0], /\(0 unfinished, 32 errors\): ACCEPTED/);
});

test('a step that never finishes is started at most twice; the third start stops with code 1 naming the step', async () => {
  const clock = madeUpClock();
  const store = memoryStore();
  const crashing = () => {
    const s = standInSteps([], clock);
    s.steps.learn = async () => { throw new Error('out of memory'); };
    return s;
  };
  await assert.rejects(driveRounds(ROUND_OPTS, crashing().steps, store, { now: clock.now, log: quiet }), /out of memory/);
  assert.equal(store.saved.round.starts.learn, 1);
  await assert.rejects(driveRounds(ROUND_OPTS, crashing().steps, store, { now: clock.now, log: quiet }), /out of memory/);
  assert.equal(store.saved.round.starts.learn, 2);
  const third = crashing();
  const printed = [];
  const got = await driveRounds(ROUND_OPTS, third.steps, store, { now: clock.now, log: l => printed.push(l) });
  assert.equal(got.code, 1);
  assert.match(printed[printed.length - 1], /the learn step of gen 1, try 1 was started 2 times before and never finished/);
  assert.equal(third.of('play').length, 0, 'play was saved, not played again');
  // a step that finishes clears its count
  assert.equal(store.saved.round.starts.play, undefined);
});

test('a resumed run finishes the second gate batch at the size the attempt started with', async () => {
  const clock = madeUpClock();
  const first = memoryStore();
  const s1 = standInSteps(['even'], clock); // the second batch is not planned: the gate throws, as a stop mid-gate
  await assert.rejects(driveRounds(ROUND_OPTS, s1.steps, first, { now: clock.now, log: quiet }), /more gate batches/);
  assert.equal(first.saved.round.gateGames, 1600);
  const s2 = standInSteps(['win'], clock);
  await driveRounds({ ...ROUND_OPTS, gateGames: 400, rounds: 1 }, s2.steps, memoryStore(first.saved), { now: clock.now, log: quiet });
  assert.deepEqual(s2.of('gate').map(c => c.games), [1600]);
});

test('--keep counts generations: a retry and its first try are one', () => {
  assert.deepEqual(windowOf(['gen-1-1', 'gen-2-1', 'gen-2-2', 'gen-3-1'], 2), ['gen-2-1', 'gen-2-2', 'gen-3-1']);
  assert.deepEqual(windowOf(['gen-1-1', 'gen-2-1', 'gen-2-2', 'gen-3-1'], 1), ['gen-3-1']);
  assert.deepEqual(windowOf(['gen-4-3', 'gen-4-4'], 3), ['gen-4-3', 'gen-4-4']);
  // at most the newest 2 folders of a generation: tries of earlier runs drop out
  assert.deepEqual(windowOf(['gen-3-1', 'gen-4-1', 'gen-4-2', 'gen-4-3', 'gen-4-4'], 3), ['gen-3-1', 'gen-4-3', 'gen-4-4']);
  assert.throws(() => windowOf(['smoke'], 3), /not named gen-<G>-<attempt>/);
});

test('rounds retried across runs keep at most two folders of the generation; older ones are pruned at the verdict', async () => {
  const clock = madeUpClock();
  // generation 2 failed in two earlier runs (folders gen-2-1 .. gen-2-4); this run's try is gen-2-5
  const store = memoryStore({ generation: 1, accepted: 'gen-1', failuresInARow: 2, hoursUsed: 0, nextAttempt: 5,
    positionDirs: ['gen-1-1', 'gen-2-1', 'gen-2-2', 'gen-2-3', 'gen-2-4'], round: null, history: [] });
  const s = standInSteps(['win'], clock);
  await driveRounds({ ...ROUND_OPTS, keep: 3, rounds: 1 }, s.steps, store, { now: clock.now, log: quiet });
  assert.deepEqual(s.of('learn')[0].from, ['gen-1-1', 'gen-2-4', 'gen-2-5']);
  assert.deepEqual(s.of('prune').map(c => c.dirs), [['gen-2-1', 'gen-2-2', 'gen-2-3']]);
  assert.deepEqual(store.saved.positionDirs, ['gen-1-1', 'gen-2-4', 'gen-2-5']);
});

test('rounds flags: --out may not be empty; --rate is a number from 0, default chosen by the base', () => {
  assert.throws(() => parseArgs(['rounds', '--rounds', '1', '--out', '']), /--out needs a value/);
  assert.equal(parseArgs(['rounds', '--rounds', '1']).rate, null);
  assert.equal(parseArgs(['rounds', '--rounds', '1', '--rate', '0.001']).rate, 0.001);
  assert.equal(parseArgs(['learn', '--from', 'a', '--base', 'none', '--out', 'f', '--generation', '1', '--rate', '0']).rate, 0);
});

test('the real file steps: accept twice is harmless, judgeModel.json only for the default folder, discard, prune, store', async () => {
  const root = tempDir();
  const models = path.join(root, 'models');
  fs.mkdirSync(models, { recursive: true });
  const current = path.join(root, 'judgeModel.json');
  const steps = makeSteps({ out: root }, quiet, { defaultOut: root, currentFile: current });
  fs.writeFileSync(path.join(models, 'cand-1-1.json'), '{"m":1}');
  await steps.accept({ cand: 'cand-1-1', name: 'gen-1' });
  await steps.accept({ cand: 'cand-1-1', name: 'gen-1' }); // again, as after a stop mid-verdict
  assert.equal(fs.readFileSync(path.join(models, 'gen-1.json'), 'utf8'), '{"m":1}');
  assert.ok(!fs.existsSync(path.join(models, 'cand-1-1.json')));
  assert.equal(fs.readFileSync(current, 'utf8'), '{"m":1}');
  await assert.rejects(steps.accept({ cand: 'cand-9-1', name: 'gen-9' }), /neither cand-9-1 nor gen-9/);

  // another out folder: judgeModel.json is left alone
  const trial = tempDir();
  fs.mkdirSync(path.join(trial, 'models'));
  fs.writeFileSync(path.join(trial, 'models', 'cand-2-1.json'), '{"m":2}');
  await makeSteps({ out: trial }, quiet, { defaultOut: root, currentFile: current }).accept({ cand: 'cand-2-1', name: 'gen-2' });
  assert.equal(fs.readFileSync(current, 'utf8'), '{"m":1}');
  assert.ok(fs.existsSync(path.join(trial, 'models', 'gen-2.json')));

  fs.writeFileSync(path.join(models, 'cand-3-1.json'), '{}');
  await steps.discard({ cand: 'cand-3-1' });
  await steps.discard({ cand: 'cand-3-1' });
  assert.ok(!fs.existsSync(path.join(models, 'cand-3-1.json')));
  for (const d of ['gen-1-1', 'gen-2-1']) {
    fs.mkdirSync(path.join(root, 'positions', d), { recursive: true });
    fs.writeFileSync(path.join(root, 'positions', d, 'positions-0.jsonl'), '\n');
  }
  await steps.prune(['gen-1-1']);
  assert.deepEqual(fs.readdirSync(path.join(root, 'positions')), ['gen-2-1']);

  const store = fileStore(root);
  assert.equal(store.load(), null);
  store.save({ generation: 1, round: null });
  store.save({ generation: 2, round: null });
  assert.deepEqual(store.load(), { generation: 2, round: null });
  assert.ok(!fs.existsSync(path.join(root, 'state.json.tmp')), 'the temp file was renamed over state.json');
  store.log('line one');
  store.log('line two');
  assert.equal(fs.readFileSync(path.join(root, 'rounds.log'), 'utf8'), 'line one\nline two\n');
});
