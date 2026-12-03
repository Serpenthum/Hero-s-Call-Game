// Self-play (Node), run from backend/. Self-taught bot, Task 5: one round is play, learn, gate.
//   node bot/selfplay.js play  --model <name> --games N --seed S --out <dir> [--tries 64] [--depth move]
//                              [--explore 0.1] [--keep 16] [--workers W]
//   node bot/selfplay.js learn --from <dir>[,<dir>...] --base <model name|none> --out <model file> --generation G
//                              [--seed 1] [--epochs 10] [--patience 3] [--weight-decay 0] [--holdout 0.1]
//   node bot/selfplay.js gate  --a <name> --b <name> --games N --seed S [--tries 64] [--depth move] [--workers W]
// play: N games with the judge brain in both seats (the same dial, with explore). Even pairs are battle-only on
//   random teams with brain orders, odd pairs full drafts. Each game keeps its two start positions and --keep of the
//   others (keptPositions), written to <dir>/positions-<k>.jsonl (one game per line, GAMES_PER_FILE games per file);
//   a summary goes to <dir>/play.json when play finishes.
// learn: trains the judge on the saved positions (judgeTrain.js), from a fresh model (--base none) or on from a
//   model's weights, and saves it as one JSON file. Whole games are held out to check it; the weights of the epoch
//   with the lowest holdout loss are kept (training stops after --patience epochs without one). The base model is
//   checked on the same games. Same files, same flags: the same model, byte for byte.
// gate: --a against --b in paired battle-only games exactly as the arena's versus run makes them, both with the same
//   tries and depth, no slip, no explore. ACCEPTED (exit 0) only when --a's win rate - margin > 50%, else REJECTED
//   (exit 3).
// Model names are the arena's (arenaWorker.js loadJudges): 'random', 'current' (bot/judgeModel.json) and every
// bot/out/selfplay/models/<name>.json. No flag takes JSON.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const heroes = require('../heros.json');
const { runJobs, longJob, versusJob, margin, defaultWorkers, replayCommand } = require('./arena');
const { RANDOM_MODEL_SEED } = require('./arenaWorker');
const { createRng } = require('./rng');
const { createEncoder } = require('./judgeInputs');
const { newModel, createNet, heroesHash } = require('./judge');
const { train, saveModel, loadModel, createTrainer, splitHoldout } = require('./judgeTrain');

const CURRENT_MODEL_FILE = path.join(__dirname, 'judgeModel.json');
const MODELS_DIR = path.join(__dirname, 'out', 'selfplay', 'models');
const GAMES_PER_FILE = 500;
const MAX_MODEL_BYTES = 2 * 1024 * 1024;
const DEPTHS = ['move', 'turn', 'reply'];
const DEFAULTS = {
  tries: 64, depth: 'move', explore: 0.1, keep: 16, seed: 1, epochs: 10, patience: 3, weightDecay: 0, holdout: 0.1,
  gateGames: 400
};
const PROGRESS_EVERY = 50;
const KEEP_SALT = 0x2545f491; // keptPositions' stream, apart from the game's dice stream

// ---- Flags ----

const FLAGS = {
  play: ['model', 'games', 'seed', 'out', 'tries', 'depth', 'explore', 'keep', 'workers'],
  learn: ['from', 'base', 'out', 'generation', 'seed', 'epochs', 'patience', 'weight-decay', 'holdout'],
  gate: ['a', 'b', 'games', 'seed', 'tries', 'depth', 'workers']
};

function wholeFlag(name, value, min) {
  if (value === undefined || !/^\d+$/.test(String(value))) throw new Error(`--${name} needs a whole number, got ${value}`);
  const n = Number(value);
  if (n < min) throw new Error(`--${name} needs at least ${min}, got ${n}`);
  return n;
}

function shareFlag(name, value) {
  const n = Number(value);
  if (value === undefined || !Number.isFinite(n) || n < 0 || n >= 1) throw new Error(`--${name} needs a number from 0 to below 1, got ${value}`);
  return n;
}

