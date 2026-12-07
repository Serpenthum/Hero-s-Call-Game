const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHub } = require('../realtime/hub');
const { createRouter, handleFetch } = require('../http/router');
const { createGameServer } = require('../gameServer');
const { createTestDatabase } = require('./support/db');
const { presetQuests } = require('./support/quests');

let testDb, io, router, server;

before(async () => {
  testDb = await createTestDatabase();
  io = createHub();
  router = createRouter();
  server = await createGameServer({ io, router, database: testDb.database, env: { ADMIN_PASSWORD: 'pw123456' } });
  // Quests, the first win of the day and the streak read one fixed day, so a run across UTC midnight cannot miss
  server.gameManager.progress.now = () => CLOCK;
});
after(async () => {
  server.stop();
  await testDb.cleanup();
});

// The server's progress service reads this fixed clock (set in before), and every preset uses its date
const CLOCK = new Date('2026-11-28T10:00:00Z');
// The day's dailies (and the weekly) set to quests one battle never finishes, so no quest coins land in a test.
// "Win 2 battles" finishes on a second win: a test that wins more than once passes NO_WIN_QUEST.
const NO_WIN_QUEST = ['d_draft2', 'd_defeat4', 'd_crit2'];
const presetUnfinishable = (userId, dailies = ['d_draft2', 'd_win2', 'd_crit2']) =>
  presetQuests(testDb.database, userId, dailies, { weekly: 'w_play20', date: CLOCK });
const FIRST_WIN = { label: 'First win of the day', coins: 5, bonus: true };

const api = async (method, path, body) => {
  const res = await handleFetch(router, new Request('http://t' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  }));
  return { status: res.status, json: await res.json() };
};

// A fake client: attaches a transport to the hub and records every frame it receives.
function connect() {
  const frames = [];
  const conn = io.attach({ send: t => frames.push(JSON.parse(t)), close() {} });
  const send = (t, ...d) => conn.receive(JSON.stringify({ t, d }));
  const waitFor = async (t, pred = () => true) => {
    for (let i = 0; i < 200; i++) {
      const f = frames.find(x => x.t === t && pred(x.d[0]));
      if (f) return f.d[0];
      await new Promise(r => setTimeout(r, 10));
    }
    throw new Error(`never received ${t}: ` + JSON.stringify(frames).slice(0,800));
  };
  // The device goes away (a closed tab): the server logs the account out of this socket
  const close = () => conn.closed();
  return { frames, send, waitFor, close };
}

async function loggedInClient(username, password = 'secret1') {
  await api('POST', '/api/register', { username, password: 'secret1' });
  const login = await api('POST', '/api/login', { username, password });
  const client = connect();
  client.send('authenticate', { userId: login.json.user.id, token: login.json.token });
  return client;
}

test('register and login over the router', async () => {
  const reg = await api('POST', '/api/register', { username: 'alice1', password: 'secret1' });
  assert.equal(reg.json.success, true);
  const login = await api('POST', '/api/login', { username: 'alice1', password: 'secret1' });
  assert.equal(login.json.success, true);
  assert.ok(login.json.token);
  assert.ok(login.json.user.id);
});

test('register saves a capital first letter; login takes any capitals; admin names are refused', async () => {
  const reg = await api('POST', '/api/register', { username: 'carla7', password: 'secret1' });
  assert.equal(reg.json.user.username, 'Carla7');
  const login = await api('POST', '/api/login', { username: 'CARLA7', password: 'secret1' });
  assert.equal(login.json.success, true);
  assert.equal(login.json.user.username, 'Carla7');
  const admin = await api('POST', '/api/register', { username: 'admin42', password: 'secret1' });
  assert.equal(admin.json.success, false);
});

test('a socket authenticates with its login token', async () => {
  const client = await loggedInClient('bob123');
  await client.waitFor('authentication-success');
});

test('two authenticated sockets joining a draft land in the same game', async () => {
  // Draft mode unlocks at level 3, so use two level-10 admin accounts
  const a = await loggedInClient('Admin2', 'pw123456');
  const b = await loggedInClient('Admin3', 'pw123456');
  await a.waitFor('authentication-success');
  await b.waitFor('authentication-success');
  a.send('join-game', { name: 'Carol', mode: 'draft' });
  b.send('join-game', { name: 'Dave', mode: 'draft' });
  const ra = await a.waitFor('join-result', r => r.gameId);
  const rb = await b.waitFor('join-result', r => r.gameId);
  assert.ok(ra.gameId);
  assert.equal(ra.gameId, rb.gameId);
});

test('admin accounts exist with the configured password', async () => {
  const login = await api('POST', '/api/login', { username: 'Admin1', password: 'pw123456' });
  assert.equal(login.json.success, true);
});

test('unknown routes return 404', async () => {
  const res = await api('GET', '/api/nope');
  assert.equal(res.status, 404);
});

test('ADMIN_PASSWORD updates existing admin accounts on the next start', async () => {
  const fresh = await createTestDatabase();
  const boot = async (env) => {
    const h = createHub();
    const r = createRouter();
    const s = await createGameServer({ io: h, router: r, database: fresh.database, env });
    const login = async (u, p) => {
      const res = await handleFetch(r, new Request('http://t/api/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }),
      }));
      return res.json();
    };
    return { s, login };
  };
  try {
    const first = await boot({});
    assert.notEqual((await first.login('Admin1', 'newpw-123')).success, true);
    first.s.stop();
    const second = await boot({ ADMIN_PASSWORD: 'newpw-123' });
    assert.equal((await second.login('Admin1', 'newpw-123')).success, true);
    second.s.stop();
  } finally {
    await fresh.cleanup();
  }
});

test('ADMIN_PASSWORD sync does not touch a normal player named like an admin', async () => {
  const fresh = await createTestDatabase();
  try {
    await fresh.database.createUser('Admin42', 'userpw-123');
    const r = createRouter();
    const s = await createGameServer({ io: createHub(), router: r, database: fresh.database, env: { ADMIN_PASSWORD: 'adminpw-123' } });
    const login = async (p) => (await handleFetch(r, new Request('http://t/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'Admin42', password: p }),
    }))).json();
    assert.equal((await login('userpw-123')).success, true);
    assert.notEqual((await login('adminpw-123')).success, true);
    s.stop();
  } finally {
    await fresh.cleanup();
  }
});

// The tutorial bot acts through the same rules as a player, so it must focus an enemy before acting
test('the tutorial bot focuses, acts and ends its turn', { timeout: 20000 }, async () => {
  const c = connect();
  const waitLong = async (t, pred = () => true) => {
    for (let i = 0; i < 1000; i++) {
      const f = c.frames.find(x => x.t === t && pred(x.d[0]));
      if (f) return f.d[0];
      await new Promise(r => setTimeout(r, 10));
    }
    throw new Error(`never received ${t}`);
  };
  c.send('join-tutorial', { name: 'Learner' });
  await waitLong('game-start');
  c.send('roll-initiative');
  await waitLong('initiative-rolled');
  c.send('choose-turn-order', { goFirst: false }); // the bot goes first
  await waitLong('battle-start');
  c.send('tutorial-continue', { hold: 'intro' });

  const focused = await waitLong('target-selected');
  assert.equal(focused.success, true);
  const acted = await waitLong('attack-result', r => r.success);
  assert.equal(acted.target, focused.selectedTarget, 'the bot acts on its focus');
  // The battle event names the acting hero, and the ability for an ability
  assert.equal(typeof acted.battleEvent.actor.name, 'string');
  assert.equal('abilityName' in acted.battleEvent, false, 'an attack has no abilityName');
  const cast = c.frames.find(x => x.t === 'ability-result' && x.d[0].success);
  if (cast) {
    assert.equal(cast.d[0].battleEvent.actor.name, acted.battleEvent.actor.name);
    assert.equal(typeof cast.d[0].battleEvent.abilityName, 'string');
  }
  c.send('tutorial-continue', { hold: 'log' });
  // The bot also waits for the site to report the attack's animations finished
  c.send('tutorial-continue', { hold: 'anim' });
  const ended = await waitLong('turn-ended');
  assert.equal(ended.success, true);
  c.send('tutorial-skip');
});

