// The queue bot plays through server.act: the same functions a player's socket messages run. A seat played
// through act and a seat played over the socket must look the same to the game and to the other player.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHub } = require('../realtime/hub');
const { createRouter, handleFetch } = require('../http/router');
const { createGameServer } = require('../gameServer');
const { createTestDatabase } = require('./support/db');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function setup(t) {
  const testDb = await createTestDatabase();
  const io = createHub();
  const router = createRouter();
  const server = await createGameServer({ io, router, database: testDb.database, env: { ADMIN_PASSWORD: 'pw123456' }, timing: { reconnectGraceMs: 10000 } });
  t.after(async () => {
    server.stop();
    await testDb.cleanup();
  });

  const api = async (method, path, body) => {
    const res = await handleFetch(router, new Request('http://t' + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    }));
    return { status: res.status, json: await res.json() };
  };

  function connect() {
    const frames = [];
    const conn = io.attach({ send: s => frames.push(JSON.parse(s)), close() {} });
    const send = (ev, ...d) => conn.receive(JSON.stringify({ t: ev, d }));
    const all = (ev, pred = () => true) => frames.filter(x => x.t === ev && pred(x.d[0])).map(x => x.d[0]);
    const waitFor = async (ev, pred = () => true, ms = 3000) => {
      for (let i = 0; i < ms / 10; i++) {
        const found = all(ev, pred);
        if (found.length) return found[0];
        await sleep(10);
      }
      throw new Error(`never received ${ev}`);
    };
    const socketId = frames.find(x => x.t === '__welcome').d[0];
    return { frames, send, all, waitFor, socketId };
  }

  async function login(username) {
    const res = await api('POST', '/api/login', { username, password: 'pw123456' });
    const client = connect();
    client.send('authenticate', { userId: res.json.user.id, token: res.json.token });
    await client.waitFor('authentication-success');
    return client;
  }

  async function match(mode) {
    const a = await login('Admin1');
    const b = await login('Admin2');
    a.send('join-game', { name: 'Admin1', mode });
    b.send('join-game', { name: 'Admin2', mode });
    const ra = await a.waitFor('join-result', r => r.gameId);
    await b.waitFor('join-result', r => r.gameId);
    await a.waitFor('game-start');
    await b.waitFor('game-start');
    return { a, b, game: server.gameManager.games.get(ra.gameId) };
  }

  return { server, gm: server.gameManager, match };
}

test('a Draft seat played through act bans and picks like a seat played over the socket', async (t) => {
  const ctx = await setup(t);
  const { a, b, game } = await ctx.match('draft');
  const ai = game.players.findIndex(p => p.id === a.socketId);
  const bi = 1 - ai;

  // Admin1 bans through act: Admin2 is told a ban was made, not which
  const aBan = game.players[ai].draftCards[2].name;
  const banned = await ctx.server.act.ban(a.socketId, aBan);
  assert.equal(banned.success, true);
  const seen = await b.waitFor('ban-complete');
  assert.equal(seen.gameState.players[ai].bannedCard, null);
  assert.equal(seen.gameState.players[ai].draftChosen, true);
  const own = await a.waitFor('ban-complete');
  assert.equal(own.gameState.players[ai].bannedCard, aBan);

  // A refused move tells nobody
  const before = a.frames.length + b.frames.length;
  const refused = await ctx.server.act.ban(a.socketId, aBan);
  assert.equal(refused.success, false);
  assert.ok(refused.error);
  await sleep(30);
  assert.equal(a.frames.length + b.frames.length, before);

  // Admin2 bans over the socket: both bans revealed to both
  const bBan = game.players[bi].draftCards[0].name;
  b.send('ban-card', { cardName: bBan });
  for (const c of [a, b]) {
    const done = await c.waitFor('ban-complete', d => d.allBanned);
    assert.equal(done.gameState.players[ai].bannedCard, aBan);
    assert.equal(done.gameState.players[bi].bannedCard, bBan);
  }
  assert.equal(game.players[ai].bannedCard, aBan);
  assert.equal(game.players[bi].bannedCard, bBan);

  // Pick round 1: Admin2 over the socket, then Admin1 through act
  const bPick = game.players[bi].draftCards[0].name;
  b.send('pick-card', { cardName: bPick });
  await a.waitFor('pick-complete');
  const aPick = game.players[ai].draftCards[0].name;
  const picked = await ctx.server.act.pick(a.socketId, aPick);
  assert.equal(picked.success, true);
  for (const c of [a, b]) {
    const done = await c.waitFor('pick-complete', d => d.gameState.players[ai].team.length === 1);
    assert.equal(done.gameState.players[ai].team[0].name, aPick);
    assert.equal(done.gameState.players[bi].team[0].name, bPick);
  }
  assert.deepEqual(game.players.map(p => p.team.map(h => h.name)), ai === 0 ? [[aPick], [bPick]] : [[bPick], [aPick]]);
});

test('act.endTurn on the acting seat passes the turn to the other side and tells both players', async (t) => {
  const ctx = await setup(t);
  const { a, b, game } = await ctx.match('random');
  assert.equal(game.phase, 'battle');
  const mover = ctx.gm.getCurrentTurnInfo(game);
  const ended = await ctx.server.act.endTurn(mover.player.id);
  assert.equal(ended.success, true);
  assert.equal(ctx.gm.getCurrentTurnInfo(game).playerIndex, 1 - mover.playerIndex);
  for (const c of [a, b]) await c.waitFor('turn-ended');

  // The other seat cannot end a turn that is not theirs
  const wrong = await ctx.server.act.endTurn(mover.player.id);
  assert.equal(wrong.success, false);
});
