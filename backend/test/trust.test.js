// The server must not believe what the client says about who it is, what it owns, or what it earned.
const { test, before, after, beforeEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { createRouter, handleFetch } = require('../http/router');
const heroList = require('../heros.json');
const { makeManager } = require('./support/battle');
const { createTestDatabase, createUser } = require('./support/db');

let env, database, userCount = 0;
before(async () => { env = await createTestDatabase(); database = env.database; });
after(async () => { await env.cleanup(); });

describe('auth tokens', () => {
  const { createAuth } = require('../auth');
  let auth;
  beforeEach(() => { auth = createAuth(); });

  test('a token identifies the user it was issued to', () => {
    const token = auth.issueToken(5);
    assert.equal(auth.verify(token), 5);
    assert.equal(auth.verify('nope'), null);
    assert.equal(auth.verify(undefined), null);
  });

  test('verifyUser refuses a token that belongs to someone else', () => {
    const token = auth.issueToken(5);
    assert.equal(auth.verifyUser(token, 5), true);
    assert.equal(auth.verifyUser(token, '5'), true, 'ids arrive as strings in URLs');
    assert.equal(auth.verifyUser(token, 6), false);
  });

  test('logging in again replaces the previous token', () => {
    const first = auth.issueToken(5);
    const second = auth.issueToken(5);
    assert.equal(auth.verify(first), null);
    assert.equal(auth.verify(second), 5);
  });

  test('revoking a user invalidates their token', () => {
    const token = auth.issueToken(5);
    auth.revokeUser(5);
    assert.equal(auth.verify(token), null);
  });

  test('tokens are unguessable', () => {
    const tokens = new Set(Array.from({ length: 50 }, (_, i) => auth.issueToken(i)));
    assert.equal(tokens.size, 50);
    assert.ok([...tokens].every(t => t.length >= 32));
  });

  describe('requireUser middleware', () => {
    const run = (headers, extra = {}) => {
      const req = { headers, body: {}, query: {}, params: {}, ...extra };
      const res = { statusCode: null, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
      let nexted = false;
      auth.requireUser(req, res, () => { nexted = true; });
      return { req, res, nexted };
    };

    test('rejects a request without a token', () => {
      const { res, nexted } = run({});
      assert.equal(res.statusCode, 401);
      assert.equal(nexted, false);
    });

    test('rejects an unknown token', () => {
      assert.equal(run({ authorization: 'Bearer wrong' }).res.statusCode, 401);
    });

    test('accepts a valid token and exposes the user id', () => {
      const token = auth.issueToken(7);
      const { req, nexted } = run({ authorization: `Bearer ${token}` });
      assert.equal(nexted, true);
      assert.equal(req.userId, 7);
    });

    test('rejects a body userId that is not the token owner', () => {
      const token = auth.issueToken(7);
      const { res, nexted } = run({ authorization: `Bearer ${token}` }, { body: { userId: 8 } });
      assert.equal(res.statusCode, 403);
      assert.equal(nexted, false);
    });

    test('rejects a query or URL userId that is not the token owner', () => {
      const token = auth.issueToken(7);
      assert.equal(run({ authorization: `Bearer ${token}` }, { query: { userId: '8' } }).res.statusCode, 403);
      assert.equal(run({ authorization: `Bearer ${token}` }, { params: { userId: '8' } }).res.statusCode, 403);
    });
  });
});

describe('shop', () => {
  const { createAuth } = require('../auth');
  const { createShopRouter } = require('../shop');
  const enabled = heroList.filter(h => !h.disabled).map(h => h.name);
  const starters = ['Assassin', 'Barbarian', 'Cleric', 'Druid', 'Fighter', 'Monk', 'Paladin', 'Ranger', 'Sorcerer', 'Wizard'];
  const [unowned, unowned2] = enabled.filter(n => !starters.includes(n));
  const disabledHero = heroList.find(h => h.disabled).name;

  // Packs draw from this; 0.99 picks the last enabled hero and never hits the holographic roll
  let random = () => 0.99;
  // The pack's random() calls in turn (hero, holographic roll, Enchanted roll), then the last one again
  const rolls = (...values) => { let i = 0; return () => values[Math.min(i++, values.length - 1)]; };
  let auth, app;
  before(async () => {
    auth = createAuth();
    app = createRouter();
    app.use('/api/shop', createShopRouter({ database, getHeroes: () => heroList, auth, random: () => random() }));
  });
  beforeEach(() => { random = () => 0.99; });

  const call = async (path, { token, body, method = 'POST' } = {}) => {
    const res = await handleFetch(app, new Request('http://t' + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: method === 'POST' ? JSON.stringify(body || {}) : undefined
    }));
    return { status: res.status, json: await res.json() };
  };
  const setShards = (id, shards) => new Promise((resolve, reject) => database.db.run(
    'UPDATE users SET shards = ? WHERE id = ?', [shards, id], err => (err ? reject(err) : resolve())));
  const newUser = async (vp, { heroes, shards } = {}) => {
    const id = await createUser(database, `shopper${++userCount}`, { victoryPoints: vp, heroes });
    if (shards) await setShards(id, shards);
    return { id, token: auth.issueToken(id) };
  };
  const pack = user => call('/api/shop/purchase-pack', { token: user.token, body: { userId: user.id } });
  const craft = (user, body) => call('/api/shop/craft', { token: user.token, body: { userId: user.id, ...body } });
  const craftHolo = (user, body) => call('/api/shop/craft-holo', { token: user.token, body: { userId: user.id, ...body } });
  const setHolo = (id, holo) => new Promise((resolve, reject) => database.db.run(
    'UPDATE users SET holo_heroes = ? WHERE id = ?', [JSON.stringify(holo), id], err => (err ? reject(err) : resolve())));

  test('every endpoint requires a login token', async () => {
    const user = await newUser(50, { shards: 100 });
    assert.equal((await call('/api/shop/purchase-pack', { body: { userId: user.id } })).status, 401);
    assert.equal((await call('/api/shop/craft', { body: { userId: user.id, heroName: unowned } })).status, 401);
    const after = await database.getUserById(user.id);
    assert.equal(after.victory_points, 50);
    assert.equal(after.shards, 100);
  });

  test("a user cannot spend another user's coins or shards", async () => {
    const victim = await newUser(50, { shards: 100 });
    const thief = await newUser(0);
    assert.equal((await call('/api/shop/purchase-pack', { token: thief.token, body: { userId: victim.id } })).status, 403);
    assert.equal((await call('/api/shop/craft', { token: thief.token, body: { userId: victim.id, heroName: unowned } })).status, 403);
    const after = await database.getUserById(victim.id);
    assert.equal(after.victory_points, 50);
    assert.equal(after.shards, 100);
  });

  test('buying a pack spends 20 coins and gives one card', async () => {
    const user = await newUser(25);
    const res = await pack(user);
    assert.equal(res.status, 200);
    const name = enabled[enabled.length - 1];
    assert.equal(res.json.card.name, name);
    assert.equal(res.json.card.kind, 'new');
    assert.equal(res.json.card.holo, false);
    assert.equal(res.json.card.hero.name, name);
    assert.notEqual(res.json.card.hero.HP, undefined);
    assert.equal(res.json.coinsSpent, 20);
    assert.equal(res.json.shardsGained, 0);
    assert.equal(res.json.shards, 0);
    assert.equal(res.json.newVP, 5);
    const after = await database.getUserById(user.id);
    assert.equal(after.victory_points, 5);
    assert.equal(after.shards, 0);
    assert.equal(after.available_heroes.length, 11);
    assert.ok(after.available_heroes.includes(name));
    assert.deepEqual(res.json.available_heroes, after.available_heroes);
    assert.equal(res.json.heroCount, 11);
  });

  test('a repeat gives 10 shards and no coins back', async () => {
    const user = await newUser(20, { heroes: enabled, shards: 5 });
    const res = await pack(user);
    assert.equal(res.status, 200);
    assert.equal(res.json.card.kind, 'repeat');
    assert.equal(res.json.shardsGained, 10);
    assert.equal(res.json.shards, 15);
    assert.equal(res.json.coinsBack, 0);
    assert.equal(res.json.newVP, 0);
    assert.deepEqual(res.json.heroesReceived, []);
    const after = await database.getUserById(user.id);
    assert.equal(after.victory_points, 0);
    assert.equal(after.shards, 15);
    assert.equal(after.available_heroes.length, enabled.length);
  });

  test('a holographic card is saved as hero and holographic', async () => {
    random = rolls(0, 0, 0.99); // hero 0, holographic, no Enchanted
    const user = await newUser(20);
    const res = await pack(user);
    assert.equal(res.status, 200);
    assert.equal(res.json.card.holo, true);
    assert.ok(res.json.card.kind === 'holo' || res.json.card.kind === 'holo_upgrade');
    assert.equal(res.json.shardsGained, 0);
    const after = await database.getUserById(user.id);
    assert.ok(after.holo_heroes.includes(res.json.card.name));
    assert.ok(after.available_heroes.includes(res.json.card.name));
    assert.deepEqual(res.json.holo_heroes, after.holo_heroes);
  });

  test('the pack reply keeps cards, coinsBack 0 and heroesReceived for old pages', async () => {
    const user = await newUser(20);
    const res = await pack(user);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.cards, [res.json.card]);
    assert.equal(res.json.coinsBack, 0);
    assert.deepEqual(res.json.heroesReceived, [res.json.card.name]);
  });

  test('a pack needs 20 coins', async () => {
    const user = await newUser(19);
    assert.equal((await pack(user)).status, 400);
    const after = await database.getUserById(user.id);
    assert.equal(after.victory_points, 19);
    assert.equal(after.available_heroes.length, 10);
  });

  test('simultaneous purchases cannot overspend', async () => {
    const user = await newUser(40);
    const results = await Promise.all([pack(user), pack(user), pack(user)]);
    assert.equal(results.filter(r => r.status === 200).length, 2);
    assert.equal((await database.getUserById(user.id)).victory_points, 0);
  });

  test('crafting spends 100 shards and the hero is owned', async () => {
    const user = await newUser(0, { shards: 130 });
    const res = await craft(user, { heroName: unowned });
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
    assert.equal(res.json.heroName, unowned);
    assert.equal(res.json.hero.name, unowned);
    assert.equal(res.json.shards, 30);
    assert.equal(res.json.heroCount, 11);
    const after = await database.getUserById(user.id);
    assert.equal(after.shards, 30);
    assert.ok(after.available_heroes.includes(unowned));
    assert.deepEqual(res.json.available_heroes, after.available_heroes);
    assert.equal(after.holo_heroes.includes(unowned), false);
  });

  test('crafting needs a hero name', async () => {
    const user = await newUser(0, { shards: 100 });
    const res = await craft(user, {});
    assert.equal(res.status, 400);
    assert.equal(res.json.message, 'Hero name is required');
    assert.equal((await database.getUserById(user.id)).shards, 100);
  });

  test('an unknown or disabled hero cannot be crafted', async () => {
    const user = await newUser(0, { shards: 100 });
    for (const heroName of ['Nobody At All', disabledHero]) {
      const res = await craft(user, { heroName });
      assert.equal(res.status, 400);
      assert.equal(res.json.message, 'Hero not available');
    }
    const after = await database.getUserById(user.id);
    assert.equal(after.shards, 100);
    assert.equal(after.available_heroes.includes(disabledHero), false);
  });

  test('a hero already owned cannot be crafted', async () => {
    const user = await newUser(0, { shards: 100 });
    const res = await craft(user, { heroName: 'Fighter' });
    assert.equal(res.status, 400);
    assert.equal(res.json.message, 'You already have this hero.');
    assert.equal((await database.getUserById(user.id)).shards, 100);
  });

  test('crafting needs 100 shards', async () => {
    const user = await newUser(500, { shards: 99 });
    const res = await craft(user, { heroName: unowned });
    assert.equal(res.status, 400);
    assert.equal(res.json.message, 'Not enough shards.');
    const after = await database.getUserById(user.id);
    assert.equal(after.shards, 99);
    assert.equal(after.victory_points, 500);
    assert.equal(after.available_heroes.includes(unowned), false);
  });

  test('crafting ignores a holo flag in the body', async () => {
    const user = await newUser(0, { shards: 100 });
    const res = await craft(user, { heroName: unowned, holo: true });
    assert.equal(res.status, 200);
    const after = await database.getUserById(user.id);
    assert.ok(after.available_heroes.includes(unowned));
    assert.deepEqual(after.holo_heroes, []);
  });

  test('simultaneous crafts with 100 shards make exactly one hero', async () => {
    const user = await newUser(0, { shards: 100 });
    const results = await Promise.all([craft(user, { heroName: unowned }), craft(user, { heroName: unowned2 })]);
    assert.equal(results.filter(r => r.status === 200).length, 1);
    assert.equal(results.filter(r => r.status === 400).length, 1);
    const after = await database.getUserById(user.id);
    assert.equal(after.shards, 0);
    assert.equal(after.available_heroes.length, 11);
  });

  test('crafting a holographic needs a login', async () => {
    const user = await newUser(0, { shards: 200 });
    const res = await call('/api/shop/craft-holo', { body: { userId: user.id, heroName: 'Fighter' } });
    assert.equal(res.status, 401);
    const after = await database.getUserById(user.id);
    assert.equal(after.shards, 200);
    assert.deepEqual(after.holo_heroes, []);
  });

  test('it spends 200 and the holographic is owned', async () => {
    const user = await newUser(0, { shards: 230 });
    const res = await craftHolo(user, { heroName: 'Fighter' });
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
    assert.equal(res.json.heroName, 'Fighter');
    assert.equal(res.json.hero.name, 'Fighter');
    assert.equal(res.json.shards, 30);
    assert.deepEqual(res.json.holo_heroes, ['Fighter']);
    const after = await database.getUserById(user.id);
    assert.equal(after.shards, 30);
    assert.deepEqual(after.holo_heroes, ['Fighter']);
    assert.deepEqual(res.json.available_heroes, after.available_heroes);
    assert.equal(after.available_heroes.length, 10, 'no hero is added');
  });

  test('a holographic craft needs a hero name', async () => {
    const user = await newUser(0, { shards: 200 });
    const res = await craftHolo(user, {});
    assert.equal(res.status, 400);
    assert.equal(res.json.message, 'Hero name is required');
    assert.equal((await database.getUserById(user.id)).shards, 200);
  });

  test('the holographic of an unknown or disabled hero cannot be crafted', async () => {
    const user = await newUser(0, { shards: 200, heroes: [...starters, disabledHero] });
    for (const heroName of ['Nobody At All', disabledHero]) {
      const res = await craftHolo(user, { heroName });
      assert.equal(res.status, 400);
      assert.equal(res.json.message, 'Hero not available');
    }
    const after = await database.getUserById(user.id);
    assert.equal(after.shards, 200);
    assert.deepEqual(after.holo_heroes, []);
  });

  test('the holographic of a hero not owned cannot be crafted', async () => {
    const user = await newUser(0, { shards: 200 });
    const res = await craftHolo(user, { heroName: unowned });
    assert.equal(res.status, 400);
    assert.equal(res.json.message, "You don't have this hero yet.");
    const after = await database.getUserById(user.id);
    assert.equal(after.shards, 200);
    assert.deepEqual(after.holo_heroes, []);
    assert.equal(after.available_heroes.includes(unowned), false);
  });

  test('a holographic already owned cannot be crafted', async () => {
    const user = await newUser(0, { shards: 200 });
    await setHolo(user.id, ['Fighter']);
    const res = await craftHolo(user, { heroName: 'Fighter' });
    assert.equal(res.status, 400);
    assert.equal(res.json.message, 'You already have this holographic.');
    const after = await database.getUserById(user.id);
    assert.equal(after.shards, 200);
    assert.deepEqual(after.holo_heroes, ['Fighter']);
  });

  test('a holographic craft needs 200 shards', async () => {
    const user = await newUser(500, { shards: 199 });
    const res = await craftHolo(user, { heroName: 'Fighter' });
    assert.equal(res.status, 400);
    assert.equal(res.json.message, 'Not enough shards.');
    const after = await database.getUserById(user.id);
    assert.equal(after.shards, 199);
    assert.equal(after.victory_points, 500);
    assert.deepEqual(after.holo_heroes, []);
  });

  test('two holographic crafts at once with 200 shards make exactly one', async () => {
    const user = await newUser(0, { shards: 200 });
    const results = await Promise.all([craftHolo(user, { heroName: 'Fighter' }), craftHolo(user, { heroName: 'Cleric' })]);
    assert.equal(results.filter(r => r.status === 200).length, 1);
    const refused = results.filter(r => r.status === 400);
    assert.equal(refused.length, 1);
    assert.equal(refused[0].json.message, 'Not enough shards.');
    const after = await database.getUserById(user.id);
    assert.equal(after.shards, 0);
    assert.equal(after.holo_heroes.length, 1);
  });

  test('a pack still treats a crafted holographic as a repeat', async () => {
    // random 0 draws the first enabled hero and makes it holographic
    const first = enabled[0];
    const user = await newUser(20, { shards: 200, heroes: [...new Set([...starters, first])] });
    assert.equal((await craftHolo(user, { heroName: first })).status, 200);
    random = rolls(0, 0, 0.99); // hero 0, holographic, no Enchanted
    const res = await pack(user);
    assert.equal(res.status, 200);
    assert.equal(res.json.card.name, first);
    assert.equal(res.json.card.holo, true);
    assert.equal(res.json.card.kind, 'repeat');
    assert.equal(res.json.shardsGained, 10);
    assert.equal(res.json.shards, 10);
    const after = await database.getUserById(user.id);
    assert.equal(after.shards, 10);
    assert.deepEqual(after.holo_heroes, [first]);
  });

  test('the rotation and purchase-hero routes are gone', async () => {
    const user = await newUser(50);
    assert.equal((await call('/api/shop/rotation', { token: user.token, method: 'GET' })).status, 404);
    assert.equal((await call('/api/shop/purchase-hero', { token: user.token, body: { userId: user.id, heroName: unowned } })).status, 404);
    assert.equal((await database.getUserById(user.id)).victory_points, 50);
  });

  // The shop with a progress service: packs and crafts move their achievements once the purchase is saved
  const { ProgressService } = require('../progress');
  const shopWith = progress => {
    const shop = createRouter();
    shop.use('/api/shop', createShopRouter({ database, getHeroes: () => heroList, auth, random: () => random(), progress }));
    return shop;
  };
  const postTo = async (shop, path, user, body = {}) => {
    const res = await handleFetch(shop, new Request('http://t' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
      body: JSON.stringify({ userId: user.id, ...body })
    }));
    return { status: res.status, json: await res.json() };
  };

  test('a pack moves "Open packs"', async () => {
    const shop = shopWith(new ProgressService({ database, getHeroes: () => heroList }));
    const user = await newUser(20);
    const res = await postTo(shop, '/api/shop/purchase-pack', user);
    assert.equal(res.status, 200);
    assert.equal((await database.getCounters(user.id)).packs, 1);
  });

  test('a craft moves "Craft cards"', async () => {
    const shop = shopWith(new ProgressService({ database, getHeroes: () => heroList }));
    const user = await newUser(0, { shards: 100 });
    const res = await postTo(shop, '/api/shop/craft', user, { heroName: unowned });
    assert.equal(res.status, 200);
    assert.equal(res.json.shards, 0);
    assert.equal((await database.getCounters(user.id)).crafts, 1);
    // "Craft cards" step 1 is one craft: its 10 shards are paid after the craft
    assert.equal((await database.getAchievementSteps(user.id)).g_crafts, 1);
    assert.equal((await database.getUserById(user.id)).shards, 10);
  });

  test('a holographic craft moves "Craft cards" and "Own holographics"', async () => {
    const shop = shopWith(new ProgressService({ database, getHeroes: () => heroList }));
    const user = await newUser(0, { shards: 200 });
    const res = await postTo(shop, '/api/shop/craft-holo', user, { heroName: 'Fighter' });
    assert.equal(res.status, 200);
    assert.equal(res.json.shards, 0, 'the reply leaves out the step shards the craft just paid');
    assert.equal((await database.getCounters(user.id)).crafts, 1);
    const steps = await database.getAchievementSteps(user.id);
    assert.equal(steps.g_crafts, 1);
    assert.equal(steps.g_holo, 1);
    // Step 1 of each pays 10 shards after the craft
    assert.equal((await database.getUserById(user.id)).shards, 20);
  });

  test('a refused holographic craft pays and counts nothing', async () => {
    const shop = shopWith(new ProgressService({ database, getHeroes: () => heroList }));
    const user = await newUser(0, { shards: 199 });
    const res = await postTo(shop, '/api/shop/craft-holo', user, { heroName: 'Fighter' });
    assert.equal(res.status, 400);
    assert.equal((await database.getCounters(user.id)).crafts || 0, 0);
    assert.equal((await database.getAchievementSteps(user.id)).g_crafts || 0, 0);
    assert.equal((await database.getUserById(user.id)).shards, 199);
  });

  test('a pack still opens when progress fails', async () => {
    const shop = shopWith({
      afterPack() { throw new Error('progress is down'); },
      afterCraft() { throw new Error('progress is down'); },
    });
    const user = await newUser(20);
    const res = await postTo(shop, '/api/shop/purchase-pack', user);
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
    assert.equal(res.json.newVP, 0);
    const after = await database.getUserById(user.id);
    assert.equal(after.victory_points, 0);
    assert.equal(after.available_heroes.length, 11);

    // A progress call that rejects instead of throwing fails nothing either
    const crafter = await newUser(0, { shards: 100 });
    const rejecting = shopWith({ afterCraft: () => Promise.reject(new Error('progress is down')) });
    const crafted = await postTo(rejecting, '/api/shop/craft', crafter, { heroName: unowned });
    assert.equal(crafted.status, 200);
    assert.ok((await database.getUserById(crafter.id)).available_heroes.includes(unowned));
  });
});

