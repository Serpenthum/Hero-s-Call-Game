// The queue bot (queueBot/queueBot.js) through the real game server: when a lone Random or Draft search gets a
// bot, when it doesn't, how the bot plays (its PC brain faked here) and what a finished match records.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const GameManager = require('../gameManager');
const { createHub } = require('../realtime/hub');
const { createRouter, handleFetch } = require('../http/router');
const { createGameServer } = require('../gameServer');
const { createTestDatabase } = require('./support/db');
const { resetDice, setD20 } = require('./support/battle');
const { backupMove } = require('../queueBot/backupMove');
const { listCandidates } = require('../bot/moves');

afterEach(() => resetDice());

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const FAST = { waitMinMs: 40, waitMaxMs: 60, pauseMs: { draft: 5, setup: 5, battle: 5 }, jitterMs: 5, pollMs: 5 };

// A brain link whose answers the test scripts: ask(question) -> move | null | Promise
function fakeLink({ ready = true, answer = () => null } = {}) {
  const asked = [];
  return {
    asked,
    ready,
    isReady() { return this.ready; },
    async ask(question) {
      asked.push(question);
      return answer(question, asked.length);
    }
  };
}

async function setup(t, { link = fakeLink(), env = {}, queueBot = FAST, timing = {} } = {}) {
  const testDb = await createTestDatabase();
  const io = createHub();
  const router = createRouter();
  const server = await createGameServer({
    io, router, database: testDb.database, brainLink: link,
    env: { ADMIN_PASSWORD: 'pw123456', BOT_QUEUE: 'on', ...env },
    timing: { reconnectGraceMs: 10000, queueBot, ...timing }
  });
  const drivers = [];
  t.after(async () => {
    drivers.forEach(d => { d.stopped = true; });
    server.stop();
    await sleep(30);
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
    const conn = io.attach({ send: s => frames.push({ ...JSON.parse(s), at: Date.now() }), close() {} });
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
    client.userId = res.json.user.id;
    return client;
  }

  const gm = server.gameManager;
  const gameOf = (client) => gm.games.get(gm.playerGameMap.get(client.socketId));

  // Plays the human seat quickly with backup moves, through the same act functions a socket message runs
  function drive(client, { onBattle = null } = {}) {
    const driver = { stopped: false };
    drivers.push(driver);
    (async () => {
      while (!driver.stopped) {
        await sleep(3);
        const game = gameOf(client);
        if (!game || game.winner || game.phase === 'ended') continue;
        const side = game.players.findIndex(p => p.id === client.socketId);
        if (side === -1) continue;
        if (game.phase === 'battle' && onBattle) { await onBattle(game, side); onBattle = null; }
        if (game.phase === 'battle') {
          const info = gm.getCurrentTurnInfo(game);
          if (!info || info.playerIndex !== side) continue;
        }
        const move = backupMove(gm, game, side);
        if (!move) continue;
        const id = client.socketId;
        const player = game.players[side];
        const result = await ({
          ban: () => server.act.ban(id, move.card),
          pick: () => server.act.pick(id, move.card),
          order: () => server.act.order(id, move.names),
          goFirst: () => server.act.goFirst(id, move.value),
          focus: () => server.act.focus(id, move.target),
          attack: () => server.act.attack(id, player.selectedTarget),
          chronoPick: () => server.act.chronoPick(id, player.selectedTarget, move.ally, move.index),
          returnControl: () => server.act.returnControl(id),
          endTurn: () => server.act.endTurn(id)
        }[move.type])();
        if (game.phase === 'battle' && !(result && result.success)) await server.act.endTurn(id);
      }
    })();
    return driver;
  }

  const rows = (sql, params = []) => testDb.database._all(sql, params);

  return { server, gm, link, login, gameOf, drive, rows, database: testDb.database };
}

const botMatchOf = (ctx) => Array.from(ctx.server.queueBot.matches.values())[0] || null;

async function until(check, ms = 5000, what = 'condition') {
  for (let i = 0; i < ms / 10; i++) {
    if (await check()) return;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

for (const mode of ['draft', 'random']) {
  test(`a lone ${mode} search gets a bot match after the wait, like a match against a person`, async (t) => {
    const ctx = await setup(t);
    const a = await ctx.login('Admin1');
    const searched = Date.now();
    a.send('join-game', { name: 'Admin1', mode });
    await a.waitFor('join-result', r => r.waiting);

    // Measured, not a fixed sleep: under a loaded full-suite run a short sleep can outlast the wait
    const ready = await a.waitFor('join-result', r => r.gameReady);
    assert.ok(Date.now() - searched >= FAST.waitMinMs, 'not before the wait');
    await a.waitFor('game-start');
    assert.equal(ready.mode, mode);
    const game = ctx.gameOf(a);
    assert.equal(game.mode, mode);
    const match = botMatchOf(ctx);
    assert.ok(match, 'a bot match runs');
    assert.equal(match.game, game);
    const bot = game.players.find(p => p.id !== a.socketId);
    const bots = await ctx.database.getBotAccounts();
    assert.ok(bots.some(b => b.id === bot.userId && b.username === bot.name), 'a bot account took the seat');
    assert.ok(ready.players.some(p => p.name === bot.name), 'the player is shown the bot account name');
    assert.equal(ctx.gm.draftQueue.length, 0, 'nobody left in the queue');
  });
}

test('a Survival search never gets a bot', async (t) => {
  const ctx = await setup(t);
  const a = await ctx.login('Admin1');
  // As if the Survival queue were the shared one: the bot still ignores the mode
  ctx.gm.draftQueue.push({ playerId: a.socketId, playerName: 'Admin1', mode: 'survival', userId: a.userId });
  ctx.server.queueBot.afterQueue({ success: true, waiting: true }, 'survival', a.socketId);
  await sleep(150);
  assert.equal(ctx.server.queueBot.matches.size, 0);
  assert.equal(ctx.gm.playerGameMap.get(a.socketId), undefined);
});

test('the player cancels during the wait: no match, and no bot left in the queue', async (t) => {
  const ctx = await setup(t, { queueBot: { ...FAST, waitMinMs: 80, waitMaxMs: 80 } });
  const a = await ctx.login('Admin1');
  a.send('join-game', { name: 'Admin1', mode: 'draft' });
  await a.waitFor('join-result', r => r.waiting);
  a.send('cancel-search');
  await a.waitFor('search-cancelled');
  await sleep(200);
  assert.equal(ctx.server.queueBot.matches.size, 0);
  assert.equal(ctx.gm.draftQueue.length, 0);
  assert.equal(a.all('join-result', r => r.gameReady).length, 0);
});

test('a second person searching the same mode during the wait is matched with the first; no bot', async (t) => {
  const ctx = await setup(t, { queueBot: { ...FAST, waitMinMs: 120, waitMaxMs: 120 } });
  const a = await ctx.login('Admin1');
  const b = await ctx.login('Admin2');
  a.send('join-game', { name: 'Admin1', mode: 'random' });
  await a.waitFor('join-result', r => r.waiting);
  b.send('join-game', { name: 'Admin2', mode: 'random' });
  const ready = await a.waitFor('join-result', r => r.gameReady);
  assert.deepEqual(ready.players.map(p => p.id).sort(), [a.socketId, b.socketId].sort());
  await sleep(250);
  assert.equal(ctx.server.queueBot.matches.size, 0);
  assert.equal(ctx.gm.draftQueue.length, 0);
});

test('no brain connected: no bot match, the player keeps searching', async (t) => {
  const ctx = await setup(t, { link: fakeLink({ ready: false }) });
  const a = await ctx.login('Admin1');
  a.send('join-game', { name: 'Admin1', mode: 'draft' });
  await a.waitFor('join-result', r => r.waiting);
  await sleep(200);
  assert.equal(ctx.server.queueBot.matches.size, 0);
  assert.deepEqual(ctx.gm.draftQueue.map(e => e.playerId), [a.socketId]);
});

test('BOT_QUEUE unset: the server makes no queue bot at all', async (t) => {
  const ctx = await setup(t, { env: { BOT_QUEUE: undefined } });
  assert.equal(ctx.server.queueBot, null);
  assert.equal(ctx.gm.getOwnedHeroes, GameManager.prototype.getOwnedHeroes, 'owned heroes untouched');
  const a = await ctx.login('Admin1');
  a.send('join-game', { name: 'Admin1', mode: 'random' });
  await a.waitFor('join-result', r => r.waiting);
  await sleep(200);
  assert.deepEqual(ctx.gm.draftQueue.map(e => e.playerId), [a.socketId]);
  assert.equal(ctx.gm.games.size, 0);
  const bots = await ctx.database.getBotUserIds();
  assert.equal(bots.length, 0, 'no bot accounts are made either');
});

test('match limit 1 with a bot match running: the next lone searcher gets no bot', async (t) => {
  const ctx = await setup(t, { env: { BOT_MATCH_LIMIT: '1' } });
  const a = await ctx.login('Admin1');
  a.send('join-game', { name: 'Admin1', mode: 'draft' });
  await a.waitFor('join-result', r => r.gameReady);
  const b = await ctx.login('Admin2');
  b.send('join-game', { name: 'Admin2', mode: 'draft' });
  await b.waitFor('join-result', r => r.waiting);
  await sleep(200);
  assert.equal(ctx.server.queueBot.matches.size, 1);
  assert.deepEqual(ctx.gm.draftQueue.map(e => e.playerId), [b.socketId]);
});

test('with no answers from the PC a Random match runs to its end on backup moves, inside the turn clock', async (t) => {
  const link = fakeLink();
  const ctx = await setup(t, { link, timing: { turnTimeMs: 4000 } });
  const a = await ctx.login('Admin1');
  a.send('join-game', { name: 'Admin1', mode: 'random' });
  await a.waitFor('join-result', r => r.gameReady);
  const game = ctx.gameOf(a);
  const match = botMatchOf(ctx);
  ctx.drive(a);
  await until(() => game.winner, 60000, 'the end of the match');

  assert.ok(link.asked.length > 0, 'the PC was asked');
  assert.ok(link.asked.every(q => q.gameId === game.id && q.level === 6 && q.board && q.side === game.players.findIndex(p => p.id === match.botId)));
  // Random teams can knock each other out at once: a TIE is never logged (see the TIE test), so only a decided
  // match has a row to check
  if (game.winner !== 'TIE') {
    await until(async () => (await ctx.rows('SELECT * FROM bot_matches')).length === 1, 3000, 'the match log');
    const [row] = await ctx.rows('SELECT * FROM bot_matches');
    assert.ok(row.backup_moves > 0, 'backup moves were played');
  }

  // Every turn of the bot ended well before the turn clock (4 s) or the 3 s auto end-turn could end it
  const frames = a.frames.filter(f => f.t === 'turn-timer' || f.t === 'turn-ended');
  let botTurnStart = null;
  let botTurns = 0;
  for (const f of frames) {
    if (f.t === 'turn-timer') botTurnStart = f.d[0].playerId === match.botId ? botTurnStart ?? f.at : null;
    else if (botTurnStart !== null) {
      assert.ok(f.at - botTurnStart < 1500, `a bot turn took ${f.at - botTurnStart} ms`);
      botTurns++;
      botTurnStart = null;
    }
  }
  assert.ok(botTurns > 0, 'the bot had turns');
});

test('an answer for a moment that has passed is not played; the bot asks again', async (t) => {
  let ctx;
  let triggered = false;
  let release;
  const hang = new Promise(resolve => { release = resolve; });
  const link = fakeLink({
    answer: async (q) => {
      const game = ctx.gm.games.get(q.gameId);
      const match = botMatchOf(ctx);
      if (triggered) return hang;
      if (game.phase === 'battle') {
        const move = backupMove(ctx.gm, game, q.side);
        if (move && move.type === 'focus') {
          triggered = true;
          // The moment changes while the PC thinks (the focus is made), then the PC answers End turn
          const done = await ctx.server.act.focus(match.botId, move.target);
          assert.equal(done.success, true);
          return { type: 'endTurn' };
        }
      }
      return null;
    }
  });
  ctx = await setup(t, { link });
  const a = await ctx.login('Admin1');
  a.send('join-game', { name: 'Admin1', mode: 'random' });
  await a.waitFor('join-result', r => r.gameReady);
  const game = ctx.gameOf(a);
  const match = botMatchOf(ctx);
  ctx.drive(a);
  await until(() => triggered, 20000, 'the stale answer');
  const askedAtTrigger = link.asked.length;
  await until(() => link.asked.length > askedAtTrigger, 2000, 'the bot asking again');
  await sleep(60);
  assert.equal(ctx.gm.getCurrentTurnInfo(game).player.id, match.botId, 'the stale End turn was not played');
  release(null);
});

test('the player wins: bot level 6 -> 7 and one bot_matches row with player_won = 1', async (t) => {
  let ctx;
  // The bot only ends its turns; its heroes are on 1 health and every attack hits
  const link = fakeLink({ answer: (q) => (ctx.gm.games.get(q.gameId).phase === 'battle' ? { type: 'endTurn' } : null) });
  ctx = await setup(t, { link });
  const a = await ctx.login('Admin1');
  assert.equal(await ctx.database.getBotLevel(a.userId), 6);
  a.send('join-game', { name: 'Admin1', mode: 'random' });
  await a.waitFor('join-result', r => r.gameReady);
  const game = ctx.gameOf(a);
  const match = botMatchOf(ctx);
  setD20(20);
  ctx.drive(a, {
    onBattle: (g, side) => { g.players[1 - side].team.forEach(h => { h.currentHP = 1; }); }
  });
  await until(() => game.winner, 30000, 'the end of the match');
  assert.notEqual(game.winner, match.botId);
  await until(async () => (await ctx.rows('SELECT * FROM bot_matches')).length === 1, 3000, 'the match log');
  assert.equal(await ctx.database.getBotLevel(a.userId), 7);
  const [row] = await ctx.rows('SELECT * FROM bot_matches');
  assert.equal(row.player_won, 1);
  assert.equal(row.player_user_id, a.userId);
  assert.equal(row.bot_user_id, match.botUserId);
  assert.equal(row.mode, 'random');
  assert.equal(row.level, 6);
  assert.equal(row.game_id, game.id);
});

test('the player leaves mid-battle: the level goes down 1 and the bot game is closed', async (t) => {
  const ctx = await setup(t);
  const a = await ctx.login('Admin1');
  await ctx.database.setBotLevel(a.userId, 4);
  a.send('join-game', { name: 'Admin1', mode: 'random' });
  await a.waitFor('join-result', r => r.gameReady);
  const game = ctx.gameOf(a);
  const driver = ctx.drive(a);
  await until(() => game.phase === 'battle', 10000, 'the battle');
  driver.stopped = true;
  a.send('return-to-lobby');
  await a.waitFor('returned-to-lobby');
  await until(async () => (await ctx.rows('SELECT * FROM bot_matches')).length === 1, 3000, 'the match log');
  assert.equal(await ctx.database.getBotLevel(a.userId), 3);
  const [row] = await ctx.rows('SELECT * FROM bot_matches');
  assert.equal(row.player_won, 0);
  assert.equal(row.level, 4);
  assert.equal(ctx.gm.games.has(game.id), false, 'the bot game is gone');
  assert.equal(ctx.server.queueBot.matches.size, 0);
});

test('a TIE is not a player win: the level stays and nothing is logged', async (t) => {
  const ctx = await setup(t);
  const a = await ctx.login('Admin1');
  a.send('join-game', { name: 'Admin1', mode: 'random' });
  await a.waitFor('join-result', r => r.gameReady);
  const game = ctx.gameOf(a);
  const match = botMatchOf(ctx);
  game.phase = 'ended';
  game.winner = 'TIE';
  await until(() => match.done, 2000, 'the bot loop to stop');
  await sleep(50);
  assert.equal(await ctx.database.getBotLevel(a.userId), 6);
  assert.equal((await ctx.rows('SELECT * FROM bot_matches')).length, 0);
});

test('a bot seat id looks like a real socket id and is never a hub socket', async (t) => {
  const ctx = await setup(t);
  const a = await ctx.login('Admin1');
  a.send('join-game', { name: 'Admin1', mode: 'draft' });
  const ready = await a.waitFor('join-result', r => r.gameReady);
  const botSeat = ready.players.find(p => p.id !== a.socketId);
  assert.match(botSeat.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(botMatchOf(ctx).botId, botSeat.id);
  assert.equal(ctx.server.queueBot.isBotSeat(botSeat.id), true);
  assert.equal(ctx.server.queueBot.isBotSeat(a.socketId), false);
});

test('the bot seat owns every enabled hero', async (t) => {
  const ctx = await setup(t);
  const a = await ctx.login('Admin1');
  a.send('join-game', { name: 'Admin1', mode: 'draft' });
  await a.waitFor('join-result', r => r.gameReady);
  const match = botMatchOf(ctx);
  const enabled = ctx.gm.heroes.filter(h => !h.disabled).map(h => h.name).sort();
  const owned = await ctx.gm.getOwnedHeroes(match.botUserId);
  assert.deepEqual(owned.map(h => h.name).sort(), enabled);
  const [account] = (await ctx.database.getBotAccounts()).filter(b => b.id === match.botUserId);
  assert.deepEqual(account.availableHeroes.slice().sort(), enabled);
  // A person's heroes are still read from their account
  const mine = await ctx.gm.getOwnedHeroes(a.userId);
  assert.ok(Array.isArray(mine) && mine.length > 0);
  // The bot's draft hand is dealt from its heroes like anyone's
  const game = ctx.gameOf(a);
  const side = game.players.findIndex(p => p.id === match.botId);
  assert.ok(listCandidates(ctx.gm, game, side).length > 0 || game.players[side].bannedCard);
});
