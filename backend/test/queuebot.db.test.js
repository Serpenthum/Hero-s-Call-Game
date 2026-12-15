// Queue bot storage: bot accounts nobody can log into, each player's bot level, and the bot match log.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createTestDatabase, createUser } = require('./support/db');
const { createBotAccounts } = require('../scripts/create-bot-accounts');
const { xpForNextLevel } = require('../economy');

let env;
let database;
before(async () => {
  env = await createTestDatabase();
  database = env.database;
});
after(async () => { await env.cleanup(); });

const get = (sql, params = []) =>
  new Promise((resolve, reject) => database.db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row))));
const all = (sql, params = []) =>
  new Promise((resolve, reject) => database.db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows))));

test('a bot account is listed as a bot and carries its seeded stats', async () => {
  const id = await database.createBotAccount({ username: 'starbolt77', profileIcon: 'Ranger', level: 12, xp: 40, wins: 55, losses: 60 });
  assert.ok(Number.isInteger(id));
  assert.ok((await database.getBotUserIds()).includes(id));

  const stats = await database.getPlayerStats(id);
  assert.equal(stats.level, 12);
  assert.equal(stats.xp, 40);
  assert.equal(stats.total_wins, 55);
  assert.equal(stats.total_losses, 60);
  assert.equal(stats.profile_icon, 'Ranger');
  assert.equal(await database.getUsername(id), 'Starbolt77');
});

test('nobody can log in as a bot, with any password', async () => {
  await database.createBotAccount({ username: 'Lockedbot', profileIcon: 'Monk', level: 9, xp: 0, wins: 20, losses: 20 });
  for (const password of ['', 'password1', 'Lockedbot', 'pbkdf2']) {
    await assert.rejects(database.authenticateUser('lockedbot', password), /Invalid password/);
  }
});

test('a bot name taken in any capitals is refused', async () => {
  await createUser(database, 'Takenname');
  await assert.rejects(
    database.createBotAccount({ username: 'TAKENNAME', profileIcon: 'Monk', level: 9, xp: 0, wins: 20, losses: 20 }),
    /Username already exists/);
});

test('a normal player is not a bot', async () => {
  const id = await createUser(database, 'Realkid');
  assert.ok(!(await database.getBotUserIds()).includes(id));
});

test('setOwnedHeroes writes the heroes a bot owns', async () => {
  const id = await database.createBotAccount({ username: 'Heroowner', profileIcon: 'Monk', level: 9, xp: 0, wins: 20, losses: 20 });
  await database.setOwnedHeroes(id, ['Monk', 'Paladin', 'Wizard']);
  const user = await database.getUserById(id);
  assert.deepEqual(user.available_heroes, ['Monk', 'Paladin', 'Wizard']);
});

test('a player with no bot level is at 6; a set level reads back', async () => {
  assert.equal(await database.getBotLevel(987654), 6);
  await database.setBotLevel(987654, 8);
  assert.equal(await database.getBotLevel(987654), 8);
  await database.setBotLevel(987654, 3);
  assert.equal(await database.getBotLevel(987654), 3);
});

test('logBotMatch writes one row', async () => {
  const before = (await all('SELECT id FROM bot_matches')).length;
  await database.logBotMatch({ gameId: 'g-1', botUserId: 5, playerUserId: 9, mode: 'draft', level: 7, playerWon: true, backupMoves: 2 });
  const rows = await all('SELECT * FROM bot_matches');
  assert.equal(rows.length, before + 1);
  const row = rows[rows.length - 1];
  assert.equal(row.game_id, 'g-1');
  assert.equal(row.bot_user_id, 5);
  assert.equal(row.player_user_id, 9);
  assert.equal(row.mode, 'draft');
  assert.equal(row.level, 7);
  assert.equal(row.player_won, 1);
  assert.equal(row.backup_moves, 2);
  assert.ok(row.created_at);
});

