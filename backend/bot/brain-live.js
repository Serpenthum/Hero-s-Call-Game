// The brain program on the owner's PC: `node bot/brain-live.js` from the backend folder of the brain-live worktree
// (the one at the commit the server was deployed from). Reads %APPDATA%\HerosCallBot\brain.local.json, or else
// bot/brain.local.json ({ "url", "key" }, git-ignored; see brain.local.example.json), runs at below-normal priority
// with 4 thinking threads, keeps the link to the server open and shows one status line. Ctrl+C stops it (the server
// then seats no new bots).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { createBrainPool, lowerPriority } = require('./brainPool');
const { createBrainClient, formatStatus } = require('./brainClient');

// The stable place (outside any worktree, so moving brain-live never loses it) wins over the copy next to this file.
const STABLE_CONFIG = process.env.APPDATA ? path.join(process.env.APPDATA, 'HerosCallBot', 'brain.local.json') : null;
const LOCAL_CONFIG = path.join(__dirname, 'brain.local.json');

function configFile() {
  if (STABLE_CONFIG && fs.existsSync(STABLE_CONFIG)) return STABLE_CONFIG;
  return LOCAL_CONFIG;
}

function readConfig() {
  const CONFIG_FILE = configFile();
  let config;
  let text;
  try {
    text = fs.readFileSync(CONFIG_FILE, 'utf8');
  } catch (err) {
    const where = STABLE_CONFIG || LOCAL_CONFIG;
    throw new Error(`cannot read ${CONFIG_FILE} (copy brain.local.example.json to ${where}, fill it in): ${err.code}`);
  }
  // Windows editors may save a byte-order mark first. A parse error is not echoed: it could quote the key.
  try {
    config = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (_) {
    throw new Error(`${CONFIG_FILE}: brain.local.json is not valid JSON`);
  }
  if (!config || typeof config.url !== 'string' || !/^wss?:\/\//.test(config.url)) {
    throw new Error(`${CONFIG_FILE}: "url" must be the server's wss://.../brain address`);
  }
  if (typeof config.key !== 'string' || config.key.length === 0) throw new Error(`${CONFIG_FILE}: "key" is empty`);
  return { ...config, file: CONFIG_FILE };
}

function currentCommit() {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: __dirname, encoding: 'utf8' }).trim();
}

function main() {
  const { url, key, file } = readConfig();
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
  log(`starting on commit ${commit.slice(0, 7)} (key file ${file})`);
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