// parseArgs(argv) -> { command, ...options } with defaults filled in; argv without node and the script
function parseArgs(argv) {
  const command = argv[0];
  if (!FLAGS[command]) throw new Error(`usage: node bot/selfplay.js <play|learn|gate> ... (got ${command})`);
  const raw = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    const name = arg.startsWith('--') ? arg.slice(2) : null;
    if (!name || !FLAGS[command].includes(name)) throw new Error(`${command}: unknown flag ${arg} (${FLAGS[command].map(f => '--' + f).join(' ')})`);
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`${command}: --${name} needs a value`);
    raw[name] = value;
  }
  const need = (...names) => names.forEach((n) => { if (raw[n] === undefined) throw new Error(`${command}: --${n} is needed`); });
  const depthOf = (value) => {
    if (value === undefined) return DEFAULTS.depth;
    if (!DEPTHS.includes(value)) throw new Error(`--depth must be ${DEPTHS.join(', ')}, got ${value}`);
    return value;
  };
  const common = {
    seed: raw.seed === undefined ? DEFAULTS.seed : wholeFlag('seed', raw.seed, 0),
    workers: raw.workers === undefined ? defaultWorkers() : wholeFlag('workers', raw.workers, 1)
  };
  if (command === 'play') {
    need('model', 'games', 'out');
    return {
      command, ...common, model: raw.model, games: wholeFlag('games', raw.games, 1), out: raw.out,
      tries: raw.tries === undefined ? DEFAULTS.tries : wholeFlag('tries', raw.tries, 1), depth: depthOf(raw.depth),
      explore: raw.explore === undefined ? DEFAULTS.explore : shareFlag('explore', raw.explore),
      keep: raw.keep === undefined ? DEFAULTS.keep : wholeFlag('keep', raw.keep, 0)
    };
  }
  if (command === 'learn') {
    need('from', 'base', 'out', 'generation');
    return {
      command, seed: common.seed, from: raw.from.split(',').map(d => d.trim()).filter(Boolean), base: raw.base,
      out: raw.out, generation: wholeFlag('generation', raw.generation, 0),
      epochs: raw.epochs === undefined ? DEFAULTS.epochs : wholeFlag('epochs', raw.epochs, 1),
      patience: raw.patience === undefined ? DEFAULTS.patience : wholeFlag('patience', raw.patience, 1),
      weightDecay: raw['weight-decay'] === undefined ? DEFAULTS.weightDecay : shareFlag('weight-decay', raw['weight-decay']),
      holdout: raw.holdout === undefined ? DEFAULTS.holdout : shareFlag('holdout', raw.holdout)
    };
  }
  need('a', 'b');
  return {
    command, ...common, a: raw.a, b: raw.b,
    games: raw.games === undefined ? DEFAULTS.gateGames : wholeFlag('games', raw.games, 2),
    tries: raw.tries === undefined ? DEFAULTS.tries : wholeFlag('tries', raw.tries, 1), depth: depthOf(raw.depth)
  };
}

// ---- Models by name (as arenaWorker.js loadJudges names them) ----

// modelNames() -> every name a judge dial may use now
function modelNames() {
  const names = ['random'];
  if (fs.existsSync(CURRENT_MODEL_FILE)) names.push('current');
  if (fs.existsSync(MODELS_DIR)) {
    for (const entry of fs.readdirSync(MODELS_DIR).sort()) {
      const name = entry.slice(0, -'.json'.length);
      if (entry.endsWith('.json') && !names.includes(name)) names.push(name);
    }
  }
  return names;
}

function checkName(name) {
  if (!modelNames().includes(name)) {
    throw new Error(`No judge model named '${name}' (have: ${modelNames().join(', ')}; models live in bot/out/selfplay/models/)`);
  }
}

// modelByName(name) -> Model, read the same way the arena reads it
function modelByName(name) {
  checkName(name);
  if (name === 'random') {
    const encoder = createEncoder(heroes);
    return newModel({
      heroNames: encoder.heroNames, slotSize: encoder.slotSize, globalSize: encoder.globalSize,
      rng: createRng(RANDOM_MODEL_SEED), heroesHash: heroesHash(heroes)
    });
  }
  if (name === 'current') return loadModel(CURRENT_MODEL_FILE);
  return loadModel(path.join(MODELS_DIR, `${name}.json`));
}

// ---- Positions to samples ----

