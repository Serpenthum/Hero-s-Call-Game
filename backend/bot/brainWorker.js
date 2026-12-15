// One thinking thread of the brain program (brainPool.js starts it). Builds the brain once, as botPractice.js does,
// and answers { id, board, side, level } with { id, move }: the brain's move at DIAL_LEVELS[level], drawn from
// this thread's own random stream; null when the level is unknown or the brain throws.
const os = require('os');
// Nothing printed from here: the program's window is one status line (the engine logs as it loads and plays)
console.log = () => {};
console.warn = () => {};
const { parentPort, workerData } = require('worker_threads');
const heroes = require('../heros.json');
const tables = require('./tables.json');
const roles = require('./roles.json');
const { createBrain, DIAL_LEVELS } = require('./brain');
const { createRng } = require('./rng');

try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) { /* not allowed here */ }

const brain = createBrain({ heroes, tables, teamModel: null, roles });
const rng = createRng((workerData && workerData.seed) >>> 0);

parentPort.on('message', ({ id, board, side, level }) => {
  let move = null;
  try {
    const dial = Object.prototype.hasOwnProperty.call(DIAL_LEVELS, level) ? DIAL_LEVELS[level] : null;
    if (dial) move = brain.decide(board, side, dial, rng);
  } catch (_) {
    move = null;
  }
  parentPort.postMessage({ id, move: move === undefined ? null : move });
});
