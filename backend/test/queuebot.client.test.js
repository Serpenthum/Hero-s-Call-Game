// The brain program on the owner's PC (bot/brainClient.js, bot/brainPool.js, bot/brainWorker.js): boards survive
// the trip as JSON with the same move, at most 4 decisions at once, the link's hello / decide / move / reconnect,
// and heroes newer than bot/tables.json still get drafted.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const heroList = require('../heros.json');
const tables = require('../bot/tables.json');
const roles = require('../bot/roles.json');
const { makeManager } = require('./support/battle');
const { randomStates } = require('./support/bot');
const { setRandomSource } = require('../utils');
const { createRng } = require('../bot/rng');
const { buildBoard } = require('../bot/board');
const { createBrain, DIAL_LEVELS } = require('../bot/brain');
const { listCandidates, sideToAct, moveKey, playMove } = require('../bot/moves');
const { setupDraft } = require('../bot/play');
const { createBrainPool } = require('../bot/brainPool');
const { createBrainClient, formatStatus } = require('../bot/brainClient');

afterEach(() => { setRandomSource(null); });

const newBrain = () => createBrain({ heroes: heroList, tables, teamModel: null, roles });
const flush = () => new Promise(resolve => setImmediate(resolve));

test('a board sent as JSON gives the same move as the board itself (50 battle positions)', () => {
  const gm = makeManager();
  gm.recordBattleLog = false;
  const brain = newBrain();
  const dial = DIAL_LEVELS[3];
  let n = 0;
  for (const game of randomStates(gm, 50, 4242)) {
    const side = sideToAct(gm, game);
    const board = buildBoard(game, side);
    const wire = JSON.parse(JSON.stringify(board));
    const seed = 1000 + n;
    const a = brain.decide(board, side, dial, createRng(seed));
    const b = brain.decide(wire, side, dial, createRng(seed));
    assert.equal(moveKey(b), moveKey(a), `position ${n}`);
    n++;
  }
  assert.equal(n, 50);
});

// A dealt draft where both seats own every enabled hero
async function draftGame(seed) {
  const gm = makeManager();
  gm.recordBattleLog = false;
  gm.getOwnedHeroes = async () => gm.heroes;
  setRandomSource(createRng(seed));
  const game = await setupDraft(gm, { gameId: `draft-${seed}` });
  setRandomSource(null);
  return { gm, game };
}

test('a draft board sent as JSON gives the same ban and pick', async () => {
  const brain = newBrain();
  for (let seed = 1; seed <= 5; seed++) {
    const { gm, game } = await draftGame(seed);
    for (const side of [0, 1]) {
      const board = buildBoard(game, side);
      const wire = JSON.parse(JSON.stringify(board));
      const a = brain.decide(board, side, DIAL_LEVELS[6], createRng(seed));
      const b = brain.decide(wire, side, DIAL_LEVELS[6], createRng(seed));
      assert.equal(moveKey(b), moveKey(a));
      assert.ok(playMove(gm, game, side, a).success);
    }
    for (const side of [0, 1]) {
      const board = buildBoard(game, side);
      const wire = JSON.parse(JSON.stringify(board));
      assert.equal(moveKey(brain.decide(wire, side, DIAL_LEVELS[6], createRng(seed))),
        moveKey(brain.decide(board, side, DIAL_LEVELS[6], createRng(seed))));
    }
  }
});

test('a draft hand holding Crusher and Planar (left out of the tables) gets a ban and a pick', async () => {
  // tables.json has had them since 2026-12-17 (a03b998): take them out of a copy, as for a hero newer than the tables
  const older = JSON.parse(JSON.stringify(tables));
  delete older.heroes.Crusher;
  delete older.heroes.Planar;
  const brain = createBrain({ heroes: heroList, tables: older, teamModel: null, roles });
  const { gm, game } = await draftGame(11);
  const deal = names => names.map(name => gm.resetHeroToOriginalState(gm.heroes.find(h => h.name === name)));
  game.players[0].draftCards = deal(['Crusher', 'Planar', 'Swordsman', 'Ranger', 'Cleric']);
  game.players[1].draftCards = deal(['Planar', 'Crusher', 'Fighter', 'Warden', 'Brawler']);
  for (const level of [1, 6, 10]) {
    const move = brain.decide(JSON.parse(JSON.stringify(buildBoard(game, 0))), 0, DIAL_LEVELS[level], createRng(level));
    assert.equal(move.type, 'ban');
  }
  const ban0 = brain.decide(buildBoard(game, 0), 0, DIAL_LEVELS[6], createRng(1));
  assert.ok(playMove(gm, game, 0, ban0).success);
  assert.ok(playMove(gm, game, 1, { type: 'ban', card: 'Fighter' }).success);
  // Pick round: hands have swapped; whatever holds Crusher or Planar is a pick
  for (const side of [0, 1]) {
    const board = JSON.parse(JSON.stringify(buildBoard(game, side)));
    const names = board.players[side].draftCards.map(h => h.name);
    assert.ok(names.includes('Crusher') || names.includes('Planar'), names.join(','));
    const move = brain.decide(board, side, DIAL_LEVELS[10], createRng(5 + side));
    assert.equal(move.type, 'pick');
    assert.ok(listCandidates(gm, game, side).some(c => moveKey(c) === moveKey(move)));
  }
});

