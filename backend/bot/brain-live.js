// The brain program on the owner's PC: `node bot/brain-live.js` from the backend folder of the brain-live worktree
// (the one at the commit the server was deployed from). Reads bot/brain.local.json ({ "url", "key" }, git-ignored;
// see brain.local.example.json), runs at below-normal priority with 4 thinking threads, keeps the link to the
// server open and shows one status line. Ctrl+C stops it (the server then seats no new bots).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { createBrainPool, lowerPriority } = require('./brainPool');
const { createBrainClient, formatStatus } = require('./brainClient');

const CONFIG_FILE = path.join(__dirname, 'brain.local.json');

function readConfig() {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (err) {
    throw new Error(`cannot read ${CONFIG_FILE} (copy brain.local.example.json and fill it in): ${err.message}`);
  }
  if (!config || typeof config.url !== 'string' || !/^wss?:\/\//.test(config.url)) {
    throw new Error(`${CONFIG_FILE}: "url" must be the server's wss://.../brain address`);
  }
  if (typeof config.key !== 'string' || config.key.length === 0) throw new Error(`${CONFIG_FILE}: "key" is empty`);
  return config;
}

function currentCommit() {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: __dirname, encoding: 'utf8' }).trim();
}

function main() {
  const { url, key } = readConfig();
  const commit = currentCommit();
  lowerPriority();
  const pool = createBrainPool({ size: 4 });
  const tty = !!process.stdout.isTTY;
  let lastShown = '';

  // A terminal: one line rewritten in place every second. Otherwise: a new line only when the state changes.
  function show() {
    const s = client.status();
    const line = formatStatus(s, Date.now());
    if (tty) {
      process.stdout.write(`\r${line}\x1b[K`);
      return;
    }
    // The countdown alone is no change
    const state = s.retryAt === null ? line : formatStatus({ ...s, retryAt: 0 }, 0);
    if (state !== lastShown) {
      lastShown = state;
      process.stdout.write(`${line}\n`);
    }
  }

  const log = (text) => {
    if (tty) process.stdout.write(`\r\x1b[K${new Date().toLocaleTimeString()} ${text}\n`);
    else process.stdout.write(`${new Date().toISOString()} ${text}\n`);
  };

  const client = createBrainClient({ url, key, commit, pool, log, onChange: show });
  log(`starting on commit ${commit.slice(0, 7)}`);
  client.start();
  const ticker = setInterval(show, 1000);

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    clearInterval(ticker);
    client.stop();
    if (tty) process.stdout.write('\n');
    pool.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`Hero's Call bot: ${err.message}`);
    process.exit(1);
  }
}
