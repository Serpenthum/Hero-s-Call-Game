// Daily and weekly quests: choosing, storing, the UTC resets, progress across battles and paying once.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { ProgressService, dayKey, weekKey, chooseQuests } = require('../progress');
const { DAILY_QUESTS, WEEKLY_QUESTS } = require('../progressData');
const { createTestDatabase, createUser } = require('./support/db');
const { presetQuests } = require('./support/quests');

// 25 enabled heroes and one disabled one.
const HEROES = [
  ...Array.from({ length: 25 }, (_, i) => ({ name: `Hero ${i + 1}` })),
  { name: 'Retired', disabled: true },
];
const enabledHeroes = n => HEROES.slice(0, n).map(h => h.name);

let database;
let cleanup;
let clock;
let service;
let userCount = 0;

before(async () => {
  ({ database, cleanup } = await createTestDatabase());
  clock = { current: new Date('2026-11-28T10:00:00Z') };
  service = new ProgressService({ database, getHeroes: () => HEROES, now: () => clock.current });
});

after(async () => { await cleanup(); });

const setClock = iso => { clock.current = new Date(iso); };

async function newPlayer(heroes = enabledHeroes(3)) {
  userCount += 1;
  const userId = await createUser(database, `quester${userCount}`, { heroes });
  // Level 20 needs 500 XP, so quest XP never levels up (a level up would add coins).
  await database._run('UPDATE player_stats SET level = 20, xp = 0 WHERE user_id = ?', [userId]);
  return userId;
}

const setHeroes = (userId, heroes) =>
  database._run('UPDATE users SET available_heroes = ? WHERE id = ?', [JSON.stringify(heroes), userId]);

async function standing(userId) {
  const user = await database.getUserById(userId);
  const stats = await database.getPlayerStats(userId);
  return { coins: user.victory_points, xp: stats.xp };
}

const questRows = (userId, kind) => database._all(
  'SELECT quest_id, quest_date, progress, completed, kind FROM player_quests WHERE user_id = ? AND kind = ? ORDER BY quest_date, quest_id',
  [userId, kind]);

const ids = list => list.map(q => q.id);
const always = value => () => value;

describe('choosing quests', () => {
  test('chooseQuests takes one quest from each group', () => {
    const daily = chooseQuests(DAILY_QUESTS, true, Math.random);
    assert.deepEqual(daily.map(q => q.group), ['play', 'win', 'battle']);
    assert.deepEqual(ids(chooseQuests(DAILY_QUESTS, true, always(0))), ['d_play3', 'd_win1', 'd_damage40']);
    assert.equal(chooseQuests(WEEKLY_QUESTS, true, Math.random).length, 1);
    assert.deepEqual(ids(chooseQuests(WEEKLY_QUESTS, true, always(0))), ['w_win10']);
  });

  test('never offers a Survival quest without Survival', () => {
    assert.deepEqual(ids(chooseQuests(DAILY_QUESTS, false, always(0.99))), ['d_draft2', 'd_win2', 'd_ability5']);
    assert.deepEqual(ids(chooseQuests(WEEKLY_QUESTS, false, always(0.99))), ['w_dailies10']);
    assert.deepEqual(ids(chooseQuests(DAILY_QUESTS, true, always(0.99))), ['d_survival2', 'd_win2', 'd_ability5']);
    assert.deepEqual(ids(chooseQuests(WEEKLY_QUESTS, true, always(0.99))), ['w_survival5']);
  });

  test('dayKey and weekKey are UTC days, the week keyed by its Monday', () => {
    assert.equal(dayKey(new Date('2026-11-29T23:59:59Z')), '2026-11-29');
    assert.equal(weekKey(new Date('2026-11-29T23:59:59Z')), '2026-11-23'); // Sunday
    assert.equal(weekKey(new Date('2026-11-30T00:00:01Z')), '2026-11-30'); // Monday
    assert.equal(weekKey(new Date('2026-11-28T10:00:00Z')), '2026-11-23'); // Saturday
  });
});