test('the pool works on at most 4 decisions at once; the rest wait their turn in order', async () => {
  let running = 0;
  let most = 0;
  const started = [];
  const release = [];
  const makeWorker = () => ({
    run(job) {
      running++;
      most = Math.max(most, running);
      started.push(job.board.n);
      return new Promise(resolve => release.push(() => { running--; resolve({ type: 'endTurn', n: job.board.n }); }));
    },
    terminate() {},
  });
  const pool = createBrainPool({ size: 4, makeWorker });
  const answers = Array.from({ length: 6 }, (_, n) => pool.decide({ board: { n }, side: 0, level: 6 }));
  await flush();
  assert.equal(running, 4);
  assert.deepEqual(started, [0, 1, 2, 3]);
  assert.deepEqual(pool.load(), { running: 4, waiting: 2 });
  while (release.length) { release.shift()(); await flush(); }
  const moves = await Promise.all(answers);
  assert.deepEqual(moves.map(m => m.n), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5]);
  assert.equal(most, 4);
  assert.deepEqual(pool.load(), { running: 0, waiting: 0 });
  pool.close();
});

test('the pool gives a job that waited past maxWaitMs (8 s by default) up (null) instead of starting it late', async () => {
  let now = 0;
  const release = [];
  const makeWorker = () => ({
    run: () => new Promise(resolve => release.push(() => resolve({ type: 'endTurn' }))),
    terminate() {},
  });
  const pool = createBrainPool({ size: 1, makeWorker, now: () => now });
  const first = pool.decide({ board: {}, side: 0, level: 6 });
  const late = pool.decide({ board: {}, side: 0, level: 6 });
  await flush();
  now = 8001;
  release.shift()();
  assert.deepEqual(await first, { type: 'endTurn' });
  assert.equal(await late, null);
  pool.close();
});

test('the real pool answers a decide from a worker thread', async () => {
  const gm = makeManager();
  gm.recordBattleLog = false;
  const game = randomStates(gm, 1, 77).next().value;
  const side = sideToAct(gm, game);
  const board = JSON.parse(JSON.stringify(buildBoard(game, side)));
  const pool = createBrainPool({ size: 1 });
  try {
    const move = await pool.decide({ board, side, level: 1 });
    assert.ok(listCandidates(gm, game, side).some(c => moveKey(c) === moveKey(move)), JSON.stringify(move));
    assert.equal(await pool.decide({ board, side, level: 99 }), null, 'an unknown level is no move');
  } finally {
    await pool.close();
  }
});

// A WebSocket stand-in: the test opens, answers and closes it
class FakeSocket {
  constructor(url) {
    this.url = url;
    this.sent = [];
    this.readyState = 0;
    FakeSocket.made.push(this);
  }
  send(text) { this.sent.push(text); }
  close(code = 1000) { if (this.readyState < 2) { this.readyState = 3; this.onclose && this.onclose({ code }); } }
  open() { this.readyState = 1; this.onopen && this.onopen({}); }
  hear(obj) { this.onmessage && this.onmessage({ data: typeof obj === 'string' ? obj : JSON.stringify(obj) }); }
  drop(code = 1006) { this.readyState = 3; this.onclose && this.onclose({ code }); }
  json() { return this.sent.filter(s => s !== 'ping').map(s => JSON.parse(s)); }
}
FakeSocket.made = [];

// Timers the test runs by hand: due() lists pending timeouts; fire(i) runs one
function fakeTimers() {
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();
  return {
    now: () => 0,
    setTimeout(fn, ms) { const id = nextId++; timeouts.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timeouts.delete(id); },
    setInterval(fn, ms) { const id = nextId++; intervals.set(id, { fn, ms }); return id; },
    clearInterval(id) { intervals.delete(id); },
    due: () => Array.from(timeouts.values()).map(t => t.ms),
    fireLast() { const [id, t] = Array.from(timeouts.entries()).pop(); timeouts.delete(id); t.fn(); },
    intervals: () => Array.from(intervals.values()),
  };
}

test('the client says hello with the commit and key, and answers a decide with the pool\'s move and id', async () => {
  FakeSocket.made = [];
  const timers = fakeTimers();
  const asked = [];
  const pool = { decide: async job => { asked.push(job); return { type: 'focus', target: 'Ranger' }; }, load: () => ({ running: 0, waiting: 0 }) };
  const client = createBrainClient({ url: 'wss://example.test/brain', key: 'k3y', commit: 'abc123', pool, WebSocketImpl: FakeSocket, timers });
  client.start();
  const ws = FakeSocket.made[0];
  assert.equal(ws.url, 'wss://example.test/brain');
  ws.open();
  assert.deepEqual(ws.json(), [{ type: 'hello', commit: 'abc123', key: 'k3y' }]);
  assert.equal(client.status().connected, false, 'not connected before the welcome');
  ws.hear({ type: 'welcome' });
  assert.equal(client.status().connected, true);
  assert.deepEqual(timers.intervals().map(i => i.ms), [30000]);
  timers.intervals()[0].fn();
  assert.equal(ws.sent[ws.sent.length - 1], 'ping');
  ws.hear('pong');

  const board = { phase: 'battle', players: [] };
  ws.hear({ type: 'decide', id: 7, gameId: 'g1', side: 1, level: 6, board });
  await flush();
  assert.deepEqual(asked, [{ board, side: 1, level: 6 }]);
  assert.deepEqual(ws.json().pop(), { type: 'move', id: 7, move: { type: 'focus', target: 'Ranger' } });
  assert.equal(client.status().matches, 1);
  client.stop();
});

