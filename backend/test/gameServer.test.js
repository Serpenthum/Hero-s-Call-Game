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

test('a Survival match win pays no bonus coins and leaves the streak alone', async () => {
  const run = (sql, params) => new Promise((resolve, reject) => testDb.database.db.run(sql, params, e => (e ? reject(e) : resolve())));
  const allHeroes = JSON.stringify(require('../heros.json').filter(h => !h.disabled).map(h => h.name));
  const quitter = await loggedInClient('survQ1');
  const winner = await loggedInClient('survW1');
  const { userId: quitterId } = await quitter.waitFor('authentication-success');
  const { userId: winnerId } = await winner.waitFor('authentication-success');
  // Survival opens at 21 heroes owned, and a team is picked inside a paid run
  for (const id of [quitterId, winnerId]) {
    await run('UPDATE users SET available_heroes = ? WHERE id = ?', [allHeroes, id]);
    await testDb.database.setSurvivalPaid(id, true);
  }
  await presetUnfinishable(winnerId);
  await testDb.database.getPlayerStats(winnerId);
  await testDb.database.setWinStreak(winnerId, 2);
  const balanceBefore = (await testDb.database.getUserById(winnerId)).victory_points;
  const team = names => names.map(name => ({ name }));
  quitter.send('join-survival-game', { name: 'Quinn', team: team(['Barbarian', 'Ranger', 'Assassin']) });
  await quitter.waitFor('join-result', r => r.waiting);
  winner.send('join-survival-game', { name: 'Wren', team: team(['Druid', 'Paladin', 'Monk']) });
  const start = await winner.waitFor('game-start');
  const game = server.gameManager.games.get(start.gameState.id);
  assert.equal(game.mode, 'survival');
  game.phase = 'battle'; // Survival starts at the initiative roll; surrender needs the battle
  quitter.send('surrender-game');

  await winner.waitFor('survival-state-update');
  await new Promise(r => setTimeout(r, 100));
  assert.equal(winner.frames.some(f => f.t === 'victory-points-update' && f.d[0].type === 'survival_bonus'), false);
  assert.equal((await testDb.database.getUserById(winnerId)).victory_points, balanceBefore, 'no first-win or streak coins');
  assert.equal((await testDb.database.getPlayerStats(winnerId)).win_streak, 2);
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

  // Server state only; Task 4 adds the assertions on what the socket messages carry.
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

test('an account with all 40 heroes, 500 coins and level 20 loads unchanged, buys a pack and gains XP', async () => {
  const run = (sql, params) => new Promise((resolve, reject) => testDb.database.db.run(sql, params, e => (e ? reject(e) : resolve())));
  const allHeroes = require('../heros.json').filter(h => !h.disabled).map(h => h.name);
  assert.equal(allHeroes.length, 40);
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

  // A pack is random: with every hero owned it can only be a repeat (10 shards) or a holographic
  const res = await handleFetch(router, new Request('http://t/api/shop/purchase-pack', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.json.token}` },
    body: JSON.stringify({ userId: id })
  }));
  const pack = await res.json();
  assert.equal(res.status, 200);
  assert.equal(pack.coinsSpent, 20);
  assert.equal(pack.newVP, 480);
  assert.equal(pack.available_heroes.length, 40, 'no hero added or lost');
  if (pack.card.kind === 'repeat') {
    assert.equal(pack.shardsGained, 10);
    assert.equal(pack.shards, 10);
    assert.equal(pack.holo_heroes.length, 3);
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
  assert.equal(after.available_heroes.length, 40);
  // The pack ran the day-one credit (40 heroes, 3 holographics, level 20): its shards land after the pack reply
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

test('/api/achievements needs a login and answers 19, 40 and 7 entries', async () => {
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
  assert.equal(res.json.tabs.general.length, 19);
  assert.equal(res.json.tabs.heroes.length, 40);
  assert.equal(res.json.tabs.rare.length, 7);
  assert.equal(res.json.stepsTotal, 166);
});
