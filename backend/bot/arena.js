// Arena runner (Node), run from backend/:
//   node bot/arena.js <run> [--games N] [--seed S] [--workers W] [--fresh] [--only GAMENO] [--a <dial json>] [--b <dial json>]
//                           [--game-timeout-min M] [--bot judge [--judge <model>] [--depth move|turn|reply]]
// Plays games in worker threads (arenaWorker.js), one job per worker at a time. Output goes to bot/out/.
// Runs: speed, versus (--a / --b dials, 400 games by default), and the long runs sanity, report (--games, 10,000
// by default), draftcheck (1,200 games: the team drafter v the strength list, then v random), dial, luck
// (--games, 1,000 by default, base seed 100001: every roll saved) and habits (--games, 1,000 by default, base seed 200001: every turn traced). A long run saves every game to bot/out/<run>/results.jsonl as it comes back;
// the same command again resumes it (see prepareRun). Ctrl+C stops it (a report run still writes its report);
// games in progress then are played again on resume.
// --only N plays just game N of the run in one worker, prints its record, writes no files.
// --game-timeout-min M: a game still running after M minutes is stopped and saved as an error (default 20, 0 = no
// limit); a worker that dies saves its game as an error too, and the run goes on with a new worker.
// --bot judge (sanity, habits, draftcheck, report; self-taught bot Task 9): the judge bot sits in the brain seats in
// place of FULL, with the dial { judge: <model>, tries: JUDGE_TRIES[depth], depth, slip: 0, earlyStop: true }.
// --judge names the model (default 'current': bot/judgeModel.json; or a model in bot/out/selfplay/models, or
// 'random'), --depth the look-ahead (default 'move'). Its games go to bot/out/<run>-judge/ and its sanity stamp to
// bot/out/sanity-stamp-judge.json, so the old bot's results (and bot/tables.json) are never touched.
require('./rollTap'); // first: it must wrap utils before gameManager.js is loaded (luck run roll recording)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const { setRandomSource } = require('../utils');
const { createRng, mix32 } = require('./rng');
const { copyGame } = require('./copyGame');
const { listCandidates, playMove, turnsOf, sideToAct, TURN_CAP } = require('./moves');
const { randomPolicy, settleIdle } = require('./policies');
const { drawTeams, setupBattle, beginBattle, playGame } = require('./play');
const { buildBoard } = require('./board');
const { arenaManager, errorRecord, loadJudges } = require('./arenaWorker');
const { DIAL_LEVELS, FULL, createBrain } = require('./brain');
const { JUDGE_TRIES } = require('./judgeBrain');
const heroes = require('../heros.json');
const { margin, writeReport } = require('./report');
const { luckSummary } = require('./luck');
const { habitCards, habitsSummary, habitsLines } = require('./habits');
const { modelHeroesWarning } = require('./learn');

const OUT_DIR = path.join(__dirname, 'out');
const TABLES_FILE = path.join(__dirname, 'tables.json');
const TABLES_PATH = 'backend/bot/tables.json'; // as git status prints it
// The team model (a later task writes it): drafting reads it beside tables.json, so it is treated like the tables
const TEAM_MODEL_FILE = path.join(__dirname, 'teamModel.json');
const TEAM_MODEL_PATH = 'backend/bot/teamModel.json';
// The self-taught bot's model: selfplay.js rewrites it on every accepted round; judge runs name it by its own hash
// (judgeVersion), so like the tables it must not make the old bot's runs see uncommitted code
const JUDGE_MODEL_PATH = 'backend/bot/judgeModel.json';
const DATA_PATHS = [TABLES_PATH, TEAM_MODEL_PATH, JUDGE_MODEL_PATH];
const WORKER_FILE = path.join(__dirname, 'arenaWorker.js');
const SPEED_POLICIES = ['random', 'tutorial', 'fast'];
const SPEED_SECONDS = 20; // per policy
const COPY_SAMPLES = 1000;
const FULL_SECONDS = 60; // full-strength games are handed out for this long, on all workers
const PRE_BATTLE_SAMPLES = 5; // attack-order and go-first decisions timed
// Equal-time budget (self-taught bot Task 4): FULL and the judge brain ('random' model) timed per decision on the
// same battle positions, one thread; the judge's tries that fit in FULL's time, per depth
const JUDGE_POSITIONS = 60; // 200 asked for; 200 took 3.5 min alone, 60 keeps this section near 2 min
const POSITION_EVERY = 7; // a position every 7 actions of a random-policy game ...
const POSITIONS_PER_GAME = 10; // ... at most 10 from one game, so they come from many games and turns
const JUDGE_BASE_TRIES = 256; // the judge's tries when timed, as FULL's
const JUDGE_TRIES_CAP = 4096;
const WARM_UP = 3; // positions decided untimed before each timing
const VERSUS_GAMES = 400;
const TARGETS = { fastPerThread: 250, fullPerSecond: 0.5 };
const LONG_RUNS = ['sanity', 'report', 'draftcheck', 'dial', 'luck', 'habits'];
// The 'v1' match (FULL against V1_FULL) is gone with FULL back on the old play (2026-12-02): they are the same bot
const SANITY_MATCHES = ['random', 'tutorial', 'fast', 'self'];
const SANITY_GAMES_PER_MATCH = 400;
// tutorial 0.65 (was 0.75): owner's decision 2026-12-01, the tutorial routine proved as strong as the bot's own
// quick routine
const PASS_MARKS = { random: 0.90, tutorial: 0.65, fast: 0.65, self: 0.5 }; // self passes on |winRate - 0.5| <= margin
const REPORT_GAMES = 10000;
// draftcheck (bot v2): the team drafter against the old strength-list ("tables") drafter, then against random
// drafting, in this order; games 0-799 and 800-1,199
const DRAFTCHECK_MATCHES = [{ match: 'team v tables', other: 'tables', games: 800 }, { match: 'team v random', other: 'random', games: 400 }];
const DRAFTCHECK_GAMES = DRAFTCHECK_MATCHES.reduce((sum, m) => sum + m.games, 0);
const DRAFT_GOAL = 0.6; // the team drafter's goal against the strength list (reported, the pass rule is the usual one)
const TABLES_V_RANDOM = 0.649; // the strength-list drafter's win rate v random in the last draftcheck before v2, for comparison
const DIAL_RUN_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const DIAL_GAMES_PER_LEVEL = 400;
const LUCK_GAMES = 1000;
const LUCK_SEED = 100001; // fresh games, not a replay of the report run's first 1,000 (spec 2026-12-01)
const HABITS_GAMES = 1000;
const HABITS_SEED = 200001; // fresh games again, apart from the report's and the luck run's
// --bot judge (Task 9): the runs it is offered for, its sanity matches (the 'full' match, the judge v FULL, in place
// of 'fast') and marks, and its draftcheck matches. A match in CLEAR_MATCHES passes when win rate - margin > mark.
const JUDGE_RUNS = ['sanity', 'habits', 'draftcheck', 'report'];
const JUDGE_DEPTHS = Object.keys(JUDGE_TRIES);
const JUDGE_SANITY_MATCHES = [
  { match: 'random', games: 400 }, { match: 'tutorial', games: 400 }, { match: 'full', games: 800 }, { match: 'self', games: 400 }
];
const JUDGE_PASS_MARKS = { random: 0.90, tutorial: 0.65, full: 0.5, self: 0.5 };
const CLEAR_MATCHES = ['full'];
const JUDGE_DRAFTCHECK_MATCHES = [
  { match: 'judge v tables', other: 'tables', games: 800 }, { match: 'judge v random', other: 'random', games: 400 }
];
// The judge's draftcheck needs play.js to honour a seat's `draftDial` (the rival drafts from the strength list
// with FULL but plays its battles, order and go-first with the judge); it does since Task 9 round 2.
const SEAT_DRAFT_DIAL_READY = true;
const CURRENT_MODEL_FILE = path.join(__dirname, 'judgeModel.json');
const DEFAULT_SEED = 1;
const LOG_EVERY = 10; // one game in 10 runs with the battle log on
const REPLAY_PASSES = 3; // a game whose record never came back is handed out again up to this many times
const PROGRESS_EVERY = 20; // games between progress lines
const GAME_TIMEOUT_MIN = 20; // default per-game time limit (--game-timeout-min; a FULL game takes ~45 s of brain time)
const MAX_WORKER_FAILURES = 5; // worker deaths in a row (no game finished between) that runJobs puts up with

function defaultWorkers() {
  return Math.max(1, os.cpus().length - 1);
}

function intFlag(name, value) {
  if (value === undefined || !/^-?\d+$/.test(value)) throw new Error(`${name} needs a whole number, got ${value}`);
  return Number(value);
}

// A game count or game number: a whole number, not negative
function countFlag(name, value) {
  const n = intFlag(name, value);
  if (n < 0) throw new Error(`${name} can't be negative, got ${n}`);
  return n;
}

function jsonFlag(name, value) {
  if (value === undefined) throw new Error(`${name} needs a dial as JSON`);
  try { return JSON.parse(value); } catch (err) { throw new Error(`${name} is not valid JSON: ${err.message}`); }
}

// --play-a / --play-b option names and what each sets in the dial's play options (bot v2, policies.js)
const PLAY_OPTIONS = { focus: ['focus', 'danger'], ally: ['ally', 'best'], special: ['special', 'timed'], lines: ['lines', true],
  bind: ['bind', 'special'] };

