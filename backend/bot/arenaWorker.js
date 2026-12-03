// Arena worker thread (Node). Plays one Job at a time and sends its Record back.
// Messages: main -> worker { type: 'init' } | { type: 'job', job } | { type: 'stop' };
//           worker -> main { type: 'ready' } | { type: 'result', record }.
// Also exports arenaManager() so the main thread's speed run builds its manager the same way.
require('./rollTap'); // first: it must wrap utils before gameManager.js is loaded (luck run roll recording)
const { parentPort } = require('worker_threads');
const GameManager = require('../gameManager');
const heroes = require('../heros.json');
const { playGame } = require('./play');
const { createBrain } = require('./brain');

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

// handleJob(gm, brain, job) -> Promise<Record>: one job on this worker's manager. Never throws: a throw (the
// engine's included) becomes an error record with the job's seed, and the manager is emptied for the next job.
async function handleJob(gm, brain, job) {
  let record;
  try {
    if (!gm) throw new Error('arenaWorker: job before init');
    gm.recordBattleLog = !!job.logged;
    record = await playGame(gm, job, { brain });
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
  parentPort.on('message', async (message) => {
    if (!message) return;
    if (message.type === 'init') {
      console.log = () => {};
      console.warn = () => {};
      gm = arenaManager();
      gm.getOwnedHeroes = async () => gm.heroes; // Draft games: both seats own every enabled hero
      brain = createBrain({ heroes, tables: require('./tables.json'), teamModel: loadTeamModel(), roles: require('./roles.json') });
      parentPort.postMessage({ type: 'ready' });
    } else if (message.type === 'job') {
      const record = await handleJob(gm, brain, message.job);
      parentPort.postMessage({ type: 'result', record });
    } else if (message.type === 'stop') {
      parentPort.close(); // nothing else keeps the thread alive, so it exits
    }
  });
}

module.exports = { arenaManager, handleJob, errorRecord, loadTeamModel };