test('toggling a favourite acts on the logged-in user, not the body\'s userId', async () => {
  const loginAs = async (username) => {
    await api('POST', '/api/register', { username, password: 'secret1' });
    return (await api('POST', '/api/login', { username, password: 'secret1' })).json;
  };
  const a = await loginAs('favA1');
  const b = await loginAs('favB1');
  const toggle = async (token, body) => {
    const res = await handleFetch(router, new Request('http://t/api/toggle-favorite-hero', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
    }));
    return { status: res.status, json: await res.json() };
  };

  await toggle(a.token, { userId: b.user.id, heroName: 'Fighter' });
  assert.deepEqual(await testDb.database.getFavoriteHeroes(b.user.id), [], "B's favourites are untouched");

  const own = await toggle(a.token, { heroName: 'Fighter' });
  assert.equal(own.status, 200);
  assert.deepEqual(await testDb.database.getFavoriteHeroes(a.user.id), ['Fighter']);

  const missing = await toggle(a.token, {});
  assert.equal(missing.status, 400);
  assert.equal(missing.json.message, 'Hero name is required');
});

test('a player who surrenders at once gets no XP and no coins; the winner gets 10 XP and 3 coins', async () => {
  const quitter = await loggedInClient('quitA1');
  const stayer = await loggedInClient('stayB1');
  await quitter.waitFor('authentication-success');
  const { userId: stayerId } = await stayer.waitFor('authentication-success');
  await presetUnfinishable(stayerId);
  quitter.send('join-game', { name: 'Quinn', mode: 'random' });
  stayer.send('join-game', { name: 'Sam', mode: 'random' });
  // Random mode goes straight to battle
  await quitter.waitFor('game-start', s => s.gameState && s.gameState.phase === 'battle');

  quitter.send('surrender-game');
  const won = await stayer.waitFor('victory-points-update');
  const quit = await quitter.waitFor('victory-points-update');
  const xp = await stayer.waitFor('xp-update');
  await new Promise(r => setTimeout(r, 100));

  assert.equal(won.pointsAwarded, 3);
  assert.equal(won.victoryPointsGained, 8);
  assert.deepEqual(won.lines, [{ label: 'Win by surrender', coins: 3, bonus: false }, FIRST_WIN]);
  assert.equal(won.newVictoryPoints - won.oldVictoryPoints, 8);
  assert.match(won.message, /coins/);
  assert.equal(xp.xpGained, 10);
  assert.deepEqual(quit.lines, []);
  assert.equal(quit.victoryPointsGained, 0);
  assert.equal(quit.newVictoryPoints, quit.oldVictoryPoints);
  assert.equal(quitter.frames.some(f => f.t === 'xp-update'), false, 'no XP for quitting at once');
});

test('a winner who levels up gets the XP first, then a coin update with battle and level-up coins', async () => {
  const setXP = (id, xp) => new Promise((resolve, reject) => testDb.database.db.run(
    'UPDATE player_stats SET xp = ?, level = 1 WHERE user_id = ?', [xp, id], e => (e ? reject(e) : resolve())));
  // The level-up coins the server pays today, measured on a spare account (25 XP takes level 1 to 2)
  await api('POST', '/api/register', { username: 'probeL1', password: 'secret1' });
  const probe = (await api('POST', '/api/login', { username: 'probeL1', password: 'secret1' })).json.user.id;
  const levelUpCoins = (await testDb.database.updatePlayerXP(probe, 25)).vpGained;
  assert.ok(levelUpCoins > 0);

  const quitter = await loggedInClient('quitL1');
  const winner = await loggedInClient('winL1');
  await quitter.waitFor('authentication-success');
  const { userId: winnerId } = await winner.waitFor('authentication-success');
  await setXP(winnerId, 20); // level 1 needs 25: the 10 win XP levels up
  await presetUnfinishable(winnerId);
  quitter.send('join-game', { name: 'Quinn', mode: 'random' });
  winner.send('join-game', { name: 'Wren', mode: 'random' });
  await quitter.waitFor('game-start', s => s.gameState && s.gameState.phase === 'battle');

  quitter.send('surrender-game');
  const coins = await winner.waitFor('victory-points-update');
  const xp = await winner.waitFor('xp-update');
  assert.equal(xp.leveledUp, true);
  assert.equal(xp.newLevel, 2);
  const order = winner.frames.map(f => f.t).filter(t => t === 'xp-update' || t === 'victory-points-update');
  assert.deepEqual(order, ['xp-update', 'victory-points-update'], 'the coin update comes last');

  assert.equal(coins.pointsAwarded, 3, 'battle coins: random win by surrender');
  assert.equal(coins.victoryPointsGained, 3 + 5 + levelUpCoins, 'battle, first win of the day and level-up coins');
  assert.deepEqual(coins.lines, [{ label: 'Win by surrender', coins: 3, bonus: false }, FIRST_WIN]);
  assert.equal(coins.newVictoryPoints - coins.oldVictoryPoints, 3 + 5 + levelUpCoins);
  await new Promise(r => setTimeout(r, 300));
  const balance = (await api('GET', `/api/user/${winnerId}`)).json.user.victory_points;
  assert.equal(coins.newVictoryPoints, balance);
  assert.equal(coins.totalVictoryPoints, balance);
});

test('a new account that skips the tutorial lands at level 2 with 80 coins', async () => {
  const c = await loggedInClient('skipT1');
  const { userId } = await c.waitFor('authentication-success');
  c.send('join-tutorial', { name: 'Skipper' });
  await c.waitFor('join-result', r => r.gameId);
  c.send('tutorial-skip');
  const skipped = await c.waitFor('tutorial-skipped');
  assert.equal(skipped.newLevel, 2);
  assert.equal(skipped.newVictoryPoints, 80);
  const user = (await api('GET', `/api/user/${userId}`)).json.user;
  assert.equal(user.level, 2);
  assert.equal(user.victory_points, 80);
});

test('two tutorial skips for one new account at the same time pay the reward once', async () => {
  const a = await loggedInClient('skipT2');
  const { userId } = await a.waitFor('authentication-success');
  const b = connect(); // a second tab, seated in a tutorial for the same account
  a.send('join-tutorial', { name: 'Skipper' });
  b.send('join-tutorial', { name: 'Skipper' });
  await a.waitFor('join-result', r => r.gameId);
  const { gameId } = await b.waitFor('join-result', r => r.gameId);
  server.gameManager.games.get(gameId).tutorial.userId = userId;
  a.send('tutorial-skip');
  b.send('tutorial-skip');
  await a.waitFor('tutorial-skipped').catch(() => b.waitFor('tutorial-skipped'));
  await new Promise(r => setTimeout(r, 300));
  const user = (await api('GET', `/api/user/${userId}`)).json.user;
  assert.equal(user.level, 2);
  assert.equal(user.victory_points, 80);
  const skips = [...a.frames, ...b.frames].filter(f => f.t === 'tutorial-skipped');
  assert.equal(skips.length, 1, 'only the claim that won reports a reward');
});

test('a friend room with an empty or blank name is refused', async () => {
  const c = await loggedInClient('roomE1');
  await c.waitFor('authentication-success');
  for (const roomName of ['', '   ', undefined, 42]) {
    c.frames.length = 0;
    c.send('create-friendly-room', { roomName, playerName: 'Eve' });
    const reply = await c.waitFor('friendly-room-created');
    assert.equal(reply.success, false, `refuses ${JSON.stringify(roomName)}`);
    assert.equal(typeof reply.message, 'string');
  }
});