describe('Survival team selection', () => {
  const owned = [
    'Assassin', 'Barbarian', 'Cleric', 'Druid', 'Fighter', 'Monk', 'Paladin', 'Ranger', 'Sorcerer', 'Wizard',
    'Warden', 'Ninja', 'Bomber', 'Reaper', 'Mech', 'Angel', 'Ace', 'Swordsman', 'Silencer', 'Piercer', 'Elementalist'
  ];
  let gm, userId;
  beforeEach(async () => {
    gm = makeManager(database);
    userId = await createUser(database, `survivor${++userCount}`, { heroes: owned });
    gm.setUserSession('sock', userId);
    // A team is picked inside a paid run
    await database.setSurvivalPaid(userId, true);
  });
  const names = list => list.map(name => ({ name }));

  test('refuses a team before a run is paid for', async () => {
    await database.setSurvivalPaid(userId, false);
    const result = await gm.prepareSurvivalTeam('sock', names(['Fighter', 'Cleric', 'Monk']));
    assert.equal(result.success, false);
    assert.equal(result.message, 'Start a run first.');
  });

  test("gives the run id of the account's run for the match", async () => {
    const result = await gm.prepareSurvivalTeam('sock', names(['Fighter', 'Cleric', 'Monk']));
    assert.equal(result.success, true);
    assert.equal(result.runId, (await database.getUserById(userId)).survival_run);
  });

  test('reads the paid run from the account, not from a cached run', async () => {
    await database.setSurvivalPaid(userId, false);
    gm.survivalStates.set('sock', { wins: 0, losses: 0, usedHeroes: [], isActive: true, paid: true });
    const result = await gm.prepareSurvivalTeam('sock', names(['Fighter', 'Cleric', 'Monk']));
    assert.equal(result.message, 'Start a run first.');
  });

  test('accepts three owned heroes and rebuilds them from the hero list', async () => {
    const tampered = [{ name: 'Fighter', HP: 999, Defense: 99, BasicAttack: '9D20', currentHP: 999 }, { name: 'Cleric' }, { name: 'Monk' }];
    const result = await gm.prepareSurvivalTeam('sock', tampered);
    assert.equal(result.success, true, result.error);
    const fighter = result.team.find(h => h.name === 'Fighter');
    const real = heroList.find(h => h.name === 'Fighter');
    assert.equal(fighter.HP, real.HP);
    assert.equal(fighter.Defense, real.Defense);
    assert.equal(fighter.BasicAttack, real.BasicAttack);
    assert.equal(fighter.currentHP, real.HP);
  });

  test('rejects a team that is not exactly three heroes', async () => {
    assert.equal((await gm.prepareSurvivalTeam('sock', names(['Fighter', 'Cleric']))).success, false);
    assert.equal((await gm.prepareSurvivalTeam('sock', names(['Fighter', 'Cleric', 'Monk', 'Wizard']))).success, false);
    assert.equal((await gm.prepareSurvivalTeam('sock', 'Fighter')).success, false);
    assert.equal((await gm.prepareSurvivalTeam('sock', undefined)).success, false);
  });

  test('rejects duplicates, unknown heroes and malformed entries', async () => {
    assert.equal((await gm.prepareSurvivalTeam('sock', names(['Fighter', 'Fighter', 'Monk']))).success, false);
    assert.equal((await gm.prepareSurvivalTeam('sock', names(['Fighter', 'Cleric', 'Nobody']))).success, false);
    assert.equal((await gm.prepareSurvivalTeam('sock', [{ name: 'Fighter' }, null, { name: 'Monk' }])).success, false);
  });

  test('rejects heroes the player does not own', async () => {
    const result = await gm.prepareSurvivalTeam('sock', names(['Fighter', 'Cleric', 'Hoarder']));
    assert.equal(result.success, false);
    assert.match(result.error, /own/i);
  });

  test('rejects disabled heroes even if owned', async () => {
    await new Promise((resolve, reject) => database.db.run(
      'UPDATE users SET available_heroes = ? WHERE id = ?', [JSON.stringify([...owned, 'Bard']), userId], e => (e ? reject(e) : resolve())));
    assert.equal((await gm.prepareSurvivalTeam('sock', names(['Fighter', 'Cleric', 'Bard']))).success, false);
  });

  test('rejects heroes already used by winning this run', async () => {
    // Read from the account, not from a cache
    await database.updateSurvivalState(userId, 1, 0, ['Fighter', 'Cleric', 'Monk']);
    gm.survivalStates.set('sock', { wins: 0, losses: 0, usedHeroes: [], isActive: true, paid: true });
    const result = await gm.prepareSurvivalTeam('sock', names(['Fighter', 'Ranger', 'Wizard']));
    assert.equal(result.success, false);
    assert.match(result.error, /used/i);
  });

  test('requires a logged in player', async () => {
    assert.equal((await gm.prepareSurvivalTeam('stranger', names(['Fighter', 'Cleric', 'Monk']))).success, false);
  });

  test('requires the 21 heroes that unlock Survival', async () => {
    const small = await createUser(database, `small${++userCount}`);
    gm.setUserSession('small', small);
    const result = await gm.prepareSurvivalTeam('small', names(['Fighter', 'Cleric', 'Monk']));
    assert.equal(result.success, false);
    assert.match(result.error, /21/);
  });
});