test('a pool failure is answered with no move (the server plays its backup)', async () => {
  FakeSocket.made = [];
  const timers = fakeTimers();
  const pool = { decide: async () => { throw new Error('boom'); }, load: () => ({ running: 0, waiting: 0 }) };
  const client = createBrainClient({ url: 'wss://x/brain', key: 'k', commit: 'c', pool, WebSocketImpl: FakeSocket, timers, log: () => {} });
  client.start();
  const ws = FakeSocket.made[0];
  ws.open();
  ws.hear({ type: 'welcome' });
  ws.hear({ type: 'decide', id: 3, gameId: 'g', side: 0, level: 6, board: {} });
  await flush();
  assert.deepEqual(ws.json().pop(), { type: 'move', id: 3, move: null });
  client.stop();
});

test('the client reconnects after a drop, waiting 1 s, 2 s, 4 s ... up to 60 s, and from 1 s again after a welcome', () => {
  FakeSocket.made = [];
  const timers = fakeTimers();
  const pool = { decide: async () => null, load: () => ({ running: 0, waiting: 0 }) };
  const client = createBrainClient({ url: 'wss://x/brain', key: 'k', commit: 'c', pool, WebSocketImpl: FakeSocket, timers, log: () => {} });
  client.start();
  const waits = [];
  for (let i = 0; i < 9; i++) {
    FakeSocket.made[FakeSocket.made.length - 1].drop();
    assert.equal(client.status().connected, false);
    waits.push(timers.due().pop());
    timers.fireLast();
  }
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  assert.equal(FakeSocket.made.length, 10);
  const ws = FakeSocket.made[9];
  ws.open();
  ws.hear({ type: 'welcome' });
  ws.drop();
  assert.equal(timers.due().pop(), 1000);
  client.stop();
  assert.deepEqual(timers.due(), [], 'stop clears the retry');
});

test('a failed connection that fires only an error (Node 22 WebSocket) is retried', () => {
  FakeSocket.made = [];
  const timers = fakeTimers();
  const pool = { decide: async () => null, load: () => ({ running: 0, waiting: 0 }) };
  const client = createBrainClient({ url: 'wss://x/brain', key: 'k', commit: 'c', pool, WebSocketImpl: FakeSocket, timers, log: () => {} });
  client.start();
  const ws = FakeSocket.made[0];
  ws.onerror({});
  assert.deepEqual(timers.due(), [1000]);
  ws.drop(); // a late close changes nothing
  assert.deepEqual(timers.due(), [1000]);
  timers.fireLast();
  assert.equal(FakeSocket.made.length, 2);
  client.stop();
});

test('mismatch and a refused key close the link and retry every 5 minutes', () => {
  FakeSocket.made = [];
  const timers = fakeTimers();
  const pool = { decide: async () => null, load: () => ({ running: 0, waiting: 0 }) };
  const client = createBrainClient({ url: 'wss://x/brain', key: 'k', commit: 'c', pool, WebSocketImpl: FakeSocket, timers, log: () => {} });
  client.start();
  let ws = FakeSocket.made[0];
  ws.open();
  ws.hear({ type: 'mismatch', serverCommit: 'zzz' });
  assert.equal(ws.readyState, 3, 'the client closed the link');
  assert.equal(client.status().mismatch, true);
  assert.deepEqual(timers.due(), [300000]);
  assert.equal(formatStatus(client.status(), 0), "Hero's Call bot: update needed");
  timers.fireLast();
  ws = FakeSocket.made[1];
  ws.open();
  ws.drop(4401);
  assert.equal(client.status().keyRefused, true);
  assert.deepEqual(timers.due(), [300000]);
  assert.equal(formatStatus(client.status(), 0), "Hero's Call bot: key refused");
  client.stop();
});

test('the status line', () => {
  assert.equal(formatStatus({ connected: true, matches: 2, thinking: 1 }, 0), "Hero's Call bot: connected | 2 matches | 1 thinking");
  assert.equal(formatStatus({ connected: true, matches: 1, thinking: 0 }, 0), "Hero's Call bot: connected | 1 match | 0 thinking");
  assert.equal(formatStatus({ connected: false, retryAt: 8000 }, 0), "Hero's Call bot: not connected, retrying in 8 s");
  assert.equal(formatStatus({ connected: false, retryAt: null }, 0), "Hero's Call bot: connecting");
});