// samplesOf(record, game) -> sample[]: each saved position with how the game ended for its side (1 won, 0.5 tie,
// 0 lost), and `game` (default the record's seed) so the holdout keeps a game's positions together. A record that
// is not a finished game (unfinished, error, no positions) gives none. Explored positions are kept: the result
// that followed is still true.
function samplesOf(record, game = record && record.seed) {
  if (!record || record.status !== 'done' || !Array.isArray(record.positions)) return [];
  const { winner } = record;
  if (winner !== 0 && winner !== 1 && winner !== 'tie') return [];
  return record.positions.map(p => ({
    mine: p.mine, theirs: p.theirs, global: p.global, game,
    result: winner === 'tie' ? 0.5 : winner === p.side ? 1 : 0
  }));
}

// keptPositions(record, keep) -> the positions to save: the two start-of-battle positions, then `keep` of the
// others drawn at random from the game's own seed (the same game always keeps the same ones), in game order.
// keep null: all of them.
function keptPositions(record, keep) {
  const all = record.positions || [];
  const starts = all.slice(0, 2);
  const rest = all.slice(2);
  if (keep === null || keep === undefined || rest.length <= keep) return all;
  const rng = createRng((record.seed ^ KEEP_SALT) >>> 0);
  const idx = rest.map((_, i) => i);
  for (let i = 0; i < keep; i++) {
    const j = i + Math.floor(rng() * (idx.length - i));
    const t = idx[i]; idx[i] = idx[j]; idx[j] = t;
  }
  return [...starts, ...idx.slice(0, keep).sort((a, b) => a - b).map(i => rest[i])];
}

// One saved game line: the record without what learning never reads, its positions thinned (keptPositions)
function gameLine(record, keep = null) {
  return JSON.stringify({
    gameNo: record.gameNo, pairNo: record.pairNo, seed: record.seed, kind: record.kind, status: record.status,
    winner: record.winner, turns: record.turns, teams: record.teams,
    error: record.error ? record.error.message : null, positions: keptPositions(record, keep)
  });
}

const positionFiles = dir => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /^positions-\d+\.jsonl$/.test(f)).sort() : []);

// packSample(s) -> the sample with all its numbers in one Float32Array (slot x and global are views into it): a
// round is many samples, and plain number arrays take about twice the memory
function packSample(s) {
  const X = s.mine[0].x.length, G = s.global.length;
  const buf = new Float32Array(6 * X + G);
  const slots = [...s.mine, ...s.theirs].map((m, k) => {
    buf.set(m.x, k * X);
    return { hero: m.hero, x: buf.subarray(k * X, (k + 1) * X) };
  });
  buf.set(s.global, 6 * X);
  return { mine: slots.slice(0, 3), theirs: slots.slice(3), global: buf.subarray(6 * X), result: s.result, game: s.game };
}

// readSamples(dirs, log) -> Promise<{ samples, games, used, skipped }>: every finished game's samples, read line by
// line and packed as they come. Within a folder games are put in gameNo order (play writes them in the order they
// finish), folders in the order given, so the same files always give the same sample list. Game ids are
// '<dir number>:<gameNo>', so games from different folders never share one. A line that is not valid JSON is
// skipped (and counted) only when it is the last line of its file (a game cut off mid-write); anywhere else it
// throws, naming file and line. A folder without play.json gets a warning: its play did not finish.
async function readSamples(dirs, log = () => {}) {
  const samples = [];
  let games = 0, used = 0, skipped = 0;
  for (let d = 0; d < dirs.length; d++) {
    const files = positionFiles(dirs[d]);
    if (files.length === 0) throw new Error(`learn: no positions-*.jsonl in ${dirs[d]}`);
    if (!fs.existsSync(path.join(dirs[d], 'play.json'))) log(`warning: ${dirs[d]} has no play.json (play did not finish)`);
    const byGame = new Map(); // gameNo -> packed samples
    for (const file of files) {
      const where = path.join(dirs[d], file);
      const lines = readline.createInterface({ input: fs.createReadStream(where), crlfDelay: Infinity });
      let bad = null; // the line number of an unparsable line, while no later line has come
      let lineNo = 0;
      for await (const line of lines) {
        lineNo++;
        if (!line.trim()) continue;
        if (bad !== null) throw new Error(`learn: ${where} line ${bad} is not valid JSON`);
        let record;
        try { record = JSON.parse(line); } catch (err) { bad = lineNo; continue; }
        games++;
        const got = samplesOf(record, `${d}:${record.gameNo}`);
        if (got.length === 0) continue;
        used++;
        byGame.set(record.gameNo, got.map(packSample));
      }
      if (bad !== null) skipped++;
    }
    for (const gameNo of [...byGame.keys()].sort((a, b) => a - b)) samples.push(...byGame.get(gameNo));
  }
  return { samples, games, used, skipped };
}

