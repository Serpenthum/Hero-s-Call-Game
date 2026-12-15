// The brain link: the server end of the WebSocket the owner's PC opens to /brain. The PC says hello with its commit
// and the secret key; the server asks it for moves and waits at most 8 s for each answer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createBrainLink } = require('../queueBot/brainLink');

const KEY = 'secret-key-123';
const COMMIT = 'abc1234';

function fakeTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    setTimeout(fn, ms) { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id, t] of Array.from(timers)) {
        if (t.at <= now) { timers.delete(id); t.fn(); }
      }
    },
    count() { return timers.size; },
  };
}

function fakeSocket() {
  const sent = [];
  const closes = [];
  return {
    sent,
    closes,
    send: (text) => sent.push(JSON.parse(text)),
    close: (code, reason) => closes.push({ code, reason }),
  };
}

function setup(opts = {}) {
  const timers = fakeTimers();
  const link = createBrainLink({ serverCommit: COMMIT, brainKey: KEY, timers, ...opts });
  return { timers, link };
}

function connect(link, { commit = COMMIT, key = KEY } = {}) {
  const sock = fakeSocket();
  const conn = link.attach(sock.send, sock.close);
  conn.receive(JSON.stringify({ type: 'hello', commit, key }));
  return { sock, conn };
}

const askArgs = { gameId: 'g1', side: 'player2', level: 6, board: { phase: 'battle' } };

test('(a) not ready before hello', async () => {
  const { link } = setup();
  const sock = fakeSocket();
  link.attach(sock.send, sock.close);
  assert.equal(link.isReady(), false);
  assert.equal(await link.ask(askArgs), null);
  assert.deepEqual(sock.sent, []);
});

test('(b) hello with the wrong commit -> mismatch, not ready, ask resolves null at once', async () => {
  const { link, timers } = setup();
  const { sock } = connect(link, { commit: 'other99' });
  assert.deepEqual(sock.sent, [{ type: 'mismatch', serverCommit: COMMIT }]);
  assert.equal(link.isReady(), false);
  assert.equal(await link.ask(askArgs), null);
  assert.equal(sock.sent.length, 1);
  assert.equal(timers.count(), 0);
});

test('(c) right commit -> welcome; ask sends decide; a move with that id resolves the ask', async () => {
  const { link } = setup();
  const { sock, conn } = connect(link);
  assert.deepEqual(sock.sent, [{ type: 'welcome' }]);
  assert.equal(link.isReady(), true);
  const p = link.ask(askArgs);
  const decide = sock.sent[1];
  assert.equal(decide.type, 'decide');
  assert.ok(decide.id !== undefined && decide.id !== null);
  assert.equal(decide.gameId, 'g1');
  assert.equal(decide.side, 'player2');
  assert.equal(decide.level, 6);
  assert.deepEqual(decide.board, { phase: 'battle' });
  conn.receive(JSON.stringify({ type: 'move', id: decide.id, move: { kind: 'attack', target: 3 } }));
  assert.deepEqual(await p, { kind: 'attack', target: 3 });
});

test('(d) no answer -> null after 8,000 ms', async () => {
  const { link, timers } = setup();
  connect(link);
  let result = 'pending';
  const p = link.ask(askArgs).then((m) => { result = m; });
  timers.advance(7999);
  await Promise.resolve();
  assert.equal(result, 'pending');
  timers.advance(1);
  await p;
  assert.equal(result, null);
});

test('(e) an answer after the timeout is ignored and does not throw', async () => {
  const { link, timers } = setup();
  const { sock, conn } = connect(link);
  const p = link.ask(askArgs);
  const id = sock.sent[1].id;
  timers.advance(8000);
  assert.equal(await p, null);
  assert.doesNotThrow(() => conn.receive(JSON.stringify({ type: 'move', id, move: { kind: 'late' } })));
  assert.doesNotThrow(() => conn.receive(JSON.stringify({ type: 'move', id: 'nope', move: {} })));
  assert.doesNotThrow(() => conn.receive('not json'));
  assert.equal(link.isReady(), true);
});