describe('Gauntlet saves', () => {
  let gm, userId;
  beforeEach(async () => {
    gm = makeManager(database);
    userId = await createUser(database, `climber${++userCount}`);
    gm.setUserSession('sock', userId);
  });

  test('the save comes from the server state, never from the client', async () => {
    await gm.initializeGauntletRun('sock', 'Alice');
    const run = gm.gauntletRuns.get('sock');
    run.current_trial = 4;
    run.trials_won = 3;
    const save = gm.getGauntletSaveState('sock');
    assert.equal(save.current_trial, 4);
    assert.equal(save.trials_won, 3);
    assert.deepEqual(save.roster.map(r => r.hero_id), run.roster.map(r => r.hero_id));
  });

  test('there is nothing to save without an active run', () => {
    assert.equal(gm.getGauntletSaveState('sock'), null);
  });

  test('a saved run round-trips through the database and is restored on the server', async () => {
    await gm.initializeGauntletRun('sock', 'Alice');
    const run = gm.gauntletRuns.get('sock');
    run.current_trial = 5;
    run.trials_won = 4;
    run.rerolls_remaining = 1;
    await database.saveGauntletState(userId, gm.getGauntletSaveState('sock'));
    gm.gauntletRuns.delete('sock');

    const loaded = await database.loadGauntletState(userId);
    const restored = await gm.restoreGauntletRun('sock', 'Alice', loaded.runState);
    assert.equal(restored.success, true);
    const back = gm.gauntletRuns.get('sock');
    assert.equal(back.current_trial, 5);
    assert.equal(back.trials_won, 4);
    assert.equal(back.rerolls_remaining, 1);
    assert.equal(back.roster.length, run.roster.length);
  });

  test('restoring clamps tampered values and drops unknown heroes', async () => {
    const fighter = heroList.find(h => h.name === 'Fighter');
    const restored = await gm.restoreGauntletRun('sock', 'Alice', {
      current_trial: 99,
      trials_won: 99,
      rerolls_remaining: 99,
      shop_actions_remaining: 99,
      roster: [
        { hero_id: 'Fighter', current_hp: 9999, max_hp: 9999, alive: true },
        { hero_id: 'Cleric', alive: true },
        { hero_id: 'Monk', alive: true },
        { hero_id: 'Nonexistent', alive: true }
      ]
    });
    assert.equal(restored.success, true);
    const run = gm.gauntletRuns.get('sock');
    assert.ok(run.current_trial <= 13);
    assert.ok(run.trials_won <= 13);
    assert.ok(run.rerolls_remaining <= 3);
    assert.ok(run.shop_actions_remaining <= 1);
    assert.deepEqual(run.roster.map(r => r.hero_id), ['Fighter', 'Cleric', 'Monk']);
    assert.equal(run.roster[0].max_hp, fighter.HP);
    assert.ok(run.roster[0].current_hp <= fighter.HP);
  });
});