// ---- play ----

// selfPlayJobs(opts) -> Job[]: both seats the same judge dial; even pairs battle-only (random teams, brain orders,
// first player swapped within the pair), odd pairs full drafts (the brain drafts with the judge dial)
function selfPlayJobs({ model, games, seed, tries, depth, explore }) {
  const dial = { judge: model, tries, depth, slip: 0, explore };
  const jobs = [];
  for (let g = 0; g < games; g++) {
    const kind = Math.floor(g / 2) % 2 === 0 ? 'battle' : 'draft';
    // draft 'tables' only means "the brain drafts": with a judge dial every choice (ban, pick, order, go-first)
    // goes to the judge brain through brain.decide, never to tables.json or the old drafter
    const sides = [0, 1].map(() => ({ battle: 'brain', dial: { ...dial }, draft: 'tables' }));
    jobs.push({ ...longJob('selfplay', `${model} v ${model}`, g, seed, kind, sides, kind === 'battle' ? g % 2 : null),
      logged: false, positions: true });
  }
  return jobs;
}

async function play(opts, deps = {}) {
  const run = deps.runJobs || runJobs;
  const log = deps.log || console.log;
  checkName(opts.model);
  if (positionFiles(opts.out).length > 0) throw new Error(`play: ${opts.out} already holds positions; give a new --out folder`);
  fs.mkdirSync(opts.out, { recursive: true });
  const jobs = selfPlayJobs(opts);
  const keep = opts.keep === undefined ? DEFAULTS.keep : opts.keep;
  log(`play: ${opts.model} v itself, ${jobs.length} games, tries ${opts.tries}, depth ${opts.depth}, explore ${opts.explore}, keep ${keep}, ` +
    `${opts.workers} workers, seed ${opts.seed} -> ${opts.out}`);
  const tally = { games: 0, done: 0, unfinished: 0, error: 0, recorded: 0, positions: 0, explored: 0, bytes: 0 };
  const start = Date.now();
  await run(jobs, { workers: opts.workers }, (record) => {
    const kept = keptPositions(record, keep);
    const line = gameLine({ ...record, positions: kept }) + '\n';
    fs.appendFileSync(path.join(opts.out, `positions-${Math.floor(record.gameNo / GAMES_PER_FILE)}.jsonl`), line);
    tally.games++;
    tally[record.status] = (tally[record.status] || 0) + 1;
    tally.recorded += (record.positions || []).length;
    tally.positions += kept.length;
    tally.explored += kept.filter(p => p.explored).length;
    tally.bytes += Buffer.byteLength(line);
    if (record.status === 'error') log(`  game ${record.gameNo} (seed ${record.seed}) error: ${record.error && record.error.message}`);
    if (tally.games % PROGRESS_EVERY === 0) log(`  ${tally.games}/${jobs.length} games, ${((Date.now() - start) / 60000).toFixed(1)} min`);
  });
  const minutes = (Date.now() - start) / 60000;
  const summary = {
    command: 'play', model: opts.model, games: opts.games, seed: opts.seed, tries: opts.tries, depth: opts.depth,
    explore: opts.explore, keep, workers: opts.workers, done: tally.done, unfinished: tally.unfinished, errors: tally.error,
    recorded: tally.recorded, positions: tally.positions, explored: tally.explored, bytes: tally.bytes, minutes: Math.round(minutes * 100) / 100,
    date: new Date().toISOString()
  };
  fs.writeFileSync(path.join(opts.out, 'play.json'), JSON.stringify(summary, null, 2) + '\n');
  log(`${tally.games} games in ${minutes.toFixed(1)} min (${(tally.games / Math.max(minutes, 1e-9)).toFixed(1)} games/min); ` +
    `${tally.done} done, ${tally.unfinished} unfinished, ${tally.error} errors`);
  log(`${(tally.recorded / Math.max(1, tally.games)).toFixed(1)} positions recorded per game, ` +
    `${(tally.positions / Math.max(1, tally.games)).toFixed(1)} saved (${tally.explored} explored); ` +
    `${(tally.bytes / Math.max(1, tally.games) * 1000 / 1048576).toFixed(1)} MB per 1,000 games`);
  return summary;
}

