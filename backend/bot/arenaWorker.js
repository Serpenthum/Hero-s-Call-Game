// Arena worker thread (Node). Plays one Job at a time and sends its Record back.
// Messages: main -> worker { type: 'init' } | { type: 'job', job } | { type: 'stop' };
//           worker -> main { type: 'ready' } | { type: 'result', record }.
// Also exports arenaManager() so the main thread's speed run builds its manager the same way.
require('./rollTap'); // first: it must wrap utils before gameManager.js is loaded (luck run roll recording)
const fs = require('fs');
const path = require('path');
const { parentPort } = require('worker_threads');
const GameManager = require('../gameManager');
const heroes = require('../heros.json');
const { playGame } = require('./play');
const { createBrain } = require('./brain');
const { createRng } = require('./rng');
const { createEncoder } = require('./judgeInputs');
const { newModel, createJudge, heroesHash } = require('./judge');
const { loadModel } = require('./judgeTrain');

// A manager that never writes to a database, the progress system or a socket, with the battle log off
function arenaManager() {
  const gm = new GameManager(JSON.parse(JSON.stringify(heroes)), null);
  gm.recordBattleLog = false;
  return gm;
}

// bot/teamModel.json (the team drafter's model), or null when it has not been fitted yet: the brain then drafts
// from the tables
function loadTeamModel() {
  try {
    return require('./teamModel.json');
  } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND') return null;
    throw err; // a broken file is an error, not a missing model
  }
}

// The judge models a judge dial may name (judgeBrain.js), name -> Judge:
// - 'random': always there, a new model from RANDOM_MODEL_SEED (round 0, random weights);
// - 'current': bot/judgeModel.json, if present;
// - every bot/out/selfplay/models/*.json under its file name without .json (the folder may not exist; a file named
//   random.json or current.json there is left out: those two names are taken).
// The names are listed at once, each model is read the first time a dial asks for it (a getter), so a run without
// judge dials reads no model file. A file that is there but can't be read as a judge for today's inputs throws
// then, naming the model (as a broken teamModel.json): a run never plays a model it did not mean to.
const RANDOM_MODEL_SEED = 0;
const CURRENT_MODEL_FILE = path.join(__dirname, 'judgeModel.json');
// SELFPLAY_MODELS_DIR (environment) moves the folder: selfplay.js rounds --out <dir> sets it to <dir>/models
const SELFPLAY_MODELS_DIR = process.env.SELFPLAY_MODELS_DIR || path.join(__dirname, 'out', 'selfplay', 'models');

function loadJudges(heroList = heroes) {
  const randomModel = () => {
    const encoder = createEncoder(heroList);
    return newModel({
      heroNames: encoder.heroNames, slotSize: encoder.slotSize, globalSize: encoder.globalSize,
      rng: createRng(RANDOM_MODEL_SEED), heroesHash: heroesHash(heroList)
    });
  };
  const makers = new Map([['random', randomModel]]);
  if (fs.existsSync(CURRENT_MODEL_FILE)) makers.set('current', () => loadModel(CURRENT_MODEL_FILE));
  if (fs.existsSync(SELFPLAY_MODELS_DIR)) {
    for (const entry of fs.readdirSync(SELFPLAY_MODELS_DIR).sort()) {
      const name = entry.slice(0, -'.json'.length);
      const file = path.join(SELFPLAY_MODELS_DIR, entry);
      if (entry.endsWith('.json') && !makers.has(name)) makers.set(name, () => loadModel(file));
    }
  }
  const judges = {};
  for (const [name, make] of makers) {
    let judge = null;
    Object.defineProperty(judges, name, {
      enumerable: true,
      get() {
        if (judge) return judge;
        try {
          judge = createJudge(make(), heroList);
        } catch (err) {
          throw new Error(`arenaWorker: judge model '${name}' can't be used: ${err.message}`);
        }
        return judge;
      }
    });
  }
  return judges;
}

// The record of a job that failed outside playGame (playGame catches its own errors)
function errorRecord(job, err) {
  return {
    run: job.run, match: job.match, gameNo: job.gameNo, pairNo: job.pairNo, seed: job.seed, kind: job.kind,
    sides: job.sides, teams: [[], []], bans: [null, null], picks: [[], []],
    firstSide: job.firstSide === undefined ? null : job.firstSide, status: 'error', winner: null, turns: 0,
    error: { message: String(err && err.message ? err.message : err), stack: (err && err.stack) || null },
    moves: [{}, {}], brain: { decisions: 0, tries: 0, tryErrors: 0, realRefusals: 0, ms: 0 }, log: null
  };
}

// handleJob(gm, brain, job, encoder) -> Promise<Record>: one job on this worker's manager. Never throws: a throw (the
// engine's included) becomes an error record with the job's seed, and the manager is emptied for the next job.
// encoder (judgeInputs.js, from the whole heros.json): what a job with `positions` saves its positions with.
async function handleJob(gm, brain, job, encoder = null) {
  let record;
  try {
    if (!gm) throw new Error('arenaWorker: job before init');
    gm.recordBattleLog = !!job.logged;
    record = await playGame(gm, job, { brain, encoder });
  } catch (err) {
    record = errorRecord(job, err);
  } finally {
    if (gm) {
      gm.games.clear();
      gm.playerGameMap.clear();
    }
  }
  return record;
}

if (parentPort) {
  let gm = null;
  let brain = null; // one look-ahead brain per worker, shared by every brain seat it plays
  let encoder = null; // for self-play jobs that save positions
  parentPort.on('message', async (message) => {
    if (!message) return;
    if (message.type === 'init') {
      console.log = () => {};
      console.warn = () => {};
      gm = arenaManager();
      gm.getOwnedHeroes = async () => gm.heroes; // Draft games: both seats own every enabled hero
      brain = createBrain({ heroes, tables: require('./tables.json'), teamModel: loadTeamModel(), roles: require('./roles.json'),
        judges: loadJudges() });
      encoder = createEncoder(heroes);
      parentPort.postMessage({ type: 'ready' });
    } else if (message.type === 'job') {
      const record = await handleJob(gm, brain, message.job, encoder);
      parentPort.postMessage({ type: 'result', record });
    } else if (message.type === 'stop') {
      parentPort.close(); // nothing else keeps the thread alive, so it exits
    }
  });
}

module.exports = { arenaManager, handleJob, errorRecord, loadTeamModel, loadJudges, RANDOM_MODEL_SEED };
