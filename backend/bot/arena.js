// Arena runner (Node), run from backend/:
//   node bot/arena.js <run> [--games N] [--seed S] [--workers W] [--fresh] [--only GAMENO] [--a <dial json>] [--b <dial json>]
// Plays games in worker threads (arenaWorker.js), one job per worker at a time. Output goes to bot/out/.
// Runs built so far: speed, versus (--a / --b dials, 400 games by default).
// --only N plays just game N of the run in one worker, prints its record, writes no files.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const { Worker } = require('worker_threads');
const { setRandomSource } = require('../utils');
const { createRng } = require('./rng');
const { copyGame } = require('./copyGame');
const { listCandidates, playMove, turnsOf, sideToAct, TURN_CAP } = require('./moves');
const { randomPolicy, settleIdle } = require('./policies');
const { drawTeams, setupBattle, beginBattle, playGame } = require('./play');
const { buildBoard } = require('./board');
const { arenaManager } = require('./arenaWorker');
const { FULL, createBrain } = require('./brain');
const heroes = require('../heros.json');
const { margin } = require('./report');

const OUT_DIR = path.join(__dirname, 'out');
const WORKER_FILE = path.join(__dirname, 'arenaWorker.js');
const SPEED_POLICIES = ['random', 'tutorial', 'fast'];
const SPEED_SECONDS = 20; // per policy
const COPY_SAMPLES = 1000;
const FULL_SECONDS = 60; // full-strength games are handed out for this long, on all workers
const PRE_BATTLE_SAMPLES = 5; // attack-order and go-first decisions timed
const VERSUS_GAMES = 400;
const TARGETS = { fastPerThread: 250, fullPerSecond: 0.5 };

function defaultWorkers() {
  return Math.max(1, os.cpus().length - 1);
}

function intFlag(name, value) {
  if (value === undefined || !/^-?\d+$/.test(value)) throw new Error(`${name} needs a whole number, got ${value}`);
  return Number(value);
}

function jsonFlag(name, value) {
  if (value === undefined) throw new Error(`${name} needs a dial as JSON`);
  try { return JSON.parse(value); } catch (err) { throw new Error(`${name} is not valid JSON: ${err.message}`); }
}

// parseArgs(argv) -> { run, games, seed, workers, fresh, only, a, b }; argv without node and the script
function parseArgs(argv) {
  const out = { run: null, games: null, seed: 1, workers: defaultWorkers(), fresh: false, only: null, a: null, b: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--games': out.games = intFlag(arg, argv[++i]); break;
      case '--seed': out.seed = intFlag(arg, argv[++i]); break;
      case '--workers': out.workers = Math.max(1, intFlag(arg, argv[++i])); break;
      case '--fresh': out.fresh = true; break;
      case '--only': out.only = intFlag(arg, argv[++i]); break;
      case '--a': out.a = jsonFlag(arg, argv[++i]); break;
      case '--b': out.b = jsonFlag(arg, argv[++i]); break;
      default:
        if (arg.startsWith('--')) throw new Error(`Unknown flag ${arg}`);
        if (out.run !== null) throw new Error(`Only one run name, got ${out.run} and ${arg}`);
        out.run = arg;
    }
  }
  return out;
}

