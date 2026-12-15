// The brain program's link to the live server (owner's PC, Node only). The other end is queueBot/brainLink.js.
//
// PC -> server: { type: 'hello', commit, key } as soon as the socket opens; { type: 'move', id, move }; the text
//   'ping' every 30 s (the server answers 'pong' without waking).
// server -> PC: { type: 'welcome' } (connected), { type: 'mismatch', serverCommit } (this PC runs other code than the
//   server: "update needed"), { type: 'decide', id, gameId, side, level, board }. Close code 4401: key refused.
//
// A drop is followed by a new try after 1 s, 2 s, 4 s ... at most 60 s (from 1 s again after a welcome). After a
// mismatch or a refused key the client closes and tries again every 5 minutes. A decide is answered with the
// pool's move, or null (the server plays its backup) when the pool fails; an answer for a socket that has since
// closed is dropped.
const PING_MS = 30000;
const FIRST_WAIT_MS = 1000;
const MAX_WAIT_MS = 60000;
const SLOW_RETRY_MS = 5 * 60 * 1000;
const CLOSE_BAD_KEY = 4401;
// A match counts as running while the server asked about it in this long
const MATCH_IDLE_MS = 3 * 60 * 1000;
const OPEN = 1;

const realTimers = { setTimeout, clearTimeout, setInterval, clearInterval, now: Date.now };

function createBrainClient({
  url, key, commit, pool,
  WebSocketImpl = globalThis.WebSocket,
  timers = realTimers,
  log = () => {},
  onChange = () => {},
} = {}) {
  const t = { ...realTimers, ...timers };
  let ws = null;
  let running = false;
  let connected = false;
  let mismatch = false;
  let keyRefused = false;
  let attempt = 0;
  let retryTimer = null;
  let retryAt = null;
  let pingTimer = null;
  const games = new Map(); // gameId -> when last asked

  function changed() { try { onChange(); } catch (_) { /* status display only */ } }

  function stopPing() {
    if (pingTimer !== null) { t.clearInterval(pingTimer); pingTimer = null; }
  }

  function scheduleRetry(ms) {
    if (!running) return;
    if (retryTimer !== null) t.clearTimeout(retryTimer);
    retryAt = t.now() + ms;
    retryTimer = t.setTimeout(() => {
      retryTimer = null;
      retryAt = null;
      connect();
    }, ms);
    changed();
  }

  function sendJson(socket, obj) {
    if (socket !== ws || socket.readyState !== OPEN) return;
    try { socket.send(JSON.stringify(obj)); } catch (_) { /* closing */ }
  }

  function onDecide(socket, msg) {
    games.set(msg.gameId, t.now());
    let answer;
    try {
      answer = Promise.resolve(pool.decide({ board: msg.board, side: msg.side, level: msg.level }));
    } catch (err) {
      answer = Promise.reject(err);
    }
    changed();
    answer
      .catch((err) => { log(`brain failed: ${err && err.message}`); return null; })
      .then((move) => {
        sendJson(socket, { type: 'move', id: msg.id, move: move === undefined ? null : move });
        changed();
      });
  }

  function connect() {
    if (!running) return;
    let socket;
    try {
      socket = new WebSocketImpl(url);
    } catch (err) {
      log(`cannot open the link: ${err && err.message}`);
      scheduleRetry(nextWait());
      return;
    }
    ws = socket;
    socket.onopen = () => {
      if (socket !== ws) return;
      try { socket.send(JSON.stringify({ type: 'hello', commit, key })); } catch (_) { /* closing */ }
      stopPing();
      pingTimer = t.setInterval(() => {
        if (socket === ws && socket.readyState === OPEN) { try { socket.send('ping'); } catch (_) { /* closing */ } }
      }, PING_MS);
    };
    socket.onmessage = (event) => {
      if (socket !== ws || typeof event.data !== 'string' || event.data === 'pong') return;
      let msg;
      try { msg = JSON.parse(event.data); } catch (_) { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'welcome') {
        connected = true;
        mismatch = false;
        keyRefused = false;
        attempt = 0;
        log('connected');
        changed();
      } else if (msg.type === 'mismatch') {
        connected = false;
        mismatch = true;
        keyRefused = false;
        log(`update needed: this PC runs ${commit}, the server ${msg.serverCommit}`);
        changed();
        try { socket.close(1000, 'mismatch'); } catch (_) { /* already closed */ }
      } else if (msg.type === 'decide') {
        onDecide(socket, msg);
      }
    };
    // Node 22's WebSocket fires only 'error' (no 'close', readyState stuck at CONNECTING) when a connection
    // fails, so an error counts as the drop; the close that may follow is then ignored
    socket.onerror = () => {
      lost(socket, 1006);
      try { socket.close(); } catch (_) { /* not open */ }
    };
    socket.onclose = (event) => lost(socket, event && event.code);
    changed();
  }

  function lost(socket, code) {
    if (socket !== ws) return;
    ws = null;
    connected = false;
    stopPing();
    if (!running) { changed(); return; }
    if (code === CLOSE_BAD_KEY) {
      keyRefused = true;
      mismatch = false;
      log('key refused');
    }
    scheduleRetry(mismatch || keyRefused ? SLOW_RETRY_MS : nextWait());
  }

  function nextWait() {
    const ms = Math.min(FIRST_WAIT_MS * 2 ** attempt, MAX_WAIT_MS);
    if (ms < MAX_WAIT_MS) attempt++;
    return ms;
  }

  function matchCount() {
    const now = t.now();
    let n = 0;
    for (const [id, at] of games) {
      if (now - at <= MATCH_IDLE_MS) n++;
      else games.delete(id);
    }
    return n;
  }

  return {
    start() {
      if (running) return;
      running = true;
      connect();
    },
    stop() {
      running = false;
      if (retryTimer !== null) { t.clearTimeout(retryTimer); retryTimer = null; }
      retryAt = null;
      stopPing();
      const socket = ws;
      ws = null;
      connected = false;
      if (socket) { try { socket.close(1000, 'stopped'); } catch (_) { /* already closed */ } }
      changed();
    },
    status() {
      const load = pool && pool.load ? pool.load() : { running: 0, waiting: 0 };
      return {
        running, connected, mismatch, keyRefused, retryAt,
        matches: matchCount(),
        thinking: load.running + load.waiting,
      };
    },
  };
}

// formatStatus(status, now) -> the one status line
function formatStatus(s, now = Date.now()) {
  const head = "Hero's Call bot: ";
  if (s.connected) {
    const m = s.matches || 0;
    return `${head}connected | ${m} ${m === 1 ? 'match' : 'matches'} | ${s.thinking || 0} thinking`;
  }
  if (s.mismatch) return `${head}update needed`;
  if (s.keyRefused) return `${head}key refused`;
  if (s.retryAt !== null && s.retryAt !== undefined) {
    return `${head}not connected, retrying in ${Math.max(0, Math.ceil((s.retryAt - now) / 1000))} s`;
  }
  return `${head}connecting`;
}

module.exports = { createBrainClient, formatStatus, PING_MS, SLOW_RETRY_MS, MAX_WAIT_MS };