describe('the day\'s quests', () => {
  test('the day\'s quests are stored and the same on every ask', async () => {
    setClock('2026-11-28T10:00:00Z');
    const userId = await newPlayer();
    const first = await service.getQuests(userId);
    const second = await service.getQuests(userId);

    assert.equal(first.daily.length, 3);
    const groups = first.daily.map(q => DAILY_QUESTS.find(d => d.id === q.id).group);
    assert.deepEqual(groups, ['play', 'win', 'battle']);
    assert.ok(first.weekly);
    assert.deepEqual(ids(second.daily), ids(first.daily));
    assert.equal(second.weekly.id, first.weekly.id);

    const daily = await questRows(userId, 'daily');
    assert.equal(daily.length, 3);
    assert.ok(daily.every(r => r.quest_date === '2026-11-28'));
    const weekly = await questRows(userId, 'weekly');
    assert.equal(weekly.length, 1);
    assert.equal(weekly[0].quest_date, '2026-11-23');
  });

  test('two asks at once give one set of three', async () => {
    setClock('2026-11-28T10:00:00Z');
    const userId = await newPlayer();
    const [a, b] = await Promise.all([service.getQuests(userId), service.getQuests(userId)]);
    assert.deepEqual(ids(a.daily), ids(b.daily));
    assert.equal((await questRows(userId, 'daily')).length, 3);
    assert.equal((await questRows(userId, 'weekly')).length, 1);
  });

  test('an ask and a battle at once give one set of three', async () => {
    setClock('2026-11-28T10:00:00Z');
    const userId = await newPlayer();
    await Promise.all([
      service.getQuests(userId),
      service.runExclusive(userId, () => service.applyQuestProgress(userId, { battles: 1 }, clock.current)),
      service.getQuests(userId),
    ]);
    assert.equal((await questRows(userId, 'daily')).length, 3);
    assert.equal((await questRows(userId, 'weekly')).length, 1);
  });

  test('reading the quest view inside runExclusive returns and does not hang', async () => {
    setClock('2026-11-28T10:00:00Z');
    const userId = await newPlayer();
    await presetQuests(database, userId, ['d_play3', 'd_win1', 'd_damage40'], { weekly: 'w_play20', date: clock.current });
    let timer;
    const hang = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('hung')), 2000); });
    try {
      const view = await Promise.race([hang, service.runExclusive(userId, async () => {
        await service.applyQuestProgress(userId, { battles: 1 }, clock.current);
        return service.questsView(userId, clock.current);
      })]);
      assert.equal(view.daily.find(q => q.id === 'd_play3').progress, 1);
      assert.equal(view.weekly.progress, 1);
      // The account's queue is free afterwards.
      const later = await Promise.race([hang, service.getQuests(userId)]);
      assert.deepEqual(ids(later.daily), ['d_play3', 'd_win1', 'd_damage40']);
    } finally {
      clearTimeout(timer);
    }
  });

  test('a task queued with "5" and one with 5 run one after the other, not interleaved', async () => {
    const steps = [];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const first = service.runExclusive('5', async () => {
      steps.push('string start');
      await gate;
      steps.push('string end');
    });
    const second = service.runExclusive(5, async () => {
      steps.push('number start');
      steps.push('number end');
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(steps, ['string start'], 'the number task waits for the string task');
    release();
    await Promise.all([first, second]);
    assert.deepEqual(steps, ['string start', 'string end', 'number start', 'number end']);
  });

  test('progress on a day with no quests yet chooses them first, never a row without a kind', async () => {
    setClock('2026-11-28T10:00:00Z');
    const userId = await newPlayer();
    await service.applyQuestProgress(userId, { battles: 1, wins: 1, damage: 1 }, clock.current);
    assert.equal((await questRows(userId, 'daily')).length, 3);
    assert.equal((await questRows(userId, 'weekly')).length, 1);
    const all = await database._all('SELECT kind FROM player_quests WHERE user_id = ?', [userId]);
    assert.equal(all.length, 4);
    assert.ok(all.every(r => r.kind === 'daily' || r.kind === 'weekly'));
  });

  test('a player who unlocks Survival keeps the day\'s quests', async () => {
    setClock('2026-11-28T10:00:00Z');
    // 20 enabled heroes and a disabled one: not yet Survival.
    const userId = await newPlayer([...enabledHeroes(20), 'Retired']);
    const before = await service.getQuests(userId);
    const all = [...before.daily, before.weekly];
    assert.ok(all.every(q => ![...DAILY_QUESTS, ...WEEKLY_QUESTS].find(d => d.id === q.id).needsSurvival));

    await setHeroes(userId, enabledHeroes(21));
    const after = await service.getQuests(userId);
    assert.deepEqual(ids(after.daily), ids(before.daily));
    assert.equal(after.weekly.id, before.weekly.id);
  });

  test('quests change at UTC midnight and the weekly at Monday 00:00 UTC', async () => {
    setClock('2026-11-29T23:59:59Z'); // Sunday
    const userId = await newPlayer();
    const sunday = await service.getQuests(userId);
    assert.equal(sunday.dailyResetAt, '2026-11-30T00:00:00.000Z');
    assert.equal(sunday.weeklyResetAt, '2026-11-30T00:00:00.000Z');
    // Finish every daily on Sunday.
    await service.applyQuestProgress(userId, {
      battles: 3, draft_battles: 2, survival_matches: 2, wins: 2, damage: 40, defeats: 4, crits: 2, abilities: 5,
    }, clock.current);
    assert.ok((await service.getQuests(userId)).daily.every(q => q.completed));

    setClock('2026-11-30T00:00:01Z'); // Monday
    const monday = await service.getQuests(userId);
    assert.equal(monday.daily.length, 3);
    assert.ok(monday.daily.every(q => q.progress === 0 && !q.completed));
    assert.equal(monday.weekly.progress, 0);
    assert.equal(monday.dailyResetAt, '2026-12-01T00:00:00.000Z');
    assert.equal(monday.weeklyResetAt, '2026-12-07T00:00:00.000Z');

    const daily = await questRows(userId, 'daily');
    assert.equal(daily.filter(r => r.quest_date === '2026-11-29').length, 3);
    assert.equal(daily.filter(r => r.quest_date === '2026-11-30').length, 3);
    const weekly = await questRows(userId, 'weekly');
    assert.deepEqual(weekly.map(r => r.quest_date), ['2026-11-23', '2026-11-30']);
  });
});

