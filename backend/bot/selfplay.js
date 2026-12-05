// Self-play (Node), run from backend/. Self-taught bot, Task 5: one round is play, learn, gate.
//   node bot/selfplay.js play  --model <name> --games N --seed S --out <dir> [--tries 64] [--depth move]
//                              [--explore 0.1] [--keep 16] [--draft-share 0.5] [--workers W]
//   node bot/selfplay.js learn --from <dir>[,<dir>...] --base <model name|none> --out <model file> --generation G
//                              [--seed 1] [--epochs 10] [--patience 3] [--weight-decay 0] [--holdout 0.1] [--rate R]
//   node bot/selfplay.js gate  --a <name> --b <name> --games N --seed S [--tries 64] [--depth move] [--workers W]
// play: N games with the judge brain in both seats (the same dial, with explore). --draft-share of the pairs are
//   full drafts, the others battle-only on random teams with brain orders. Each game keeps its two start positions and --keep of the
//   others (keptPositions), written to <dir>/positions-<k>.jsonl (one game per line, GAMES_PER_FILE games per file);
//   a summary goes to <dir>/play.json when play finishes.
// learn: trains the judge on the saved positions (judgeTrain.js), from a fresh model (--base none) or on from a
//   model's weights, and saves it as one JSON file. Whole games are held out to check it (by a fixed hash of the
//   game's seed: the same games in every round); the weights of the epoch with the lowest holdout loss are kept
//   (training stops after --patience epochs without one). Going on from a base, the base's own weights count as
//   epoch 0 and are kept when no epoch beats them. The base model is checked on the same games. --rate: default
//   0.002 from none/random, 0.0005 going on from a trained model. Same files, same flags: the same model, byte for byte.
// gate: --a against --b in paired battle-only games exactly as the arena's versus run makes them, both with the same
//   tries and depth, no slip, no explore. ACCEPTED (exit 0) only when --a's win rate - margin > 50%, else REJECTED
//   (exit 3).
// rounds (Task 7): node bot/selfplay.js rounds --rounds N [--games 2000] [--gate-games 1600] [--keep 3] [--hours 60]
//     [--seed 1] [--depth move] [--play-tries 64] [--gate-tries JUDGE_TRIES[depth] or 256] [--draft-share 0.25]
//     [--explore 0.1] [--epochs 10] [--patience 3] [--weight-decay 0] [--rate as learn] [--workers W]
//     [--out bot/out/selfplay]
//   Runs N rounds of play, learn, gate by itself (driveRounds), keeping state.json and rounds.log in --out; a run
//   that was stopped carries on from state.json. --keep counts generations: every position folder of the last
//   --keep generations is trained on (a retry's folder and its first try's count as one; at most the newest 2 folders
//   of a generation are kept). A candidate is gated as
//   cand-<G>-<attempt>; accepted, it becomes models/gen-<G>.json (and bot/judgeModel.json, for the default --out
//   only). A candidate that is no better than its base on the unseen games (learn kept epoch 0) is rejected without
//   a gate. A rejected try is retried once with twice the games. Exit 0: N rounds done; 1: an error (a step that
//   failed to finish 3 times, or over 2% gate errors); 3: a round rejected twice; 4: a stop rule (3 failed rounds
//   in a row, or --hours used up). The last line says why.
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
const { train, saveModel, loadModel, createTrainer, splitByGameHash } = require('./judgeTrain');

const CURRENT_MODEL_FILE = path.join(__dirname, 'judgeModel.json');
const DEFAULT_OUT = path.join(__dirname, 'out', 'selfplay');
// The models folder: out/selfplay/models, or SELFPLAY_MODELS_DIR when set (rounds --out <dir> sets it to
// <dir>/models; arenaWorker.js reads the same variable, and a worker starts with the main thread's environment)
const modelsDir = () => process.env.SELFPLAY_MODELS_DIR || path.join(DEFAULT_OUT, 'models');
const GAMES_PER_FILE = 500;
const MAX_MODEL_BYTES = 2 * 1024 * 1024;
const DEPTHS = ['move', 'turn', 'reply'];
const DEFAULTS = {
  tries: 64, depth: 'move', explore: 0.1, keep: 16, seed: 1, epochs: 10, patience: 3, weightDecay: 0, holdout: 0.1,
  gateGames: 400, draftShare: 0.5
};
// Learning rates (Adam). Starting values, to be tuned by the runs: a fresh model (base none or random) learns at
// RATE_FRESH; going on from a trained model starts a new Adam state, which at the fresh rate can spoil the model
// in its first steps, so it learns at RATE_GOING_ON. --rate sets one rate for both.
const RATE_FRESH = 0.002;
const RATE_GOING_ON = 0.0005;
const rateFor = (base, rate) => (rate !== undefined && rate !== null ? rate : base === 'none' || base === 'random' ? RATE_FRESH : RATE_GOING_ON);
// A gate batch with more errors than this share stops the run (exit 1): a bug, not a learning result
const GATE_ERROR_SHARE = 0.02;
// rounds: games per round, gate games (3,200 when the first 1,600 land inside the margin), rounds of positions
// trained on, hours of run time in all, tries per move in self-play, share of self-play games that are drafts
const ROUND_DEFAULTS = { games: 2000, gateGames: 1600, keep: 3, hours: 60, playTries: 64, draftShare: 0.25 };
const PROGRESS_EVERY = 50;
const KEEP_SALT = 0x2545f491; // keptPositions' stream, apart from the game's dice stream

