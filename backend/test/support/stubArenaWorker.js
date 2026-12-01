// A stand-in for bot/arenaWorker.js in runJobs tests: same messages, no engine. A job's `stub` field says what
// this worker does with it: 'hang' never answers, 'throw' dies with an uncaught error, 'exit' exits with code 3,
// anything else answers at once with a finished record.
const { parentPort } = require('worker_threads');

parentPort.on('message', (message) => {
  if (!message) return;
  if (message.type === 'init') {
    parentPort.postMessage({ type: 'ready' });
  } else if (message.type === 'job') {
    const { job } = message;
    if (job.stub === 'hang') return;
    if (job.stub === 'throw') throw new Error(`stub worker broke on game ${job.gameNo}`);
    if (job.stub === 'exit') process.exit(3);
    parentPort.postMessage({
      type: 'result',
      record: { run: job.run, match: job.match, gameNo: job.gameNo, pairNo: job.pairNo, seed: job.seed, status: 'done', winner: 0 }
    });
  } else if (message.type === 'stop') {
    parentPort.close();
  }
});