// codeVersion() -> short HEAD, plus '-dirty' if git lists any change outside backend/bot/out/
function codeVersion() {
  const git = cmd => execSync(cmd, { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const head = git('git rev-parse --short HEAD').trim();
  // Porcelain paths are relative to the repo root; a rename line is "R  old -> new"
  const changed = git('git status --porcelain').split('\n').filter(line => line.trim())
    .flatMap(line => line.slice(3).split(' -> '))
    .map(p => p.trim().replace(/^"|"$/g, ''))
    .filter(p => !p.startsWith('backend/bot/out/'));
  return changed.length > 0 ? `${head}-dirty` : head;
}

// One speed game: both seats play `battle`, drawn orders, log off. Game g of the speed run uses policy g % 3.
function speedJob(gameNo, baseSeed) {
  const battle = SPEED_POLICIES[gameNo % SPEED_POLICIES.length];
  const pairNo = Math.floor(gameNo / 2);
  const side = { battle, dial: null, draft: 'random' };
  return {
    run: 'speed', match: `${battle} v ${battle}`, gameNo, pairNo,
    seed: (baseSeed + gameNo) >>> 0, dealSeed: (baseSeed + 2 * pairNo) >>> 0, kind: 'battle',
    sides: [side, { ...side }], firstSide: gameNo % 2, orders: 'draw', logged: false
  };
}

// A battle-only game with brains in both seats: `dials` [seat 0, seat 1], drawn orders, first player swapped
// within a pair
function brainJob(run, match, gameNo, baseSeed, dials) {
  const pairNo = Math.floor(gameNo / 2);
  return {
    run, match, gameNo, pairNo, seed: (baseSeed + gameNo) >>> 0, dealSeed: (baseSeed + 2 * pairNo) >>> 0,
    kind: 'battle', sides: dials.map(dial => ({ battle: 'brain', dial, draft: 'random' })),
    firstSide: gameNo % 2, orders: 'draw', logged: false
  };
}

// One versus game: --a sits in seat 0 in even pairs and seat 1 in odd ones
function versusJob(gameNo, baseSeed, a, b) {
  const aSeat = Math.floor(gameNo / 2) % 2;
  return brainJob('versus', 'a v b', gameNo, baseSeed, aSeat === 0 ? [a, b] : [b, a]);
}

// jobsFor(run, opts) -> Job[]: 'speed' (its main-thread games; --only replays one in a worker) and 'versus'.
function jobsFor(run, opts = {}) {
  const seed = opts.seed === undefined || opts.seed === null ? 1 : opts.seed;
  if (run === 'versus') {
    if (!opts.a || !opts.b) throw new Error('versus needs --a <dial json> and --b <dial json>');
    const games = opts.games !== undefined && opts.games !== null ? opts.games : VERSUS_GAMES;
    if (games < 2 || games % 2 !== 0) throw new Error(`versus needs an even number of games, got ${games}`);
    return Array.from({ length: games }, (_, gameNo) => versusJob(gameNo, seed, opts.a, opts.b));
  }
  if (run === 'speed') {
    const only = opts.only === undefined ? null : opts.only;
    const games = opts.games !== undefined && opts.games !== null ? opts.games
      : only !== null ? only + 1 : SPEED_POLICIES.length;
    return Array.from({ length: games }, (_, gameNo) => speedJob(gameNo, seed));
  }
  throw new Error(`Run '${run}' is not built yet`);
}

// runJobs(jobs, opts, onRecord) -> Promise<void>. A pool of min(opts.workers, jobs) workers, one job each at a
// time; onRecord(record) is called as each comes back. Every worker is stopped (or terminated on failure).
// opts.until (a Date.now() time): no job is handed out after it; jobs not started by then are left unplayed.
function runJobs(jobs, opts = {}, onRecord = () => {}) {
  const queue = jobs.slice();
  const count = Math.min(Math.max(1, opts.workers || defaultWorkers()), queue.length);
  if (count === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const workers = [];
    let exited = 0;
    let failed = null;
    const fail = (err) => {
      if (failed) return;
      failed = err;
      workers.forEach(w => w.terminate());
    };
    const next = (worker) => {
      if (failed) return;
      const job = opts.until && Date.now() >= opts.until ? null : queue.shift();
      if (job) worker.postMessage({ type: 'job', job });
      else worker.postMessage({ type: 'stop' });
    };
    for (let i = 0; i < count; i++) {
      const worker = new Worker(WORKER_FILE);
      workers.push(worker);
      worker.on('message', (message) => {
        if (!message || failed) return;
        if (message.type === 'ready') next(worker);
        else if (message.type === 'result') {
          try { onRecord(message.record); } catch (err) { fail(err); return; }
          next(worker);
        }
      });
      worker.on('error', fail);
      worker.on('exit', (code) => {
        if (!failed && code !== 0) fail(new Error(`arena worker exited with code ${code}`));
        exited++;
        if (exited === count) {
          if (failed) reject(failed);
          else if (queue.length > 0 && !opts.until) reject(new Error(`${queue.length} jobs left when the workers stopped`));
          else resolve();
        }
      });
      worker.postMessage({ type: 'init' });
    }
  });
}

// Silences console.log / console.warn (the engine logs heavily); returns a function that restores them
function quietConsole() {
  const { log, warn } = console;
  console.log = () => {};
  console.warn = () => {};
  return () => { console.log = log; console.warn = warn; };
}

// Whole battle-only games with both seats on `battle` for about `seconds`, in this thread
async function timePolicy(gm, battle, baseSeed, seconds) {
  const offset = SPEED_POLICIES.indexOf(battle);
  const tally = { games: 0, done: 0, unfinished: 0, error: 0, turns: 0 };
  const start = process.hrtime.bigint();
  const stopAt = start + BigInt(Math.round(seconds * 1e9));
  let firstError = null;
  for (let k = 0; ; k++) {
    const record = await playGame(gm, speedJob(SPEED_POLICIES.length * k + offset, baseSeed));
    gm.games.clear();
    gm.playerGameMap.clear();
    tally.games++;
    tally[record.status]++;
    tally.turns += record.turns;
    if (record.status === 'error' && !firstError) firstError = { gameNo: record.gameNo, message: record.error.message };
    if (process.hrtime.bigint() >= stopAt) break;
  }
  const secs = Number(process.hrtime.bigint() - start) / 1e9;
  return { ...tally, seconds: secs, gamesPerSecond: tally.games / secs, firstError };
}

// Mean copyGame time over COPY_SAMPLES mid-battle states (random-policy games, a copy every few actions)
function timeCopies(gm, baseSeed) {
  const rng = createRng((baseSeed ^ 0x5eed) >>> 0);
  const previous = setRandomSource(createRng(baseSeed >>> 0));
  let totalNs = 0n;
  let samples = 0;
  try {
    for (let g = 0; samples < COPY_SAMPLES; g++) {
      gm.games.clear();
      gm.playerGameMap.clear();
      const teams = drawTeams(gm.heroes.map(h => h.name), rng);
      const game = setupBattle(gm, { gameId: `copy-${g}`, teams });
      beginBattle(gm, game, { orders: teams, firstSide: g % 2 });
      for (let step = 1; samples < COPY_SAMPLES; step++) {
        settleIdle(gm, game);
        if (game.phase !== 'battle' || turnsOf(game) >= TURN_CAP) break;
        if (step % 5 === 0) {
          const t0 = process.hrtime.bigint();
          copyGame(game);
          totalNs += process.hrtime.bigint() - t0;
          samples++;
        }
        const side = sideToAct(gm, game);
        if (side === null) break;
        let candidates = listCandidates(gm, game, side);
        let accepted = false;
        while (candidates.length > 0 && !accepted) {
          const move = randomPolicy(gm, game, side, candidates, rng);
          const result = playMove(gm, game, side, move);
          if (result && result.success) accepted = true;
          else candidates = candidates.filter(c => c !== move);
        }
        if (!accepted) break;
      }
    }
  } finally {
    setRandomSource(previous);
    gm.games.clear();
    gm.playerGameMap.clear();
  }
  return Number(totalNs) / 1e6 / samples;
}

// Full strength (FULL) in both seats, battle-only, drawn orders, on all workers: jobs are handed out for
// FULL_SECONDS and the games in progress then finish. Games per second = workers / mean game time, a game's
// time being the time its brain seats spent deciding (record.brain.ms; the real moves cost next to nothing).
// The wall-clock rate, which includes the tail of the last games, is printed too.
async function timeFullStrength(args) {
  const workers = args.workers;
  console.log(`full     FULL ${JSON.stringify(FULL)} both seats, ${workers} workers, jobs handed out for ${FULL_SECONDS} s ...`);
  const tally = { games: 0, done: 0, unfinished: 0, error: 0, turns: 0, ms: 0, decisions: 0, tryErrors: 0 };
  let firstError = null;
  const jobs = Array.from({ length: workers * 200 }, (_, gameNo) => brainJob('speed', 'full v full', gameNo, args.seed, [FULL, FULL]));
  const start = Date.now();
  await runJobs(jobs, { workers, until: start + FULL_SECONDS * 1000 }, (record) => {
    tally.games++;
    tally[record.status]++;
    tally.turns += record.turns;
    tally.ms += record.brain.ms;
    tally.decisions += record.brain.decisions;
    tally.tryErrors += record.brain.tryErrors;
    if (record.status === 'error' && !firstError) firstError = { gameNo: record.gameNo, message: record.error.message };
  });
  const wallSeconds = (Date.now() - start) / 1000;
  const gamesPerSecond = tally.games > 0 && tally.ms > 0 ? workers / (tally.ms / 1000 / tally.games) : 0;
  const msPerDecision = tally.decisions > 0 ? tally.ms / tally.decisions : 0;
  const per = n => (n / Math.max(1, tally.games)).toFixed(1);
  console.log(`full     ${gamesPerSecond.toFixed(3)} games/s on ${workers} workers (${(tally.games / wallSeconds).toFixed(3)} wall-clock), ` +
    `${msPerDecision.toFixed(1)} ms per decision (${tally.games} games, ${per(tally.turns)} turns avg, ${per(tally.decisions)} decisions avg, ` +
    `${tally.done} done, ${tally.unfinished} unfinished, ${tally.error} errors, ${tally.tryErrors} try errors)`);
  if (firstError) console.log(`         first error: game ${firstError.gameNo}: ${firstError.message}`);
  const back = quietConsole();
  let pre;
  try { pre = timeOrderAndGoFirst(args.seed); } finally { back(); }
  const gameMs = tally.games > 0 ? tally.ms / tally.games : 0;
  console.log(`order    ${pre.orderMs.toFixed(0)} ms per attack-order decision, go-first ${pre.goFirstMs.toFixed(0)} ms ` +
    `(FULL, one thread, ${PRE_BATTLE_SAMPLES} each); a Draft game's two order searches = ` +
    `${gameMs > 0 ? ((2 * pre.orderMs / gameMs) * 100).toFixed(1) : '?'}% of a full-strength game (${(gameMs / 1000).toFixed(1)} s)`);
  return {
    gamesPerSecond: Math.round(gamesPerSecond * 1000) / 1000, workers,
    msPerDecision: Math.round(msPerDecision * 10) / 10,
    orderMs: Math.round(pre.orderMs), goFirstMs: Math.round(pre.goFirstMs)
  };
}

// Mean time of the FULL brain's attack-order and go-first decisions, in this thread, over PRE_BATTLE_SAMPLES
// battle setups with drawn teams: seat 0 decides its order on its setup board, seat 1 keeps draw order, then
// the initiative winner decides go-first on its board.
function timeOrderAndGoFirst(baseSeed) {
  const gm = arenaManager();
  const brain = createBrain({ heroes, tables: require('./tables.json') });
  let orderMs = 0;
  let goFirstMs = 0;
  for (let k = 0; k < PRE_BATTLE_SAMPLES; k++) {
    const rng = createRng((baseSeed + 104729 * (k + 1)) >>> 0);
    const previous = setRandomSource(createRng((baseSeed + k) >>> 0));
    try {
      gm.games.clear();
      gm.playerGameMap.clear();
      const teams = drawTeams(gm.heroes.map(h => h.name), rng);
      const game = setupBattle(gm, { gameId: `pre-${k}`, teams });
      let t0 = process.hrtime.bigint();
      const order = brain.decide(buildBoard(game, 0), 0, FULL, rng);
      orderMs += Number(process.hrtime.bigint() - t0) / 1e6;
      if (!playMove(gm, game, 0, order).success || !playMove(gm, game, 1, { type: 'order', names: teams[1] }).success) {
        throw new Error('timeOrderAndGoFirst: an attack order was refused');
      }
      const winner = sideToAct(gm, game);
      t0 = process.hrtime.bigint();
      brain.decide(buildBoard(game, winner), winner, FULL, rng);
      goFirstMs += Number(process.hrtime.bigint() - t0) / 1e6;
    } finally {
      setRandomSource(previous);
    }
  }
  gm.games.clear();
  gm.playerGameMap.clear();
  return { orderMs: orderMs / PRE_BATTLE_SAMPLES, goFirstMs: goFirstMs / PRE_BATTLE_SAMPLES };
}

// versus: --a against --b, battle-only, brains in both seats. Prints --a's win rate (pair units, ties 0.5; a
// pair's unit is the mean of its finished games) with its 95% margin, and whether --a is not worse than --b.
async function runVersus(args) {
  const jobs = jobsFor('versus', args);
  console.log(`versus: --a ${JSON.stringify(args.a)} v --b ${JSON.stringify(args.b)}, ${jobs.length} games, ` +
    `${args.workers} workers, seed ${args.seed}`);
  const pairs = new Map();
  const tally = { games: 0, done: 0, unfinished: 0, error: 0, tryErrors: 0, ms: 0, decisions: 0 };
  const start = Date.now();
  await runJobs(jobs, { workers: args.workers }, (record) => {
    tally.games++;
    tally[record.status]++;
    tally.tryErrors += record.brain.tryErrors;
    tally.ms += record.brain.ms;
    tally.decisions += record.brain.decisions;
    if (record.status === 'done') {
      const aSeat = record.pairNo % 2;
      const score = record.winner === 'tie' ? 0.5 : record.winner === aSeat ? 1 : 0;
      if (!pairs.has(record.pairNo)) pairs.set(record.pairNo, []);
      pairs.get(record.pairNo).push(score);
    } else if (record.status === 'error') {
      console.log(`  game ${record.gameNo} (seed ${record.seed}) error: ${record.error.message}`);
    }
    if (tally.games % 50 === 0) console.log(`  ${tally.games}/${jobs.length} games, ${((Date.now() - start) / 60000).toFixed(1)} min`);
  });
  const units = [...pairs.values()].map(scores => scores.reduce((sum, x) => sum + x, 0) / scores.length);
  const winRate = units.length > 0 ? units.reduce((sum, u) => sum + u, 0) / units.length : 0;
  const m = margin(units);
  console.log(`--a win rate ${(winRate * 100).toFixed(1)}% ±${(m * 100).toFixed(1)} (${units.length} pairs; ${tally.done} done, ` +
    `${tally.unfinished} unfinished, ${tally.error} errors, ${tally.tryErrors} try errors; ` +
    `${(tally.ms / Math.max(1, tally.decisions)).toFixed(1)} ms per decision; ${((Date.now() - start) / 60000).toFixed(1)} min)`);
  console.log(`--a not worse than --b (win rate >= 50% - margin): ${winRate >= 0.5 - m ? 'yes' : 'NO'}`);
}

// speed: single-threaded games per second for each quick policy, the copy time, then full strength on all
// workers and the FULL attack-order and go-first decision times. Writes bot/out/speed.json.
async function runSpeed(args) {
  const version = codeVersion();
  const restore = quietConsole();
  const gm = arenaManager();
  restore();
  console.log(`speed: ${SPEED_SECONDS} s per policy, one thread, battle log off, seed ${args.seed}, code ${version}`);
  const perThread = {};
  for (const battle of SPEED_POLICIES) {
    const back = quietConsole();
    let result;
    try { result = await timePolicy(gm, battle, args.seed, SPEED_SECONDS); } finally { back(); }
    perThread[battle] = Math.round(result.gamesPerSecond * 10) / 10;
    console.log(`${battle.padEnd(8)} ${result.gamesPerSecond.toFixed(1)} games/s  (${result.games} games, ` +
      `${(result.turns / result.games).toFixed(1)} turns avg, ${result.done} done, ${result.unfinished} unfinished, ` +
      `${result.error} errors)`);
    if (result.firstError) console.log(`         first error: game ${result.firstError.gameNo}: ${result.firstError.message}`);
  }
  const back = quietConsole();
  let copyMs;
  try { copyMs = timeCopies(gm, args.seed); } finally { back(); }
  copyMs = Math.round(copyMs * 1000) / 1000;
  console.log(`copy     ${copyMs.toFixed(3)} ms mean over ${COPY_SAMPLES} mid-battle copies`);

  const fullStrength = await timeFullStrength(args);
  const fastOk = perThread.fast >= TARGETS.fastPerThread;
  const fullOk = fullStrength.gamesPerSecond >= TARGETS.fullPerSecond;
  const passed = fastOk && fullOk;
  const report = { codeVersion: version, date: new Date().toISOString(), perThread, copyMs, fullStrength, targets: TARGETS, passed };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'speed.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`fast target ${TARGETS.fastPerThread}/s per thread: ${fastOk ? 'met' : 'MISSED'}; ` +
    `full target ${TARGETS.fullPerSecond}/s: ${fullOk ? 'met' : 'MISSED'}; wrote bot/out/speed.json`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.run) {
    console.log('usage: node bot/arena.js <run> [--games N] [--seed S] [--workers W] [--fresh] [--only GAMENO] [--a <dial json>] [--b <dial json>]');
    process.exitCode = 1;
    return;
  }
  if (args.only !== null) {
    const job = jobsFor(args.run, args).find(j => j.gameNo === args.only);
    if (!job) throw new Error(`Run '${args.run}' has no game ${args.only}`);
    await runJobs([job], { workers: 1 }, record => console.log(JSON.stringify(record, null, 2)));
    return;
  }
  if (args.run === 'speed') return runSpeed(args);
  if (args.run === 'versus') return runVersus(args);
  throw new Error(`Run '${args.run}' is not built yet`);
}

if (require.main === module) {
  main().catch(err => {
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, codeVersion, jobsFor, runJobs };