// Two new accounts in a friend room, put straight into battle with set teams
async function friendBattle(tag) {
  const host = await loggedInClient(`host${tag}`);
  const guest = await loggedInClient(`gst${tag}`);
  const { userId: hostId } = await host.waitFor('authentication-success');
  const { userId: guestId } = await guest.waitFor('authentication-success');
  host.send('create-friendly-room', { roomName: `room-${tag}`, playerName: 'Hana' });
  await host.waitFor('friendly-room-created', r => r.success);
  guest.send('join-friendly-room', { roomName: `room-${tag}`, playerName: 'Gus' });
  const { gameId } = await guest.waitFor('friendly-room-joined', r => r.success);
  const gm = server.gameManager;
  const game = gm.games.get(gameId);
  [['Fighter', 'Cleric', 'Monk'], ['Wizard', 'Silencer', 'Warden']].forEach((names, i) => {
    game.players[i].team = names.map(n => gm.resetHeroToOriginalState(gm.allHeroes.find(h => h.name === n)));
  });
  game.phase = 'battle';
  const guestIndex = game.players.findIndex(p => p.userId === guestId);
  return { host, guest, hostId, guestId, game, guestIndex };
}
const standingOf = async id => {
  const user = (await api('GET', `/api/user/${id}`)).json.user;
  return { xp: user.xp, coins: user.victory_points };
};

const coinUpdates = c => c.frames.filter(f => f.t === 'victory-points-update').map(f => f.d[0]);

for (const how of ['surrender', 'disconnect']) {
  test(`a friend who quits at once: nobody gets coins or XP (${how})`, async () => {
    const { host, guest, hostId, guestId, game, guestIndex } = await friendBattle(`Q1${how[0]}`);
    if (how === 'surrender') {
      guest.send('surrender-game');
    } else {
      const seat = game.players[guestIndex];
      seat.connected = false;
      await server.gameManager.finishDisconnectedGame(game, seat.id);
    }
    await host.waitFor('victory-points-update');
    await new Promise(r => setTimeout(r, 300));
    assert.deepEqual(await standingOf(hostId), { xp: 0, coins: 0 });
    assert.deepEqual(await standingOf(guestId), { xp: 0, coins: 0 });
    for (const c of [host, guest]) assert.equal(c.frames.some(f => f.t === 'xp-update'), false);
    // The winner gets a +0 update so their end screen settles; the quitter too, if still connected
    const clients = how === 'surrender' ? [host, guest] : [host];
    for (const c of clients) {
      const updates = coinUpdates(c);
      assert.equal(updates.length, 1);
      assert.equal(updates[0].pointsAwarded, 0);
      assert.equal(updates[0].victoryPointsGained, 0);
      assert.match(updates[0].message, /coins/);
    }
  });
}

test('a friend-room surrender after losing a hero pays 10 and 5 XP, then 3 and 2 coins', async () => {
  const { host, guest, hostId, guestId, game, guestIndex } = await friendBattle('Q2');
  game.players[guestIndex].team[0].currentHP = 0;
  guest.send('surrender-game');
  const won = await host.waitFor('xp-update');
  const lost = await guest.waitFor('xp-update');
  const wonCoins = await host.waitFor('victory-points-update');
  const lostCoins = await guest.waitFor('victory-points-update');
  await new Promise(r => setTimeout(r, 300));
  assert.equal(won.xpGained, 10);
  assert.equal(lost.xpGained, 5);
  assert.equal(wonCoins.pointsAwarded, 3);
  assert.equal(lostCoins.pointsAwarded, 2);
  for (const c of [host, guest]) {
    const order = c.frames.map(f => f.t).filter(t => t === 'xp-update' || t === 'victory-points-update');
    assert.deepEqual(order, ['xp-update', 'victory-points-update']);
  }
  assert.deepEqual(await standingOf(hostId), { xp: 10, coins: 3 });
  assert.deepEqual(await standingOf(guestId), { xp: 5, coins: 2 });
});

test('a friend-room winner who levels up gets xp-update, then one coin update with battle coins plus level-up coins', async () => {
  const run = (sql, params) => new Promise((resolve, reject) => testDb.database.db.run(sql, params, e => (e ? reject(e) : resolve())));
  const { host, guest, hostId, game, guestIndex } = await friendBattle('Q3');
  // The host is 10 XP short of level 2 (25 XP) and holds 30 coins
  await testDb.database.getPlayerStats(hostId);
  await run('UPDATE player_stats SET level = 1, xp = 15 WHERE user_id = ?', [hostId]);
  await run('UPDATE users SET victory_points = 30 WHERE id = ?', [hostId]);
  game.players[guestIndex].team[0].currentHP = 0;
  guest.send('surrender-game');
  const coins = await host.waitFor('victory-points-update');
  await guest.waitFor('victory-points-update');
  await new Promise(r => setTimeout(r, 300));

  const sent = host.frames.map(f => f.t).filter(t => t === 'xp-update' || t === 'victory-points-update');
  assert.deepEqual(sent, ['xp-update', 'victory-points-update']);
  assert.equal(host.frames.find(f => f.t === 'xp-update').d[0].leveledUp, true);
  assert.equal(coins.pointsAwarded, 3);
  assert.equal(coins.victoryPointsGained, 3 + 20);
  assert.equal(coins.oldVictoryPoints, 30);
  assert.equal(coins.newVictoryPoints, 53);
  assert.equal(coins.totalVictoryPoints, 53);
  assert.deepEqual(await standingOf(hostId), { xp: 0, coins: 53 });
});

test('friendly wins still do not count toward quests', async () => {
  const { host, guest, hostId, game, guestIndex } = await friendBattle('Q4');
  game.players[guestIndex].team[0].currentHP = 0;
  guest.send('surrender-game');
  await host.waitFor('victory-points-update');
  await new Promise(r => setTimeout(r, 300));
  assert.equal(host.frames.some(f => f.t === 'quests-update'), false);
  const all = sql => new Promise((resolve, reject) => testDb.database.db.all(
    sql, [hostId], (e, r) => (e ? reject(e) : resolve(r))));
  assert.deepEqual(await all('SELECT * FROM player_quests WHERE user_id = ? AND progress > 0'), []);
  assert.deepEqual(await all('SELECT * FROM pending_reveals WHERE user_id = ?'), []);
});

test('the third win in a row shows "3 wins in a row +2"', async () => {
  const winner = await loggedInClient('streakW1');
  const { userId: winnerId } = await winner.waitFor('authentication-success');
  // No wins quest: three surrender wins (no hits) finish none of these, so no quest coins or XP
  await presetUnfinishable(winnerId, NO_WIN_QUEST);
  const updates = [];
  for (let round = 1; round <= 3; round++) {
    const quitter = await loggedInClient(`streakQ${round}`);
    await quitter.waitFor('authentication-success');
    winner.frames.length = 0;
    quitter.send('join-game', { name: 'Quinn', mode: 'random' });
    winner.send('join-game', { name: 'Wren', mode: 'random' });
    await quitter.waitFor('game-start', s => s.gameState && s.gameState.phase === 'battle');
    quitter.send('surrender-game');
    updates.push(await winner.waitFor('victory-points-update'));
    await new Promise(r => setTimeout(r, 100));
    winner.send('return-to-lobby');
    await winner.waitFor('returned-to-lobby');
  }
  const surrenderWin = { label: 'Win by surrender', coins: 3, bonus: false };
  assert.deepEqual(updates[0].lines, [surrenderWin, FIRST_WIN]);
  assert.deepEqual(updates[1].lines, [surrenderWin], 'two in a row pays no streak coins yet');
  assert.deepEqual(updates[2].lines, [surrenderWin, { label: '3 wins in a row', coins: 2, bonus: true }]);
  assert.equal(updates[2].pointsAwarded, 3);
  // XP goes 10, 20, then 30: the third win takes level 1 to 2 (25 XP), so its gain holds the 20 level-up coins
  const xp = winner.frames.find(f => f.t === 'xp-update').d[0];
  assert.equal(xp.leveledUp, true);
  assert.equal(xp.newLevel, 2);
  assert.equal(updates[2].victoryPointsGained, 3 + 2 + 20);
  assert.equal(updates[2].newVictoryPoints - updates[2].oldVictoryPoints, 3 + 2 + 20);
  assert.equal((await testDb.database.getPlayerStats(winnerId)).win_streak, 3);
});