// playFlag('--play-a', 'focus,ally') -> { ...FULL, play: { focus: 'danger', ally: 'best' } }: exactly the options
// named; 'none' -> play {} (the v1 routine, the same play as FULL's, which has no play key)
function playFlag(name, value) {
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${name} needs a list from ${Object.keys(PLAY_OPTIONS).join(',')} or none`);
  }
  const play = {};
  if (value !== 'none') {
    for (const option of value.split(',').map(x => x.trim())) {
      if (!PLAY_OPTIONS[option]) {
        throw new Error(`${name}: unknown play option '${option}' (${Object.keys(PLAY_OPTIONS).join(', ')} or none)`);
      }
      const [key, setting] = PLAY_OPTIONS[option];
      play[key] = setting;
    }
  }
  return { ...FULL, play };
}

// defaultSeed(run) -> the base seed a run uses when --seed is not given
const defaultSeed = run => (run === 'luck' ? LUCK_SEED : run === 'habits' ? HABITS_SEED : DEFAULT_SEED);

// parseArgs(argv) -> { run, games, seed, workers, fresh, only, a, b, gameTimeoutMin }; argv without node and the script.
// seed is null when --seed is not given: the run's own default applies (defaultSeed). --play-a / --play-b set a / b
// to FULL with play options (playFlag); each refuses to go with --a / --b for the same seat. versus only: --tries N
// (both seats), --tries-a N, --tries-b N replace tries in that seat's dial (FULL if no other flag set it), so two
// bots can be compared on fewer tries (fair and faster) or on different budgets; they are written into a / b, so
// replayCommand's dial JSON carries them.
function parseArgs(argv) {
  const out = {
    run: null, games: null, seed: null, workers: defaultWorkers(), fresh: false, only: null, a: null, b: null,
    gameTimeoutMin: GAME_TIMEOUT_MIN
  };
  const set = new Set();
  const tries = { both: null, a: null, b: null };
  const judgeFlags = { bot: null, judge: null, depth: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (['--a', '--play-a', '--b', '--play-b'].includes(arg)) {
      const seat = arg.endsWith('a') ? 'a' : 'b';
      if (set.has(seat)) throw new Error(`${arg}: seat ${seat} is set twice (--${seat} or --play-${seat}, once)`);
      set.add(seat);
    }
    switch (arg) {
      case '--games': out.games = countFlag(arg, argv[++i]); break;
      case '--seed': out.seed = intFlag(arg, argv[++i]); break;
      case '--workers': out.workers = Math.max(1, intFlag(arg, argv[++i])); break;
      case '--fresh': out.fresh = true; break;
      case '--only': out.only = countFlag(arg, argv[++i]); break;
      case '--a': out.a = jsonFlag(arg, argv[++i]); break;
      case '--b': out.b = jsonFlag(arg, argv[++i]); break;
      case '--play-a': out.a = playFlag(arg, argv[++i]); break;
      case '--play-b': out.b = playFlag(arg, argv[++i]); break;
      case '--game-timeout-min': out.gameTimeoutMin = countFlag(arg, argv[++i]); break;
      case '--tries': tries.both = triesFlag(arg, argv[++i]); break;
      case '--tries-a': tries.a = triesFlag(arg, argv[++i]); break;
      case '--tries-b': tries.b = triesFlag(arg, argv[++i]); break;
      case '--bot': judgeFlags.bot = argv[++i]; break;
      case '--judge': judgeFlags.judge = argv[++i]; break;
      case '--depth': judgeFlags.depth = argv[++i]; break;
      default:
        if (arg.startsWith('--')) throw new Error(`Unknown flag ${arg}`);
        if (out.run !== null) throw new Error(`Only one run name, got ${out.run} and ${arg}`);
        out.run = arg;
    }
  }
  if (tries.both !== null || tries.a !== null || tries.b !== null) {
    // Checked after the loop: the run name may come after the flags
    if (out.run !== 'versus') throw refusal(`--tries / --tries-a / --tries-b are for versus only, not ${out.run}`);
    if (tries.both !== null && (tries.a !== null || tries.b !== null)) {
      throw refusal('--tries sets both seats: use it alone, or --tries-a / --tries-b');
    }
    // A seat no other flag set plays FULL; a seat with no tries flag of its own keeps its dial's tries
    for (const seat of ['a', 'b']) {
      const n = tries.both !== null ? tries.both : tries[seat];
      out[seat] = { ...copyDial(out[seat] || FULL), ...(n !== null ? { tries: n } : {}) };
    }
  }
  Object.assign(out, judgeArgs(judgeFlags, out.run));
  return out;
}

// judgeArgs({ bot, judge, depth }, run) -> {} (no --bot judge: the args keep their old shape) or { bot: 'judge',
// judge, depth }. Refusals: --judge / --depth without --bot judge, a --bot other than judge or full, a run the judge
// bot is not offered for, a depth not in JUDGE_TRIES, a model name that is not a plain file name.
function judgeArgs({ bot, judge, depth }, run) {
  if (bot === 'full') bot = null; // the old bot, as with no --bot
  if (bot !== null && bot !== 'judge') throw refusal(`--bot needs judge or full, got ${bot}`);
  if (bot === null) {
    if (judge !== null || depth !== null) throw refusal('--judge and --depth go with --bot judge');
    return {};
  }
  if (!JUDGE_RUNS.includes(run)) {
    throw refusal(`--bot judge is offered for ${JUDGE_RUNS.join(', ')} only, not ${run}` +
      (run === 'versus' ? ' (versus takes a judge dial as JSON with --a / --b)' : ''));
  }
  const name = judge === null ? 'current' : judge;
  if (name === undefined || !/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith('-')) {
    throw refusal(`--judge needs a model name (current, random or a file name in bot/out/selfplay/models), got ${name}`);
  }
  const d = depth === null ? 'move' : depth;
  if (!JUDGE_DEPTHS.includes(d)) throw refusal(`--depth needs one of ${JUDGE_DEPTHS.join(', ')}, got ${d}`);
  return { bot: 'judge', judge: name, depth: d };
}

// judgeDialOf({ judge, depth }) -> the judge seat's dial for the end-test runs
function judgeDialOf({ judge = 'current', depth = 'move' } = {}) {
  return { judge, tries: JUDGE_TRIES[depth], depth, slip: 0, earlyStop: true };
}

// judgeModelFile(name) -> the model file a judge name reads (arenaWorker.js loadJudges), or null for 'random'
function judgeModelFile(name) {
  if (name === 'random') return null;
  if (name === 'current') return CURRENT_MODEL_FILE;
  const dir = process.env.SELFPLAY_MODELS_DIR || path.join(__dirname, 'out', 'selfplay', 'models');
  return path.join(dir, `${name}.json`);
}

// checkJudgeModel({ judge }, { judges }) -> the model's tag '<name>.<hash>' (the first 8 hex of the SHA-1 of its
// file; 'random' for the random model). Refuses, before any game, when the model is missing or can't be read as a
// judge. judges (tests): the name -> Judge table, default arenaWorker.js loadJudges().
function checkJudgeModel({ judge }, { judges = null } = {}) {
  const file = judgeModelFile(judge);
  const table = judges || loadJudges();
  if (!Object.prototype.hasOwnProperty.call(table, judge)) {
    throw refusal(judge === 'current'
      ? `--bot judge refuses: there is no judge model yet (${CURRENT_MODEL_FILE} is missing). Self-play writes it; or name another with --judge <name>.`
      : `--bot judge refuses: no judge model '${judge}' (looked for ${file}).`);
  }
  try {
    if (!table[judge]) throw new Error('empty');
  } catch (err) {
    throw refusal(`--bot judge refuses: the judge model '${judge}' can't be used: ${err.message}`);
  }
  return file ? `${judge}.${tablesHash(fs.readFileSync(file, 'utf8'))}` : judge;
}

// The code version of a judge run: the code's, then the model and the depth, so a stamp or a resumed run on
// another model or depth never counts as the same
const judgeVersion = (version, tag, depth) => `${version}+j${tag}.${depth}`;

// A look-forward count for --tries / --tries-a / --tries-b: a whole number, at least 1
function triesFlag(name, value) {
  const n = intFlag(name, value);
  if (n < 1) throw refusal(`${name} needs a whole number of at least 1, got ${n}`);
  return n;
}

// codeVersion({ withTables }) -> short HEAD, plus '-dirty' if git lists any change outside backend/bot/out/.
// withTables false also ignores backend/bot/tables.json and backend/bot/teamModel.json: the sanity and report
// runs never read them (only drafting does), and a report run rewrites the tables itself, so its own partial or
// finished tables must not make it (or the sanity stamp check) see different code. The draft runs (draftcheck,
// dial) use draftCodeVersion instead.
function codeVersion({ withTables = true } = {}) {
  const { head, changed } = gitState();
  return versionOf(head, changed, { withTables });
}

// versionOf(head, changed, { withTables }) -> codeVersion's answer from a git state (split out for the tests)
function versionOf(head, changed, { withTables = true } = {}) {
  const counted = changed.filter(p => withTables || !DATA_PATHS.includes(p));
  return counted.length > 0 ? `${head}-dirty` : head;
}