describe('quest progress and pay', () => {
  test('progress carries across battles and stops at the target', async () => {
    setClock('2026-11-28T10:00:00Z');
    const userId = await newPlayer();
    await presetQuests(database, userId, ['d_play3', 'd_win2', 'd_damage40'], { weekly: 'w_win10', date: clock.current });

    const first = await service.applyQuestProgress(userId, { damage: 25 }, clock.current);
    assert.deepEqual(first.map(c => [c.quest.id, c.date, c.before, c.after, c.done]),
      [['d_damage40', '2026-11-28', 0, 25, false]]);
    const second = await service.applyQuestProgress(userId, { damage: 25 }, clock.current);
    assert.deepEqual(second.map(c => [c.quest.id, c.date, c.before, c.after, c.done]),
      [['d_damage40', '2026-11-28', 25, 40, true]]);

    const view = (await service.getQuests(userId)).daily.find(q => q.id === 'd_damage40');
    assert.equal(view.progress, 40);
    assert.equal(view.completed, true);
  });

  test('a finished daily pays 10 coins and 15 XP once', async () => {
    setClock('2026-11-28T10:00:00Z');
    const userId = await newPlayer();
    await presetQuests(database, userId, ['d_play3', 'd_win1', 'd_damage40'], { weekly: 'w_play20', date: clock.current });

    const changes = await service.applyQuestProgress(userId, { wins: 1 }, clock.current);
    assert.deepEqual(changes.map(c => [c.quest.id, c.before, c.after, c.done]), [['d_win1', 0, 1, true]]);
    assert.deepEqual(await standing(userId), { coins: 10, xp: 15 });
    assert.equal((await database.getCounters(userId)).dailies, 1);

    const again = await service.applyQuestProgress(userId, { wins: 1 }, clock.current);
    assert.deepEqual(again, []);
    assert.deepEqual(await standing(userId), { coins: 10, xp: 15 });
    assert.equal((await database.getCounters(userId)).dailies, 1);
  });

  test('a finished weekly pays 50 coins and 50 XP', async () => {
    setClock('2026-11-28T10:00:00Z');
    const userId = await newPlayer();
    await presetQuests(database, userId, ['d_play3', 'd_damage40', 'd_crit2'], { weekly: 'w_win10', date: clock.current });
    await database.saveQuestProgress(userId, 'w_win10', weekKey(clock.current), 9, false);

    const changes = await service.applyQuestProgress(userId, { wins: 1 }, clock.current);
    assert.deepEqual(changes.map(c => [c.quest.id, c.date, c.before, c.after, c.done]),
      [['w_win10', '2026-11-23', 9, 10, true]]);
    assert.deepEqual(await standing(userId), { coins: 50, xp: 50 });
    assert.equal((await database.getCounters(userId)).weeklies, 1);

    assert.deepEqual(await service.applyQuestProgress(userId, { wins: 1 }, clock.current), []);
    assert.deepEqual(await standing(userId), { coins: 50, xp: 50 });
  });

  test('finishing a daily moves "Complete 10 daily quests"', async () => {
    setClock('2026-11-28T10:00:00Z');
    const userId = await newPlayer();
    await presetQuests(database, userId, ['d_play3', 'd_win1', 'd_damage40'], { weekly: 'w_dailies10', date: clock.current });

    const changes = await service.applyQuestProgress(userId, { wins: 1 }, clock.current);
    assert.deepEqual(changes.map(c => [c.quest.id, c.before, c.after, c.done]),
      [['d_win1', 0, 1, true], ['w_dailies10', 0, 1, false]]);
    assert.equal((await service.getQuests(userId)).weekly.progress, 1);
    assert.deepEqual(await standing(userId), { coins: 10, xp: 15 });
  });

  test('getQuests shows three dailies, then the weekly, with reset times', async () => {
    setClock('2026-11-28T10:00:00Z');
    const userId = await newPlayer();
    await presetQuests(database, userId, ['d_crit2', 'd_play3', 'd_win1'], { weekly: 'w_defeat40', date: clock.current });

    const daily = { coins: 10, xp: 15 };
    assert.deepEqual(await service.getQuests(userId), {
      daily: [
        { id: 'd_play3', scope: 'daily', text: 'Play 3 battles', progress: 0, target: 3, completed: false, reward: daily },
        { id: 'd_win1', scope: 'daily', text: 'Win 1 battle', progress: 0, target: 1, completed: false, reward: daily },
        { id: 'd_crit2', scope: 'daily', text: 'Land 2 critical hits', progress: 0, target: 2, completed: false, reward: daily },
      ],
      weekly: {
        id: 'w_defeat40', scope: 'weekly', text: 'Defeat 40 enemy heroes', progress: 0, target: 40, completed: false,
        reward: { coins: 50, xp: 50 },
      },
      dailyResetAt: '2026-11-29T00:00:00.000Z',
      weeklyResetAt: '2026-11-30T00:00:00.000Z',
    });
  });

  test('a battle that ends after midnight counts toward the new day\'s quests', async () => {
    setClock('2026-11-28T23:50:00Z');
    const userId = await newPlayer();
    await service.getQuests(userId); // Saturday's quests chosen

    setClock('2026-11-29T00:00:05Z');
    const changes = await service.applyQuestProgress(userId, {
      battles: 1, draft_battles: 1, survival_matches: 1, wins: 1, damage: 1, defeats: 1, crits: 1, abilities: 1,
    }, clock.current);

    const dailyChanges = changes.filter(c => c.quest.scope === 'daily');
    assert.equal(dailyChanges.length, 3);
    assert.ok(dailyChanges.every(c => c.date === '2026-11-29'));
    const sunday = (await questRows(userId, 'daily')).filter(r => r.quest_date === '2026-11-29');
    assert.equal(sunday.length, 3);
    assert.ok(sunday.every(r => r.progress === 1));
    const saturday = (await questRows(userId, 'daily')).filter(r => r.quest_date === '2026-11-28');
    assert.equal(saturday.length, 3);
    assert.ok(saturday.every(r => r.progress === 0 && r.completed === 0));
  });
});
