// The server's 1-second clock (idle sweep + draft timers) runs only while there is a player socket or a game, so an
// empty server leaves no interval pending and the Durable Object can sleep.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHub } = require('../realtime/hub');
const { createRouter } = require('../http/router');
const { createGameServer } = require('../gameServer');
const { createTestDatabase } = require('./support/db');

// Fake setInterval/clearInterval: intervals are kept here and ticked by hand
const pending = new Map();
let nextId = 1;
const clocks = {
  setInterval(fn, ms) { const id = nextId++; pending.set(id, { fn, ms }); return id; },
  clearInterval(id) { pending.delete(id); },
};
const tick = () => { for (const { fn } of Array.from(pending.values())) fn(); };

let testDb, io, server;

before(async () => {
  testDb = await createTestDatabase();
  io = createHub();
  server = await createGameServer({
    io, router: createRouter(), database: testDb.database, env: { ADMIN_PASSWORD: 'pw123456' }, timing: { clocks },
  });
});
after(async () => {
  server.stop();
  assert.equal(pending.size, 0, 'stop() clears the clock');
  await testDb.cleanup();
});

const connect = () => io.attach({ send() {}, close() {} });

const player = (id, name, hand) => ({
  id, name, userId: null, connected: true, team: [], draftCards: hand, bannedCard: null,
  attackOrder: [], currentHeroIndex: 0, hasUsedAttack: false, hasUsedAbility: false, usedAbilities: [],
  selectedTarget: null, twinSpellUsed: false, oneTwoPunchUsed: false, monkAttacksRemaining: 1,
  oneTwoPunchAttacksRemaining: 0, profile_icon: 'Sorcerer', monkDeflectUsed: false
});

test('no clock while nobody is connected and there are no games', () => {
  assert.equal(server.gameManager.games.size, 0);
  assert.equal(pending.size, 0);
});

test('a connection starts the clock; the first tick after the last socket leaves stops it', async () => {
  const conn = connect();
  assert.equal(pending.size, 1);
  assert.equal([...pending.values()][0].ms, 1000);
  tick();
  assert.equal(pending.size, 1, 'still running while the socket is connected');
  conn.closed();
  await new Promise(r => setTimeout(r, 20)); // lets the disconnect handlers finish
  tick();
  assert.equal(pending.size, 0, 'no interval pending with no sockets and no games');

  const again = connect();
  assert.equal(pending.size, 1, 'a new connection starts it again');
  const third = connect();
  assert.equal(pending.size, 1, 'only ever one clock');
  again.closed();
  third.closed();
  await new Promise(r => setTimeout(r, 20));
});

test('a draft keeps getting its ticks with nobody connected, and the clock stops when the game is gone', () => {
  assert.equal(io.sockets.sockets.size, 0);
  tick();
  assert.equal(pending.size, 0);

  const gm = server.gameManager;
  const gameId = 'idle-draft';
  const game = gm.createNewGame(gameId, 'draft');
  const heroes = gm.allHeroes.filter(h => !h.disabled).slice(0, 10).map(h => gm.resetHeroToOriginalState(h));
  game.players = [player('p0', 'Alice', heroes.slice(0, 5)), player('p1', 'Bob', heroes.slice(5, 10))];
  game.phase = 'draft';
  game.currentDraftPhase = 0;
  game.draftTurn = 0;
  game.draftCards = {
    player1: game.players[0].draftCards.map(h => h.name),
    player2: game.players[1].draftCards.map(h => h.name)
  };
  game.players.forEach(p => gm.playerGameMap.set(p.id, gameId));
  gm.games.set(gameId, game);
  assert.equal(pending.size, 1, 'a new game starts the clock');

  tick();
  assert.ok(game.draftClock, 'the tick started the ban round clock');
  game.draftClock.deadline = Date.now() - 1; // the ban round runs out
  tick();
  assert.equal(game.currentDraftPhase, 1, 'the tick played the bans for both players');
  assert.equal(pending.size, 1, 'still running while the game exists');

  gm.games.delete(gameId);
  tick();
  assert.equal(pending.size, 0);
});