// gitState() -> { head: short HEAD, changed: the paths git lists as changed, outside backend/bot/out/ }
function gitState() {
  const git = cmd => execSync(cmd, { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const head = git('git rev-parse --short HEAD').trim();
  // Porcelain paths are relative to the repo root; a rename line is "R  old -> new"
  const changed = git('git status --porcelain').split('\n').filter(line => line.trim())
    .flatMap(line => line.slice(3).split(' -> '))
    .map(p => p.trim().replace(/^"|"$/g, ''))
    .filter(p => !p.startsWith('backend/bot/out/'));
  return { head, changed };
}

// tablesHash(text) -> the first 8 hex digits of the SHA-1 of the tables file's text (CRLF made LF first, so the
// same tables give the same hash on any checkout)
function tablesHash(text) {
  return crypto.createHash('sha1').update(String(text).replace(/\r\n/g, '\n')).digest('hex').slice(0, 8);
}

// draftCodeVersion(head, changed, tablesText, modelText) -> '<head>+t<hash>': the version of a draft run
// (draftcheck, dial). Everything but backend/bot/tables.json and backend/bot/teamModel.json must be committed (else
// a refusal is thrown), and the hash names the exact tables (and team model, when modelText is given: the file
// exists) the draft used, so a run resumed on other data is refused like a run on other code. With no model the
// hash is the tables' alone, as before the team model existed.
function draftCodeVersion(head, changed, tablesText, modelText = null) {
  const other = changed.filter(p => !DATA_PATHS.includes(p));
  if (other.length > 0) {
    throw refusal('Draft runs refuse to run on uncommitted code (only backend/bot/tables.json, teamModel.json and judgeModel.json may ' +
      `be uncommitted): ${other.slice(0, 5).join(', ')}${other.length > 5 ? ', ...' : ''}. Commit first.`);
  }
  const text = modelText === null || modelText === undefined ? String(tablesText)
    : `${tablesText}\n--- teamModel.json ---\n${modelText}`;
  return `${head}+t${tablesHash(text)}`;
}

const DEAL_SALT = 0x6a09e667;
// The seat streams' seeds, as play.js makes them (seatRng)
const seatSeedsOf = seed => [0, 1].map(s => (seed ^ (0x9e3779b9 * (s + 1))) >>> 0);

// dealSeedOf(baseSeed, pairNo) -> uint32: the seed both games of pair `pairNo` draw their teams / deal their hands
// from. Hashed (mix32) rather than counted, so it is never one of the pair's game seeds or seat-stream seeds: with
// `base + 2 * pairNo` the even game's dice replayed the very stream that picked its heroes. If the hash ever lands
// on one of those seeds it is hashed again.
function dealSeedOf(baseSeed, pairNo) {
  const first = (baseSeed + 2 * pairNo) >>> 0;
  const taken = [first, (first + 1) >>> 0].flatMap(seed => [seed, ...seatSeedsOf(seed)]);
  let deal = mix32((first ^ DEAL_SALT) >>> 0);
  while (taken.includes(deal)) deal = mix32((deal ^ DEAL_SALT) >>> 0);
  return deal;
}

// seedsOf(baseSeed, gameNo) -> { pairNo, seed, dealSeed }: every job builder takes its seeds from here
function seedsOf(baseSeed, gameNo) {
  const pairNo = Math.floor(gameNo / 2);
  return { pairNo, seed: (baseSeed + gameNo) >>> 0, dealSeed: dealSeedOf(baseSeed, pairNo) };
}

// One speed game: both seats play `battle`, drawn orders, log off. Game g of the speed run uses policy g % 3.
function speedJob(gameNo, baseSeed) {
  const battle = SPEED_POLICIES[gameNo % SPEED_POLICIES.length];
  const side = { battle, dial: null, draft: 'random' };
  return {
    run: 'speed', match: `${battle} v ${battle}`, gameNo, ...seedsOf(baseSeed, gameNo), kind: 'battle',
    sides: [side, { ...side }], firstSide: gameNo % 2, orders: 'draw', logged: false
  };
}

// A battle-only game with brains in both seats: `dials` [seat 0, seat 1], drawn orders, first player swapped
// within a pair
function brainJob(run, match, gameNo, baseSeed, dials) {
  return {
    run, match, gameNo, ...seedsOf(baseSeed, gameNo),
    kind: 'battle', sides: dials.map(dial => ({ battle: 'brain', dial, draft: 'random' })),
    firstSide: gameNo % 2, orders: 'draw', logged: false
  };
}

// One versus game: --a sits in seat 0 in even pairs and seat 1 in odd ones
function versusJob(gameNo, baseSeed, a, b) {
  const aSeat = Math.floor(gameNo / 2) % 2;
  return brainJob('versus', 'a v b', gameNo, baseSeed, aSeat === 0 ? [a, b] : [b, a]);
}

// A long-run game: pair, seeds and battle log as every long run has them, brain orders
function longJob(run, match, gameNo, baseSeed, kind, sides, firstSide) {
  return {
    run, match, gameNo, ...seedsOf(baseSeed, gameNo), kind,
    sides, firstSide, orders: 'brain', logged: gameNo % LOG_EVERY === 0
  };
}

// A dial copy that does not share its play options with the dial it came from (FULL's own stay untouched)
const copyDial = dial => (dial.play ? { ...dial, play: { ...dial.play } } : { ...dial });
const brainSeat = (dial, draft) => ({ battle: 'brain', dial: copyDial(dial), draft });

// The seat whose win rate a long run measures: sanity's FULL brain against a quick policy (seat
// pairNo % 2); in sanity's 'self' match seat 0 in every game (both seats are FULL and the first player swaps within
// each pair, so a seat-0 advantage shows instead of cancelling out between pairs); in draftcheck the team drafter
// and in dial the lower level, both seat gameNo % 2 (seats swap in odd games)
const sanitySeat = pairNo => pairNo % 2;
const measuredSanitySeat = r => (r.match === 'self' ? 0 : sanitySeat(r.pairNo));
const swappedSeat = gameNo => gameNo % 2;

function sanityJob(gameNo, baseSeed) {
  const match = SANITY_MATCHES[Math.floor(gameNo / SANITY_GAMES_PER_MATCH)];
  const seat = sanitySeat(Math.floor(gameNo / 2));
  const sides = [0, 1].map(side => (match === 'self' || side === seat ? brainSeat(FULL, 'random')
    : { battle: match, dial: null, draft: 'random' }));
  return longJob('sanity', match, gameNo, baseSeed, 'battle', sides, gameNo % 2);
}

// draftcheckMatchOf(gameNo, matches) -> the entry of `matches` ({ match, games }, played in order; default
// DRAFTCHECK_MATCHES) that game gameNo plays
function draftcheckMatchOf(gameNo, matches = DRAFTCHECK_MATCHES) {
  let start = 0;
  for (const m of matches) {
    start += m.games;
    if (gameNo < start) return m;
  }
  throw new Error(`draftcheck has no game ${gameNo}`);
}
const gamesOf = matches => matches.reduce((sum, m) => sum + m.games, 0);

// The judge's sanity (--bot judge): the judge seat (dial) against random, tutorial and FULL in seat pairNo % 2,
// and against itself in 'self'. A quick-policy seat's order and go-first come from FULL, as in the old sanity.
function sanityJudgeJob(gameNo, baseSeed, dial) {
  const { match } = draftcheckMatchOf(gameNo, JUDGE_SANITY_MATCHES);
  const seat = sanitySeat(Math.floor(gameNo / 2));
  const sides = [0, 1].map(side => {
    if (match === 'self' || side === seat) return brainSeat(dial, 'random');
    if (match === 'full') return brainSeat(FULL, 'random');
    return { battle: match, dial: null, draft: 'random' };
  });
  return longJob('sanity-judge', match, gameNo, baseSeed, 'battle', sides, gameNo % 2);
}

// The judge's draftcheck (--bot judge): the judge plays every battle, order and go-first; the judge seat (gameNo % 2)
// drafts with the judge brain too. The rival drafts from the strength list with FULL (draftDial, see
// SEAT_DRAFT_DIAL_READY) or at random.
function draftcheckJudgeJob(gameNo, baseSeed, dial) {
  const { match, other } = draftcheckMatchOf(gameNo, JUDGE_DRAFTCHECK_MATCHES);
  const judge = brainSeat(dial, 'team');
  const rival = other === 'tables' ? { ...brainSeat(dial, 'tables'), draftDial: copyDial(FULL) } : brainSeat(dial, 'random');
  return longJob('draftcheck-judge', match, gameNo, baseSeed, 'draft',
    swappedSeat(gameNo) === 0 ? [judge, rival] : [rival, judge], null);
}

// jobsFor for --bot judge: sanity (2,000), draftcheck (1,200), report and habits (both seats the judge, as the old
// runs with FULL)
function judgeJobsFor(run, opts, seed, games, fixed) {
  if (!JUDGE_RUNS.includes(run)) throw refusal(`--bot judge is offered for ${JUDGE_RUNS.join(', ')} only, not ${run}`);
  const dial = judgeDialOf(opts);
  if (run === 'sanity') return fixed(gamesOf(JUDGE_SANITY_MATCHES), (g, s) => sanityJudgeJob(g, s, dial));
  if (run === 'draftcheck') return fixed(gamesOf(JUDGE_DRAFTCHECK_MATCHES), (g, s) => draftcheckJudgeJob(g, s, dial));
  const count = games !== null ? games : run === 'report' ? REPORT_GAMES : HABITS_GAMES;
  if (count < 2 || count % 2 !== 0) throw new Error(`${run} needs an even number of games, got ${count}`);
  return Array.from({ length: count }, (_, gameNo) => {
    const job = longJob(`${run}-judge`, 'judge', gameNo, seed, 'battle', [brainSeat(dial, 'random'), brainSeat(dial, 'random')], gameNo % 2);
    return run === 'habits' ? { ...job, trace: true } : job;
  });
}

// FULL plays every seat; only the drafter differs. The team drafter sits in seat gameNo % 2.
function draftcheckJob(gameNo, baseSeed) {
  const { match, other } = draftcheckMatchOf(gameNo);
  const team = brainSeat(FULL, 'team');
  const rival = brainSeat(FULL, other);
  return longJob('draftcheck', match, gameNo, baseSeed, 'draft',
    swappedSeat(gameNo) === 0 ? [team, rival] : [rival, team], null);
}

function dialJob(gameNo, baseSeed) {
  const level = DIAL_RUN_LEVELS[Math.floor(gameNo / DIAL_GAMES_PER_LEVEL)];
  const low = brainSeat(DIAL_LEVELS[level], 'tables');
  const full = brainSeat(FULL, 'tables');
  return longJob('dial', `level-${level}`, gameNo, baseSeed, 'draft',
    swappedSeat(gameNo) === 0 ? [low, full] : [full, low], null);
}

// jobsFor(run, opts) -> Job[]: 'speed' (its main-thread games; --only replays one in a worker), 'versus', and the
// long runs 'sanity' (1,600), 'report' (opts.games, 10,000 by default), 'draftcheck' (1,200), 'dial' (3,600),
// 'luck' and 'habits' (opts.games, 1,000 by default each). opts.seed null or left out: defaultSeed(run).
function jobsFor(run, opts = {}) {
  const seed = opts.seed === undefined || opts.seed === null ? defaultSeed(run) : opts.seed;
  const games = opts.games !== undefined && opts.games !== null ? opts.games : null;
  const fixed = (count, make) => {
    if (games !== null && games !== count) throw new Error(`${run} always plays ${count} games; --games is for report, luck, habits and versus`);
    return Array.from({ length: count }, (_, gameNo) => make(gameNo, seed));
  };
  if (opts.bot === 'judge') return judgeJobsFor(run, opts, seed, games, fixed);
  if (run === 'sanity') return fixed(SANITY_MATCHES.length * SANITY_GAMES_PER_MATCH, sanityJob);
  if (run === 'draftcheck') return fixed(DRAFTCHECK_GAMES, draftcheckJob);
  if (run === 'dial') return fixed(DIAL_RUN_LEVELS.length * DIAL_GAMES_PER_LEVEL, dialJob);
  if (run === 'report') {
    const count = games !== null ? games : REPORT_GAMES;
    if (count < 2 || count % 2 !== 0) throw new Error(`report needs an even number of games, got ${count}`);
    return Array.from({ length: count }, (_, gameNo) => longJob('report', 'full', gameNo, seed, 'battle',
      [brainSeat(FULL, 'random'), brainSeat(FULL, 'random')], gameNo % 2));
  }
  if (run === 'luck') {
    // Like report (random teams, FULL brain in both seats, brain orders, pairs), with every roll saved
    const count = games !== null ? games : LUCK_GAMES;
    if (count < 2 || count % 2 !== 0) throw new Error(`luck needs an even number of games, got ${count}`);
    return Array.from({ length: count }, (_, gameNo) => ({
      ...longJob('luck', 'full', gameNo, seed, 'battle', [brainSeat(FULL, 'random'), brainSeat(FULL, 'random')], gameNo % 2),
      rolls: true
    }));
  }
  if (run === 'habits') {
    // Like report (random teams, FULL brain in both seats, brain orders, pairs), with every turn traced
    const count = games !== null ? games : HABITS_GAMES;
    if (count < 2 || count % 2 !== 0) throw new Error(`habits needs an even number of games, got ${count}`);
    return Array.from({ length: count }, (_, gameNo) => ({
      ...longJob('habits', 'full', gameNo, seed, 'battle', [brainSeat(FULL, 'random'), brainSeat(FULL, 'random')], gameNo % 2),
      trace: true
    }));
  }
  if (run === 'versus') {
    if (!opts.a || !opts.b) throw new Error('versus needs --a <dial json> (or --play-a <list>) and --b <dial json> (or --play-b <list>)');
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
// time; onRecord(record) is called as each comes back. The promise settles only once every worker has exited.
// opts.until (a Date.now() time): no job is handed out after it; jobs not started by then are left unplayed.
// opts.control (an object): runJobs puts a stop() on it that hands out no more jobs and terminates every worker
// at once (games in progress are dropped); the promise then resolves. A record already received is still passed
// to onRecord, but a stopped pool may also deliver none for its jobs in progress.
// opts.gameTimeoutMs (default GAME_TIMEOUT_MIN minutes; 0 = no limit): a worker that has held one job longer is
// terminated, the job is recorded as an error ("timed out") and a new worker takes over.
// A worker that dies (an 'error' event or a non-zero exit) while holding a job: that job is recorded as an error
// with the reason, a new worker takes over. Only after more than MAX_WORKER_FAILURES worker deaths in a row with
// no game finished in between does the run give up (the promise rejects).
// opts.workerFile (tests): the worker script, default arenaWorker.js.
function runJobs(jobs, opts = {}, onRecord = () => {}) {
  const queue = jobs.slice();
  const count = Math.min(Math.max(1, opts.workers || defaultWorkers()), queue.length);
  if (count === 0) return Promise.resolve();
  const workerFile = opts.workerFile || WORKER_FILE;
  const limitMs = opts.gameTimeoutMs === undefined || opts.gameTimeoutMs === null
    ? GAME_TIMEOUT_MIN * 60000 : Math.max(0, opts.gameTimeoutMs);
  return new Promise((resolve, reject) => {
    const slots = new Set(); // { worker, job, timer, retired, lastError } for every worker not yet exited
    let failed = null;
    let stopped = false;
    let failuresInARow = 0;
    const halted = () => failed || stopped;
    const pastUntil = () => opts.until && Date.now() >= opts.until;
    const clearJob = (slot) => {
      if (slot.timer) clearTimeout(slot.timer);
      slot.timer = null;
      const job = slot.job;
      slot.job = null;
      return job;
    };
    const retire = (slot) => {
      clearJob(slot);
      slot.retired = true;
      slot.worker.terminate();
    };
    const fail = (err) => {
      if (halted()) return;
      failed = err;
      slots.forEach(retire);
    };
    if (opts.control) {
      opts.control.stop = () => {
        if (halted()) return;
        stopped = true;
        slots.forEach(retire);
      };
    }
    const deliver = (record) => {
      try { onRecord(record); } catch (err) { fail(err); return false; }
      return true;
    };
    const finish = () => {
      if (slots.size > 0) return;
      if (opts.control) opts.control.stop = () => {};
      if (failed) reject(failed);
      else if (stopped) resolve();
      else if (queue.length > 0 && !opts.until) reject(new Error(`${queue.length} jobs left when the workers stopped`));
      else resolve();
    };
    const next = (slot) => {
      if (halted() || slot.retired) return;
      const job = pastUntil() ? null : queue.shift();
      if (!job) {
        slot.worker.postMessage({ type: 'stop' });
        return;
      }
      slot.job = job;
      if (limitMs > 0) {
        slot.timer = setTimeout(() => {
          if (halted() || slot.job !== job) return;
          retire(slot);
          const minutesText = limitMs >= 60000 ? `${+(limitMs / 60000).toFixed(2)} min` : `${limitMs} ms`;
          const ok = deliver(errorRecord(job, new Error(`game ${job.gameNo} (seed ${job.seed}) timed out after ` +
            `${minutesText}; its worker was stopped and replaced`)));
          if (ok) spawn();
        }, limitMs);
      }
      slot.worker.postMessage({ type: 'job', job });
    };
    // A worker that left on its own (not retired by the pool): a death if it held a job, failed or exited non-zero
    const onDeath = (slot, code) => {
      const job = clearJob(slot);
      const died = job || code !== 0 || slot.lastError;
      if (!died) return; // a clean stop
      failuresInARow++;
      const why = slot.lastError
        ? `its worker died: ${slot.lastError && slot.lastError.message ? slot.lastError.message : slot.lastError}`
        : `its worker exited with code ${code}`;
      if (job && !deliver(errorRecord(job, new Error(`game ${job.gameNo} (seed ${job.seed}): ${why}`)))) return;
      if (failuresInARow > MAX_WORKER_FAILURES) {
        fail(new Error(`Arena workers keep dying: ${failuresInARow} in a row without a finished game (last: ${why}). ` +
          'Stopped; the games saved so far are kept.'));
        return;
      }
      spawn();
    };
    function spawn() {
      if (halted() || queue.length === 0 || pastUntil()) return;
      const slot = { worker: new Worker(workerFile), job: null, timer: null, retired: false, lastError: null };
      slots.add(slot);
      slot.worker.on('message', (message) => {
        if (!message || halted() || slot.retired) return;
        if (message.type === 'ready') next(slot);
        else if (message.type === 'result') {
          clearJob(slot);
          failuresInARow = 0;
          if (deliver(message.record)) next(slot);
        }
      });
      slot.worker.on('error', (err) => { slot.lastError = err; });
      slot.worker.on('exit', (code) => {
        if (!slot.retired && !halted()) onDeath(slot, code);
        clearJob(slot);
        slots.delete(slot);
        finish();
      });
      slot.worker.postMessage({ type: 'init' });
    }
    for (let i = 0; i < count; i++) spawn();
  });
}

// ---- Long runs: files, resume, gates, summaries ----

// The per-game time limit of a command, in ms (0 = none)
const timeoutMs = args => (args.gameTimeoutMin === undefined || args.gameTimeoutMin === null ? GAME_TIMEOUT_MIN : args.gameTimeoutMin) * 60000;

// replayCommand(run, { seed, games, a, b }, gameNo) -> the command that replays one game of a run, from backend/.
// --games is given for the runs that take it (report, luck, habits, versus); a versus game also needs its two dials, given as
// --a / --b JSON (a --play-a / --play-b dial is written out in full, play options included, so it replays the same).
// A judge run's game (bot 'judge') also gets --bot judge --judge <model> --depth <depth>.
function replayCommand(run, { seed, games, a, b, bot, judge, depth } = {}, gameNo) {
  const parts = ['node bot/arena.js', run, '--seed', seed === undefined || seed === null ? 'SEED' : seed];
  if (run === 'report' || run === 'luck' || run === 'habits' || run === 'versus') parts.push('--games', games === undefined || games === null ? 'GAMES' : games);
  if (run === 'versus') parts.push('--a', `'${JSON.stringify(a)}'`, '--b', `'${JSON.stringify(b)}'`);
  if (bot === 'judge') parts.push('--bot', 'judge', '--judge', judge || 'current', '--depth', depth || 'move');
  parts.push('--only', gameNo);
  return parts.join(' ');
}

// An error that refuses a run before any game is played; main prints its message alone
function refusal(message) {
  const err = new Error(message);
  err.refusal = true;
  return err;
}

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const fileStamp = date => date.toISOString().replace(/[:.]/g, '-'); // no ':' in a Windows folder name

// loadResults(file) -> { done: Map(gameNo -> Record), dropped }. Keeps every line that parses to a record with a
// whole gameNo, the first one per gameNo. When a line was dropped (a cut-off last line, say), a gameNo repeated or
// the file doesn't end in a newline, the file is rewritten with only the kept lines, so that the next record
// appended starts on a clean line. A dropped game is not in `done`, so it is played again.
function loadResults(file) {
  const done = new Map();
  if (!fs.existsSync(file)) return { done, dropped: 0 };
  const text = fs.readFileSync(file, 'utf8');
  const kept = [];
  let dropped = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    let record = null;
    try { record = JSON.parse(line); } catch (err) { /* cut-off line */ }
    if (!record || typeof record !== 'object' || !Number.isInteger(record.gameNo) || done.has(record.gameNo)) {
      dropped++;
      continue;
    }
    done.set(record.gameNo, record);
    kept.push(line);
  }
  if (dropped > 0 || (text.length > 0 && !text.endsWith('\n'))) {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, kept.map(line => line + '\n').join(''));
    fs.renameSync(tmp, file);
  }
  return { done, dropped };
}

// prepareRun(dir, meta, { fresh, now }) -> { meta, done, dropped, resumed, movedTo }.
// meta = { run, seed, games, codeVersion, startedAt } of this command. If dir holds a run with the same run, seed,
// game count and code version, it is resumed: its meta is kept and `done` holds its records (see loadResults).
// Otherwise it is refused unless `fresh`, which moves the old folder to <run>-old-<timestamp> and starts again.
// --fresh also starts again over a matching run.
function prepareRun(dir, meta, { fresh = false, now = new Date() } = {}) {
  const metaFile = path.join(dir, 'meta.json');
  const resultsFile = path.join(dir, 'results.jsonl');
  let movedTo = null;
  const occupied = fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
  if (occupied) {
    let old = null;
    try { old = readJson(metaFile); } catch (err) { /* no or unreadable meta: not a run we can resume */ }
    const diffs = !old ? ['no readable meta.json']
      : ['run', 'seed', 'games', 'codeVersion'].filter(k => old[k] !== meta[k]).map(k => `${k} ${old[k]} -> ${meta[k]}`);
    if (diffs.length === 0 && !fresh) {
      const { done, dropped } = loadResults(resultsFile);
      return { meta: old, done, dropped, resumed: true, movedTo };
    }
    if (!fresh) {
      throw refusal(`${dir} holds a different run (${diffs.join(', ')}). Run with --fresh to move it aside and start again.`);
    }
    movedTo = `${dir}-old-${fileStamp(now)}`;
    fs.renameSync(dir, movedTo);
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + '\n');
  fs.writeFileSync(resultsFile, '');
  return { meta, done: new Map(), dropped: 0, resumed: false, movedTo };
}

// checkGates(run, { version, outRoot, tablesFile, teamModelFile }): throws a refusal when the run may not start.
// sanity, report, luck and habits: not on a -dirty code version. report: only after a passed sanity stamp on the same
// version (luck and habits need none: they measure the dice and the bot's habits, and the brain is the one sanity passed). draftcheck and dial:
// only once tables.json has heroes (the first report writes it). draftcheck also needs teamModel.json with weights:
// without them the brain falls back to the tables and the run would measure the strength list against itself.
// judge (--bot judge): the run's full version (judgeVersion) or null. A judge report needs a passed
// sanity-stamp-judge.json on that version (same code, model and depth); a judge draftcheck needs no team model, and
// refuses while play.js has no seat draftDial (SEAT_DRAFT_DIAL_READY).
function checkGates(run, { version, outRoot = OUT_DIR, tablesFile = TABLES_FILE, teamModelFile = TEAM_MODEL_FILE, judge = null }) {
  if ((run === 'sanity' || run === 'report' || run === 'luck' || run === 'habits') && /-dirty$/.test(version)) {
    throw refusal(`${run} refuses to run on uncommitted code (${version}). Commit first, so its results name the code that made them.`);
  }
  if (judge && run === 'draftcheck' && !SEAT_DRAFT_DIAL_READY) {
    throw refusal('draftcheck --bot judge is not ready: the rival seat must draft from the strength list but play with ' +
      'the judge, and bot/play.js does not yet take a seat draftDial.');
  }
  if (run === 'report') {
    const stampName = judge ? 'sanity-stamp-judge.json' : 'sanity-stamp.json';
    const wanted = judge || version;
    const how = judge ? 'sanity --bot judge' : 'sanity';
    const file = path.join(outRoot, stampName);
    let stamp = null;
    try { stamp = readJson(file); } catch (err) { /* missing or unreadable */ }
    if (!stamp) throw refusal(`report refuses: no sanity stamp (${file}). Run ${how} first.`);
    if (stamp.passed !== true) throw refusal(`report refuses: the sanity run on ${stamp.codeVersion} did not pass.`);
    if (stamp.codeVersion !== wanted) {
      throw refusal(`report refuses: sanity passed on ${stamp.codeVersion}, but the code is now ${wanted}. Run ${how} again.`);
    }
  }
  if (run === 'draftcheck' || run === 'dial') {
    let tables = null;
    try { tables = readJson(tablesFile); } catch (err) { /* missing or unreadable */ }
    if (!tables || !tables.heroes || Object.keys(tables.heroes).length === 0) {
      throw refusal(`${run} refuses: ${tablesFile} has no heroes yet. A report run writes it.`);
    }
  }
  if (run === 'draftcheck' && !judge) {
    let model = null;
    try { model = readJson(teamModelFile); } catch (err) { /* missing or unreadable */ }
    const weights = model && model.weights;
    if (!weights || typeof weights !== 'object' || Object.keys(weights).length === 0) {
      throw refusal(`draftcheck refuses: ${teamModelFile} is missing, unreadable or has no weights. Fit the team model first.`);
    }
  }
}

const isFinished = r => r.status === 'done' && (r.winner === 0 || r.winner === 1 || r.winner === 'tie');

// seatRate(records, seatOf) -> { winRate, margin, games, units }: the win rate of seat
// seatOf(record) over finished games, ties 0.5, one unit per pair (the mean of its finished games)
function seatRate(records, seatOf) {
  const pairs = new Map();
  let games = 0;
  for (const r of records) {
    if (!isFinished(r)) continue;
    const seat = seatOf(r);
    const score = r.winner === 'tie' ? 0.5 : r.winner === seat ? 1 : 0;
    if (!pairs.has(r.pairNo)) pairs.set(r.pairNo, []);
    pairs.get(r.pairNo).push(score);
    games++;
  }
  const units = [...pairs.values()].map(s => s.reduce((a, b) => a + b, 0) / s.length);
  const winRate = units.length ? units.reduce((a, b) => a + b, 0) / units.length : 0;
  return { winRate, margin: margin(units), games, units: units.length };
}

// "N unfinished, M errors" for the summaries (left out of every win rate, but shown)
function leftOut(records) {
  const unfinished = records.filter(r => r.status === 'unfinished').length;
  const errors = records.filter(r => r.status === 'error').length;
  return `${unfinished} unfinished, ${errors} errors`;
}

// sanityStamp(records, { codeVersion, date }) -> the stamp: per match, the FULL brain seat's win rate (fractions)
// against its pass mark (for 'self', seat 0's win rate); self passes when |winRate - 0.5| <= margin
// opts (--bot judge): { matches, marks } in place of SANITY_MATCHES and PASS_MARKS; a match in CLEAR_MATCHES passes
// when winRate - margin > its mark.
function sanityStamp(records, { codeVersion: version, date }, { matches = SANITY_MATCHES, marks = PASS_MARKS } = {}) {
  const results = matches.map(match => {
    const rate = seatRate(records.filter(r => r.match === match), measuredSanitySeat);
    const passMark = marks[match];
    const passed = rate.units > 0 && (match === 'self'
      ? Math.abs(rate.winRate - 0.5) <= rate.margin
      : CLEAR_MATCHES.includes(match) ? rate.winRate - rate.margin > passMark
        : rate.winRate >= passMark);
    return { match, games: rate.games, winRate: rate.winRate, margin: rate.margin, passMark, passed };
  });
  return { codeVersion: version, date, passed: results.every(r => r.passed), results };
}

// draftcheckResult(records, ...) -> { codeVersion, date, results: [{ match, games, winRate, margin }], passed,
// goalMet }: the team drafter's win rate in each match. passed: against the strength list it is clear of 50% by
// more than the margin; goalMet: against the strength list it wins DRAFT_GOAL or more.
// matches (--bot judge): JUDGE_DRAFTCHECK_MATCHES; the first is always the one against the strength list.
function draftcheckResult(records, { codeVersion: version, date }, matches = DRAFTCHECK_MATCHES) {
  const rates = matches.map(({ match }) => ({ match, ...seatRate(records.filter(r => r.match === match), r => swappedSeat(r.gameNo)) }));
  const vTables = rates[0];
  return {
    codeVersion: version, date,
    results: rates.map(r => ({ match: r.match, games: r.games, winRate: r.winRate, margin: r.margin })),
    passed: vTables.units > 0 && vTables.winRate - vTables.margin > 0.5,
    goalMet: vTables.units > 0 && vTables.winRate >= DRAFT_GOAL
  };
}

// dialLadder(records, ...) -> { codeVersion, date, levels: [{ level, dial, games, winRate, margin }] }: each
// level's win rate against FULL
function dialLadder(records, { codeVersion: version, date }) {
  const levels = DIAL_RUN_LEVELS.map(level => {
    const rate = seatRate(records.filter(r => r.match === `level-${level}`), r => swappedSeat(r.gameNo));
    return { level, dial: { ...DIAL_LEVELS[level] }, games: rate.games, winRate: rate.winRate, margin: rate.margin };
  });
  return { codeVersion: version, date, levels };
}

// Two decimals, so a win rate just under a pass mark (0.8996 against 0.90) never prints as the mark itself
const pct = x => `${(x * 100).toFixed(2)}%`;
const pts = x => `±${(x * 100).toFixed(2)}`;
const minutes = ms => `${(ms / 60000).toFixed(1)} min`;

// playJobs(jobs, dir, done, opts) -> Promise<{ interrupted, missing }>. Plays the jobs not in `done`, appending
// each record to dir/results.jsonl as it arrives (one whole line, written before the next record is handled) and
// adding it to `done`. A record for a game already in `done` or not in `jobs` is never written. A job whose
// record never came back (a worker that left while holding it) is handed out again, up to REPLAY_PASSES times;
// whatever is still missing is returned. Ctrl+C (SIGINT) stops the pool: games in progress are dropped (played
// on resume); a second Ctrl+C exits at once. opts: { workers, runner (default runJobs), signals (default true),
// gameTimeoutMs (passed to the runner), replay (gameNo -> the command that replays it, for the error lines) }.
// A game that timed out or whose worker died comes back as an error record, so it is saved and never replayed.
async function playJobs(jobs, dir, done, opts = {}) {
  const runner = opts.runner || runJobs;
  const file = path.join(dir, 'results.jsonl');
  const wanted = new Set(jobs.map(j => j.gameNo));
  const control = {};
  let interrupted = false;
  const onSigint = () => {
    if (interrupted) {
      console.log('Second Ctrl+C: exiting now.');
      process.exit(130);
    }
    interrupted = true;
    console.log('\nCtrl+C: stopping. Games in progress are dropped and played on resume (Ctrl+C again to quit at once).');
    if (control.stop) control.stop();
  };
  const useSignals = opts.signals !== false;
  if (useSignals) process.on('SIGINT', onSigint);
  const start = Date.now();
  let played = 0;
  let saved = jobs.filter(j => done.has(j.gameNo)).length;
  try {
    for (let pass = 0; pass <= REPLAY_PASSES && !interrupted; pass++) {
      const left = jobs.filter(j => !done.has(j.gameNo));
      if (left.length === 0) break;
      if (pass > 0) console.log(`${left.length} game(s) came back without a record; playing them again (pass ${pass}).`);
      await runner(left, { workers: opts.workers, control, gameTimeoutMs: opts.gameTimeoutMs }, (record) => {
        if (!record || !wanted.has(record.gameNo) || done.has(record.gameNo)) return;
        fs.appendFileSync(file, JSON.stringify(record) + '\n');
        done.set(record.gameNo, record);
        played++;
        saved++;
        if (record.status === 'error') {
          console.log(`  game ${record.gameNo} (seed ${record.seed}) error: ${record.error && record.error.message}`);
          if (opts.replay) console.log(`    replay: ${opts.replay(record.gameNo)}`);
        }
        if (played % PROGRESS_EVERY === 0 || saved === jobs.length) {
          const elapsed = Date.now() - start;
          const eta = (elapsed / played) * (jobs.length - saved);
          console.log(`  ${saved}/${jobs.length} games, ${minutes(elapsed)} this session, about ${minutes(eta)} left`);
        }
      });
    }
  } finally {
    if (useSignals) process.removeListener('SIGINT', onSigint);
  }
  const missing = jobs.filter(j => !done.has(j.gameNo)).map(j => j.gameNo);
  return { interrupted, missing };
}

// runLong(args, env) -> Promise<void>: one of the long runs, from gates to its output file. env (for tests and
// hand checks): { outRoot, tablesFile, teamModelFile, codeVersion, runner, signals }.
async function runLong(args, env = {}) {
  const run = args.run;
  if (args.seed === null || args.seed === undefined) args = { ...args, seed: defaultSeed(run) };
  const outRoot = env.outRoot || OUT_DIR;
  const tablesFile = env.tablesFile || TABLES_FILE;
  const teamModelFile = env.teamModelFile || TEAM_MODEL_FILE;
  const drafting = run === 'draftcheck' || run === 'dial';
  // --bot judge: the model is checked (and named by its hash) before anything else; env.judges (tests) stands in
  // for the worker's judge table
  const judge = args.bot === 'judge';
  const judgeTag = judge ? checkJudgeModel(args, { judges: env.judges }) : null;
  const name = judge ? `${run}-judge` : run; // the output folder and meta.run
  let version = env.codeVersion || null;
  if (!version && !drafting) version = codeVersion({ withTables: false });
  // a draft run's gate needs no version
  checkGates(run, { version, outRoot, tablesFile, teamModelFile,
    judge: judge ? (version ? judgeVersion(version, judgeTag, args.depth) : judgeTag) : null });
  if (!version) {
    const { head, changed } = gitState();
    // the judge's draftcheck drafts with the judge or the tables, never the team model
    const modelText = !judge && fs.existsSync(teamModelFile) ? fs.readFileSync(teamModelFile, 'utf8') : null;
    version = draftCodeVersion(head, changed, fs.readFileSync(tablesFile, 'utf8'), modelText);
  }
  if (judge) version = judgeVersion(version, judgeTag, args.depth);
  const jobs = jobsFor(run, args);
  const dir = path.join(outRoot, name);
  const prep = prepareRun(dir, {
    run: name, seed: args.seed, games: jobs.length, codeVersion: version, startedAt: new Date().toISOString(),
    ...(judge ? { dial: judgeDialOf(args) } : {})
  }, { fresh: args.fresh });
  if (prep.movedTo) console.log(`Moved the old run to ${prep.movedTo}`);
  const already = jobs.filter(j => prep.done.has(j.gameNo)).length;
  console.log(`${name}: ${jobs.length} games, seed ${args.seed}, code ${version}, ${args.workers} workers, output ${dir}`);
  if (judge) console.log(`Judge bot: ${JSON.stringify(judgeDialOf(args))}`);
  if (prep.resumed) {
    console.log(`Resuming: ${already} games already played${prep.dropped ? `, ${prep.dropped} broken line(s) dropped (played again)` : ''}.`);
  }
  if (drafting) {
    try {
      const t = readJson(tablesFile);
      console.log(`Draft tables: ${Object.keys(t.heroes).length} heroes from ${t.games} games (code ${t.codeVersion}, ${t.date}).`);
    } catch (err) { /* checked by the gate */ }
    let model = null;
    try { model = readJson(teamModelFile); } catch (err) { /* none: the brain drafts from the tables */ }
    const warning = judge ? null : modelHeroesWarning(model);
    if (warning) console.log(warning);
  }

  // A report run keeps a SIGINT listener from here until its report is written, so a Ctrl+C while report.json
  // and tables.json are being written can't kill the process half-way (with a listener Node queues the signal
  // instead of exiting). playJobs has its own listener for the games.
  let writing = false;
  const holdSigint = () => { if (writing) console.log('Writing the report, one moment; it finishes on its own.'); };
  const guard = run === 'report' && env.signals !== false;
  if (guard) process.on('SIGINT', holdSigint);

  let outcome = { interrupted: false, missing: [] };
  let failure = null;
  try {
    outcome = await playJobs(jobs, dir, prep.done, {
      workers: args.workers, runner: env.runner, signals: env.signals, gameTimeoutMs: timeoutMs(args),
      replay: gameNo => replayCommand(run, { seed: args.seed, games: jobs.length, bot: args.bot, judge: args.judge, depth: args.depth }, gameNo)
    });
  } catch (err) {
    failure = err;
  }
  const records = jobs.filter(j => prep.done.has(j.gameNo)).map(j => prep.done.get(j.gameNo));
  const complete = !failure && outcome.missing.length === 0;
  const date = new Date().toISOString();
  const stamp = { codeVersion: prep.meta.codeVersion, date };

  if (run === 'report') {
    // Written at the end and on Ctrl+C or a crash, from whatever is saved; labelled with the code that played it.
    // With no game saved nothing is written, so bot/tables.json is never replaced by empty tables.
    writing = true;
    if (records.length === 0) {
      console.log('No games saved yet: the report and bot/tables.json were not written.');
    } else {
      try {
        // The judge's report stays in its folder: its tables go to tables-judge.json there (bot/tables.json is
        // never written), and it reads its sanity stamp from a copy of sanity-stamp-judge.json there; it shows no
        // luck run, draftcheck or combos (those belong to the old bot)
        const reportTables = judge ? path.join(dir, 'tables-judge.json') : tablesFile;
        if (judge) {
          const stampFile = path.join(outRoot, 'sanity-stamp-judge.json');
          if (fs.existsSync(stampFile)) fs.copyFileSync(stampFile, path.join(dir, 'sanity-stamp.json'));
        }
        const { report } = writeReport(dir, { codeVersion: prep.meta.codeVersion, tablesFile: reportTables,
          ...(judge ? { outRoot: dir, luckDir: null } : {}) });
        const scope = complete ? '' : ` (PARTIAL: ${records.length} of ${jobs.length} games; the tables are partial too)`;
        console.log(`Report${scope}: ${path.join(dir, 'report.html')} (${report.meta.finished} of ` +
          `${report.meta.games} saved games finished, ${report.errors.length} errors); ${reportTables} rewritten.`);
      } catch (err) {
        console.error(`Writing the report failed: ${err && err.stack ? err.stack : err}`);
        if (!failure) failure = err;
      }
    }
    writing = false;
  }
  if (guard) {
    await new Promise(resolve => setImmediate(resolve)); // a Ctrl+C queued during the write reaches holdSigint
    process.removeListener('SIGINT', holdSigint);
  }
  if (failure) {
    console.log(`${run} stopped on an error with ${records.length} of ${jobs.length} games saved. Run the same command again to go on.`);
    throw failure;
  }
  if (!complete) {
    console.log(`${run} stopped with ${records.length} of ${jobs.length} games saved` +
      `${outcome.interrupted ? '' : ` (${outcome.missing.length} never came back: ${outcome.missing.slice(0, 10).join(', ')}${outcome.missing.length > 10 ? ', ...' : ''})`}. ` +
      'Run the same command again to go on.');
    process.exitCode = outcome.interrupted ? 130 : 1;
    return;
  }

  if (run === 'luck') {
    // The luck numbers are shown in the balance report: rebuild it (bot/tables.json untouched) when a report run's
    // games are there; print the headline numbers either way
    const reportDir = path.join(outRoot, 'report');
    let summary = null;
    try {
      if (fs.existsSync(path.join(reportDir, 'results.jsonl'))) {
        const { report } = writeReport(reportDir, { tablesFile: null, outRoot });
        summary = report.luck.run && report.luck.run.summary;
        console.log(`Report rebuilt with the luck section: ${path.join(reportDir, 'report.html')}`);
      } else {
        summary = luckSummary(records, null);
        console.log('No report run found, so the balance report was not rebuilt (the upsets need its fair ratings).');
      }
    } catch (err) {
      console.error(`Rebuilding the report failed: ${err && err.stack ? err.stack : err}`);
      summary = luckSummary(records, null);
    }
    if (summary) {
      console.log(`Misses: ${pct(summary.missRate)} of ${summary.toHit} to-hit rolls (the odds said ${pct(summary.expectedMissRate)}).`);
      console.log(`Luckier side won ${pct(summary.luckier.winRate)} ${pts(summary.luckier.margin)} of ${summary.luckier.games} games.`);
      console.log(summary.verdict);
    }
    console.log(`luck done: ${records.length} games (${leftOut(records)}) in ${dir}`);
  } else if (run === 'habits') {
    // Reported, not pass marks: the owner reads them
    const summary = habitsSummary(records, habitCards(heroes));
    const habitsFile = judge ? path.join(dir, 'habits.json') : path.join(outRoot, 'habits.json');
    fs.writeFileSync(habitsFile, JSON.stringify({ ...stamp, games: records.length, summary }, null, 2) + '\n');
    console.log('Does it play like a human:');
    for (const line of habitsLines(summary)) console.log(`  ${line}`);
    console.log(`${name} done: ${records.length} games (${leftOut(records)}) in ${dir}; wrote ${habitsFile}`);
    if (judge) console.log(`The owner's notes on these games: node bot/notes.js --dir ${dir}`);
  } else if (run === 'sanity') {
    const s = judge
      ? { ...sanityStamp(records, stamp, { matches: JUDGE_SANITY_MATCHES.map(m => m.match), marks: JUDGE_PASS_MARKS }), dial: judgeDialOf(args) }
      : sanityStamp(records, stamp);
    const stampFile = path.join(outRoot, judge ? 'sanity-stamp-judge.json' : 'sanity-stamp.json');
    fs.writeFileSync(stampFile, JSON.stringify(s, null, 2) + '\n');
    console.log(`match     win rate          pass mark                 games   (win rate: the ${judge ? 'judge' : 'FULL'} brain; in self, seat 0)`);
    for (const r of s.results) {
      const mark = r.match === 'self' ? 'seat 0 50% within margin'
        : CLEAR_MATCHES.includes(r.match) ? `- margin > ${pct(r.passMark)}` : `>= ${pct(r.passMark)}`;
      console.log(`${r.match.padEnd(9)} ${pct(r.winRate).padStart(7)} ${pts(r.margin).padEnd(9)} ${mark.padEnd(25)} ` +
        `${String(r.games).padStart(5)}  ${r.passed ? 'passed' : 'FAILED'}  (${leftOut(records.filter(x => x.match === r.match))})`);
    }
    console.log(`Sanity ${s.passed ? 'PASSED' : 'FAILED'} on ${s.codeVersion}; wrote ${stampFile}`);
  } else if (run === 'draftcheck') {
    const d = judge ? { ...draftcheckResult(records, stamp, JUDGE_DRAFTCHECK_MATCHES), dial: judgeDialOf(args) }
      : draftcheckResult(records, stamp);
    const resultFile = judge ? path.join(dir, 'draftcheck.json') : path.join(outRoot, 'draftcheck.json');
    fs.writeFileSync(resultFile, JSON.stringify(d, null, 2) + '\n');
    const labels = { 'team v tables': 'Team drafter v strength list', 'team v random': 'Team drafter v random',
      'judge v tables': 'Judge drafter v strength list', 'judge v random': 'Judge drafter v random' };
    for (const r of d.results) {
      console.log(`${labels[r.match].padEnd(29)} ${pct(r.winRate).padStart(7)} ${pts(r.margin).padEnd(7)} over ${r.games} finished games ` +
        `(${leftOut(records.filter(x => x.match === r.match))})`);
    }
    console.log(`${'Strength list v random'.padEnd(29)} ${pct(TABLES_V_RANDOM).padStart(7)}         (the draftcheck before v2, for comparison)`);
    console.log(`Draftcheck ${d.passed ? 'PASSED' : 'FAILED'} (needs win rate v strength list - margin > 50%); ` +
      `goal of ${pct(DRAFT_GOAL)} v strength list ${d.goalMet ? 'met' : 'not met'}; wrote ${resultFile}`);
  } else if (run === 'dial') {
    const l = dialLadder(records, stamp);
    fs.writeFileSync(path.join(outRoot, 'dial.json'), JSON.stringify(l, null, 2) + '\n');
    console.log('level  dial                         v FULL          games');
    for (const r of l.levels) {
      console.log(`${String(r.level).padStart(5)}  ${JSON.stringify(r.dial).padEnd(28)} ${pct(r.winRate).padStart(7)} ${pts(r.margin).padEnd(7)} ` +
        `${String(r.games).padStart(6)}  (${leftOut(records.filter(x => x.match === `level-${r.level}`))})`);
    }
    console.log(`Wrote ${path.join(outRoot, 'dial.json')}`);
  }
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

// JUDGE_POSITIONS battle positions with a side to act, from random-policy games: { board, side, turn }
function battlePositions(gm, baseSeed, count) {
  const rng = createRng((baseSeed ^ 0x7a11e) >>> 0);
  const previous = setRandomSource(createRng((baseSeed + 1) >>> 0));
  const positions = [];
  try {
    for (let g = 0; positions.length < count; g++) {
      gm.games.clear();
      gm.playerGameMap.clear();
      const teams = drawTeams(gm.heroes.map(h => h.name), rng);
      const game = setupBattle(gm, { gameId: `judge-time-${g}`, teams });
      beginBattle(gm, game, { orders: teams, firstSide: g % 2 });
      let taken = 0;
      for (let step = 1; positions.length < count && taken < POSITIONS_PER_GAME; step++) {
        settleIdle(gm, game);
        if (game.phase !== 'battle' || turnsOf(game) >= TURN_CAP) break;
        const side = sideToAct(gm, game);
        if (side === null) break;
        let candidates = listCandidates(gm, game, side);
        if (step % POSITION_EVERY === 0 && candidates.length > 0) {
          positions.push({ board: buildBoard(game, side), side, turn: turnsOf(game) });
          taken++;
        }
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
  return positions;
}

// Mean ms per decision of each dial over `positions`, in this thread. The dials take turns position by position,
// so a change in the PC's load while timing hits them alike. Each position's seat stream is seeded from its index,
// so every dial sees the same streams. The first WARM_UP positions are decided once by each dial, untimed.
function msPerDecision(brain, positions, dials, baseSeed) {
  const rngOf = i => createRng((baseSeed + 7919 * (i + 1)) >>> 0);
  for (let i = 0; i < Math.min(WARM_UP, positions.length); i++) {
    for (const dial of dials) brain.decide(positions[i].board, positions[i].side, dial, rngOf(i));
  }
  const ns = dials.map(() => 0n);
  positions.forEach((p, i) => {
    dials.forEach((dial, d) => {
      const rng = rngOf(i);
      const t0 = process.hrtime.bigint();
      brain.decide(p.board, p.side, dial, rng);
      ns[d] += process.hrtime.bigint() - t0;
    });
  });
  return ns.map(n => Number(n) / 1e6 / positions.length);
}

// Tries sizes: a power of two times 1 or 1.5 (1, 2, 3, 4, 6, 8, 12, ...), up to JUDGE_TRIES_CAP
const TRIES_SIZES = (() => {
  const sizes = [];
  for (let p = 1; p <= JUDGE_TRIES_CAP; p *= 2) sizes.push(p, p * 1.5);
  return sizes.filter(n => Number.isInteger(n) && n <= JUDGE_TRIES_CAP);
})();
// The largest size not above `tries` (at least 1)
const roundTries = tries => TRIES_SIZES.filter(n => n <= tries).pop() || 1;

// The judge brain's tries per depth that take FULL's time per decision: FULL and the judge at 256 tries (earlyStop
// on in both) timed together on the same positions, tries = 256 x FULL ms / judge ms rounded down to a size. Then
// the check: the judge at the chosen sizes timed together with FULL again; a depth that took longer than FULL goes
// one size down and is checked again.
function timeEqualTries(baseSeed) {
  const restore = quietConsole();
  let positions;
  let brain;
  try {
    positions = battlePositions(arenaManager(), baseSeed, JUDGE_POSITIONS);
    brain = createBrain({ heroes, tables: require('./tables.json'), judges: loadJudges() });
  } finally { restore(); }
  const turns = positions.map(p => p.turn);
  console.log(`judge    FULL v judge brain ('random' model) per decision, one thread, taking turns, ${positions.length} ` +
    `battle positions from random-policy games (turns ${Math.min(...turns)}-${Math.max(...turns)}) ...`);
  const depths = ['move', 'turn', 'reply'];
  const judgeDial = (depth, tries) => ({ judge: 'random', tries, depth, slip: 0, earlyStop: true });
  const timed = dials => {
    const back = quietConsole();
    try { return msPerDecision(brain, positions, dials, baseSeed); } finally { back(); }
  };
  const [fullMs, ...baseMs] = timed([FULL, ...depths.map(depth => judgeDial(depth, JUDGE_BASE_TRIES))]);
  const result = { positions: positions.length, fullMs: Math.round(fullMs * 10) / 10, depths: {} };
  console.log(`judge    FULL ${fullMs.toFixed(1)} ms per decision; at ${JUDGE_BASE_TRIES} tries ` +
    depths.map((depth, d) => `${depth} ${baseMs[d].toFixed(1)} ms`).join(', '));
  const tries = {};
  depths.forEach((depth, d) => {
    const exact = JUDGE_BASE_TRIES * fullMs / baseMs[d];
    tries[depth] = roundTries(exact);
    result.depths[depth] = { ms: Math.round(baseMs[d] * 10) / 10, exactTries: Math.round(exact), capped: exact > JUDGE_TRIES_CAP };
    console.log(`judge    ${depth.padEnd(5)} equal time ${exact.toFixed(0)} tries -> ${tries[depth]}` +
      `${exact > JUDGE_TRIES_CAP ? ` (capped at ${JUDGE_TRIES_CAP})` : ''}`);
  });
  // The check; a depth over FULL's time goes one size down, at most a few rounds
  let open = depths.slice();
  for (let round = 1; open.length > 0 && round <= 3; round++) {
    const [checkFull, ...checkMs] = timed([FULL, ...open.map(depth => judgeDial(depth, tries[depth]))]);
    console.log(`judge    check ${round}: FULL ${checkFull.toFixed(1)} ms; ` +
      open.map((depth, d) => `${depth} ${checkMs[d].toFixed(1)} ms at ${tries[depth]}${checkMs[d] > checkFull ? ' OVER' : ''}`).join(', '));
    const over = [];
    open.forEach((depth, d) => {
      result.depths[depth].tries = tries[depth];
      result.depths[depth].checkMs = Math.round(checkMs[d] * 10) / 10;
      result.depths[depth].checkFullMs = Math.round(checkFull * 10) / 10;
      if (checkMs[d] > checkFull && tries[depth] > 1) {
        tries[depth] = TRIES_SIZES[TRIES_SIZES.indexOf(tries[depth]) - 1];
        over.push(depth);
      }
    });
    open = over;
  }
  if (open.length > 0) console.log(`judge    still over FULL after 3 checks: ${open.join(', ')} (tries left one size down, not checked)`);
  depths.forEach(depth => { result.depths[depth].tries = tries[depth]; });
  console.log(`judge    equal-time tries ${JSON.stringify(tries)} (judgeBrain.js JUDGE_TRIES ${JSON.stringify(JUDGE_TRIES)})`);
  return result;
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
  await runJobs(jobs, { workers: args.workers, gameTimeoutMs: timeoutMs(args) }, (record) => {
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
      console.log(`    replay: ${replayCommand('versus', { seed: args.seed, games: jobs.length, a: args.a, b: args.b }, record.gameNo)}`);
    }
    if (tally.games % 50 === 0) console.log(`  ${tally.games}/${jobs.length} games, ${((Date.now() - start) / 60000).toFixed(1)} min`);
  });
  const units = [...pairs.values()].map(scores => scores.reduce((sum, x) => sum + x, 0) / scores.length);
  const winRate = units.length > 0 ? units.reduce((sum, u) => sum + u, 0) / units.length : 0;
  const m = margin(units);
  console.log(`--a win rate ${pct(winRate)} ${pts(m)} (${units.length} pairs; ${tally.done} done, ` +
    `${tally.unfinished} unfinished, ${tally.error} errors, ${tally.tryErrors} try errors; ` +
    `${(tally.ms / Math.max(1, tally.decisions)).toFixed(1)} ms per decision; ${((Date.now() - start) / 60000).toFixed(1)} min)`);
  console.log(`--a not worse than --b (win rate >= 50% - margin): ${winRate >= 0.5 - m ? 'yes' : 'NO'}`);
}

// speed: single-threaded games per second for each quick policy, the copy time, then full strength on all
// workers and the FULL attack-order and go-first decision times, then the judge brain's equal-time tries.
// Writes bot/out/speed.json.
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
  const judgeTries = timeEqualTries(args.seed);
  const fastOk = perThread.fast >= TARGETS.fastPerThread;
  const fullOk = fullStrength.gamesPerSecond >= TARGETS.fullPerSecond;
  const passed = fastOk && fullOk;
  const report = { codeVersion: version, date: new Date().toISOString(), perThread, copyMs, fullStrength, judgeTries, targets: TARGETS,
    passed };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'speed.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`fast target ${TARGETS.fastPerThread}/s per thread: ${fastOk ? 'met' : 'MISSED'}; ` +
    `full target ${TARGETS.fullPerSecond}/s: ${fullOk ? 'met' : 'MISSED'}; wrote bot/out/speed.json`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.run) {
    console.log('usage: node bot/arena.js <run> [--bot judge [--judge <model>] [--depth move|turn|reply]] [--games N] [--seed S] [--workers W] [--fresh] [--only GAMENO] [--a <dial json>] [--b <dial json>] [--play-a <list>] [--play-b <list>] [--tries N] [--tries-a N] [--tries-b N] [--game-timeout-min M]');
    process.exitCode = 1;
    return;
  }
  if (args.seed === null) args.seed = defaultSeed(args.run);
  if (args.bot === 'judge') checkJudgeModel(args); // refuses before any game when the model is missing
  if (args.only !== null) {
    const job = jobsFor(args.run, args).find(j => j.gameNo === args.only);
    if (!job) throw new Error(`Run '${args.run}' has no game ${args.only}`);
    await runJobs([job], { workers: 1, gameTimeoutMs: timeoutMs(args) }, record => console.log(JSON.stringify(record, null, 2)));
    return;
  }
  if (args.run === 'speed') return runSpeed(args);
  if (args.run === 'versus') return runVersus(args);
  if (LONG_RUNS.includes(args.run)) return runLong(args);
  throw new Error(`Unknown run '${args.run}' (speed, versus, ${LONG_RUNS.join(', ')})`);
}

if (require.main === module) {
  main().catch(err => {
    console.error(err && err.refusal ? err.message : err && err.stack ? err.stack : err);
    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs, defaultSeed, codeVersion, versionOf, draftCodeVersion, tablesHash, jobsFor, runJobs, loadResults, prepareRun, checkGates, seatRate, sanityStamp,
  draftcheckResult, dialLadder, playJobs, runLong, dealSeedOf, replayCommand,
  // for selfplay.js
  seedsOf, longJob, versusJob, margin, defaultWorkers,
  // equal-time budget
  roundTries, TRIES_SIZES, timeEqualTries,
  // --bot judge (Task 9)
  judgeDialOf, checkJudgeModel, judgeVersion, JUDGE_SANITY_MATCHES, JUDGE_PASS_MARKS, JUDGE_DRAFTCHECK_MATCHES, LOG_EVERY
};
