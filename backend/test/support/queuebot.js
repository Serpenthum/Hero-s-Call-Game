// A real game server with the queue bot (queueBot/queueBot.js) for tests: hub, router and test database, a brain
// link whose answers the test scripts, tiny timings, logins and a driver that plays a person's seat.
// (The same setup as test/queuebot.seat.test.js.)
const { createHub } = require('../../realtime/hub');
const { createRouter, handleFetch } = require('../../http/router');
const { createGameServer } = require('../../gameServer');
const { createTestDatabase } = require('./db');
const { backupMove } = require('../../queueBot/backupMove');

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

async function until(check, ms = 5000, what = 'condition') {
  for (let i = 0; i < ms / 10; i++) {
    if (await check()) return;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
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

  // Plays the person's seat quickly with backup moves, through the same act functions a socket message runs.
  // onBattle(game, side) runs once when the battle starts. passive: in battle the seat only ends its turns.
  function drive(client, { onBattle = null, passive = false } = {}) {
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
        const id = client.socketId;
        if (game.phase === 'battle' && passive) { await server.act.endTurn(id); continue; }
        const move = backupMove(gm, game, side);
        if (!move) continue;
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

module.exports = { FAST, fakeLink, setup, until, sleep, botMatchOf };
