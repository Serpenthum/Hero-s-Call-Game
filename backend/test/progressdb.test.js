// Quest and achievement storage: the new tables and columns, quest rows with a kind, counters, won heroes,
// achievement steps, pending reveals, the first-win and day-one claims.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('../database');
const { createCompatDb } = require('../sql/compat');
const { createNodeDriver } = require('../sql/nodeDriver');
const { createTestDatabase, createUser } = require('./support/db');

// createTables issues its statements synchronously; let their callbacks (microtasks) run.
const settle = () => new Promise(r => setTimeout(r, 10));

// The tables as they were before quests and achievements (users as in holo.test.js).
const OLD_USERS_TABLE = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    victory_points INTEGER DEFAULT 0,
    survival_wins INTEGER DEFAULT 0,
    survival_losses INTEGER DEFAULT 0,
    survival_used_heroes TEXT DEFAULT '[]',
    available_heroes TEXT DEFAULT '[]',
    best_gauntlet_trial INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_login DATETIME DEFAULT CURRENT_TIMESTAMP,
    favorite_heroes TEXT DEFAULT '[]',
    player_id TEXT,
    tutorial_completed INTEGER DEFAULT 1
  )
`;

const OLD_PLAYER_STATS_TABLE = `
  CREATE TABLE IF NOT EXISTS player_stats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER UNIQUE NOT NULL,
    level INTEGER DEFAULT 1,
    xp INTEGER DEFAULT 0,
    total_wins INTEGER DEFAULT 0,
    total_losses INTEGER DEFAULT 0,
    favorite_hero TEXT DEFAULT NULL,
    hero_usage_count TEXT DEFAULT '{}',
    highest_survival_run INTEGER DEFAULT 0,
    profile_icon TEXT DEFAULT 'Sorcerer',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  )
`;

const OLD_PLAYER_QUESTS_TABLE = `
  CREATE TABLE IF NOT EXISTS player_quests (
    user_id INTEGER NOT NULL,
    quest_id TEXT NOT NULL,
    quest_date TEXT NOT NULL,
    progress INTEGER DEFAULT 0,
    completed INTEGER DEFAULT 0,
    PRIMARY KEY (user_id, quest_id, quest_date),
    FOREIGN KEY (user_id) REFERENCES users (id)
  )
