// Survival storage: the paid run flag, the unseen pack openings, and the best run (no run XP any more).
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { createTestDatabase, createUser } = require('./support/db');

let env, database, userCount = 0;
before(async () => { env = await createTestDatabase(); database = env.database; });
after(async () => { await env.cleanup(); });

const newUser = () => createUser(database, `survivor${++userCount}`);
const card = { name: 'Fighter', kind: 'hero', holo: true, hero: 'Fighter' };

describe('paid Survival run', () => {
  test('a new player has no paid run', async () => {
    const uid = await newUser();
    assert.equal((await database.getUserById(uid)).survival_paid, false);
  });

  test('setSurvivalPaid stores true and false', async () => {
    const uid = await newUser();
    await database.setSurvivalPaid(uid, true);
    assert.equal((await database.getUserById(uid)).survival_paid, true);
    await database.setSurvivalPaid(uid, false);
    assert.equal((await database.getUserById(uid)).survival_paid, false);
  });

  test('login returns the paid flag and pack reveal too', async () => {
    const uid = await newUser();
    await database.setSurvivalPaid(uid, true);
    await database.setSurvivalPackReveal(uid, [card]);
    const user = await database.authenticateUser(`survivor${userCount}`, 'password1');
    assert.equal(user.id, uid);
    assert.equal(user.survival_paid, true);
    assert.deepEqual(user.survival_pack_reveal, [card]);
  });
});

describe('unseen pack openings', () => {
  test('a new player has nothing to reveal', async () => {
    const uid = await newUser();
    assert.deepEqual((await database.getUserById(uid)).survival_pack_reveal, []);
    assert.deepEqual(await database.takeSurvivalPackReveal(uid), []);
  });

  test('take returns the stored cards once, then nothing', async () => {
    const uid = await newUser();
    await database.setSurvivalPackReveal(uid, [card]);
    assert.deepEqual((await database.getUserById(uid)).survival_pack_reveal, [card]);
    assert.deepEqual(await database.takeSurvivalPackReveal(uid), [card]);
    assert.deepEqual(await database.takeSurvivalPackReveal(uid), []);
    assert.deepEqual((await database.getUserById(uid)).survival_pack_reveal, []);
  });

  test('two takes at the same time return the cards only once', async () => {
    const uid = await newUser();
    await database.setSurvivalPackReveal(uid, [card]);
    const [first, second] = await Promise.all([database.takeSurvivalPackReveal(uid), database.takeSurvivalPackReveal(uid)]);
    assert.deepEqual([first, second].filter(cards => cards.length), [[card]]);
    assert.deepEqual((await database.getUserById(uid)).survival_pack_reveal, []);
  });
});

describe('best Survival run', () => {
  test('updateSurvivalStats keeps the best run and gives no XP', async () => {
    const uid = await newUser();
    const before = await database.getPlayerStats(uid);
    assert.deepEqual(await database.updateSurvivalStats(uid, 5), { newHighest: 5, highestUpdated: true });
    assert.deepEqual(await database.updateSurvivalStats(uid, 3), { newHighest: 5, highestUpdated: false });
    const stats = await database.getPlayerStats(uid);
    assert.equal(stats.highest_survival_run, 5);
    assert.equal(stats.xp, before.xp);
    assert.equal(stats.level, before.level);
  });

  test('perfect runs count on the existing counter', async () => {
    const uid = await newUser();
    await database.addCounters(uid, { perfect_runs: 1 });
    await database.addCounters(uid, { perfect_runs: 1 });
    assert.equal((await database.getCounters(uid)).perfect_runs, 2);
  });
});

describe('/api/player-stats includes perfect runs', () => {
  const { createHub } = require('../realtime/hub');
  const { createRouter, handleFetch } = require('../http/router');
  const { createGameServer } = require('../gameServer');
  let server, router;
  before(async () => {
    router = createRouter();
    server = await createGameServer({ io: createHub(), router, database, env: { ADMIN_PASSWORD: 'pw123456' } });
  });
  after(() => { server.stop(); });

  const stats = async (uid) =>
    (await handleFetch(router, new Request(`http://t/api/player-stats/${uid}`))).json();

  test('perfect_runs is 0 for a player with none', async () => {
    const uid = await newUser();
    const body = await stats(uid);
    assert.equal(body.success, true);
    assert.equal(body.stats.perfect_runs, 0);
  });

  test('perfect_runs carries the counter value', async () => {
    const uid = await newUser();
    await database.addCounters(uid, { perfect_runs: 3 });
    const body = await stats(uid);
    assert.equal(body.stats.perfect_runs, 3);
  });
});
