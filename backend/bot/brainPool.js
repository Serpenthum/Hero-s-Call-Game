// The brain program's thinking (owner's PC, Node only): `size` worker threads (brainWorker.js), each with its own
// brain, at below-normal priority so the PC stays usable. At most `size` decisions run at once; the rest wait in
// order. A job that waited longer than maxWaitMs (8 s, the server's wait for an answer) is answered null without
// being run: the server has played its backup move by then. A worker that fails answers null, and is replaced if it died.
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const WORKER_FILE = path.join(__dirname, 'brainWorker.js');

// Below-normal priority for this process (worker threads share it); harmless where not allowed
function lowerPriority() {
  try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) { /* not allowed here */ }
}

// One real worker thread: run(job) -> Promise<Move|null>
function makeThreadWorker() {
  const { Worker } = require('worker_threads');
  const worker = new Worker(WORKER_FILE, { workerData: { seed: crypto.randomBytes(4).readUInt32LE(0) } });
  const pending = new Map(); // id -> resolve
  let nextId = 1;
  let dead = false;
  const failAll = () => { for (const resolve of pending.values()) resolve(null); pending.clear(); };
  worker.on('message', ({ id, move }) => {
    const resolve = pending.get(id);
    if (!resolve) return;
    pending.delete(id);
    resolve(move === undefined ? null : move);
  });
  worker.on('error', () => { dead = true; failAll(); });
  worker.on('exit', () => { dead = true; failAll(); });
  return {
    run({ board, side, level }) {
      if (dead) return Promise.resolve(null);
      const id = nextId++;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        worker.postMessage({ id, board, side, level });
      });
    },
    get dead() { return dead; },
    terminate() { dead = true; failAll(); return worker.terminate(); },
  };
}

// createBrainPool({ size, makeWorker, maxWaitMs, now }) -> { decide({ board, side, level }) -> Promise<Move|null>,
// load() -> { running, waiting }, close() }
function createBrainPool({ size = 4, makeWorker = makeThreadWorker, maxWaitMs = 8000, now = Date.now } = {}) {
  lowerPriority();
  const workers = Array.from({ length: size }, () => makeWorker());
  const idle = workers.slice();
  const queue = []; // { job, resolve, at }
  let running = 0;
  let closed = false;

  function pump() {
    while (!closed && idle.length > 0 && queue.length > 0) {
      const { job, resolve, at } = queue.shift();
      if (now() - at > maxWaitMs) { resolve(null); continue; }
      let worker = idle.shift();
      if (worker.dead) { // a thread that crashed is replaced
        const i = workers.indexOf(worker);
        worker = makeWorker();
        workers[i] = worker;
      }
      running++;
      Promise.resolve()
        .then(() => worker.run(job))
        .catch(() => null)
        .then((move) => {
          running--;
          idle.push(worker);
          resolve(move === undefined ? null : move);
          pump();
        });
    }
  }

  return {
    decide(job) {
      if (closed) return Promise.resolve(null);
      return new Promise((resolve) => {
        queue.push({ job, resolve, at: now() });
        pump();
      });
    },
    load: () => ({ running, waiting: queue.length }),
    close() {
      closed = true;
      queue.splice(0).forEach(({ resolve }) => resolve(null));
      return Promise.all(workers.map(w => w.terminate())).then(() => {});
    },
  };
}

module.exports = { createBrainPool, lowerPriority };
