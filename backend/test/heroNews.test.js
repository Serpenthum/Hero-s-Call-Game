// Hero news: the pop-up existing players see once after heroes are added or changed (heroNews.js)
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const heroes = require('../heros.json');
const { RELEASES, latestReleaseId, unseenReleases, newsFor, isLaterThan } = require('../heroNews');
const { createHub } = require('../realtime/hub');
const { createRouter, handleFetch } = require('../http/router');
const { createGameServer } = require('../gameServer');
const { createTestDatabase } = require('./support/db');

const byName = Object.fromEntries(heroes.map(h => [h.name, h]));
const cardText = card => JSON.stringify([[].concat(card.Ability || []).map(a => [a.name, a.description]),
  [].concat(card.Special || []).map(s => [s.name, s.description])]);

describe('the release list', () => {
  test('ids are unique, and every release has news', () => {
    const ids = RELEASES.map(r => r.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const r of RELEASES) assert.ok(r.newHeroes.length + r.changes.length > 0, r.id);
  });

  test('new heroes are switched on, and no hero is new twice', () => {
    const seen = new Set();
    for (const r of RELEASES) {
      for (const name of r.newHeroes) {
        assert.ok(byName[name], `${r.id}: no hero named ${name}`);
        assert.ok(!byName[name].disabled, `${r.id}: ${name} is switched off`);
        assert.ok(!seen.has(name), `${name} is new twice`);
        seen.add(name);
      }
    }
  });

  test('every change names a hero, has a whole old card, and says buff or nerf when its wording changed', () => {
    for (const r of RELEASES) {
      for (const c of r.changes) {
        const now = byName[c.hero];
        assert.ok(now, `${r.id}: no hero named ${c.hero}`);
        const b = c.before;
        for (const k of ['HP', 'Defense', 'Accuracy', 'BasicAttack', 'Ability']) assert.ok(b && b[k] !== undefined, `${c.hero}: before.${k}`);
        if (cardText(b) !== cardText(now)) assert.ok(['buff', 'nerf'].includes(c.text), `${c.hero}: wording changed, text must be buff or nerf`);
        else assert.ok(c.text === undefined || ['buff', 'nerf'].includes(c.text), `${c.hero}: text`);
      }
    }
  });

  test('Crusher and Planar are the first release', () => {
    assert.deepEqual(RELEASES[0], { id: '2026-12-crusher-planar', newHeroes: ['Crusher', 'Planar'], changes: [] });
  });
});

describe('who sees what', () => {
  const list = [{ id: 'a', newHeroes: ['Fighter'], changes: [] }, { id: 'b', newHeroes: ['Crusher'], changes: [] },
    { id: 'c', newHeroes: [], changes: [{ hero: 'Planar', before: { HP: 14 }, text: 'buff' }] }];
  test('an account from before hero news sees every release; one that has seen a release sees the later ones', () => {
    assert.deepEqual(unseenReleases(null, list).map(r => r.id), ['a', 'b', 'c']);
    assert.deepEqual(unseenReleases('a', list).map(r => r.id), ['b', 'c']);
    assert.deepEqual(unseenReleases('c', list), []);
    assert.deepEqual(unseenReleases('gone', list), [], 'an unknown id replays nothing');
    assert.equal(latestReleaseId(list), 'c');
    assert.equal(latestReleaseId([]), null);
  });

  test('switched-off heroes are left out, and a release left with nothing is dropped', () => {
    const off = heroes.map(h => (h.name === 'Crusher' ? { ...h, disabled: true } : h));
    assert.deepEqual(newsFor('a', off, list).map(r => r.id), ['c']);
    assert.deepEqual(newsFor('a', heroes, list)[1].changes, [{ hero: 'Planar', before: { HP: 14 }, text: 'buff' }]);
  });

  test('seen only moves forward', () => {
    assert.equal(isLaterThan(RELEASES[0].id, null), true);
    assert.equal(isLaterThan(RELEASES[0].id, RELEASES[0].id), false);
    assert.equal(isLaterThan('no-such-release', null), false);
  });
});

describe('over the wire', () => {
  let testDb, router, server;
  before(async () => {
    testDb = await createTestDatabase();
    router = createRouter();
    server = await createGameServer({ io: createHub(), router, database: testDb.database, env: { ADMIN_PASSWORD: 'pw123456' } });
  });
  after(async () => { server.stop(); await testDb.cleanup(); });

  const call = async (method, path, token, body) => {
    const res = await handleFetch(router, new Request('http://t' + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined
    }));
    return { status: res.status, json: await res.json() };
  };
  const account = async username => {
    await call('POST', '/api/register', null, { username, password: 'secret1' });
    const login = (await call('POST', '/api/login', null, { username, password: 'secret1' })).json;
    return { id: login.user.id, token: login.token };
  };
  const setSeen = (id, value) => new Promise((resolve, reject) =>
    testDb.database.db.run('UPDATE users SET hero_news_seen = ? WHERE id = ?', [value, id], e => (e ? reject(e) : resolve())));

  test('a new account has nothing to see', async () => {
    const acct = await account('newsNew1');
    const res = await call('GET', '/api/hero-news', acct.token);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.releases, []);
  });

  test('an account from before sees every release once (Crusher and Planar, balance 4, balance 5, 5b), then never again', async () => {
    const acct = await account('newsOld1');
    await setSeen(acct.id, null); // made before hero news
    const res = await call('GET', '/api/hero-news', acct.token);
    assert.deepEqual(res.json.releases.map(r => r.id), ['2026-12-crusher-planar', '2026-12-balance-4', '2026-12-balance-5', '2026-12-balance-5b']);
    assert.deepEqual(res.json.releases[0], { id: '2026-12-crusher-planar', newHeroes: ['Crusher', 'Planar'], changes: [] });
    assert.equal((await call('POST', '/api/hero-news/seen', acct.token, { id: '2026-12-crusher-planar' })).json.success, true);
    assert.deepEqual((await call('GET', '/api/hero-news', acct.token)).json.releases.map(r => r.id), ['2026-12-balance-4', '2026-12-balance-5', '2026-12-balance-5b']);
    assert.equal((await call('POST', '/api/hero-news/seen', acct.token, { id: '2026-12-balance-4' })).json.success, true);
    assert.deepEqual((await call('GET', '/api/hero-news', acct.token)).json.releases.map(r => r.id), ['2026-12-balance-5', '2026-12-balance-5b']);
    assert.equal((await call('POST', '/api/hero-news/seen', acct.token, { id: '2026-12-balance-5b' })).json.success, true);
    assert.deepEqual((await call('GET', '/api/hero-news', acct.token)).json.releases, []);
  });

  test('a login is needed, and an unknown release is refused', async () => {
    assert.equal((await call('GET', '/api/hero-news')).status, 401);
    assert.equal((await call('POST', '/api/hero-news/seen', null, { id: '2026-12-crusher-planar' })).status, 401);
    const acct = await account('newsOld2');
    assert.equal((await call('POST', '/api/hero-news/seen', acct.token, { id: 'nope' })).status, 400);
  });
});