// ---- learn ----

// holdoutCheck(model, samples) -> { loss, accuracy }: mean loss, and the share of won or lost samples (ties left
// out) where the model leans to the right side. Samples' hero numbers follow `heroNames`; a model that knows
// other heroes reads them by name (a hero it never saw has no description).
function holdoutCheck(model, samples, heroNames) {
  if (samples.length === 0) return { loss: null, accuracy: null };
  const rowOf = new Map(model.heroNames.map((name, i) => [name, i]));
  const same = model.heroNames.length === heroNames.length && model.heroNames.every((n, i) => n === heroNames[i]);
  const mapHero = i => (same ? i : (i >= 0 && rowOf.has(heroNames[i]) ? rowOf.get(heroNames[i]) : -1));
  const remap = slot => ({ hero: mapHero(slot.hero), x: slot.x });
  const trainer = createTrainer(createNet(model));
  let loss = 0, right = 0, decided = 0;
  for (const s of samples) {
    const sample = same ? s : { ...s, mine: s.mine.map(remap), theirs: s.theirs.map(remap) };
    const got = trainer.evaluate(sample);
    loss += got.loss;
    if (s.result === 0.5) continue;
    decided++;
    if ((got.p > 0.5) === (s.result > 0.5)) right++;
  }
  return { loss: loss / samples.length, accuracy: decided > 0 ? right / decided : null };
}

async function learn(opts, deps = {}) {
  const log = deps.log || console.log;
  const base = opts.base === 'none' ? null : modelByName(opts.base);
  const t0 = Date.now();
  const { samples, games, used, skipped } = await readSamples(opts.from, log);
  if (samples.length === 0) throw new Error(`learn: no finished games with positions in ${opts.from.join(', ')}`);
  const readSeconds = (Date.now() - t0) / 1000;
  const memoryMb = (process.memoryUsage().rss / 1048576).toFixed(0);
  log(`learn: ${samples.length} positions from ${used} finished games (${games} saved, ${skipped} cut-off last ` +
    `lines skipped) in ${opts.from.join(', ')}; base ${opts.base}; read in ${readSeconds.toFixed(1)} s, ${memoryMb} MB in use`);

  // The holdout is split here (whole games), so the base model is checked on exactly the games the new one is
  const rng = createRng(opts.seed >>> 0);
  const { trainIdx, holdIdx } = splitHoldout(samples, opts.holdout, rng);
  const trainSet = trainIdx.map(i => samples[i]);
  const holdSet = holdIdx.map(i => samples[i]);
  const heroNames = createEncoder(heroes).heroNames;
  const t1 = Date.now();
  // The holdout is also train's check set: the epoch with the lowest holdout loss is kept (early stop)
  const result = train(trainSet, {
    from: base, epochs: opts.epochs, rng, holdout: 0, heroNames, weightDecay: opts.weightDecay,
    check: holdSet.length > 0 ? holdSet : null,
    patience: opts.patience === undefined ? DEFAULTS.patience : opts.patience
  });
  const trainSeconds = (Date.now() - t1) / 1000;
  const model = result.model;
  model.generation = opts.generation;
  const text = JSON.stringify(model);
  if (Buffer.byteLength(text) > MAX_MODEL_BYTES) throw new Error(`learn: the model is ${Buffer.byteLength(text)} bytes, over 2 MB; not saved`);
  saveModel(opts.out, model);

  const mine = holdoutCheck(model, holdSet, heroNames);
  const fmt = x => (x === null ? 'n/a' : x.toFixed(4));
  const pctOf = x => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
  log(`trained ${result.epochsRun} of up to ${opts.epochs} epochs on ${trainSet.length} positions in ` +
    `${trainSeconds.toFixed(1)} s; kept epoch ${result.bestEpoch}; holdout ${holdSet.length} positions; ` +
    `${(process.memoryUsage().rss / 1048576).toFixed(0)} MB in use`);
  log(`train loss ${fmt(result.trainLoss)}, holdout loss ${fmt(mine.loss)}, holdout accuracy ${pctOf(mine.accuracy)}`);
  const out = {
    samples: samples.length, train: trainSet.length, holdout: holdSet.length, trainLoss: result.trainLoss,
    epochsRun: result.epochsRun, bestEpoch: result.bestEpoch, skipped,
    holdoutLoss: mine.loss, holdoutAccuracy: mine.accuracy, seconds: trainSeconds, bytes: Buffer.byteLength(text)
  };
  if (base) {
    const before = holdoutCheck(base, holdSet, heroNames);
    log(`base ${opts.base} on the same holdout: loss ${fmt(before.loss)}, accuracy ${pctOf(before.accuracy)}`);
    out.baseLoss = before.loss;
    out.baseAccuracy = before.accuracy;
  }
  log(`saved generation ${opts.generation} to ${opts.out} (${(out.bytes / 1024).toFixed(0)} KB)`);
  return out;
}