// Two logged-in accounts with every hero, each inside a paid Survival run, matched against each other.
// Resolves { a, b, aId, bId, game } once the match has started (a is Lou, b is Wren).
async function survivalMatch(tag, setup = async () => {}) {
  const run = (sql, params) => new Promise((resolve, reject) => testDb.database.db.run(sql, params, e => (e ? reject(e) : resolve())));
  const allHeroes = JSON.stringify(require('../heros.json').filter(h => !h.disabled).map(h => h.name));
  const a = await loggedInClient(`survA${tag}`);
  const b = await loggedInClient(`survB${tag}`);
  const { userId: aId } = await a.waitFor('authentication-success');
  const { userId: bId } = await b.waitFor('authentication-success');
  for (const id of [aId, bId]) {
    await run('UPDATE users SET available_heroes = ? WHERE id = ?', [allHeroes, id]);
    await testDb.database.setSurvivalPaid(id, true);
  }
  await setup(aId, bId);
  const team = names => names.map(name => ({ name }));
  a.send('join-survival-game', { name: 'Lou', team: team(['Barbarian', 'Ranger', 'Assassin']) });
  await a.waitFor('join-result', r => r.waiting);
  b.send('join-survival-game', { name: 'Wren', team: team(['Druid', 'Paladin', 'Monk']) });
  const start = await b.waitFor('game-start');
  const game = server.gameManager.games.get(start.gameState.id);
  assert.equal(game.mode, 'survival');
  game.phase = 'battle'; // Survival starts at the initiative roll; surrender needs the battle
  return { a, b, aId, bId, game };
}

test('a Survival match win pays no bonus coins, leaves the streak alone and gives battle XP to both', async () => {
  const { a: quitter, b: winner, bId: winnerId, game } = await survivalMatch('Win1', async (aId, bId) => {
    await presetUnfinishable(bId);
    await presetUnfinishable(aId);
    await testDb.database.getPlayerStats(bId);
    await testDb.database.setWinStreak(bId, 2);
  });
  const balanceBefore = (await testDb.database.getUserById(winnerId)).victory_points;
  // A hero down first, so the surrender is a real loss (a quit before any hero falls pays no XP)
  game.players.find(p => p.name === 'Lou').team[0].currentHP = 0;
  quitter.send('surrender-game');

  const won = await winner.waitFor('survival-state-update');
  const lost = await quitter.waitFor('survival-state-update');
  await new Promise(r => setTimeout(r, 100));
  assert.equal(won.type, 'win');
  assert.equal(won.runEnded, false);
  assert.equal(won.state.wins, 1);
  assert.equal(won.xp.xpGained, 10);
  assert.equal('victoryPoints' in won, false);
  assert.equal(lost.type, 'loss');
  assert.equal(lost.state.losses, 1);
  assert.equal(lost.xp.xpGained, 5);
  // The lobby counters hear about the XP too
  assert.equal(winner.frames.find(f => f.t === 'xp-update').d[0].xpGained, 10);
  assert.equal(quitter.frames.find(f => f.t === 'xp-update').d[0].xpGained, 5);
  assert.equal((await testDb.database.getPlayerStats(winnerId)).xp, 10);
  for (const c of [winner, quitter]) {
    assert.equal(c.frames.some(f => f.t === 'victory-points-update' && f.d[0].type === 'survival_bonus'), false);
  }
  assert.equal((await testDb.database.getUserById(winnerId)).victory_points, balanceBefore, 'no first-win or streak coins');
  assert.equal((await testDb.database.getPlayerStats(winnerId)).win_streak, 2);
});

test('a Survival tie changes neither run and gives each player 10 XP', async () => {
  const { a, b, aId, bId, game } = await survivalMatch('Tie1', async (aId, bId) => {
    await testDb.database.updateSurvivalState(aId, 2, 1, ['Knight']);
    await testDb.database.updateSurvivalState(bId, 0, 2, []);
    for (const id of [aId, bId]) await presetUnfinishable(id);
  });
  // The move that ended the battle took every hero on both sides: stand in for it with an end of turn that
  // finds both teams down (the tie is decided by the turn order, as in a real battle)
  game.players.forEach(p => p.team.forEach(h => { h.currentHP = 0; }));
  const gm = server.gameManager;
  // A socket's cached run that fell behind: the tie reports the run saved on the account
  const louId = game.players.find(p => p.name === 'Lou').id;
  gm.survivalStates.set(louId, { ...gm.survivalStates.get(louId), wins: 0, losses: 0, usedHeroes: [] });
  const endTurn = gm.endTurn;
  gm.endTurn = function () {
    this.getCurrentTurnInfo(game);
    return { success: true, gameId: game.id, gameState: this.getFullGameState(game) };
  };
  let tieA, tieB;
  try {
    a.send('end-turn');
    tieA = await a.waitFor('survival-state-update');
    tieB = await b.waitFor('survival-state-update');
  } finally {
    gm.endTurn = endTurn;
  }
  assert.equal(game.winner, 'TIE');
  await new Promise(r => setTimeout(r, 100));
  for (const tie of [tieA, tieB]) {
    assert.equal(tie.type, 'tie');
    assert.equal(tie.runEnded, false);
    assert.equal(tie.settlement, undefined);
    assert.equal('stale' in tie, false, 'a result that counts is not stale');
    assert.equal(tie.xp.xpGained, 10);
  }
  assert.equal(tieA.state.wins, 2);
  assert.equal(tieA.state.losses, 1);
  assert.deepEqual(tieA.state.usedHeroes, ['Knight']);
  assert.equal(tieB.state.losses, 2, 'a tie on the last life is no loss');
  const savedA = await testDb.database.getUserById(aId);
  const savedB = await testDb.database.getUserById(bId);
  assert.equal(savedA.survival_wins, 2);
  assert.equal(savedA.survival_losses, 1);
  assert.equal(savedB.survival_losses, 2);
  assert.equal(!!savedB.survival_paid, true, 'the run goes on');
  assert.equal(a.frames.filter(f => f.t === 'survival-state-update').length, 1);
  assert.equal(a.frames.find(f => f.t === 'xp-update').d[0].xpGained, 10);
});

test('a Survival result for an older run does not count, but still pays its battle XP', async () => {
  const { a: quitter, b: winner, bId: winnerId, game } = await survivalMatch('Stale1', async (aId, bId) => {
    await testDb.database.updateSurvivalState(bId, 6, 0, []);
    for (const id of [aId, bId]) await presetUnfinishable(id);
  });
  // The winner's seat was made for a run that has since been settled and replaced
  const seat = game.players.find(p => p.name === 'Wren');
  seat.survivalRun = seat.survivalRun - 1;
  game.players.find(p => p.name === 'Lou').team[0].currentHP = 0;
  quitter.send('surrender-game');

  const won = await winner.waitFor('survival-state-update');
  await new Promise(r => setTimeout(r, 100));
  assert.equal(won.type, 'win');
  assert.equal(won.runEnded, false);
  assert.equal(won.settlement, undefined);
  assert.equal(won.stale, true, 'the site plays no banner for it');
  assert.equal(won.state.wins, 6, 'the saved run, unchanged');
  assert.equal('stale' in won.state, false);
  assert.equal(won.xp.xpGained, 10);
  assert.equal(winner.frames.some(f => f.t === 'victory-points-update'), false);
  assert.equal((await testDb.database.getUserById(winnerId)).survival_wins, 6);
});

test('leaving a Survival battle for the lobby is a surrender: one result and battle XP each, and the win counts', async () => {
  const { a: leaver, b: stayer, aId, bId, game } = await survivalMatch('Lobby1', async (aId, bId) => {
    for (const id of [aId, bId]) await presetUnfinishable(id);
  });
  game.players.find(p => p.name === 'Lou').team[0].currentHP = 0;
  // The site sends both, one after the other
  leaver.send('surrender-game');
  leaver.send('return-to-lobby');

  const won = await stayer.waitFor('survival-state-update');
  const lost = await leaver.waitFor('survival-state-update');
  await leaver.waitFor('returned-to-lobby');
  await new Promise(r => setTimeout(r, 150));
  assert.equal(won.type, 'win');
  assert.equal(won.xp.xpGained, 10);
  assert.equal(won.state.wins, 1);
  assert.equal(lost.type, 'loss');
  assert.equal(lost.xp.xpGained, 5);
  assert.equal(lost.state.losses, 1);
  for (const c of [stayer, leaver]) {
    assert.equal(c.frames.filter(f => f.t === 'survival-state-update').length, 1);
    assert.equal(c.frames.filter(f => f.t === 'xp-update').length, 1);
  }
  assert.equal((await testDb.database.getUserById(bId)).survival_wins, 1);
  assert.equal((await testDb.database.getUserById(aId)).survival_losses, 1);
});

