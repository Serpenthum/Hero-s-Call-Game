// Friends' messages: kept for a week with read state, unread counted per sender, friends-only check.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { createTestDatabase, createUser } = require('./support/db');

const settle = () => new Promise(r => setTimeout(r, 10));
const run = (database, sql, params = []) =>
  new Promise((resolve, reject) => database.db.run(sql, params, err => (err ? reject(err) : resolve())));

describe('friends messages', () => {
  let database, cleanup, mira, thorn, kael;

  before(async () => {
    ({ database, cleanup } = await createTestDatabase());
    await settle();
    mira = await createUser(database, 'Mira');
    thorn = await createUser(database, 'Thorn');
    kael = await createUser(database, 'Kael');
    await database.sendFriendRequest(mira, thorn);
    await database.acceptFriendRequest(thorn, mira);
  });
  after(async () => cleanup());

  test('areFriends is true both ways for an accepted request, false otherwise', async () => {
    assert.equal(await database.areFriends(mira, thorn), true);
    assert.equal(await database.areFriends(thorn, mira), true);
    assert.equal(await database.areFriends(mira, kael), false);
  });

  test('unread messages are counted per sender until read', async () => {
    await database.sendMessage(mira, thorn, 'gg');
    await database.sendMessage(mira, thorn, 'one more?');
    await database.sendMessage(thorn, mira, 'sure');

    assert.deepEqual(await database.getUnreadMessageCounts(thorn), [{ senderId: mira, username: 'Mira', count: 2 }]);
    assert.deepEqual(await database.getUnreadMessageCounts(mira), [{ senderId: thorn, username: 'Thorn', count: 1 }]);

    await database.markMessagesRead(thorn, mira);
    assert.deepEqual(await database.getUnreadMessageCounts(thorn), []);
    // Reading one side leaves the other side's unread alone
    assert.equal((await database.getUnreadMessageCounts(mira)).length, 1);
    // History stays after reading
    assert.equal((await database.getMessages(thorn, mira)).length, 3);
  });

  test('messages older than a week are cleared, newer ones stay', async () => {
    await run(database, "UPDATE messages SET created_at = datetime('now', '-8 days') WHERE message = 'gg'");
    await database.pruneOldMessages();
    const left = (await database.getMessages(thorn, mira)).map(m => m.message);
    assert.deepEqual(left.sort(), ['one more?', 'sure']);
  });
});