// ---- gate ----

// gateRule(winRate, margin) -> true when --a is better beyond doubt: winRate - margin > 0.5
const gateRule = (winRate, m) => winRate - m > 0.5;

// gateResult(records) -> { winRate, margin, pairs, accepted }: --a's win rate as the versus run counts it (--a sits
// in seat pairNo % 2; finished games only, ties 0.5; one unit per pair, the mean of its finished games)
function gateResult(records) {
  const pairs = new Map();
  for (const r of records) {
    if (r.status !== 'done') continue;
    const aSeat = r.pairNo % 2;
    const score = r.winner === 'tie' ? 0.5 : r.winner === aSeat ? 1 : 0;
    if (!pairs.has(r.pairNo)) pairs.set(r.pairNo, []);
    pairs.get(r.pairNo).push(score);
  }
  const units = [...pairs.values()].map(s => s.reduce((sum, x) => sum + x, 0) / s.length);
  const winRate = units.length > 0 ? units.reduce((sum, u) => sum + u, 0) / units.length : 0;
  const m = margin(units);
  return { winRate, margin: m, pairs: units.length, accepted: gateRule(winRate, m) };
}

// gate(opts, deps) -> Promise<exit code>: 0 ACCEPTED, 3 REJECTED
async function gate(opts, deps = {}) {
  const run = deps.runJobs || runJobs;
  const log = deps.log || console.log;
  if (!deps.runJobs) { checkName(opts.a); checkName(opts.b); } // a stand-in runner (tests) plays no models
  const dialOf = judge => ({ judge, tries: opts.tries, depth: opts.depth, slip: 0, explore: 0 });
  const jobs = [];
  for (let g = 0; g < opts.games; g++) jobs.push(versusJob(g, opts.seed, dialOf(opts.a), dialOf(opts.b)));
  log(`gate: --a ${opts.a} v --b ${opts.b}, ${jobs.length} games, tries ${opts.tries}, depth ${opts.depth}, ` +
    `${opts.workers} workers, seed ${opts.seed}`);
  const records = [];
  const start = Date.now();
  await run(jobs, { workers: opts.workers }, (record) => {
    records.push(record);
    if (record.status === 'error') {
      log(`  game ${record.gameNo} (seed ${record.seed}) error: ${record.error && record.error.message}`);
      // A gate game is the versus run's game of the same number
      log(`    replay: ${replayCommand('versus', { seed: opts.seed, games: jobs.length, a: dialOf(opts.a), b: dialOf(opts.b) }, record.gameNo)}`);
    }
    if (records.length % PROGRESS_EVERY === 0) log(`  ${records.length}/${jobs.length} games, ${((Date.now() - start) / 60000).toFixed(1)} min`);
  });
  const result = gateResult(records);
  const count = s => records.filter(r => r.status === s).length;
  log(`--a win rate ${(result.winRate * 100).toFixed(2)}% ±${(result.margin * 100).toFixed(2)} (${result.pairs} pairs; ` +
    `${count('done')} done, ${count('unfinished')} unfinished, ${count('error')} errors; ` +
    `${((Date.now() - start) / 60000).toFixed(1)} min)`);
  log(result.accepted ? 'ACCEPTED' : 'REJECTED');
  return result.accepted ? 0 : 3;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.command === 'play') await play(opts);
  else if (opts.command === 'learn') await learn(opts);
  else process.exitCode = await gate(opts);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.message ? err.message : err);
    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs, samplesOf, keptPositions, gameLine, readSamples, selfPlayJobs, play, learn, holdoutCheck, gateRule, gateResult, gate,
  modelNames, modelByName, GAMES_PER_FILE
};