test('return to lobby alone mid-battle forfeits the match', async () => {
  const { a: leaver, b: stayer, aId, bId, game } = await survivalMatch('Lobby2', async (aId, bId) => {
    for (const id of [aId, bId]) await presetUnfinishable(id);
  });
  game.players.find(p => p.name === 'Lou').team[0].currentHP = 0;
  leaver.send('return-to-lobby');

  const won = await stayer.waitFor('survival-state-update');
  const lost = await leaver.waitFor('survival-state-update');
  assert.equal(won.type, 'win');
  assert.equal(won.xp.xpGained, 10);
  assert.equal(lost.type, 'loss');
  assert.equal(lost.xp.xpGained, 5);
  assert.equal(game.winner, game.players.find(p => p.name === 'Wren').id);
  assert.equal((await testDb.database.getUserById(bId)).survival_wins, 1);
  assert.equal((await testDb.database.getUserById(aId)).survival_losses, 1);
});

test('leaving a Survival match before the battle on the last life quits early and settles the run', async () => {
  const { a: leaver, b: stayer, aId, game } = await survivalMatch('Lobby3', async (aId, bId) => {
    await testDb.database.updateSurvivalState(aId, 3, 2, []);
    for (const id of [aId, bId]) await presetUnfinishable(id);
  });
  game.phase = 'initiative'; // no hero of theirs is down: leaving now is quitting early
  leaver.send('return-to-lobby');

  const won = await stayer.waitFor('survival-state-update');
  const lost = await leaver.waitFor('survival-state-update');
  await leaver.waitFor('returned-to-lobby');
  await new Promise(r => setTimeout(r, 100));
  assert.equal(won.type, 'win');
  assert.equal(won.xp.xpGained, 10);
  assert.equal(lost.type, 'loss');
  assert.equal(lost.xp.xpGained, 0);
  assert.equal(leaver.frames.some(f => f.t === 'xp-update'), false, 'no XP, so no XP message');
  assert.equal(lost.runEnded, true);
  assert.equal(lost.settlement.coins, 20);
  const prize = await leaver.waitFor('victory-points-update', v => v.type === 'survival_prize');
  assert.equal(prize.totalVictoryPoints, (await testDb.database.getUserById(aId)).victory_points);
  assert.equal((await testDb.database.getUserById(aId)).survival_paid, false);
});

test('a Survival match that ends both runs pays each run once, the winner two packs, and still finishes quests', async () => {
  const { dayKey } = require('../progress');
  const run = (sql, params) => new Promise((resolve, reject) => testDb.database.db.run(sql, params, e => (e ? reject(e) : resolve())));
  const allHeroes = JSON.stringify(require('../heros.json').filter(h => !h.disabled).map(h => h.name));
  const loser = await loggedInClient('survRaceL1');
  const winner = await loggedInClient('survRaceW1');
  const { userId: loserId } = await loser.waitFor('authentication-success');
  const { userId: winnerId } = await winner.waitFor('authentication-success');
  for (const id of [loserId, winnerId]) await run('UPDATE users SET available_heroes = ? WHERE id = ?', [allHeroes, id]);
  // The winner is on 6 wins (this win is the 7th, which ends the run) and has "Win 1 battle" today
  await testDb.database.updateSurvivalState(winnerId, 6, 0, []);
  await testDb.database.setSurvivalPaid(winnerId, true);
  await presetQuests(testDb.database, winnerId, ['d_win1', 'd_draft2', 'd_crit2'], { weekly: 'w_play20', date: CLOCK });
  // The loser is on 2 wins and 2 losses (this loss is the 3rd) and is one battle short of "Play 3 battles"
  await testDb.database.updateSurvivalState(loserId, 2, 2, []);
  await testDb.database.setSurvivalPaid(loserId, true);
  await presetQuests(testDb.database, loserId, ['d_play3', 'd_win2', 'd_crit2'], { weekly: 'w_play20', date: CLOCK });
  await testDb.database.saveQuestProgress(loserId, 'd_play3', dayKey(CLOCK), 2, false);
  // questCoins below counts level-up coins from level 1
  for (const id of [loserId, winnerId]) assert.equal((await testDb.database.getPlayerStats(id)).level, 1);
  const coinsOf = async id => (await testDb.database.getUserById(id)).victory_points;
  const before = { winner: await coinsOf(winnerId), loser: await coinsOf(loserId) };

  const team = names => names.map(name => ({ name }));
  loser.send('join-survival-game', { name: 'Lou', team: team(['Barbarian', 'Ranger', 'Assassin']) });
  await loser.waitFor('join-result', r => r.waiting);
  winner.send('join-survival-game', { name: 'Wren', team: team(['Druid', 'Paladin', 'Monk']) });
  const start = await winner.waitFor('game-start');
  const game = server.gameManager.games.get(start.gameState.id);
  game.phase = 'battle';
  // A hero down first, so the surrender is a real loss (a quit before any hero falls moves no quest)
  game.players.find(p => p.name === 'Lou').team[0].currentHP = 0;
  loser.send('surrender-game');

  const winnerEnd = await winner.waitFor('survival-state-update');
  const loserEnd = await loser.waitFor('survival-state-update');
  assert.equal(winnerEnd.runEnded, true);
  assert.equal(loserEnd.runEnded, true);
  const winnerQuests = await winner.waitFor('quests-update');
  const loserQuests = await loser.waitFor('quests-update');
  const winQuest = winnerQuests.daily.find(q => q.id === 'd_win1');
  const playQuest = loserQuests.daily.find(q => q.id === 'd_play3');
  assert.equal(winQuest.completed, true);
  assert.equal(playQuest.completed, true);
  await new Promise(r => setTimeout(r, 100));

  // What the socket messages carry: battle XP, the settlement and the balance after the prize
  assert.equal(winnerEnd.type, 'win');
  assert.equal(winnerEnd.xp.xpGained, 10);
  assert.equal(winnerEnd.settlement.coins, 80);
  assert.equal(winnerEnd.settlement.packs.length, 2);
  assert.ok(winnerEnd.settlement.packs.every(card => card.holo && card.hero && card.hero.name === card.name));
  assert.equal(loserEnd.type, 'loss');
  assert.equal(loserEnd.xp.xpGained, 5);
  assert.equal(loserEnd.settlement.coins, 10);
  assert.equal(loserEnd.settlement.packs.length, 0);
  const prizeW = await winner.waitFor('victory-points-update', v => v.type === 'survival_prize');
  const prizeL = await loser.waitFor('victory-points-update', v => v.type === 'survival_prize');
  assert.equal(prizeW.pointsAwarded, 80);
  assert.equal(prizeW.totalVictoryPoints, winnerEnd.settlement.newBalance);
  assert.equal(prizeW.newVictoryPoints, winnerEnd.settlement.newBalance);
  assert.equal(prizeL.pointsAwarded, 10);
  assert.equal(prizeL.totalVictoryPoints, loserEnd.settlement.newBalance);
  assert.equal(prizeL.newVictoryPoints, loserEnd.settlement.newBalance);

  // The quests' own coins (and any level-up coins from their XP) come on top of the run prizes.
  const questCoins = async (id, quest) => {
    const stats = await testDb.database.getPlayerStats(id);
    const levelUps = (stats.level - 1) * 20;
    return (quest.coins || quest.reward && quest.reward.coins || 0) + levelUps;
  };
  const w = await testDb.database.getUserById(winnerId);
  const l = await testDb.database.getUserById(loserId);
  assert.equal(w.victory_points - before.winner - await questCoins(winnerId, winQuest), 80, '7-win prize paid once');
  assert.equal(l.victory_points - before.loser - await questCoins(loserId, playQuest), 10, '2-win prize paid once');
  assert.equal(w.holo_heroes.length, 2);
  assert.equal(l.holo_heroes.length, 0);
  assert.equal(w.survival_paid, false);
  assert.equal(l.survival_paid, false);
  assert.equal((await testDb.database.getCounters(winnerId)).perfect_runs, 1);
  // The balance the prize message gave is the account's balance now
  assert.equal(prizeW.totalVictoryPoints, w.victory_points);
  assert.equal(prizeL.totalVictoryPoints, l.victory_points);
});