test('createBotAccounts makes each missing bot once, skips taken names, and gives every enabled hero', async () => {
  await createUser(database, 'Clashname');
  const heroes = ['Monk', 'Paladin', 'Wizard', 'Ranger'];
  const first = await createBotAccounts(database, { names: ['Newbotone', 'clashname', 'Newbottwo'], heroes });
  assert.deepEqual(first.created, ['Newbotone', 'Newbottwo']);
  assert.deepEqual(first.clashes, ['clashname']);

  const second = await createBotAccounts(database, { names: ['Newbotone', 'clashname', 'Newbottwo'], heroes });
  assert.deepEqual(second.created, []);
  assert.deepEqual(second.existing, ['Newbotone', 'Newbottwo']);
  assert.deepEqual(second.clashes, ['clashname']);

  const row = await get("SELECT id FROM users WHERE username = 'Newbotone'");
  assert.ok((await database.getBotUserIds()).includes(row.id));
  const user = await database.getUserById(row.id);
  assert.deepEqual(user.available_heroes, heroes);
  const stats = await database.getPlayerStats(row.id);
  assert.ok(stats.level >= 8 && stats.level <= 20, `level ${stats.level}`);
  assert.ok(stats.total_wins >= 20 && stats.total_wins <= 120, `wins ${stats.total_wins}`);
  assert.ok(Math.abs(stats.total_losses - stats.total_wins) <= Math.ceil(stats.total_wins * 0.15), `losses ${stats.total_losses}`);
  assert.ok(stats.xp >= 0 && stats.xp < xpForNextLevel(stats.level), `xp ${stats.xp}`);
  assert.ok(heroes.includes(stats.profile_icon));
});

test('a second run with nothing changed writes nothing', async () => {
  const heroes = ['Monk', 'Paladin'];
  await createBotAccounts(database, { names: ['Quietbot', 'Clashname'], heroes });
  const realRun = database.db.run;
  let writes = 0;
  database.db.run = function (...args) { writes++; return realRun.apply(this, args); };
  try {
    const again = await createBotAccounts(database, { names: ['Quietbot', 'Clashname'], heroes });
    assert.deepEqual(again.existing, ['Quietbot']);
  } finally {
    database.db.run = realRun;
  }
  assert.equal(writes, 0);

  // A newly enabled hero is handed out on the next run
  await createBotAccounts(database, { names: ['Quietbot'], heroes: [...heroes, 'Wizard'] });
  const row = await get("SELECT id FROM users WHERE username = 'Quietbot'");
  assert.deepEqual((await database.getUserById(row.id)).available_heroes, ['Monk', 'Paladin', 'Wizard']);
});

test('one name that fails does not stop the others', async () => {
  const realCreate = database.createBotAccount;
  database.createBotAccount = async function (profile) {
    if (profile.username === 'Brokenbot') throw new Error('boom');
    return realCreate.call(this, profile);
  };
  let result;
  try {
    result = await createBotAccounts(database, { names: ['Beforebot', 'Brokenbot', 'Afterbot'], heroes: ['Monk'] });
  } finally {
    database.createBotAccount = realCreate;
  }
  assert.deepEqual(result.created, ['Beforebot', 'Afterbot']);
  assert.deepEqual(result.clashes, ['Brokenbot']);
});

test('a bot account is made whole or not at all', async () => {
  await createUser(database, 'Halfname');
  await assert.rejects(
    database.createBotAccount({ username: 'halfname', profileIcon: 'Monk', level: 9, xp: 0, wins: 20, losses: 20 }),
    /Username already exists/);
  const counts = await get(`SELECT
    (SELECT COUNT(*) FROM users WHERE username = 'Halfname' COLLATE NOCASE) AS users,
    (SELECT COUNT(*) FROM bot_accounts b JOIN users u ON u.id = b.user_id WHERE u.username = 'Halfname') AS bots,
    (SELECT COUNT(*) FROM player_stats s JOIN users u ON u.id = s.user_id WHERE u.username = 'Halfname') AS stats`);
  assert.deepEqual({ ...counts }, { users: 1, bots: 0, stats: 1 });
});

test('names.json holds 50 different usernames the sign-up form would accept', () => {
  const names = require('../queueBot/names.json');
  assert.equal(names.length, 50);
  assert.equal(new Set(names.map(n => n.toLowerCase())).size, 50);
  for (const name of names) {
    assert.match(name, /^[A-Z][a-zA-Z0-9_]{2,11}$/, name);
    assert.ok(!/^admin\d+$/i.test(name), name);
  }
});