test('(f) closed() resolves all pending asks with null', async () => {
  const { link, timers } = setup();
  const { conn } = connect(link);
  const p1 = link.ask(askArgs);
  const p2 = link.ask({ ...askArgs, gameId: 'g2' });
  conn.closed();
  assert.deepEqual(await Promise.all([p1, p2]), [null, null]);
  assert.equal(link.isReady(), false);
  assert.equal(timers.count(), 0);
  assert.equal(await link.ask(askArgs), null);
});

test('(g) a second link closes the first, and the first one\'s late messages are ignored', async () => {
  const { link } = setup();
  const first = connect(link);
  const pOld = link.ask(askArgs);
  const oldId = first.sock.sent[1].id;
  const second = connect(link);
  assert.equal(first.sock.closes.length, 1);
  assert.equal(await pOld, null);
  assert.equal(link.isReady(), true);
  const p = link.ask(askArgs);
  const newId = second.sock.sent[1].id;
  first.conn.receive(JSON.stringify({ type: 'move', id: newId, move: { from: 'first' } }));
  first.conn.receive(JSON.stringify({ type: 'move', id: oldId, move: { from: 'first' } }));
  first.conn.closed(); // the old socket's close event must not take the new link down
  assert.equal(link.isReady(), true);
  second.conn.receive(JSON.stringify({ type: 'move', id: newId, move: { from: 'second' } }));
  assert.deepEqual(await p, { from: 'second' });
});

test('a wrong key closes that socket with 4401 and sends nothing', async () => {
  const { link } = setup();
  const { sock } = connect(link, { key: 'wrong-key-123' });
  assert.deepEqual(sock.sent, []);
  assert.equal(sock.closes.length, 1);
  assert.equal(sock.closes[0].code, 4401);
  assert.equal(link.isReady(), false);
});

test('a missing key closes that socket with 4401 and sends nothing', async () => {
  const { link } = setup();
  const sock = fakeSocket();
  const conn = link.attach(sock.send, sock.close);
  conn.receive(JSON.stringify({ type: 'hello', commit: COMMIT }));
  assert.deepEqual(sock.sent, []);
  assert.equal(sock.closes[0].code, 4401);
  assert.equal(link.isReady(), false);
});

test('a stranger with a wrong key does not knock out the working link', async () => {
  const { link } = setup();
  const good = connect(link);
  const bad = connect(link, { key: 'guess' });
  assert.equal(bad.sock.closes[0].code, 4401);
  assert.equal(good.sock.closes.length, 0);
  assert.equal(link.isReady(), true);
});

test('a socket that never says hello is closed with 4401 after the timeout', async () => {
  const { link, timers } = setup();
  const sock = fakeSocket();
  link.attach(sock.send, sock.close);
  timers.advance(8000);
  assert.equal(sock.closes[0].code, 4401);
  assert.deepEqual(sock.sent, []);
});

test('a move before hello is ignored', async () => {
  const { link } = setup();
  const sock = fakeSocket();
  const conn = link.attach(sock.send, sock.close);
  assert.doesNotThrow(() => conn.receive(JSON.stringify({ type: 'move', id: 1, move: {} })));
  assert.equal(link.isReady(), false);
});

test('with no server commit the link never becomes ready', async () => {
  const { link } = setup({ serverCommit: undefined });
  const { sock } = connect(link, { commit: undefined });
  assert.equal(sock.sent[0].type, 'mismatch');
  assert.equal(link.isReady(), false);
});

test('with no brain key every hello is refused', async () => {
  const { link } = setup({ brainKey: undefined });
  const { sock } = connect(link, { key: undefined });
  assert.equal(sock.closes[0].code, 4401);
  assert.equal(link.isReady(), false);
});

test('state() can be saved and restored after a wake from hibernation', async () => {
  const { link } = setup();
  const { conn } = connect(link);
  const saved = conn.state();
  assert.deepEqual(saved, { authed: true, ready: true });

  const woken = setup();
  const sock = fakeSocket();
  woken.link.attach(sock.send, sock.close, saved);
  assert.equal(woken.link.isReady(), true);
  assert.equal(woken.timers.count(), 0);
  const p = woken.link.ask(askArgs);
  assert.equal(sock.sent[0].type, 'decide');
  woken.timers.advance(8000);
  assert.equal(await p, null);
});