`;

const NEW_TABLES = ['player_counters', 'player_won_heroes', 'player_achievements', 'pending_reveals'];
const NEW_COLUMNS = {
  player_stats: ['win_streak', 'first_win_date'],
  users: ['progress_backfilled'],
  player_quests: ['kind'],
};

function captureErrors() {
  const errors = [];
  const original = console.error;
  console.error = (...args) => { errors.push(args.map(String).join(' ')); };
  return { errors, restore: () => { console.error = original; } };
}

const all = (database, sql, params = []) => new Promise((resolve, reject) =>
  database.db.all(sql, params, (e, rows) => (e ? reject(e) : resolve(rows))));
const run = (database, sql, params = []) => new Promise((resolve, reject) =>
  database.db.run(sql, params, e => (e ? reject(e) : resolve())));

async function tableNames(database) {
  const rows = await all(database, "SELECT name FROM sqlite_master WHERE type = 'table'");
  return rows.map(r => r.name);
}
async function columnNames(database, table) {
  const rows = await all(database, `PRAGMA table_info(${table})`);
  return rows.map(r => r.name);
}

async function assertSchema(database) {
  const tables = await tableNames(database);
  for (const table of NEW_TABLES) assert.ok(tables.includes(table), `${table} exists`);
  for (const [table, columns] of Object.entries(NEW_COLUMNS)) {
    const have = await columnNames(database, table);
    for (const column of columns) assert.ok(have.includes(column), `${table}.${column} exists`);
  }
}

const TODAY = '2026-11-28';
const MONDAY = '2026-11-30';

describe('progress tables and columns', () => {
  let env, database;
  before(async () => { env = await createTestDatabase(); database = env.database; await settle(); });
  after(async () => { await env.cleanup(); });

  test('the new tables and columns exist on a fresh database', async () => {
    await assertSchema(database);
    const id = await createUser(database, 'pdb_fresh');
    const stats = await database.getPlayerStats(id);
    assert.equal(stats.win_streak, 0);
    assert.equal(stats.first_win_date, null);
  });

  test('they are added to a database made before them', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heros-call-progressdb-'));
    const driver = createNodeDriver(path.join(dir, 'old.sqlite'));
    try {
      driver.execScript(OLD_USERS_TABLE);
      driver.execScript(OLD_PLAYER_STATS_TABLE);
      driver.execScript(OLD_PLAYER_QUESTS_TABLE);
      driver.query('INSERT INTO users (username, password_hash, victory_points) VALUES (?, ?, ?)', ['oldtimer', 'hash', 7]);
      driver.query('INSERT INTO player_stats (user_id, total_wins) VALUES (?, ?)', [1, 12]);
      driver.query('INSERT INTO player_quests (user_id, quest_id, quest_date, progress) VALUES (?, ?, ?, ?)',
        [1, 'survival_win', TODAY, 1]);
      const cap = captureErrors();
      let db;
      try {
        db = new Database(createCompatDb(driver));
        await settle();
      } finally { cap.restore(); }
      assert.deepEqual(cap.errors, []);
      await assertSchema(db);
      const stats = await db.getPlayerStats(1);
      assert.equal(stats.total_wins, 12);
      assert.equal(stats.win_streak, 0);
      assert.equal(stats.first_win_date, null);
      // the old account still needs its day-one credit
      assert.equal(await db.claimBackfill(1), true);
      assert.equal((await db.getUserById(1)).victory_points, 7);
    } finally {
      driver.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('constructing twice does not fail', async () => {
    const cap = captureErrors();
    let again;
    try {
      again = new Database(database.db);
      await settle();
    } finally { cap.restore(); }
    assert.deepEqual(cap.errors, []);
    await assertSchema(again);
  });
});

describe('quest rows', () => {
  let env, database;
  before(async () => { env = await createTestDatabase(); database = env.database; await settle(); });
  after(async () => { await env.cleanup(); });

  test('old quest rows (no kind) are not read as dailies', async () => {
    const id = await createUser(database, 'pdb_q1');
    await run(database, 'INSERT INTO player_quests (user_id, quest_id, quest_date, progress, completed) VALUES (?, ?, ?, 0, 0)',
      [id, 'survival_win', TODAY]);
    assert.deepEqual(await database.getQuestRows(id, TODAY, 'daily'), []);
  });

  test('a weekly row is not read as a daily on a Monday', async () => {
    const id = await createUser(database, 'pdb_q2');
    await database.insertQuestRows(id, MONDAY, 'weekly', ['w_survival5']);
    assert.deepEqual(await database.getQuestRows(id, MONDAY, 'daily'), []);
    const weekly = await database.getQuestRows(id, MONDAY, 'weekly');
    assert.deepEqual(weekly.map(r => ({ ...r })), [{ quest_id: 'w_survival5', progress: 0, completed: 0 }]);
  });

  test('insertQuestRows twice keeps one set', async () => {
    const id = await createUser(database, 'pdb_q3');
    const ids = ['d_play3', 'd_win1', 'd_crit2'];
    await database.insertQuestRows(id, TODAY, 'daily', ids);
    await database.saveQuestProgress(id, 'd_play3', TODAY, 2, false);
    await database.insertQuestRows(id, TODAY, 'daily', ids);
    const rows = await database.getQuestRows(id, TODAY, 'daily');
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.map(r => r.quest_id).sort(), [...ids].sort());
    // the second insert does not reset progress
    assert.equal(rows.find(r => r.quest_id === 'd_play3').progress, 2);
  });
});

describe('counters, won heroes and achievement steps', () => {
  let env, database;
  before(async () => { env = await createTestDatabase(); database = env.database; await settle(); });
  after(async () => { await env.cleanup(); });

  test('addCounters adds; raiseCounter keeps the larger; setCounter replaces', async () => {
    const id = await createUser(database, 'pdb_c1');
    await database.addCounters(id, { wins: 2, damage: 30, crits: 0 });
    await database.addCounters(id, { wins: 1, damage: 5 });
    assert.deepEqual(await database.getCounters(id), { wins: 3, damage: 35 });

    await database.raiseCounter(id, 'best_run', 4);
    await database.raiseCounter(id, 'best_run', 2);
    assert.equal((await database.getCounters(id)).best_run, 4);
    await database.raiseCounter(id, 'best_run', 6);
    assert.equal((await database.getCounters(id)).best_run, 6);

    await database.setCounter(id, 'wins', 1);
    assert.equal((await database.getCounters(id)).wins, 1);
  });

  test('addWonHeroes counts each hero once', async () => {
    const id = await createUser(database, 'pdb_c2');
    assert.equal(await database.addWonHeroes(id, ['Fighter', 'Cleric']), 2);
    assert.equal(await database.addWonHeroes(id, ['Fighter', 'Fighter', 'Ranger']), 3);
    assert.equal(await database.addWonHeroes(id, []), 3);
  });

  test('markAchievementSteps pays each step once', async () => {
    const id = await createUser(database, 'pdb_c3');
    assert.equal(await database.markAchievementSteps(id, 'g_wins', 0, 1), true);
    assert.equal(await database.markAchievementSteps(id, 'g_wins', 0, 1), false);
    assert.equal(await database.markAchievementSteps(id, 'g_wins', 1, 2), true);
    assert.deepEqual(await database.getAchievementSteps(id), { g_wins: 2 });
  });

  test('addShards resolves the new balance', async () => {
    const id = await createUser(database, 'pdb_c4');
    assert.equal(await database.addShards(id, 10), 10);
    assert.equal(await database.addShards(id, 30), 40);
    assert.equal((await database.getUserById(id)).shards, 40);
  });
});

describe('first win, day-one credit and streak', () => {
  let env, database;
  before(async () => { env = await createTestDatabase(); database = env.database; await settle(); });
  after(async () => { await env.cleanup(); });

  test('claimFirstWin once a day', async () => {
    const id = await createUser(database, 'pdb_f1');
    assert.equal(await database.claimFirstWin(id, '2026-11-28'), true);
    assert.equal(await database.claimFirstWin(id, '2026-11-28'), false);
    assert.equal(await database.claimFirstWin(id, '2026-11-29'), true);
    assert.equal((await database.getPlayerStats(id)).first_win_date, '2026-11-29');
  });

  test('claimBackfill once', async () => {
    const id = await createUser(database, 'pdb_f2');
    assert.equal(await database.claimBackfill(id), true);
    assert.equal(await database.claimBackfill(id), false);
  });

  test('setWinStreak is read back by getPlayerStats', async () => {
    const id = await createUser(database, 'pdb_f3');
    await database.setWinStreak(id, 3);
    assert.equal((await database.getPlayerStats(id)).win_streak, 3);
    await database.setWinStreak(id, 0);
    assert.equal((await database.getPlayerStats(id)).win_streak, 0);
  });
});

describe('pending reveals', () => {
  let env, database;
  before(async () => { env = await createTestDatabase(); database = env.database; await settle(); });
  after(async () => { await env.cleanup(); });

  test('reveals come back oldest first with their payload, and can be updated', async () => {
    const id = await createUser(database, 'pdb_r1');
    const first = await database.addReveal(id, 'quest', 'quest:d_play3', { before: 0, after: 1 });
    const second = await database.addReveal(id, 'achievement', null, { id: 'g_wins', step: 1 });
    await database.updateRevealPayload(first, { before: 0, after: 2 });
    const reveals = await database.getReveals(id);
    assert.deepEqual(reveals.map(r => r.id), [first, second]);
    assert.equal(reveals[0].kind, 'quest');
    assert.equal(reveals[0].merge_key, 'quest:d_play3');
    assert.deepEqual(reveals[0].payload, { before: 0, after: 2 });
    assert.equal(reveals[1].merge_key, null);
    assert.deepEqual(reveals[1].payload, { id: 'g_wins', step: 1 });
    assert.ok(reveals[0].created_at);
  });

  test("deleteReveals only deletes the caller's rows", async () => {
    const mine = await createUser(database, 'pdb_r2');
    const theirs = await createUser(database, 'pdb_r3');
    const a = await database.addReveal(mine, 'quest', null, { n: 1 });
    const b = await database.addReveal(theirs, 'quest', null, { n: 2 });
    assert.equal(await database.deleteReveals(mine, [a, b]), 1);
    assert.deepEqual(await database.getReveals(mine), []);
    const left = await database.getReveals(theirs);
    assert.deepEqual(left.map(r => r.id), [b]);
  });
});
