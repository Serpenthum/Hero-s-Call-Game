// Usernames start with a capital letter, and capitals don't matter when someone types a name.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestDatabase } = require('./support/db');
const { hashPassword } = require('../passwords');

function run(database, sql, params = []) {
  return new Promise((resolve, reject) => database.db.run(sql, params, err => (err ? reject(err) : resolve())));
}

function nameOf(database, id) {
  return new Promise((resolve, reject) => database.db.get(
    'SELECT username FROM users WHERE id = ?', [id], (err, row) => (err ? reject(err) : resolve(row && row.username))));
}

// An account saved the old way, exactly as spelled (no capital added)
async function oldAccount(database, username, password = 'password1') {
  await run(database, "INSERT INTO users (username, password_hash, available_heroes) VALUES (?, ?, '[]')",
    [username, await hashPassword(password)]);
  const row = await database.findUserByName(username);
  return row.id;
}

test('a new account is saved with a capital first letter', async () => {
  const { database, cleanup } = await createTestDatabase();
  try {
    const user = await database.createUser('bob_99', 'password1');
    assert.equal(user.username, 'Bob_99');
    assert.equal(await nameOf(database, user.id), 'Bob_99');
    const kept = await database.createUser('mAXwell', 'password1');
    assert.equal(kept.username, 'MAXwell', 'only the first letter changes');
  } finally {
    await cleanup();
  }
});

test('a name taken in other capitals cannot be registered again', async () => {
  const { database, cleanup } = await createTestDatabase();
  try {
    await database.createUser('bob', 'password1');
    await assert.rejects(database.createUser('BOB', 'password1'), /Username already exists/);
    await assert.rejects(database.createUser('Bob', 'password1'), /Username already exists/);
  } finally {
    await cleanup();
  }
});

test('login works with any capitals and returns the saved name', async () => {
  const { database, cleanup } = await createTestDatabase();
  try {
    await database.createUser('bob', 'password1');
    for (const typed of ['bob', 'BOB', 'Bob', 'bOB']) {
      const user = await database.authenticateUser(typed, 'password1');
      assert.equal(user.username, 'Bob', typed);
    }
    await assert.rejects(database.authenticateUser('bob', 'wrong-pass'), /Invalid password/);
    await assert.rejects(database.authenticateUser('nobody', 'password1'), /User not found/);
  } finally {
    await cleanup();
  }
});

test('old lowercase names get a capital; clashes and admin names are left alone', async () => {
  const { database, cleanup } = await createTestDatabase();
  try {
    const carl = await oldAccount(database, 'carl');
    const lowDan = await oldAccount(database, 'dan', 'lower-pass');
    const capDan = await oldAccount(database, 'Dan', 'upper-pass');
    const admin = await oldAccount(database, 'admin7');
    const digit = await oldAccount(database, '7even');

    database.createTables(); // what every server start does

    assert.equal(await nameOf(database, carl), 'Carl');
    assert.equal(await nameOf(database, lowDan), 'dan', 'would clash with Dan');
    assert.equal(await nameOf(database, capDan), 'Dan');
    assert.equal(await nameOf(database, admin), 'admin7', 'Admin7 belongs to the admin auto-login');
    assert.equal(await nameOf(database, digit), '7even');
  } finally {
    await cleanup();
  }
});

test('two old accounts that differ only in capitals each still log in', async () => {
  const { database, cleanup } = await createTestDatabase();
  try {
    const lowDan = await oldAccount(database, 'dan', 'lower-pass');
    const capDan = await oldAccount(database, 'Dan', 'upper-pass');
    assert.equal((await database.authenticateUser('DAN', 'lower-pass')).id, lowDan);
    assert.equal((await database.authenticateUser('DAN', 'upper-pass')).id, capDan);
    assert.equal((await database.authenticateUser('dan', 'lower-pass')).id, lowDan);
  } finally {
    await cleanup();
  }
});

test('typing a name to add a friend ignores capitals; the admin lookup does not', async () => {
  const { database, cleanup } = await createTestDatabase();
  try {
    await database.createUser('bob', 'password1');
    assert.equal((await database.findUserByName('bOb')).username, 'Bob');
    await oldAccount(database, 'admin1');
    assert.equal(await database.getUserByUsername('Admin1'), undefined, "a player's admin1 is not Admin1");
  } finally {
    await cleanup();
  }
});
