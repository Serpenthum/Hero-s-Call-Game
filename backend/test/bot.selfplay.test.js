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
const { samplesOf, selfPlayJobs, play, learn, gate, gateRule, gateResult, parseArgs } = require('../bot/selfplay');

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
    '--tries', '4', '--workers', '2']), { log: quiet });
  assert.equal(played.errors, 0);
  assert.ok(played.positions > 40);
  assert.ok(fs.readdirSync(dir).includes('positions-0.jsonl'));
  const lines = fs.readFileSync(path.join(dir, 'positions-0.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 40);
  const kinds = lines.map(l => JSON.parse(l).kind);
  assert.equal(kinds.filter(k => k === 'battle').length, 20);
  assert.equal(kinds.filter(k => k === 'draft').length, 20);

  const learned = await learn(parseArgs(['learn', '--from', dir, '--base', 'none', '--out', file, '--generation', '1',
    '--epochs', '2']), { log: quiet });
  assert.ok(learned.holdout > 0 && Number.isFinite(learned.holdoutLoss));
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
