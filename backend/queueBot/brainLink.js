// The server end of the brain link: the WebSocket the owner's PC opens to /brain so it can choose the queue bot's
// moves. No Cloudflare imports, so it runs under `node --test`; worker/GameServer.js wires it to a real socket.
//
// PC -> server: { type: 'hello', commit, key }, { type: 'move', id, move }
// server -> PC: { type: 'welcome' }, { type: 'mismatch', serverCommit }, { type: 'decide', id, gameId, side, level, board }
//
// A socket must say hello with the right key within timeoutMs, or it is closed with 4401 and sent nothing. A socket
// with the right key replaces the link that was there before (one link at a time); it is ready only when its commit
// is the one the server was deployed from. ask() never waits longer than timeoutMs and resolves null when there is no
// ready link, on timeout, or when the link closes; the caller then plays its backup move.

const CLOSE_BAD_KEY = 4401;
const CLOSE_REPLACED = 4000;

// Constant-time string compare: the time taken does not depend on where the strings first differ.
function sameSecret(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || expected.length === 0) return false;
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
}

function createBrainLink({
  serverCommit,
  brainKey,
  timeoutMs = 8000,
  timers = { setTimeout, clearTimeout },
  log = () => {},
} = {}) {
  let current = null; // the authenticated link, if any
  const pending = new Map(); // id -> { resolve, timer }
  let nextId = 1;

  function settle(id, move) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    timers.clearTimeout(p.timer);
    p.resolve(move);
  }

  function failAll() {
    for (const id of Array.from(pending.keys())) settle(id, null);
  }

  function attach(send, close, restored = {}) {
    const conn = {
      alive: true,
      authed: !!restored.authed,
      ready: !!restored.ready && !!restored.authed,
      helloTimer: null,
    };

    function shut(code, reason) {
      if (!conn.alive) return;
      conn.alive = false;
      if (conn.helloTimer !== null) { timers.clearTimeout(conn.helloTimer); conn.helloTimer = null; }
      if (current === conn) { current = null; failAll(); }
      try { close(code, reason); } catch (_) { /* already closed */ }
    }

    function sendJson(obj) {
      try { send(JSON.stringify(obj)); return true; } catch (_) { return false; }
    }

    function becomeCurrent() {
      if (current && current !== conn) {
        log('brain link replaced by a new one');
        current.shut(CLOSE_REPLACED, 'replaced');
      }
      current = conn;
    }

    conn.shut = shut;
    conn.sendJson = sendJson;

    if (conn.authed) {
      becomeCurrent();
    } else {
      conn.helloTimer = timers.setTimeout(() => {
        conn.helloTimer = null;
        if (!conn.authed) shut(CLOSE_BAD_KEY, 'no hello');
      }, timeoutMs);
    }

    function onHello(msg) {
      if (!sameSecret(msg.key, brainKey)) {
        log('brain link refused: wrong or missing key');
        shut(CLOSE_BAD_KEY, 'bad key');
        return;
      }
      if (conn.helloTimer !== null) { timers.clearTimeout(conn.helloTimer); conn.helloTimer = null; }
      conn.authed = true;
      becomeCurrent();
      const ok = typeof serverCommit === 'string' && serverCommit.length > 0 && msg.commit === serverCommit;
      if (!ok && conn.ready) failAll();
      conn.ready = ok;
      if (ok) {
        log('brain link ready');
        sendJson({ type: 'welcome' });
      } else {
        log(`brain link commit mismatch: PC ${msg.commit}, server ${serverCommit}`);
        sendJson({ type: 'mismatch', serverCommit: serverCommit ?? null });
      }
    }

    return {
      receive(text) {
        if (!conn.alive || typeof text !== 'string') return;
        let msg;
        try { msg = JSON.parse(text); } catch (_) { return; }
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'hello') { onHello(msg); return; }
        if (msg.type === 'move' && conn.ready && current === conn) {
          settle(msg.id, msg.move === undefined ? null : msg.move);
        }
      },
      closed() {
        if (!conn.alive) return;
        conn.alive = false;
        if (conn.helloTimer !== null) { timers.clearTimeout(conn.helloTimer); conn.helloTimer = null; }
        if (current === conn) { current = null; failAll(); log('brain link closed'); }
      },
      // What to keep across hibernation (the worker stores it with serializeAttachment).
      state() { return { authed: conn.authed, ready: conn.ready }; },
    };
  }

  function isReady() {
    return !!(current && current.alive && current.ready);
  }

  function ask({ gameId, side, level, board }) {
    if (!isReady()) return Promise.resolve(null);
    const id = nextId++;
    return new Promise((resolve) => {
      const timer = timers.setTimeout(() => settle(id, null), timeoutMs);
      pending.set(id, { resolve, timer });
      if (!current.sendJson({ type: 'decide', id, gameId, side, level, board })) settle(id, null);
    });
  }

  return { attach, isReady, ask };
}

module.exports = { createBrainLink, CLOSE_BAD_KEY };
