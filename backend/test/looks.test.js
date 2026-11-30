// Hero looks (border, rarity, legacy): the rules in looks.js, the legacy counts from real battle logs, the
// database, the shop routes (Gilded, saving a look, Enchanted packs) and the achievements they move.
const { test, describe, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const looks = require('../looks');
const { createRouter, handleFetch } = require('../http/router');
const heroList = require('../heros.json');
const { createTestDatabase, createUser } = require('./support/db');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice } = require('./support/battle');

const { availableLooks, resolveLook, lookError, stampLooks, legaciesUnlockedCount, tallyLegacy } = looks;

const account = (extra = {}) => ({
  available_heroes: ['Assassin', 'Monk', 'Paladin'],
  holo_heroes: [], enchanted_heroes: [], gilded_heroes: [], hero_looks: {}, hero_legacy: {},
  ...extra,
});

describe('looks rules', () => {
  test('a hero offers only what the player has for it', () => {
    const user = account({
      holo_heroes: ['Assassin'], enchanted_heroes: ['Assassin'], gilded_heroes: ['Monk'],
      hero_legacy: { Assassin: { wins: 22, poison: 50, defeats: 3 }, Monk: { wins: 19, poison: 80 } },
    });
    assert.deepEqual(availableLooks(user, 'Assassin'), {
      borders: ['none'], rarities: ['plain', 'holo', 'enchanted'], legacies: ['none', 'veteran', 'venomous'],
    });
    // Monk: 19 wins is under Veteran's 20, and Venomous is only for heroes that give Poison
    assert.deepEqual(availableLooks(user, 'Monk'), { borders: ['none', 'gilded'], rarities: ['plain'], legacies: ['none'] });
    assert.deepEqual(availableLooks(user, 'Wizard'), { borders: [], rarities: [], legacies: [] }, 'not owned');
  });

  test('every legacy unlocks at its threshold, for its heroes', () => {
    const user = account({ hero_legacy: { Paladin: { wins: 20, defeats: 20, taunt_taken: 100, lone_wins: 10, poison: 99 } } });
    assert.deepEqual(availableLooks(user, 'Paladin').legacies, ['none', 'veteran', 'executioner', 'tank', 'laststand']);
    const under = account({ hero_legacy: { Paladin: { wins: 19, defeats: 19, taunt_taken: 99, lone_wins: 9 } } });
    assert.deepEqual(availableLooks(under, 'Paladin').legacies, ['none']);
    const monk = account({ hero_legacy: { Monk: { taunt_taken: 5000 } } });
    assert.deepEqual(availableLooks(monk, 'Monk').legacies, ['none'], 'Tank is only for heroes that Taunt');
  });

  test('with no saved choice a hero shows its best finish, the Standard border and no legacy', () => {
    assert.deepEqual(resolveLook(account({ holo_heroes: ['Monk'] }), 'Monk'), { border: 'none', rarity: 'holo', legacy: 'none' });
    assert.deepEqual(resolveLook(account({ holo_heroes: ['Monk'], enchanted_heroes: ['Monk'] }), 'Monk').rarity, 'enchanted');
    assert.deepEqual(resolveLook(account(), 'Monk'), { border: 'none', rarity: 'plain', legacy: 'none' });
  });

  test('a saved choice shows; one the player no longer has falls back', () => {
    const user = account({
      holo_heroes: ['Monk'], gilded_heroes: ['Monk'], hero_legacy: { Monk: { wins: 20 } },
      hero_looks: { Monk: { border: 'gilded', rarity: 'plain', legacy: 'veteran' }, Paladin: { border: 'gilded', rarity: 'enchanted', legacy: 'tank' } },
    });
    assert.deepEqual(resolveLook(user, 'Monk'), { border: 'gilded', rarity: 'plain', legacy: 'veteran' });
    assert.deepEqual(resolveLook(user, 'Paladin'), { border: 'none', rarity: 'plain', legacy: 'none' });
  });

  test('lookError accepts only looks the player has', () => {
    const user = account({ gilded_heroes: ['Monk'] });
    assert.equal(lookError(user, 'Monk', { border: 'gilded', rarity: 'plain', legacy: 'none' }), null);
    assert.match(lookError(user, 'Monk', { border: 'gilded', rarity: 'holo', legacy: 'none' }), /finish/);
    assert.match(lookError(user, 'Paladin', { border: 'gilded', rarity: 'plain', legacy: 'none' }), /border/);
    assert.match(lookError(user, 'Monk', { border: 'none', rarity: 'plain', legacy: 'veteran' }), /legacy/);
    assert.match(lookError(user, 'Wizard', { border: 'none', rarity: 'plain', legacy: 'none' }), /don't have this hero/);
  });

  test('stampLooks marks copies with the equipped looks and clears what the input said', () => {
    const user = account({
      enchanted_heroes: ['Assassin'], gilded_heroes: ['Assassin'], hero_legacy: { Assassin: { poison: 61 } },
      hero_looks: { Assassin: { border: 'gilded', rarity: 'enchanted', legacy: 'venomous' } },
    });
    const input = [{ name: 'Assassin', HP: 18 }, { name: 'Monk', HP: 16, holo: true, gilded: true, legacy: { key: 'veteran', value: 99 } }];
    const [assassin, monk] = stampLooks(input, user);
    assert.deepEqual(assassin, { name: 'Assassin', HP: 18, enchanted: true, gilded: true, legacy: { key: 'venomous', value: 61 } });
    assert.deepEqual(monk, { name: 'Monk', HP: 16 });
    assert.equal(input[1].holo, true, 'the input is untouched');
    assert.deepEqual(stampLooks(input, null), [{ name: 'Assassin', HP: 18 }, { name: 'Monk', HP: 16 }], 'AI teams are plain');
  });

  test('legaciesUnlockedCount counts hero-legacy pairs over owned, enabled heroes', () => {
    const user = account({ hero_legacy: { Assassin: { wins: 20, poison: 50 }, Paladin: { lone_wins: 10 }, Wizard: { wins: 50 } } });
    assert.equal(legaciesUnlockedCount(user, ['Assassin', 'Paladin', 'Wizard', 'Monk']), 3);
    assert.equal(legaciesUnlockedCount(user, ['Paladin']), 1);
  });
});

describe('legacy counts from a real battle', () => {
  let gm;
  beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
  afterEach(() => resetDice());
  const run = (game, extra = {}) => tallyLegacy({
    log: game.log,
    teams: game.players.map(p => p.team.map(h => ({ name: h.name, hp: h.currentHP, maxHp: h.HP }))),
    winnerSide: null, fullWin: false, ...extra,
  });

  test("Poison Strike's stacks count for the Assassin that gave them, never for the same hero on the other side", () => {
    const game = startBattle(gm, ['Assassin', 'Fighter', 'Swordsman'], ['Fighter', 'Assassin', 'Brawler']);
    gm.selectTarget('p0', 'Fighter');
    gm.useAbility('p0', 0, 'Fighter');
    const [mine, theirs] = run(game);
    assert.ok(mine.Assassin.poison >= 1, 'the Assassin gave Poison');
    assert.equal(theirs.Assassin.poison, 0);
    assert.equal(theirs.Fighter.taunt_taken, 0, 'an untaunted hit is not Tank damage');
  });

  test('a defeat counts for the hero whose blow it was', () => {
    const game = startBattle(gm, ['Barbarian', 'Fighter', 'Swordsman'], ['Brawler', 'Fighter', 'Swordsman']);
    hero(game, 1, 'Brawler').currentHP = 1;
    gm.selectTarget('p0', 'Brawler');
    gm.basicAttack('p0', 'Brawler');
    assert.equal(hero(game, 1, 'Brawler').currentHP, 0, 'precondition: the Brawler fell');
    const [mine, theirs] = run(game);
    assert.equal(mine.Barbarian.defeats, 1);
    assert.equal(mine.Fighter.defeats, 0);
  });

  test("Poison Aura's stacks on enemies count for the Shroomguard", () => {
    const game = startBattle(gm, ['Warlock', 'Fighter', 'Swordsman'], ['Shroomguard', 'Warlock', 'Brawler']);
    gm.selectTarget('p0', 'Shroomguard');
    gm.useAbility('p0', 0, 'Shroomguard');
    const entry = game.log.find(e => e.action === 'Vitality Drain');
    assert.ok(entry.reactions.some(r => r.action === 'Poison Aura'), 'precondition: Poison Aura fired');
    const [mine, theirs] = run(game);
    assert.equal(theirs.Shroomguard.poison, 3, 'one stack on each of the three enemies, not on its allies');
    assert.equal(mine.Warlock.poison, 0);
  });

  test('Tank counts the damage a taunted enemy deals to the hero that taunted it, and nothing else', () => {
    const game = startBattle(gm, ['Warden', 'Fighter', 'Swordsman'], ['Brawler', 'Fighter', 'Swordsman']);
    // Compel Duel taunts the Brawler: on its turn it must Focus the Warden
    gm.selectTarget('p0', 'Brawler');
    gm.useAbility('p0', 0, 'Brawler');
    assert.equal(hero(game, 1, 'Brawler').statusEffects.taunt.target, 'Warden', 'precondition: the Brawler is taunted');
    gm.endTurn('p0');
    const warden = hero(game, 0, 'Warden');
    const before = warden.currentHP;
    gm.selectTarget('p1', 'Warden');
    gm.basicAttack('p1', 'Warden');
    const lost = before - warden.currentHP;
    assert.ok(lost > 0, 'precondition: the taunted Brawler hit the Warden');
    const entry = game.log.filter(e => e.actor && e.actor.side === 1).pop();
    assert.equal(entry.tauntedBy, 'Warden', 'the log says the Brawler was taunted by the Warden');
    const [mine, theirs] = run(game);
    assert.equal(mine.Warden.taunt_taken, lost);
    assert.equal(theirs.Fighter.taunt_taken, 0, 'the Warden\'s own hit on the Brawler was not taunted');
  });

  test('wins count for every hero on the winning team; a lone win needs a full win with one hero standing', () => {
    const teams = [
      [{ name: 'Monk', hp: 5, maxHp: 16 }, { name: 'Fighter', hp: 0, maxHp: 20 }, { name: 'Paladin', hp: 0, maxHp: 19 }],
      [{ name: 'Brawler', hp: 0, maxHp: 20 }, { name: 'Wizard', hp: 0, maxHp: 15 }, { name: 'Ranger', hp: 0, maxHp: 18 }],
    ];
    const [won, lost] = tallyLegacy({ log: [], teams, winnerSide: 0, fullWin: true });
    assert.deepEqual([won.Monk.wins, won.Fighter.wins, won.Paladin.wins], [1, 1, 1]);
    assert.deepEqual([won.Monk.lone_wins, won.Fighter.lone_wins], [1, 0]);
    assert.equal(lost.Brawler.wins, 0);
    const [bySurrender] = tallyLegacy({ log: [], teams, winnerSide: 0, fullWin: false });
    assert.equal(bySurrender.Monk.wins, 1, 'a win by surrender is a win');
    assert.equal(bySurrender.Monk.lone_wins, 0, 'but not a lone win');
  });
});

describe('hero looks storage and shop routes', () => {
  const { createAuth } = require('../auth');
  const { createShopRouter } = require('../shop');
  const { ProgressService } = require('../progress');
  let env, database, auth, app, random, count = 0;
  const rolls = (...values) => { let i = 0; return () => values[Math.min(i++, values.length - 1)]; };
  const getHeroes = () => heroList;
  const firstEnabled = heroList.find(h => !h.disabled).name;

  before(async () => {
    env = await createTestDatabase();
    database = env.database;
    auth = createAuth();
    app = createRouter();
    const progress = new ProgressService({ database, getHeroes });
    app.use('/api/shop', createShopRouter({ database, getHeroes, auth, random: () => random(), progress }));
  });
  after(async () => { await env.cleanup(); });
  beforeEach(() => { random = () => 0.99; });

  const setShards = (id, shards) => database._run('UPDATE users SET shards = ? WHERE id = ?', [shards, id]);
  const newUser = async ({ heroes = ['Monk', 'Assassin'], shards = 0, vp = 0 } = {}) => {
    const id = await createUser(database, `looks${++count}`, { heroes, victoryPoints: vp });
    if (shards) await setShards(id, shards);
    return { id, token: auth.issueToken(id) };
  };
  const call = async (path, user, body) => {
    const res = await handleFetch(app, new Request('http://t' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${user.token}` } : {}) },
      body: JSON.stringify(body || {}),
    }));
    return { status: res.status, json: await res.json() };
  };

  test('a new account has no looks and an empty legacy', async () => {
    const user = await newUser();
    const row = await database.getUserById(user.id);
    assert.deepEqual([row.enchanted_heroes, row.gilded_heroes, row.hero_looks, row.hero_legacy], [[], [], {}, {}]);
  });

  test('craft-gilded needs a login, an owned hero and 300 shards, then equips the border', async () => {
    const user = await newUser({ shards: 310 });
    assert.equal((await call('/api/shop/craft-gilded', null, { heroName: 'Monk' })).status, 401);
    assert.match((await call('/api/shop/craft-gilded', user, { heroName: 'Wizard' })).json.message, /don't have this hero/);
    const ok = await call('/api/shop/craft-gilded', user, { heroName: 'Monk' });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.shards, 10);
    assert.deepEqual(ok.json.gilded_heroes, ['Monk']);
    assert.deepEqual(ok.json.hero_looks, { Monk: { border: 'gilded' } });
    const again = await call('/api/shop/craft-gilded', user, { heroName: 'Monk' });
    assert.equal(again.status, 400);
    assert.match(again.json.message, /already have this border/);
    const poor = await call('/api/shop/craft-gilded', user, { heroName: 'Assassin' });
    assert.equal(poor.json.message, 'Not enough shards.');
    const row = await database.getUserById(user.id);
    assert.equal(row.shards, 20, 'the 10 left plus 10 from "Gild heroes" step 1');
    assert.equal(resolveLook(row, 'Monk').border, 'gilded');
  });

  test('two Gilded crafts at once never spend the same shards twice', async () => {
    const user = await newUser({ shards: 300 });
    const results = await Promise.all([
      call('/api/shop/craft-gilded', user, { heroName: 'Monk' }),
      call('/api/shop/craft-gilded', user, { heroName: 'Assassin' }),
    ]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
    assert.equal((await database.getUserById(user.id)).shards, 10, 'one craft, plus 10 from "Gild heroes" step 1');
  });

  test('crafting Gilded pays "Gild heroes" step 1, not "Craft cards"', async () => {
    const user = await newUser({ shards: 300 });
    await call('/api/shop/craft-gilded', user, { heroName: 'Monk' });
    const steps = await database.getAchievementSteps(user.id);
    assert.equal(steps.g_gilded, 1);
    assert.ok(!(steps.g_crafts > 0));
  });

  test('look saves a choice the player has and refuses one they do not', async () => {
    const user = await newUser();
    await database.addHeroLegacy(user.id, { Assassin: { wins: 20, poison: 50 } });
    const ok = await call('/api/shop/look', user, { heroName: 'Assassin', border: 'none', rarity: 'plain', legacy: 'venomous' });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json.hero_looks, { Assassin: { border: 'none', rarity: 'plain', legacy: 'venomous' } });
    const bad = await call('/api/shop/look', user, { heroName: 'Assassin', border: 'gilded', rarity: 'plain', legacy: 'none' });
    assert.equal(bad.status, 400);
    const row = await database.getUserById(user.id);
    assert.deepEqual(resolveLook(row, 'Assassin'), { border: 'none', rarity: 'plain', legacy: 'venomous' });
    assert.equal((await call('/api/shop/look', null, { heroName: 'Assassin' })).status, 401);
  });

  test('an Enchanted pack card gives the hero and Enchanted, equips it and pays "Own Enchanted cards"', async () => {
    const user = await newUser({ vp: 20 });
    random = rolls(0, 0.5, 0); // the first enabled hero, no holographic, Enchanted
    const res = await call('/api/shop/purchase-pack', user, {});
    assert.equal(res.status, 200);
    assert.equal(res.json.card.kind, 'enchanted');
    assert.equal(res.json.card.enchanted, true);
    assert.deepEqual(res.json.enchanted_heroes, [firstEnabled]);
    const row = await database.getUserById(user.id);
    assert.ok(row.available_heroes.includes(firstEnabled));
    assert.equal(resolveLook(row, firstEnabled).rarity, 'enchanted');
    assert.equal((await database.getAchievementSteps(user.id)).g_enchanted, 1);
  });

  test('a new holographic replaces a saved plain choice: a newly gained finish is equipped', async () => {
    const user = await newUser({ shards: 200, heroes: ['Monk', firstEnabled] });
    await call('/api/shop/look', user, { heroName: firstEnabled, border: 'none', rarity: 'plain', legacy: 'none' });
    const res = await call('/api/shop/craft-holo', user, { heroName: firstEnabled });
    assert.equal(res.status, 200);
    assert.equal(resolveLook(await database.getUserById(user.id), firstEnabled).rarity, 'holo');
  });

  test('a battle\'s legacy counts add up per hero and unlocking one pays "Unlock legacies"', async () => {
    const user = await newUser();
    const progress = new ProgressService({ database, getHeroes });
    const credit = legacy => ({
      userId: user.id, mode: 'random', ending: 'win', wentSecond: false, team: ['Monk'],
      tally: { counters: {}, feats: [] }, legacy,
    });
    await progress.recordBattle(credit({ Monk: { wins: 16, taunt_taken: 12 } }));
    await progress.recordBattle(credit({ Monk: { wins: 4, defeats: 1 } }));
    const row = await database.getUserById(user.id);
    assert.deepEqual(row.hero_legacy.Monk, { wins: 20, taunt_taken: 12, defeats: 1 });
    assert.deepEqual(availableLooks(row, 'Monk').legacies, ['none', 'veteran']);
    assert.equal((await database.getAchievementSteps(user.id)).g_legacies, 1);
  });

  test('reaching a legacy is its achievement done: a reveal that pays the legacy, once', async () => {
    const user = await newUser();
    const progress = new ProgressService({ database, getHeroes });
    const credit = legacy => ({
      userId: user.id, mode: 'random', ending: 'win', wentSecond: false, team: ['Monk', 'Assassin'],
      tally: { counters: {}, feats: [] }, legacy,
    });
    const legacyReveals = async () => (await database.getReveals(user.id))
      .map(r => r.payload).filter(p => p.tab === 'legacies');
    await progress.recordBattle(credit({ Monk: { wins: 19 } }));
    assert.deepEqual(await legacyReveals(), []);
    await progress.recordBattle(credit({ Monk: { wins: 1 }, Assassin: { poison: 50 } }));
    const shown = await legacyReveals();
    assert.deepEqual(shown.map(p => [p.hero, p.legacy.key, p.legacy.value, p.shards, p.strength]).sort(),
      [['Assassin', 'venomous', 50, 0, 'hard'], ['Monk', 'veteran', 20, 0, 'hard']]);
    assert.equal(shown.find(p => p.hero === 'Monk').text, 'Win 20 battles with one hero');
    // Past the threshold it is not shown again
    await progress.recordBattle(credit({ Monk: { wins: 1 } }));
    assert.equal((await legacyReveals()).length, 2);
  });

  test('the Achievements book has a Legacies tab: one line per legacy with each hero\'s progress', async () => {
    const user = await newUser({ heroes: ['Monk', 'Assassin', 'Paladin'] });
    await database.addHeroLegacy(user.id, { Monk: { wins: 22 }, Assassin: { wins: 4, poison: 20 }, Paladin: { taunt_taken: 60 } });
    const progress = new ProgressService({ database, getHeroes });
    const view = await progress.getAchievements(user.id);
    const tab = view.tabs.legacies;
    assert.deepEqual(tab.map(l => l.id), ['l_veteran', 'l_venomous', 'l_executioner', 'l_tank', 'l_laststand']);
    const veteran = tab[0];
    assert.equal(veteran.kind, 'legacy');
    assert.equal(veteran.text, 'Win 20 battles with one hero');
    assert.equal(veteran.target, 20);
    assert.equal(veteran.done, true);
    assert.equal(veteran.unlocked, 1);
    assert.deepEqual(veteran.progress.map(h => [h.hero, h.value, h.done]), [['Monk', 22, true], ['Assassin', 4, false], ['Paladin', 0, false]]);
    // Only heroes that can earn it are listed
    assert.deepEqual(tab[1].progress.map(h => h.hero), ['Assassin']);
    assert.deepEqual(tab[3].progress.map(h => [h.hero, h.value]), [['Paladin', 60]]);
    assert.equal(tab[3].done, false);
    // Legacies are not counted in the steps or shards
    assert.equal(view.stepsTotal, 179);
  });

  test('quitting early counts no legacy', async () => {
    const user = await newUser();
    const progress = new ProgressService({ database, getHeroes });
    await progress.recordBattle({
      userId: user.id, mode: 'random', ending: 'quit_early', wentSecond: false, team: ['Monk'],
      tally: { counters: {}, feats: [] }, legacy: { Monk: { taunt_taken: 30 } },
    });
    assert.deepEqual((await database.getUserById(user.id)).hero_legacy, {});
  });
});