test('starting a Survival run charges 20 coins, sends the run and the balance, and refuses a second start', async () => {
  const c = await loggedInClient('survStart1');
  const { userId } = await c.waitFor('authentication-success');
  await new Promise((resolve, reject) => testDb.database.db.run('UPDATE users SET victory_points = 50 WHERE id = ?', [userId], e => (e ? reject(e) : resolve())));
  c.send('start-survival-run');
  const started = await c.waitFor('survival-state-update', u => u.type === 'start');
  assert.equal(started.state.paid, true);
  assert.equal(started.state.wins, 0);
  assert.equal(started.runEnded, false);
  const entry = await c.waitFor('victory-points-update', v => v.type === 'survival_entry');
  assert.equal(entry.totalVictoryPoints, 30);
  assert.equal(entry.newVictoryPoints, 30, 'the site reads the balance from newVictoryPoints too');
  c.send('start-survival-run');
  const refused = await c.waitFor('survival-start-failed');
  assert.equal(refused.message, 'Already in a run.');
  assert.equal((await testDb.database.getUserById(userId)).victory_points, 30);
});

test('a Survival start with too few coins is refused with the message', async () => {
  const c = await loggedInClient('survStart2');
  const { userId } = await c.waitFor('authentication-success');
  await new Promise((resolve, reject) => testDb.database.db.run('UPDATE users SET victory_points = 19 WHERE id = ?', [userId], e => (e ? reject(e) : resolve())));
  c.send('start-survival-run');
  assert.equal((await c.waitFor('survival-start-failed')).message, 'Need 20 coins.');
  assert.equal(c.frames.some(f => f.t === 'victory-points-update'), false);
});

test('abandoning a run pays its prize, sends the settlement, and takes the player out of the queue', async () => {
  const run = (sql, params) => new Promise((resolve, reject) => testDb.database.db.run(sql, params, e => (e ? reject(e) : resolve())));
  const allHeroes = JSON.stringify(require('../heros.json').filter(h => !h.disabled).map(h => h.name));
  const c = await loggedInClient('survAbandon1');
  const { userId } = await c.waitFor('authentication-success');
  await run('UPDATE users SET available_heroes = ? WHERE id = ?', [allHeroes, userId]);
  await testDb.database.updateSurvivalState(userId, 3, 1, []);
  await testDb.database.setSurvivalPaid(userId, true);
  c.send('join-survival-game', { name: 'Ada', team: ['Barbarian', 'Ranger', 'Assassin'].map(name => ({ name })) });
  await c.waitFor('join-result', r => r.waiting);
  const socketId = server.gameManager.survivalQueue.find(p => p.playerName === 'Ada').playerId;

  c.send('reset-survival-state');
  const reset = await c.waitFor('survival-state-update', u => u.type === 'reset');
  assert.equal(reset.runEnded, true);
  assert.equal(reset.settlement.coins, 20);
  assert.equal(reset.state.paid, false);
  assert.equal('victoryPointsAwarded' in reset.state, false);
  const prize = await c.waitFor('victory-points-update', v => v.type === 'survival_prize');
  assert.equal(prize.pointsAwarded, 20);
  assert.equal(prize.totalVictoryPoints, (await testDb.database.getUserById(userId)).victory_points);
  assert.equal(server.gameManager.survivalQueue.some(p => p.playerId === socketId), false);
  await c.waitFor('survival-search-cancelled');
});

test('a finished game whose result is handled twice pays XP once', async () => {
  const quitter = await loggedInClient('twiceA1');
  const winner = await loggedInClient('twiceB1');
  await quitter.waitFor('authentication-success');
  const { userId: winnerId } = await winner.waitFor('authentication-success');
  quitter.send('join-game', { name: 'Quinn', mode: 'random' });
  winner.send('join-game', { name: 'Wren', mode: 'random' });
  await quitter.waitFor('game-start', s => s.gameState && s.gameState.phase === 'battle');

  // The same finished result reaches the completion handler twice
  const gm = server.gameManager;
  const surrender = gm.surrenderGame;
  let first = null;
  gm.surrenderGame = id => first || (first = surrender.call(gm, id));
  try {
    quitter.send('surrender-game');
    quitter.send('surrender-game');
    await winner.waitFor('xp-update');
    await new Promise(r => setTimeout(r, 300));
  } finally {
    gm.surrenderGame = surrender;
  }
  assert.equal(winner.frames.filter(f => f.t === 'xp-update').length, 1);
  assert.equal(winner.frames.filter(f => f.t === 'victory-points-update').length, 1);
  assert.equal(winner.frames.find(f => f.t === 'xp-update').d[0].xpGained, 10);
  assert.equal((await testDb.database.getPlayerStats(winnerId)).total_wins, 1, 'the win is counted once');
});