// ---- Flags ----

const FLAGS = {
  play: ['model', 'games', 'seed', 'out', 'tries', 'depth', 'explore', 'keep', 'workers', 'draft-share'],
  learn: ['from', 'base', 'out', 'generation', 'seed', 'epochs', 'patience', 'weight-decay', 'holdout', 'rate'],
  gate: ['a', 'b', 'games', 'seed', 'tries', 'depth', 'workers'],
  rounds: ['rounds', 'games', 'gate-games', 'keep', 'hours', 'seed', 'depth', 'play-tries', 'gate-tries', 'draft-share',
    'explore', 'epochs', 'patience', 'weight-decay', 'rate', 'workers', 'out']
};

// judgeTries(depth) -> the gate's tries: judgeBrain.js's JUDGE_TRIES[depth] (the equal-time tries) when it has
// them, else FALLBACK_GATE_TRIES
const FALLBACK_GATE_TRIES = 256;
function judgeTries(depth) {
  const table = require('./judgeBrain').JUDGE_TRIES;
  return table && Number.isInteger(table[depth]) && table[depth] > 0 ? table[depth] : FALLBACK_GATE_TRIES;
}

function partFlag(name, value) {
  const n = Number(value);
  if (value === undefined || !Number.isFinite(n) || n < 0 || n > 1) throw new Error(`--${name} needs a number from 0 to 1, got ${value}`);
  return n;
}

function hoursFlag(name, value) {
  const n = Number(value);
  if (value === undefined || !Number.isFinite(n) || n <= 0) throw new Error(`--${name} needs a number of hours above 0, got ${value}`);
  return n;
}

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
  if (!FLAGS[command]) throw new Error(`usage: node bot/selfplay.js <play|learn|gate|rounds> ... (got ${command})`);
  const raw = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    const name = arg.startsWith('--') ? arg.slice(2) : null;
    if (!name || !FLAGS[command].includes(name)) throw new Error(`${command}: unknown flag ${arg} (${FLAGS[command].map(f => '--' + f).join(' ')})`);
    const value = argv[++i];
    if (value === undefined || value.startsWith('--') || value.trim() === '') throw new Error(`${command}: --${name} needs a value`);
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
      keep: raw.keep === undefined ? DEFAULTS.keep : wholeFlag('keep', raw.keep, 0),
      draftShare: raw['draft-share'] === undefined ? DEFAULTS.draftShare : partFlag('draft-share', raw['draft-share'])
    };
  }
  if (command === 'rounds') {
    need('rounds');
    const R = ROUND_DEFAULTS;
    const depth = depthOf(raw.depth);
    const whole = (flag, dflt, min) => (raw[flag] === undefined ? dflt : wholeFlag(flag, raw[flag], min));
    return {
      command, ...common, rounds: wholeFlag('rounds', raw.rounds, 1), games: whole('games', R.games, 2),
      gateGames: whole('gate-games', R.gateGames, 2), keep: whole('keep', R.keep, 1),
      hours: raw.hours === undefined ? R.hours : hoursFlag('hours', raw.hours), depth,
      playTries: whole('play-tries', R.playTries, 1), gateTries: whole('gate-tries', judgeTries(depth), 1),
      draftShare: raw['draft-share'] === undefined ? R.draftShare : partFlag('draft-share', raw['draft-share']),
      explore: raw.explore === undefined ? DEFAULTS.explore : shareFlag('explore', raw.explore),
      epochs: whole('epochs', DEFAULTS.epochs, 1), patience: whole('patience', DEFAULTS.patience, 1),
      weightDecay: raw['weight-decay'] === undefined ? DEFAULTS.weightDecay : shareFlag('weight-decay', raw['weight-decay']),
      rate: raw.rate === undefined ? null : shareFlag('rate', raw.rate),
      out: raw.out === undefined ? DEFAULT_OUT : raw.out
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
      holdout: raw.holdout === undefined ? DEFAULTS.holdout : shareFlag('holdout', raw.holdout),
      rate: raw.rate === undefined ? null : shareFlag('rate', raw.rate)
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
  if (fs.existsSync(modelsDir())) {
    for (const entry of fs.readdirSync(modelsDir()).sort()) {
      const name = entry.slice(0, -'.json'.length);
      if (entry.endsWith('.json') && !names.includes(name)) names.push(name);
    }
  }
  return names;
}

function checkName(name) {
  if (!modelNames().includes(name)) {
    throw new Error(`No judge model named '${name}' (have: ${modelNames().join(', ')}; models live in ${modelsDir()})`);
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
  return loadModel(path.join(modelsDir(), `${name}.json`));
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
function packSample(s, holdKey) {
  const X = s.mine[0].x.length, G = s.global.length;
  const buf = new Float32Array(6 * X + G);
  const slots = [...s.mine, ...s.theirs].map((m, k) => {
    buf.set(m.x, k * X);
    return { hero: m.hero, x: buf.subarray(k * X, (k + 1) * X) };
  });
  buf.set(s.global, 6 * X);
  return { mine: slots.slice(0, 3), theirs: slots.slice(3), global: buf.subarray(6 * X), result: s.result, game: s.game, holdKey };
}

// readSamples(dirs, log) -> Promise<{ samples, games, used, skipped }>: every finished game's samples, read line by
// line and packed as they come. Within a folder games are put in gameNo order (play writes them in the order they
// finish), folders in the order given, so the same files always give the same sample list. Game ids are
// '<dir number>:<gameNo>', so games from different folders never share one; holdKey is the game's seed (the same
// game in any window of folders), which picks the holdout. A line that is not valid JSON is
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
        byGame.set(record.gameNo, got.map(s => packSample(s, record.seed)));
      }
      if (bad !== null) skipped++;
    }
    for (const gameNo of [...byGame.keys()].sort((a, b) => a - b)) samples.push(...byGame.get(gameNo));
  }
  return { samples, games, used, skipped };
}

