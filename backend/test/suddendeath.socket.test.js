// Sudden death through the real server: the turn clock's auto end-turn applies the loss like a manual one, and
// players coming back and spectators get the sudden-death state with the game state.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHub } = require('../realtime/hub');
const { createRouter, handleFetch } = require('../http/router');
const { createGameServer } = require('../gameServer');
const { createTestDatabase } = require('./support/db');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function setup(t, timing) {
  const testDb = await createTestDatabase();
  const io = createHub();
  const router = createRouter();
  const server = await createGameServer({ io, router, database: testDb.database, env: { ADMIN_PASSWORD: 'pw123456' }, timing });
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
    return { frames, send, all, waitFor, socketId, close: () => conn.closed() };
  }

  async function login(username, password = 'pw123456') {
    if (password !== 'pw123456') await api('POST', '/api/register', { username, password });
    const res = await api('POST', '/api/login', { username, password });
    const client = connect();
    client.userId = res.json.user.id;
    client.send('authenticate', { userId: res.json.user.id, token: res.json.token });
    client.auth = await client.waitFor('authentication-success');
    return client;
  }

  async function battle() {
    const a = await login('Admin1');
    const b = await login('Admin2');
    a.send('join-game', { name: 'Admin1', mode: 'random' });
    b.send('join-game', { name: 'Admin2', mode: 'random' });
    const ra = await a.waitFor('join-result', r => r.gameId);
    await b.waitFor('join-result', r => r.gameId);
    await a.waitFor('game-start');
    return { a, b, ra, gameId: ra.gameId };
  }

  return { gm: server.gameManager, login, battle };
}

test('the turn clock ending turn 40 applies the loss once; players, spectators and a returning player see it', async (t) => {
  const ctx = await setup(t, { reconnectGraceMs: 10000, turnTimeMs: 400 });
  const { a, b, ra, gameId } = await ctx.battle();
  const game = ctx.gm.games.get(gameId);
  const byId = (id) => (id === a.socketId ? a : b);

  const watcher = await ctx.login('watcher1', 'secret1');
  watcher.send('spectate-game', { gameId, spectatingPlayerId: ra.playerId });
  const spectating = await watcher.waitFor('spectate-result');
  assert.equal(spectating.success, true);
  assert.equal(spectating.gameState.suddenDeath.active, false);

  // Heroes with no end-of-turn effects (the random draw could bring a Pyromancer's burn or a Medic's heal), so the
  // only HP change at the turn's end is sudden death's
  [['Fighter', 'Swordsman', 'Brawler'], ['Barbarian', 'Cleric', 'Warden']].forEach((names, side) => {
    game.players[side].team = names.map(n => ctx.gm.resetHeroToOriginalState(ctx.gm.allHeroes.find(h => h.name === n)));
    game.players[side].attackOrder = names.slice();
  });
  ctx.gm.ensureHeroIds(game);
  // Turn 39 ends by hand (no loss); turn 40 then runs on the clock
  game.turnsTaken = game.currentPlayerTurn === 0 ? [20, 19] : [19, 20];
  byId(ctx.gm.getCurrentTurnInfo(game).player.id).send('end-turn');
  const manual = await a.waitFor('turn-ended');
  assert.equal(manual.suddenDeath, null, 'no loss at the end of turn 39');
  assert.deepEqual(manual.gameState.suddenDeath, {
    startsAtTurn: 40, warningAtTurn: 35, turn: 40, warning: false, active: true, turnsLeft: 0, nextLoss: 1
  });
  // A poisoned hero on the side that is not moving: its sudden-death loss is not a Poison tick. And the hero
  // whose turn ends is poisoned too: its tick and its sudden-death loss are two numbers
  const mover = ctx.gm.getCurrentTurnInfo(game);
  const idle = 1 - mover.playerIndex;
  game.players[idle].team[0].statusEffects.poison = 1;
  mover.hero.statusEffects.poison = 1;
  const moverKey = `${mover.player.id}:${mover.heroIndex}`;
  const before = game.players.map(p => p.team.map(h => h.currentHP));

  // Nobody moves: the clock ends turn 40
  const timed = await a.waitFor('turn-ended', r => r.suddenDeath, 3000);
  assert.equal(timed.suddenDeath.turn, 40);
  assert.equal(timed.suddenDeath.loss, 1);
  timed.suddenDeath.hits.forEach(hit => {
    assert.equal(hit.lost, 1);
    const ticked = hit.side === mover.playerIndex && hit.slot === mover.heroIndex ? 1 : 0;
    assert.equal(hit.hp, before[hit.side][hit.slot] - ticked - 1);
  });
  assert.equal(timed.suddenDeath.hits.length, 6);
  assert.equal(game.log.filter(e => e.action === 'Sudden death').length, 1, 'applied once');
  assert.ok(timed.gameState.log.some(e => e.action === 'Sudden death' && e.note === 'every hero loses 1 health'));
  // The health numbers: the turn's own end (the Poison tick) first, then sudden death as its own step
  assert.deepEqual(timed.battleEvent.targets.map(x => [x.key, x.delta, x.poisoned]), [[moverKey, -1, true]]);
  assert.equal(timed.suddenDeathEvent.suddenDeath, 1);
  assert.equal(timed.suddenDeathEvent.targets.length, 6);
  timed.suddenDeathEvent.targets.forEach(x => {
    assert.equal(x.delta, -1);
    assert.equal(x.poisoned, false, 'no hero reads as poisoned');
  });
  // The spectator got the same turn change
  const seen = await watcher.waitFor('turn-ended', r => r.suddenDeath);
  assert.equal(seen.suddenDeath.loss, 1);
  assert.equal(seen.gameState.suddenDeath.active, true);

  // A player drops and comes back in the middle of sudden death: the state says so
  a.close();
  await b.waitFor('disconnection-countdown-started');
  const a2 = await ctx.login('Admin1');
  const state = await a2.waitFor('reconnect-success');
  assert.equal(state.suddenDeath.active, true);
  assert.ok(state.suddenDeath.turn >= 41);
  assert.equal(state.suddenDeath.nextLoss, state.suddenDeath.turn - 39);

  // A spectator who joins now sees it too
  const late = await ctx.login('watcher2', 'secret1');
  late.send('spectate-game', { gameId, spectatingPlayerId: b.socketId });
  const lateState = await late.waitFor('spectate-result');
  assert.equal(lateState.success, true);
  assert.equal(lateState.gameState.suddenDeath.active, true);
});