test('an account with all 41 heroes, 500 coins and level 20 loads unchanged, buys a pack and gains XP', async () => {
  const run = (sql, params) => new Promise((resolve, reject) => testDb.database.db.run(sql, params, e => (e ? reject(e) : resolve())));
  const allHeroes = require('../heros.json').filter(h => !h.disabled).map(h => h.name);
  assert.equal(allHeroes.length, 41);
  const holo = allHeroes.slice(0, 3);
  await api('POST', '/api/register', { username: 'veteran1', password: 'secret1' });
  const id = (await testDb.database.authenticateUser('veteran1', 'secret1')).id;
  // The row as an account from before the shards column holds it: shards left at the column default
  await run('UPDATE users SET available_heroes = ?, holo_heroes = ?, victory_points = 500 WHERE id = ?',
    [JSON.stringify(allHeroes), JSON.stringify(holo), id]);
  await testDb.database.getPlayerStats(id);
  await run('UPDATE player_stats SET level = 20, xp = 475 WHERE user_id = ?', [id]);

  const login = await api('POST', '/api/login', { username: 'veteran1', password: 'secret1' });
  assert.equal(login.json.success, true);
  const user = login.json.user;
  assert.deepEqual([...user.available_heroes].sort(), [...allHeroes].sort());
  assert.deepEqual([...user.holo_heroes].sort(), [...holo].sort());
  assert.equal(user.victory_points, 500);
  assert.equal(user.level, 20);
  assert.equal(user.xp, 475);
  assert.equal(user.shards, 0);
  assert.equal(login.json.levelUpData, undefined, 'nothing pending at login');

  // A pack is random: with every hero owned it can only be a repeat (10 shards), a holographic or an Enchanted
  const res = await handleFetch(router, new Request('http://t/api/shop/purchase-pack', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.json.token}` },
    body: JSON.stringify({ userId: id })
  }));
  const pack = await res.json();
  assert.equal(res.status, 200);
  assert.equal(pack.coinsSpent, 20);
  assert.equal(pack.newVP, 480);
  assert.equal(pack.available_heroes.length, 41, 'no hero added or lost');
  if (pack.card.kind === 'repeat') {
    assert.equal(pack.shardsGained, 10);
    assert.equal(pack.shards, 10);
    assert.equal(pack.holo_heroes.length, 3);
  } else if (pack.card.kind === 'enchanted_upgrade') {
    // Its own 1 in 15 roll: the card is Enchanted (and may be holographic too)
    assert.equal(pack.shardsGained, 0);
    assert.deepEqual(pack.enchanted_heroes, [pack.card.name]);
    assert.equal(pack.holo_heroes.length, pack.card.holo && !holo.includes(pack.card.name) ? 4 : 3);
  } else {
    assert.equal(pack.card.kind, 'holo_upgrade');
    assert.equal(pack.shardsGained, 0);
    assert.equal(pack.shards, 0);
    assert.equal(pack.holo_heroes.length, 4);
    assert.ok(pack.holo_heroes.includes(pack.card.name));
  }

  const xp = await testDb.database.updatePlayerXP(id, 25);
  assert.equal(xp.level, 21);
  assert.equal(xp.xp, 0);
  assert.equal(xp.vpGained, 20);
  const after = (await api('GET', `/api/user/${id}`)).json.user;
  assert.equal(after.level, 21);
  assert.equal(after.victory_points, 500);
  assert.equal(after.available_heroes.length, 41);
  // The pack ran the day-one credit (41 heroes, 3 holographics, level 20): its shards land after the pack reply
  const credited = (await testDb.database.getReveals(id)).reduce((n, r) => n + (r.payload.shards || 0), 0);
  assert.ok(credited > 0);
  assert.equal(after.shards, pack.shards + credited);
});

// ---- Quests, reveals and achievements over the wire ----

// An account logged in over the router: its id and its newest token (a new login replaces the old token)
async function account(username) {
  await api('POST', '/api/register', { username, password: 'secret1' });
  const login = (await api('POST', '/api/login', { username, password: 'secret1' })).json;
  assert.ok(login.user, `login of ${username} failed: ${login.message}`);
  return { id: login.user.id, token: login.token };
}
// A new socket (a device) authenticated as the account
function device({ id, token }) {
  const client = connect();
  client.send('authenticate', { userId: id, token });
  return client;
}
// Asks for the pending reveals and waits for this answer
async function askReveals(client) {
  client.frames.length = 0;
  client.send('get-reveals');
  return client.waitFor('reveals');
}
const runSql = (sql, params) => new Promise((resolve, reject) => testDb.database.db.run(sql, params, e => (e ? reject(e) : resolve())));
const plaque = id => ({ kind: 'achievement', achievementId: id, tab: 'heroes', text: 'A feat', strength: 'hero', step: null,
  stepTarget: null, shards: 60, totalsBefore: { shards: 0 } });

test('get-quests answers three dailies, the weekly, reset times, and the old fields', async () => {
  const c = await loggedInClient('questList1');
  const { userId } = await c.waitFor('authentication-success');
  await presetUnfinishable(userId);
  c.send('get-quests');
  const q = await c.waitFor('quests-update');
  assert.deepEqual(q.daily.map(d => d.id), ['d_draft2', 'd_win2', 'd_crit2']);
  assert.deepEqual(q.daily[1], {
    id: 'd_win2', scope: 'daily', text: 'Win 2 battles', progress: 0, target: 2, completed: false, reward: { coins: 10, xp: 15 },
  });
  assert.equal(q.weekly.id, 'w_play20');
  assert.equal(q.weekly.target, 20);
  assert.equal(q.dailyResetAt, '2026-11-29T00:00:00.000Z');
  assert.equal(q.weeklyResetAt, '2026-11-30T00:00:00.000Z');
  // For pages from before the daily/weekly split
  assert.equal(q.quests.length, 4);
  assert.deepEqual(q.quests.map(x => x.id), ['d_draft2', 'd_win2', 'd_crit2', 'w_play20']);
  // Old pages read the coins as reward.vp: the old list carries both names, the new lists only the new one
  assert.deepEqual(q.quests[1], { ...q.daily[1], reward: { coins: 10, xp: 15, vp: 10 } });
  assert.deepEqual(q.quests[3].reward, { coins: 50, xp: 50, vp: 50 });
  for (const x of q.quests) assert.equal(x.reward.vp, x.reward.coins);
  assert.equal('vp' in q.daily[1].reward, false);
  assert.equal('vp' in q.weekly.reward, false);
  assert.deepEqual(q.completed, []);
});

test('a finished battle sends both players a fresh quest list', async () => {
  const quitter = await loggedInClient('questEndQ1');
  const stayer = await loggedInClient('questEndS1');
  const { userId: quitterId } = await quitter.waitFor('authentication-success');
  const { userId: stayerId } = await stayer.waitFor('authentication-success');
  await presetUnfinishable(quitterId);
  await presetUnfinishable(stayerId);
  quitter.send('join-game', { name: 'Quinn', mode: 'random' });
  stayer.send('join-game', { name: 'Sam', mode: 'random' });
  await quitter.waitFor('game-start', s => s.gameState && s.gameState.phase === 'battle');
  quitter.send('surrender-game');

  const won = await stayer.waitFor('quests-update');
  const quit = await quitter.waitFor('quests-update');
  const progressOf = (list, id) => [...list.daily, list.weekly].find(x => x.id === id).progress;
  assert.equal(progressOf(won, 'd_win2'), 1);
  assert.equal(progressOf(won, 'w_play20'), 1);
  assert.equal(won.quests.length, 4);
  assert.deepEqual(won.completed, []);
  // Quitting before losing a hero moves no quest
  assert.equal(progressOf(quit, 'd_win2'), 0);
  assert.equal(progressOf(quit, 'w_play20'), 0);
});

test('get-reveals sends pending reveals and the account totals', async () => {
  const acct = await account('reveal1');
  const c = device(acct);
  await c.waitFor('authentication-success');
  const revealId = await testDb.database.addReveal(acct.id, 'achievement', null, plaque('h_monk'));
  await testDb.database.getPlayerStats(acct.id);
  await runSql('UPDATE users SET victory_points = 42, shards = 7 WHERE id = ?', [acct.id]);
  await runSql('UPDATE player_stats SET level = 3, xp = 5 WHERE user_id = ?', [acct.id]);

  const answer = await askReveals(c);
  assert.deepEqual(answer.reveals, [{ ...plaque('h_monk'), id: revealId }]);
  assert.deepEqual(answer.totals, { coins: 42, level: 3, xp: 5, shards: 7 });
});

test('reveals-seen deletes them', async () => {
  const acct = await account('reveal2');
  const c = device(acct);
  await c.waitFor('authentication-success');
  const first = await testDb.database.addReveal(acct.id, 'achievement', null, plaque('h_monk'));
  const second = await testDb.database.addReveal(acct.id, 'achievement', null, plaque('h_wizard'));
  assert.deepEqual((await askReveals(c)).reveals.map(r => r.id), [first, second]);

  // Anything but a whole number is ignored
  c.send('reveals-seen', { ids: [first, String(second), null, 1.5, { id: second }] });
  assert.deepEqual((await askReveals(c)).reveals.map(r => r.id), [second]);
  c.send('reveals-seen', { ids: [second] });
  assert.deepEqual((await askReveals(c)).reveals, []);
  assert.deepEqual(await testDb.database.getReveals(acct.id), []);
});

test("reveals-seen cannot delete another account's reveals", async () => {
  const owner = await account('revealOwn1');
  const other = await account('revealThf1');
  const ownerDevice = device(owner);
  const otherDevice = device(other);
  await ownerDevice.waitFor('authentication-success');
  await otherDevice.waitFor('authentication-success');
  const revealId = await testDb.database.addReveal(owner.id, 'achievement', null, plaque('h_monk'));

  // A userId in the message is not believed: only the sender's rows can go
  otherDevice.send('reveals-seen', { ids: [revealId], userId: owner.id });
  assert.deepEqual((await askReveals(otherDevice)).reveals, [], "the owner's reveal is never sent to someone else");
  assert.deepEqual((await testDb.database.getReveals(owner.id)).map(r => r.id), [revealId]);
  assert.deepEqual((await askReveals(ownerDevice)).reveals.map(r => r.id), [revealId]);
});

test('two devices get the same reveals and one "seen" clears both', async () => {
  const phone = await account('revealDev1');
  const phoneDevice = device(phone);
  await phoneDevice.waitFor('authentication-success');
  const revealId = await testDb.database.addReveal(phone.id, 'achievement', null, plaque('h_monk'));
  const onPhone = await askReveals(phoneDevice);

  // The same account on a computer. The server turns away a second login while another device is live,
  // so the phone closes first (one live socket per account)
  phoneDevice.close();
  const computerDevice = device(await account('revealDev1'));
  await computerDevice.waitFor('authentication-success');
  const onComputer = await askReveals(computerDevice);
  assert.deepEqual(onComputer.reveals, onPhone.reveals);
  assert.deepEqual(onComputer.reveals.map(r => r.id), [revealId]);

  computerDevice.send('reveals-seen', { ids: [revealId] });
  assert.deepEqual((await askReveals(computerDevice)).reveals, []);
  // Back on the phone: nothing left to play
  computerDevice.close();
  const phoneAgain = device(await account('revealDev1'));
  await phoneAgain.waitFor('authentication-success');
  assert.deepEqual((await askReveals(phoneAgain)).reveals, []);
});

test('the first login after go-live credits old progress once', async () => {
  // An account from before go-live: 12 wins, the 10 starter heroes, level 1, no holographics
  const acct = await account('dayOne1');
  await testDb.database.getPlayerStats(acct.id);
  await runSql('UPDATE player_stats SET total_wins = 12 WHERE user_id = ?', [acct.id]);

  const c = device(acct);
  await c.waitFor('authentication-success');
  await server.gameManager.progress.runExclusive(acct.id, async () => {}); // the login's credit has run
  assert.equal((await testDb.database.getCounters(acct.id)).wins, 12, 'the login itself ran the credit');

  const first = await askReveals(c);
  const summaries = first.reveals.filter(r => r.kind === 'summary');
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].steps, 1);
  assert.equal(summaries[0].shards, 10);
  assert.equal((await testDb.database.getAchievementSteps(acct.id)).g_wins, 1);
  assert.equal(first.totals.shards, 10);

  // A second login adds nothing
  c.close();
  const again = device(await account('dayOne1'));
  await again.waitFor('authentication-success');
  const second = await askReveals(again);
  assert.equal(second.reveals.filter(r => r.kind === 'summary').length, 1);
  assert.equal(second.reveals.length, first.reveals.length);
  assert.equal(second.totals.shards, 10);
  assert.equal((await testDb.database.getCounters(acct.id)).wins, 12);
});

test('/api/achievements needs a login and answers 23, 41 and 7 entries', async () => {
  const acct = await account('achView1');
  const other = await account('achView2');
  const get = async (path, token) => {
    const res = await handleFetch(router, new Request('http://t' + path, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }));
    return { status: res.status, json: await res.json() };
  };
  assert.equal((await get('/api/achievements')).status, 401);
  assert.equal((await get(`/api/achievements?userId=${other.id}`, acct.token)).status, 403, 'only the logged-in account');

  const res = await get('/api/achievements', acct.token);
  assert.equal(res.status, 200);
  assert.equal(res.json.success, true);
  assert.equal(res.json.tabs.general.length, 23);
  assert.equal(res.json.tabs.heroes.length, 41);
  assert.equal(res.json.tabs.rare.length, 7);
  assert.equal(res.json.stepsTotal, 182);
});

// ---- Hacker: Return control over the socket, and the activate-special battle event (plan Task 7) ----
const { rig: d20Rig } = require('../utils');

// A friend room put into battle with set teams, the host to act first with slot 0. Hacker is switched off in
// heros.json, but gm.allHeroes holds every hero.
async function setBattle(tag, hostNames, guestNames) {
  const { host, guest, hostId, game, guestIndex } = await friendBattle(tag);
  const gm = server.gameManager;
  const hostIndex = 1 - guestIndex;
  game.players[hostIndex].team = hostNames.map(n => gm.resetHeroToOriginalState(gm.allHeroes.find(h => h.name === n)));
  game.players[guestIndex].team = guestNames.map(n => gm.resetHeroToOriginalState(gm.allHeroes.find(h => h.name === n)));
  game.players.forEach((p, side) => p.team.forEach((h, slot) => { h.id = `${side}-${slot}`; }));
  game.currentPlayerTurn = hostIndex;
  game.playerHeroIndex = [0, 0];
  Object.assign(game.players[hostIndex], {
    hasUsedAttack: false, usedAttacks: 0, hasUsedAbility: false, usedAbilities: [], selectedTarget: null, focusLocked: false
  });
  gm.applyPassiveEffects(game);
  return { host, guest, hostId, game, hostSeat: game.players[hostIndex], guestSeat: game.players[guestIndex] };
}

test('return-control: control-returned goes to the room with the return in its battle event; the turn stays', async () => {
  const { host, guest, game, hostSeat, guestSeat } = await setBattle('HK1', ['Hacker', 'Swordsman', 'Druid'], ['Wizard', 'Mech', 'Warden']);
  d20Rig.value = 15;
  try {
    host.send('select-target', { targetId: 'Wizard' });
    await host.waitFor('target-selected');
    host.send('use-ability', { abilityIndex: 0, targetId: 'Wizard' });
    const hacked = await host.waitFor('ability-result', r => (r.results || []).some(x => x.type === 'hack'));
    assert.deepEqual(hacked.battleEvent.control, [{ kind: 'steal', heroKey: `${guestSeat.id}:0`, hackerKey: `${hostSeat.id}:0` }]);
    assert.equal(hacked.battleEvent.actor.name, 'Hacker');
    assert.ok(game.control, 'precondition: the Wizard is controlled');

    host.send('return-control');
    const back = await host.waitFor('control-returned');
    await guest.waitFor('control-returned');
    assert.equal(back.success, true);
    assert.deepEqual(back.battleEvent.control, [{ kind: 'return', heroKey: `${guestSeat.id}:0`, hackerKey: `${hostSeat.id}:0`, reason: 'button' }]);
    assert.equal(back.gameState.control, null);
    assert.equal(game.control, null);
    assert.equal(game.players[game.currentPlayerTurn], hostSeat, 'still the Hacker\'s turn');
  } finally {
    d20Rig.value = null;
  }
});

test('return-control with no hero under control is refused', async () => {
  const { host } = await setBattle('HK2', ['Hacker', 'Swordsman', 'Druid'], ['Wizard', 'Mech', 'Warden']);
  host.send('return-control');
  const err = await host.waitFor('error');
  assert.match(err.message, /No hero is under your control/);
});

test('an action under control: the battle event actor is the stolen hero at its own seat', async () => {
  const { host, game, guestSeat } = await setBattle('HK3', ['Hacker', 'Swordsman', 'Druid'], ['Wizard', 'Mech', 'Warden']);
  d20Rig.value = 15;
  try {
    host.send('select-target', { targetId: 'Wizard' });
    await host.waitFor('target-selected');
    host.send('use-ability', { abilityIndex: 0, targetId: 'Wizard' });
    await host.waitFor('ability-result', r => (r.results || []).some(x => x.type === 'hack'));
    assert.ok(game.control, 'precondition');
    host.send('select-target', { targetId: 'Warden' });
    await host.waitFor('target-selected', r => r.gameState && r.gameState.control);
    host.send('basic-attack', { targetId: 'Warden' });
    const hit = await host.waitFor('attack-result');
    assert.deepEqual(
      { playerId: hit.battleEvent.actor.playerId, heroIndex: hit.battleEvent.actor.heroIndex, name: hit.battleEvent.actor.name },
      { playerId: guestSeat.id, heroIndex: 0, name: 'Wizard' }
    );
    assert.equal(hit.battleEvent.targetKey, `${guestSeat.id}:2`, 'the Warden on its own old team');
  } finally {
    d20Rig.value = null;
  }
});

test('activate-special results carry a battleEvent', async () => {
  const { host } = await setBattle('HK4', ['Diplomat', 'Swordsman', 'Druid'], ['Wizard', 'Mech', 'Warden']);
  host.send('select-target', { targetId: 'Wizard' });
  await host.waitFor('target-selected');
  host.send('activate-special');
  const done = await host.waitFor('special-activated');
  assert.equal(done.success, true);
  assert.ok(done.battleEvent, 'battleEvent attached');
  assert.equal(done.battleEvent.abilityName, 'Peace Treaty');
  assert.equal(done.battleEvent.actor.name, 'Diplomat');
});