// ---- play ----

// isDraftPair(pairNo, share): `share` of the pairs are drafts, spread evenly (pair p is one when
// floor((p + 1) * share) > floor(p * share)); at 0.5 that is every odd pair
const isDraftPair = (pairNo, share) => Math.floor((pairNo + 1) * share) > Math.floor(pairNo * share);

// selfPlayJobs(opts) -> Job[]: both seats the same judge dial; battle-only pairs (random teams, brain orders, first
// player swapped within the pair) and, a draftShare of them (default 0.5), full-draft pairs (the brain drafts with
// the judge dial)
function selfPlayJobs({ model, games, seed, tries, depth, explore, draftShare = DEFAULTS.draftShare }) {
  const dial = { judge: model, tries, depth, slip: 0, explore };
  const jobs = [];
  for (let g = 0; g < games; g++) {
    const kind = isDraftPair(Math.floor(g / 2), draftShare) ? 'draft' : 'battle';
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
  const draftShare = opts.draftShare === undefined ? DEFAULTS.draftShare : opts.draftShare;
  log(`play: ${opts.model} v itself, ${jobs.length} games (draft share ${draftShare}), tries ${opts.tries}, depth ${opts.depth}, explore ${opts.explore}, keep ${keep}, ` +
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
    explore: opts.explore, keep, draftShare, workers: opts.workers, done: tally.done, unfinished: tally.unfinished, errors: tally.error,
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
  const rate = rateFor(opts.base, opts.rate);
  const t0 = Date.now();
  const { samples, games, used, skipped } = await readSamples(opts.from, log);
  if (samples.length === 0) throw new Error(`learn: no finished games with positions in ${opts.from.join(', ')}`);
  const readSeconds = (Date.now() - t0) / 1000;
  const memoryMb = (process.memoryUsage().rss / 1048576).toFixed(0);
  log(`learn: ${samples.length} positions from ${used} finished games (${games} saved, ${skipped} cut-off last ` +
    `lines skipped) in ${opts.from.join(', ')}; base ${opts.base}, rate ${rate}; read in ${readSeconds.toFixed(1)} s, ${memoryMb} MB in use`);

  // The holdout is split here (whole games), so the base model is checked on exactly the games the new one is.
  // A game is held out by a fixed hash of its seed: held out in every round's window or in none, so a base trained
  // on last round's window is never checked on a game it trained on.
  const rng = createRng(opts.seed >>> 0);
  const { trainIdx, holdIdx } = splitByGameHash(samples, opts.holdout);
  const trainSet = trainIdx.map(i => samples[i]);
  const holdSet = holdIdx.map(i => samples[i]);
  const heroNames = createEncoder(heroes).heroNames;
  const t1 = Date.now();
  // The holdout is also train's check set: the epoch with the lowest holdout loss is kept (early stop)
  const result = train(trainSet, {
    from: base, epochs: opts.epochs, rng, holdout: 0, heroNames, weightDecay: opts.weightDecay, rate,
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
    `${trainSeconds.toFixed(1)} s; kept epoch ${result.bestEpoch}${result.bestEpoch === 0 ? ' (the base: no epoch beat it on the holdout)' : ''}; holdout ${holdSet.length} positions; ` +
    `${(process.memoryUsage().rss / 1048576).toFixed(0)} MB in use`);
  log(`train loss ${fmt(result.trainLoss)}, holdout loss ${fmt(mine.loss)}, holdout accuracy ${pctOf(mine.accuracy)}`);
  const out = {
    samples: samples.length, train: trainSet.length, holdout: holdSet.length, trainLoss: result.trainLoss,
    epochsRun: result.epochsRun, bestEpoch: result.bestEpoch, skipped, rate,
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

// gateUnits(records) -> number[]: --a's score per pair as the versus run counts it (--a sits in seat pairNo % 2;
// finished games only, ties 0.5; one unit per pair, the mean of its finished games), in pairNo order
function gateUnits(records) {
  const pairs = new Map();
  for (const r of records) {
    if (r.status !== 'done') continue;
    const aSeat = r.pairNo % 2;
    const score = r.winner === 'tie' ? 0.5 : r.winner === aSeat ? 1 : 0;
    if (!pairs.has(r.pairNo)) pairs.set(r.pairNo, []);
    pairs.get(r.pairNo).push(score);
  }
  return [...pairs.keys()].sort((a, b) => a - b).map((k) => {
    const s = pairs.get(k);
    return s.reduce((sum, x) => sum + x, 0) / s.length;
  });
}

// unitsResult(units) -> { winRate, margin, pairs, accepted }; units of two gate batches may simply be joined
function unitsResult(units) {
  const winRate = units.length > 0 ? units.reduce((sum, u) => sum + u, 0) / units.length : 0;
  const m = margin(units);
  return { winRate, margin: m, pairs: units.length, accepted: gateRule(winRate, m) };
}

// gateResult(records) -> { winRate, margin, pairs, accepted }
const gateResult = records => unitsResult(gateUnits(records));

// gate(opts, deps) -> Promise<exit code>: 0 ACCEPTED, 3 REJECTED
async function gate(opts, deps = {}) {
  const { result } = await gatePlay(opts, deps);
  (deps.log || console.log)(result.accepted ? 'ACCEPTED' : 'REJECTED');
  return result.accepted ? 0 : 3;
}

// gatePlay(opts, deps) -> Promise<{ records, units, result, minutes }>: plays the gate games and prints the win rate
async function gatePlay(opts, deps = {}) {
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
  const units = gateUnits(records);
  const result = unitsResult(units);
  const minutes = (Date.now() - start) / 60000;
  const count = s => records.filter(r => r.status === s).length;
  log(`--a win rate ${(result.winRate * 100).toFixed(2)}% ±${(result.margin * 100).toFixed(2)} (${result.pairs} pairs; ` +
    `${count('done')} done, ${count('unfinished')} unfinished, ${count('error')} errors; ${minutes.toFixed(1)} min)`);
  return { records, units, result, minutes };
}

// ---- rounds: play, learn, gate, again, without anyone there ----
//
// state.json: { generation, accepted, failuresInARow, hoursUsed, nextAttempt, positionDirs, round, history }
// - generation / accepted: the last accepted model (0 / 'random' before the first);
// - failuresInARow: rounds in a row (across runs) that ended with no accepted model (first try and retry both
//   rejected);
// - hoursUsed: run time in all, across runs;
// - nextAttempt: the number of the next attempt at generation + 1 (seeds and candidate names), across runs;
// - positionDirs: the position folders still kept, oldest first, each named gen-<G>-<attempt> (the folders of the
//   last --keep generations are trained on);
// - round: the attempt under way, each finished step's numbers in it (play, learn, gate1, gate2), so a run that
//   was stopped carries on after the last finished step; its gate size; and `starts`, how many times each step
//   was started without finishing (a step started a third time stops the run); null between rounds;
// - history: one entry per verdict.

const STOP_FAILURES = 3;
const MAX_STEP_STARTS = 3; // the third start of the same unfinished step stops the run (exit 1)
const STEP_SALT = { play: 1, learn: 2, gate1: 3, gate2: 4 };

// roundSeed(base, generation, attempt, step) -> a seed of its own for every step of every attempt; the same
// numbers give the same seed, so a resumed run goes on with the same sequence
function roundSeed(base, generation, attempt, step) {
  let h = (2166136261 ^ base) >>> 0;
  for (const n of [generation, attempt, STEP_SALT[step]]) {
    h = Math.imul(h ^ n, 16777619) >>> 0;
    h = (h ^ (h >>> 15)) >>> 0;
    h = Math.imul(h, 2246822519) >>> 0;
  }
  return (h ^ (h >>> 13)) >>> 0;
}

const freshState = () => ({
  generation: 0, accepted: 'random', failuresInARow: 0, hoursUsed: 0, nextAttempt: 1, positionDirs: [], round: null, history: []
});

// A new attempt at generation + 1: try 1 of the round, or its retry (try 2) with twice the games
function newRound(state, opts, tryNo, games) {
  const generation = state.generation + 1;
  const attempt = state.nextAttempt;
  state.nextAttempt += 1;
  const seeds = {};
  for (const step of Object.keys(STEP_SALT)) seeds[step] = roundSeed(opts.seed, generation, attempt, step);
  return {
    generation, tryNo, attempt, games, gateGames: opts.gateGames, model: state.accepted, seeds,
    dir: `gen-${generation}-${attempt}`, cand: `cand-${generation}-${attempt}`, startHours: state.hoursUsed,
    starts: {}, play: null, learn: null, gate1: null, gate2: null
  };
}

// The generation a position folder belongs to (its name is gen-<G>-<attempt>)
function generationOfDir(dir) {
  const m = /^gen-(\d+)-\d+$/.exec(dir);
  if (!m) throw new Error(`rounds: position folder ${dir} is not named gen-<G>-<attempt>`);
  return Number(m[1]);
}

// At most this many folders of one generation are kept: the newest, i.e. the try and its retry of the latest run.
// Older tries of the same generation (rounds that failed in earlier runs) are pruned, so that rounds retried night
// after night do not pile up positions that learn has to hold in memory at once.
const MAX_FOLDERS_PER_GENERATION = 2;

// windowOf(dirs, keep) -> the folders of the last `keep` generations among dirs, at most
// MAX_FOLDERS_PER_GENERATION (the newest) of each, in order. dirs are oldest first, as positionDirs keeps them.
function windowOf(dirs, keep) {
  const gens = [...new Set(dirs.map(generationOfDir))];
  const kept = new Set(gens.slice(-keep));
  const newest = new Set();
  for (const g of kept) dirs.filter(d => generationOfDir(d) === g).slice(-MAX_FOLDERS_PER_GENERATION).forEach(d => newest.add(d));
  return dirs.filter(d => newest.has(d));
}

const thousands = n => Math.round(n).toLocaleString('en-US');
const lossText = x => (x === null || x === undefined ? 'n/a' : x.toFixed(3));

// The plain line rounds.log gets for each verdict. final null: rejected without a gate.
function summaryLine(round, final, accepted, minutes) {
  const head = `gen ${round.generation}${round.tryNo === 2 ? ' (retry)' : ''}: ${thousands(round.play.games)} games, ` +
    `holdout loss ${lossText(round.learn.holdoutLoss)} (was ${lossText(round.learn.baseLoss)}), `;
  if (!final) return `${head}no better than the last version on unseen games: REJECTED without a gate, ${Math.round(minutes)} min`;
  const batches = [round.gate1, round.gate2].filter(Boolean);
  const sum = key => batches.reduce((s, b) => s + (b[key] || 0), 0);
  return `${head}gate ${(final.winRate * 100).toFixed(1)}% ±${(final.margin * 100).toFixed(1)} over ${thousands(sum('games'))} games ` +
    `(${sum('unfinished')} unfinished, ${sum('errors')} errors): ${accepted ? 'ACCEPTED' : 'REJECTED'}, ${Math.round(minutes)} min`;
}

// Thrown inside driveRounds to end the run with a code and a plain reason
class RunStop extends Error {
  constructor(code, reason) { super(reason); this.code = code; this.reason = reason; }
}

// driveRounds(opts, steps, store, deps) -> Promise<{ code, reason, state }>
// opts: { rounds, games, gateGames, keep, hours, seed }.
// steps (all async; the command's are makeSteps, tests pass stand-ins):
//   play({ dir, model, games, seed, generation }) -> { games, ... }
//   learn({ from: dirs, base, cand, generation, seed }) -> { holdoutLoss, baseLoss, bestEpoch, ... }
//     (bestEpoch 0: no better than the base on the holdout; the attempt is rejected without a gate)
//   gate({ a, b, games, seed }) -> { units, games, unfinished, errors, ... } (units: --a's score per pair)
//   accept({ cand, name, generation }), discard({ cand }), prune(dirs)
// store: { load() -> state | null, save(state), log(line) } (log: rounds.log)
// deps: { now() -> ms, log(line), saveEveryMs }
// code 0: --rounds rounds finished; 1: a step failed to finish MAX_STEP_STARTS times, or a gate batch had over
// GATE_ERROR_SHARE errors; 3: a round was rejected twice; 4: a stop rule. The last line logged says why.
async function driveRounds(opts, steps, store, deps = {}) {
  const now = deps.now || Date.now;
  const print = deps.log || console.log;
  const loaded = store.load();
  const state = loaded ? { ...freshState(), ...loaded } : freshState();
  let mark = now();
  const tick = () => {
    const t = now();
    state.hoursUsed += (t - mark) / 3600000;
    mark = t;
  };
  const save = () => { tick(); store.save(state); };
  // The timer only keeps hoursUsed current between step saves; a failed save there is logged, never fatal
  const timer = deps.saveEveryMs ? setInterval(() => {
    try { save(); } catch (err) { print(`warning: state save between steps failed (${err.message}); carrying on`); }
  }, deps.saveEveryMs) : null;
  if (timer && timer.unref) timer.unref();
  const stop = (code, reason) => {
    if (timer) clearInterval(timer);
    save();
    print(reason);
    return { code, reason, state };
  };
  const hoursText = () => `${state.hoursUsed.toFixed(1)} hours used of ${opts.hours}`;
  const label = round => `gen ${round.generation}, try ${round.tryNo}`;

  // runStep(name, fn): counts the start in the saved state, runs fn, clears the count when it finished
  const runStep = async (name, fn) => {
    const round = state.round;
    round.starts = round.starts || {};
    const started = round.starts[name] || 0;
    if (started >= MAX_STEP_STARTS - 1) {
      throw new RunStop(1, `Stopped: the ${name} step of ${label(round)} was started ${started} times before and never ` +
        `finished, so it is not started again. A run that was stopped or killed while this step ran also counts as a ` +
        `start. Find the cause in the log (or, if the run was only stopped by hand, there is nothing to fix); then set ` +
        `"starts" to {} in the "round" of state.json and start the run again.`);
    }
    round.starts[name] = started + 1;
    save();
    const result = await fn();
    delete round.starts[name];
    return result;
  };
  // A gate batch with too many errors is not kept (its counts go to round.gateErrorStops): started again once the
  // bug is fixed, the run plays that batch again on the same seed
  const checkGateErrors = (round, key, which) => {
    const batch = round[key];
    if (batch.errors > GATE_ERROR_SHARE * batch.games) {
      round.gateErrorStops = [...(round.gateErrorStops || []),
        { batch: key, errors: batch.errors, unfinished: batch.unfinished || 0, games: batch.games }];
      round[key] = null;
      throw new RunStop(1, `Stopped: ${batch.errors} of ${batch.games} games in ${label(round)}'s ${which} gate batch ended in ` +
        `an error (over ${GATE_ERROR_SHARE * 100}%). That is a bug to fix, not a learning result; the run stops here. ` +
        `The batch is not kept: once the bug is fixed, starting the run again plays it again on the same seed.`);
    }
  };

  print(loaded
    ? `rounds: resuming at generation ${state.generation} (${state.accepted}), ${hoursText()}` +
      (state.round ? `, ${state.round.cand} under way` : '')
    : 'rounds: starting from nothing (random model)');
  let finished = 0;
  try {
    for (;;) {
      if (!state.round) {
        if (finished >= opts.rounds) return stop(0, `Stopped: all ${opts.rounds} rounds asked for are done (generation ${state.generation}, ${state.accepted}).`);
        if (state.failuresInARow >= STOP_FAILURES) {
          return stop(4, `Stopped by the stop rule: ${state.failuresInARow} rounds in a row with no accepted model.`);
        }
        tick();
        if (state.hoursUsed >= opts.hours) return stop(4, `Stopped by the stop rule: the time limit is used up (${hoursText()}).`);
        state.round = newRound(state, opts, 1, opts.games);
        save();
      }
      const round = state.round;
      const gateGames = round.gateGames || opts.gateGames; // the size the attempt started with, whatever the flags now
      if (!round.play) {
        // also before a retry, and before a round that was set up but never played
        tick();
        if (state.hoursUsed >= opts.hours) return stop(4, `Stopped by the stop rule: the time limit is used up (${hoursText()}).`);
        print(`${label(round)}: play ${round.games} games with ${round.model}`);
        round.play = await runStep('play', () => steps.play({ dir: round.dir, model: round.model, games: round.games, seed: round.seeds.play, generation: round.generation }));
        if (!state.positionDirs.includes(round.dir)) state.positionDirs.push(round.dir);
        save();
      }
      if (!round.learn) {
        const from = windowOf(state.positionDirs, opts.keep);
        print(`${label(round)}: learn from ${from.join(', ')} on top of ${round.model}`);
        round.learn = await runStep('learn', () => steps.learn({ from, base: round.model, cand: round.cand, generation: round.generation, seed: round.seeds.learn }));
        save();
      }
      let final = null;
      if (round.learn.bestEpoch !== 0) {
        if (!round.gate1) {
          print(`${label(round)}: gate ${round.cand} v ${round.model}, ${gateGames} games`);
          round.gate1 = await runStep('gate1', () => steps.gate({ a: round.cand, b: round.model, games: gateGames, seed: round.seeds.gate1 }));
          save();
        }
        checkGateErrors(round, 'gate1', 'first');
        const first = unitsResult(round.gate1.units);
        if (Math.abs(first.winRate - 0.5) <= first.margin && !round.gate2) {
          print(`${label(round)}: ${(first.winRate * 100).toFixed(1)}% ±${(first.margin * 100).toFixed(1)} ` +
            `is inside the margin; ${gateGames} more gate games`);
          round.gate2 = await runStep('gate2', () => steps.gate({ a: round.cand, b: round.model, games: gateGames, seed: round.seeds.gate2 }));
          save();
        }
        if (round.gate2) checkGateErrors(round, 'gate2', 'second');
        final = round.gate2 ? unitsResult([...round.gate1.units, ...round.gate2.units]) : first;
      } else {
        print(`${label(round)}: learning did not beat ${round.model} on unseen games (kept epoch 0); rejected without a gate`);
      }
      const accepted = !!(final && final.accepted);

      // The verdict. Every file step here may run twice (a run stopped half way through it) and still be right.
      const name = `gen-${round.generation}`;
      await runStep('verdict', async () => {
        if (accepted) await steps.accept({ cand: round.cand, name, generation: round.generation });
        else await steps.discard({ cand: round.cand });
        const keep = windowOf(state.positionDirs, opts.keep);
        const old = state.positionDirs.filter(d => !keep.includes(d));
        if (old.length > 0) await steps.prune(old);
        state.positionDirs = keep;
      });
      tick();
      const minutes = (state.hoursUsed - round.startHours) * 60;
      const line = summaryLine(round, final, accepted, minutes);
      store.log(line);
      print(line);
      const batches = [round.gate1, round.gate2].filter(Boolean);
      state.history.push({
        generation: round.generation, tryNo: round.tryNo, attempt: round.attempt, model: round.model, cand: round.cand,
        games: round.play.games, holdoutLoss: round.learn.holdoutLoss, baseLoss: round.learn.baseLoss,
        bestEpoch: round.learn.bestEpoch === undefined ? null : round.learn.bestEpoch, gated: !!final,
        gateGames: batches.reduce((s, b) => s + b.games, 0),
        gateUnfinished: batches.reduce((s, b) => s + (b.unfinished || 0), 0),
        gateErrors: batches.reduce((s, b) => s + (b.errors || 0), 0),
        winRate: final ? final.winRate : null, margin: final ? final.margin : null,
        accepted, name: accepted ? name : null, minutes: Math.round(minutes * 10) / 10, date: new Date(now()).toISOString()
      });
      if (accepted) {
        state.generation = round.generation;
        state.accepted = name;
        state.failuresInARow = 0;
        state.nextAttempt = 1;
        state.round = null;
        finished++;
        save();
        continue;
      }
      if (round.tryNo === 1) {
        state.round = newRound(state, opts, 2, round.games * 2);
        save();
        continue;
      }
      state.failuresInARow += 1;
      state.round = null;
      save();
      if (state.failuresInARow >= STOP_FAILURES) {
        return stop(4, `Stopped by the stop rule: ${state.failuresInARow} rounds in a row with no accepted model.`);
      }
      return stop(3, `Stopped: generation ${round.generation} was rejected twice (first try and the retry with ` +
        `${thousands(round.games)} games); ${state.failuresInARow} round(s) in a row with no accepted model.`);
    }
  } catch (err) {
    if (err instanceof RunStop) return stop(err.code, err.reason);
    throw err;
  } finally {
    if (timer) clearInterval(timer);
  }
}

// makeSteps(opts, log, where) -> the real steps for driveRounds, in opts.out: position folders in
// <out>/positions/<dir>, models in <out>/models (SELFPLAY_MODELS_DIR must point there before workers start). An
// accepted model is also copied to bot/judgeModel.json, only when out is the default folder (a trial in another
// folder leaves it alone). where = { defaultOut, currentFile } replaces those two paths (tests).
function makeSteps(opts, log = console.log, where = {}) {
  const out = path.resolve(opts.out);
  const models = path.join(out, 'models');
  const dirOf = dir => path.join(out, 'positions', dir);
  const modelFile = name => path.join(models, `${name}.json`);
  const currentFile = where.currentFile || CURRENT_MODEL_FILE;
  const copyCurrent = out === path.resolve(where.defaultOut || DEFAULT_OUT);
  return {
    async play({ dir, model, games, seed }) {
      const at = dirOf(dir);
      fs.rmSync(at, { recursive: true, force: true }); // a play cut off half way starts again (same seed, same games)
      const s = await play({ model, games, seed, out: at, tries: opts.playTries, depth: opts.depth, explore: opts.explore,
        keep: DEFAULTS.keep, draftShare: opts.draftShare, workers: opts.workers }, { log });
      return { games: s.games, done: s.done, unfinished: s.unfinished, errors: s.errors, positions: s.positions, minutes: s.minutes };
    },
    async learn({ from, base, cand, generation, seed }) {
      fs.mkdirSync(models, { recursive: true });
      const r = await learn({ from: from.map(dirOf), base, out: modelFile(cand), generation, seed, epochs: opts.epochs,
        patience: opts.patience, weightDecay: opts.weightDecay, rate: opts.rate, holdout: DEFAULTS.holdout }, { log });
      return {
        samples: r.samples, holdoutLoss: r.holdoutLoss, baseLoss: r.baseLoss === undefined ? null : r.baseLoss,
        holdoutAccuracy: r.holdoutAccuracy, epochsRun: r.epochsRun, bestEpoch: r.bestEpoch, rate: r.rate
      };
    },
    async gate({ a, b, games, seed }) {
      const g = await gatePlay({ a, b, games, seed, tries: opts.gateTries, depth: opts.depth, workers: opts.workers }, { log });
      const count = s => g.records.filter(r => r.status === s).length;
      return {
        units: g.units, games, done: count('done'), unfinished: count('unfinished'), errors: count('error'),
        minutes: Math.round(g.minutes * 100) / 100
      };
    },
    async accept({ cand, name }) {
      if (fs.existsSync(modelFile(cand))) {
        fs.copyFileSync(modelFile(cand), modelFile(name));
        fs.rmSync(modelFile(cand), { force: true });
      }
      if (!fs.existsSync(modelFile(name))) throw new Error(`rounds: neither ${cand} nor ${name} is in ${models}`);
      if (copyCurrent) fs.copyFileSync(modelFile(name), currentFile);
      log(`accepted: saved as ${modelFile(name)}${copyCurrent ? ` and ${currentFile}` : ' (not the default folder: bot/judgeModel.json left alone)'}`);
    },
    async discard({ cand }) {
      fs.rmSync(modelFile(cand), { force: true });
    },
    async prune(dirs) {
      for (const dir of dirs) fs.rmSync(dirOf(dir), { recursive: true, force: true });
      log(`removed old positions: ${dirs.join(', ')}`);
    }
  };
}

// Waits ms without giving up the thread (a short pause between rename tries)
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// fileStore(out) -> the store driveRounds keeps its state in: <out>/state.json (written to a temp file, then
// renamed over the old one, so a stop mid-write never leaves half a file; on Windows a rename can fail for a moment
// while another program has the file open, so it is tried a few times) and <out>/rounds.log
const RENAME_TRIES = 5;
const RENAME_WAIT_MS = 200;
function fileStore(out) {
  const file = path.join(out, 'state.json');
  return {
    load() { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; },
    save(state) {
      fs.mkdirSync(out, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 1) + '\n');
      for (let tryNo = 1; ; tryNo++) {
        try {
          fs.renameSync(tmp, file);
          return;
        } catch (err) {
          if (tryNo >= RENAME_TRIES || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
          pause(RENAME_WAIT_MS * tryNo);
        }
      }
    },
    log(line) {
      fs.mkdirSync(out, { recursive: true });
      fs.appendFileSync(path.join(out, 'rounds.log'), line + '\n');
    }
  };
}

async function rounds(opts) {
  const out = path.resolve(opts.out);
  process.env.SELFPLAY_MODELS_DIR = path.join(out, 'models'); // before any worker starts: workers find models here
  console.log(`rounds: ${opts.rounds} rounds, ${opts.games} games each (draft share ${opts.draftShare}, tries ${opts.playTries}), ` +
    `gate ${opts.gateGames} games at tries ${opts.gateTries}, depth ${opts.depth}, keep ${opts.keep} generations of positions, ` +
    `rate ${opts.rate === null || opts.rate === undefined ? `${RATE_FRESH} fresh / ${RATE_GOING_ON} going on` : opts.rate}, ` +
    `${opts.hours} hours in all, seed ${opts.seed}, ${opts.workers} workers -> ${out}`);
  const result = await driveRounds(opts, makeSteps(opts), fileStore(out), { saveEveryMs: 5 * 60000 });
  return result.code;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.command === 'play') await play(opts);
  else if (opts.command === 'learn') await learn(opts);
  else if (opts.command === 'rounds') process.exitCode = await rounds(opts);
  else process.exitCode = await gate(opts);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err && err.message ? err.message : err);
    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs, samplesOf, keptPositions, gameLine, readSamples, selfPlayJobs, isDraftPair, play, learn, holdoutCheck, gateRule,
  gateResult, gateUnits, unitsResult, gate, gatePlay, modelNames, modelByName, roundSeed, windowOf, driveRounds, makeSteps, fileStore,
  rounds, GAMES_PER_FILE
};
