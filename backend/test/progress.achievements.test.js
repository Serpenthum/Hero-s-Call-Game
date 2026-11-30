// Achievements, the first-win and streak bonuses, the day-one credit and the unseen reveals.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { ProgressService, weekKey } = require('../progress');
const { ACHIEVEMENTS } = require('../progressData');
const { createTestDatabase, createUser } = require('./support/db');
const { presetQuests } = require('./support/quests');

// The 41 heroes with achievements, all enabled, and one disabled hero.
const HERO_NAMES = ACHIEVEMENTS.filter(a => a.tab === 'heroes').map(a => a.hero);
const HEROES = [...HERO_NAMES.map(name => ({ name })), { name: 'Retired', disabled: true }];

// Dailies and a weekly that a battle or two never finish, so no quest pays coins or XP by surprise.
const QUIET_DAILIES = ['d_draft2', 'd_win2', 'd_crit2'];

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

// A new account with preset quests. backfill: run the day-one credit now (on empty old stats), so a test's
// own counters are not replaced by it later.
async function newPlayer({
  heroes = ['Monk', 'Ninja', 'Ranger'], dailies = QUIET_DAILIES, weekly = 'w_play20', backfill = true,
} = {}) {
  userCount += 1;
  const userId = await createUser(database, `achiever${userCount}`, { heroes });
  await presetQuests(database, userId, dailies, { weekly, date: clock.current });
  if (backfill) await service.ensureBackfill(userId);
  return userId;
}

const credit = (userId, over = {}) => ({
  userId,
  mode: 'random',
  ending: 'win',
  wentSecond: false,
  team: ['Monk', 'Ninja', 'Ranger'],
  tally: { counters: {}, feats: [] },
  ...over,
});
const tallyOf = (counters = {}, feats = []) => ({ counters, feats });

const coins = async userId => (await database.getUserById(userId)).victory_points;
const shards = async userId => (await database.getUserById(userId)).shards;
const streakOf = async userId => (await database.getPlayerStats(userId)).win_streak;
const steps = userId => database.getAchievementSteps(userId);
const counters = userId => database.getCounters(userId);
const revealsOf = async (userId, kind) => (await database.getReveals(userId)).filter(r => r.kind === kind);
const setHeroes = (userId, heroes) =>
  database._run('UPDATE users SET available_heroes = ? WHERE id = ?', [JSON.stringify(heroes), userId]);
const allQuestRows = userId => database._all(
  'SELECT quest_id, quest_date, progress, completed FROM player_quests WHERE user_id = ? ORDER BY quest_date, quest_id',
  [userId]);
const labels = result => result.lines.map(line => line.label);

describe('achievement steps and feats', () => {
  test('a step pays its shards once and writes one reveal', async () => {
    const userId = await newPlayer();
    await database.setCounter(userId, 'wins', 9);

    await service.recordBattle(credit(userId));
    assert.equal((await counters(userId)).wins, 10);
    assert.equal((await steps(userId)).g_wins, 1);
    assert.equal(await shards(userId), 10);
    const plaques = await revealsOf(userId, 'achievement');
    assert.equal(plaques.length, 1);
    assert.deepEqual(plaques[0].payload, {
      kind: 'achievement', achievementId: 'g_wins', tab: 'general', text: 'Win battles', strength: 'normal',
      step: 1, stepTarget: 10, shards: 10, totalsBefore: { shards: 0 },
    });

    await service.recordBattle(credit(userId));
    assert.equal((await steps(userId)).g_wins, 1);
    assert.equal(await shards(userId), 10);
    assert.equal((await revealsOf(userId, 'achievement')).length, 1);
  });

  test('two tallies at once never pay one step twice', async () => {
    const userId = await newPlayer();
    // Each tally alone reaches "Deal damage" step 1 (500).
    const loss = credit(userId, { ending: 'loss', tally: tallyOf({ damage: 500 }) });
    await Promise.all([service.recordBattle(loss), service.recordBattle(loss)]);

    assert.equal((await counters(userId)).damage, 1000);
    assert.equal((await steps(userId)).g_damage, 1);
    assert.equal(await shards(userId), 10);
    assert.equal((await revealsOf(userId, 'achievement')).length, 1);
  });

  test('a feat pays 60 or 120 once', async () => {
    const userId = await newPlayer();

    await service.recordBattle(credit(userId, { ending: 'loss', tally: tallyOf({}, ['h_monk']) }));
    assert.equal(await shards(userId), 60);
    await service.recordBattle(credit(userId, { ending: 'loss', tally: tallyOf({}, ['r_three_one_action']) }));
    assert.equal(await shards(userId), 180);

    const plaques = await revealsOf(userId, 'achievement');
    assert.deepEqual(plaques.map(r => r.payload), [
      {
        kind: 'achievement', achievementId: 'h_monk', tab: 'heroes', text: 'Deflect 2 attacks in one battle',
        hero: 'Monk', strength: 'hard', step: null, stepTarget: null, shards: 60, totalsBefore: { shards: 0 },
      },
      {
        kind: 'achievement', achievementId: 'r_three_one_action', tab: 'rare',
        text: 'Defeat all 3 enemies with one action', strength: 'very_hard', step: null, stepTarget: null,
        shards: 120, totalsBefore: { shards: 60 },
      },
    ]);

    await service.recordBattle(credit(userId, { ending: 'loss', tally: tallyOf({}, ['h_monk', 'r_three_one_action']) }));
    assert.equal(await shards(userId), 180);
    assert.deepEqual(await steps(userId), { h_monk: 1, r_three_one_action: 1 });
    assert.equal((await revealsOf(userId, 'achievement')).length, 2);
  });
});

describe('endings', () => {
  test('quitting early gives no progress but ends the streak', async () => {
    const userId = await newPlayer();
    await database.setWinStreak(userId, 4);
    const countersBefore = await counters(userId);
    const questsBefore = await allQuestRows(userId);
    const coinsBefore = await coins(userId);

    const result = await service.recordBattle(credit(userId, {
      ending: 'quit_early', tally: tallyOf({ damage: 30, defeats: 1, crits: 1 }, ['h_monk']),
    }));

    assert.deepEqual(result, { bonusCoins: 0, lines: [] });
    assert.equal(await streakOf(userId), 0);
    assert.deepEqual(await counters(userId), countersBefore);
    assert.deepEqual(await allQuestRows(userId), questsBefore);
    assert.equal(await shards(userId), 0);
    assert.equal(await coins(userId), coinsBefore);
    assert.deepEqual(await steps(userId), {});
    assert.deepEqual(await database.getReveals(userId), []);
  });

  test('a tie counts as a battle played, not a win, and ends the streak', async () => {
    const userId = await newPlayer({ dailies: ['d_play3', 'd_win1', 'd_crit2'] });
    await database.setWinStreak(userId, 2);

    const result = await service.recordBattle(credit(userId, { ending: 'tie' }));

    assert.deepEqual(result, { bonusCoins: 0, lines: [] });
    assert.equal(await streakOf(userId), 0);
    assert.equal((await counters(userId)).wins, 0);
    const quests = await service.getQuests(userId);
    assert.equal(quests.daily.find(q => q.id === 'd_play3').progress, 1);
    assert.equal(quests.daily.find(q => q.id === 'd_win1').progress, 0);
    assert.equal(quests.weekly.progress, 1);
  });
});

describe('bonuses', () => {
  test('the first win of the day pays 5 once', async () => {
    const userId = await newPlayer();
    const first = await service.recordBattle(credit(userId));
    const second = await service.recordBattle(credit(userId));

    assert.deepEqual(first, { bonusCoins: 5, lines: [{ label: 'First win of the day', coins: 5, bonus: true }] });
    assert.deepEqual(second, { bonusCoins: 0, lines: [] });
  });

  test('the third win in a row pays 2 more', async () => {
    const userId = await newPlayer();
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await service.recordBattle(credit(userId)));

    assert.deepEqual(labels(results[0]), ['First win of the day']);
    assert.deepEqual(labels(results[1]), []);
    assert.deepEqual(results[2].lines, [{ label: '3 wins in a row', coins: 2, bonus: true }]);
    assert.deepEqual(results[3].lines, [{ label: '4 wins in a row', coins: 2, bonus: true }]);
    assert.equal(results[3].bonusCoins, 2);
    assert.equal(await streakOf(userId), 4);
    assert.equal((await counters(userId)).best_streak, 4);
  });

  test('a loss ends the streak', async () => {
    const userId = await newPlayer();
    await service.recordBattle(credit(userId));
    await service.recordBattle(credit(userId));
    await service.recordBattle(credit(userId, { ending: 'loss' }));
    assert.equal(await streakOf(userId), 0);

    const next = await service.recordBattle(credit(userId));
    assert.deepEqual(next.lines, []);
    assert.equal(await streakOf(userId), 1);
    assert.equal((await counters(userId)).best_streak, 2);
  });

  test('a Survival win pays no first-win or streak coins and leaves the streak alone', async () => {
    const userId = await newPlayer();
    await service.recordBattle(credit(userId));
    await service.recordBattle(credit(userId));
    // Two Random wins today: the first win of the day is taken, the streak is 2 (the 3rd win pays streak coins)
    const coinsBefore = await coins(userId);

    const result = await service.recordBattle(credit(userId, { mode: 'survival' }));

    assert.deepEqual(result, { bonusCoins: 0, lines: [] });
    assert.equal(await coins(userId), coinsBefore);
    assert.equal(await streakOf(userId), 2, 'the streak does not advance');
    assert.equal((await counters(userId)).survival_wins, 1);
    assert.equal((await counters(userId)).wins, 3, 'the win still counts');
  });

  test('a Survival win on a new day pays no first-win; a Random win afterwards still does', async () => {
    const userId = await newPlayer();
    const coinsBefore = await coins(userId);

    const survival = await service.recordBattle(credit(userId, { mode: 'survival' }));
    assert.deepEqual(survival, { bonusCoins: 0, lines: [] });
    assert.equal(await coins(userId), coinsBefore);
    assert.equal(await streakOf(userId), 0);

    const random = await service.recordBattle(credit(userId));
    assert.deepEqual(random.lines, [{ label: 'First win of the day', coins: 5, bonus: true }]);
    assert.equal(await streakOf(userId), 1);
  });

  test('a Survival loss does not end the streak', async () => {
    const userId = await newPlayer();
    await service.recordBattle(credit(userId));
    await service.recordBattle(credit(userId, { mode: 'survival', ending: 'loss' }));
    assert.equal(await streakOf(userId), 1);
  });
});

describe('outside battles', () => {
  test('a pack moves "Open packs" and checks "Own heroes"', async () => {
    const userId = await newPlayer({ heroes: HERO_NAMES.slice(0, 19) });
    assert.equal((await steps(userId)).g_heroes, undefined);

    await setHeroes(userId, HERO_NAMES.slice(0, 20));
    await service.afterPack(userId);

    assert.equal((await counters(userId)).packs, 1);
    assert.equal((await steps(userId)).g_heroes, 1);
    assert.equal(await shards(userId), 10);
    const plaques = await revealsOf(userId, 'achievement');
    assert.deepEqual(plaques.map(r => r.payload.achievementId), ['g_heroes']);
  });

  test('a craft moves "Craft cards"', async () => {
    const userId = await newPlayer();
    await service.afterCraft(userId);

    assert.equal((await counters(userId)).crafts, 1);
    assert.equal((await steps(userId)).g_crafts, 1);
    assert.equal(await shards(userId), 10);
  });

  test('XP to level 5 pays "Reach level" on the next checkLive', async () => {
    const userId = await newPlayer();
    await database.updatePlayerXP(userId, 25 + 50 + 75 + 100);
    assert.equal((await database.getPlayerStats(userId)).level, 5);
    assert.equal((await steps(userId)).g_level, undefined);

    await service.checkLive(userId);

    assert.equal((await steps(userId)).g_level, 1);
    assert.equal(await shards(userId), 10);
  });

  test('a 5-win Survival run moves the weekly Survival quest and "Best Survival run"', async () => {
    const userId = await newPlayer({ weekly: 'w_survival5' });

    await service.recordSurvivalRun(userId, 5);

    const weekly = await database.getQuestRows(userId, weekKey(clock.current), 'weekly');
    assert.deepEqual(weekly, [{ quest_id: 'w_survival5', progress: 1, completed: 1 }]);
    assert.equal((await counters(userId)).best_survival, 5);
    assert.equal((await steps(userId)).g_best_survival, 2);
    assert.equal(await shards(userId), 30);
    const questReveals = await revealsOf(userId, 'quest');
    assert.equal(questReveals.length, 1);
    assert.equal(questReveals[0].payload.questId, 'w_survival5');
    assert.equal(questReveals[0].payload.done, true);

    await service.recordSurvivalRun(userId, 5);
    assert.equal(await shards(userId), 30);
  });
});

describe('day-one credit', () => {
  test('day-one credit sets wins and best run from the old stats, pays reached steps once and writes one summary', async () => {
    const userId = await newPlayer({ heroes: HERO_NAMES.slice(0, 25), backfill: false });
    await database._run('UPDATE users SET holo_heroes = ? WHERE id = ?', [JSON.stringify(['Ace', 'Angel']), userId]);
    await database._run(
      'UPDATE player_stats SET total_wins = 1000, highest_survival_run = 5, level = 12 WHERE user_id = ?', [userId]);

    await service.ensureBackfill(userId);

    const stored = await counters(userId);
    assert.equal(stored.wins, 1000);
    assert.equal(stored.best_survival, 5);
    assert.deepEqual(await steps(userId), { g_wins: 4, g_best_survival: 2, g_heroes: 1, g_holo: 1, g_level: 2 });
    assert.equal(await shards(userId), 10 + 20 + 40 + 80 + 10 + 20 + 10 + 10 + 10 + 20);
    const all = await database.getReveals(userId);
    assert.equal(all.length, 1);
    assert.equal(all[0].kind, 'summary');
    // One line per step paid, in the order paid (achievement order, steps ascending)
    const lines = [
      { id: 'g_wins:1', label: 'Win battles: 10', shards: 10 },
      { id: 'g_wins:2', label: 'Win battles: 50', shards: 20 },
      { id: 'g_wins:3', label: 'Win battles: 200', shards: 40 },
      { id: 'g_wins:4', label: 'Win battles: 1,000', shards: 80 },
      { id: 'g_best_survival:1', label: 'Best Survival run: 3 wins', shards: 10 },
      { id: 'g_best_survival:2', label: 'Best Survival run: 5 wins', shards: 20 },
      { id: 'g_heroes:1', label: 'Own heroes: 20', shards: 10 },
      { id: 'g_holo:1', label: 'Own holographics: 1', shards: 10 },
      { id: 'g_level:1', label: 'Reach level: 5', shards: 10 },
      { id: 'g_level:2', label: 'Reach level: 10', shards: 20 },
    ];
    assert.deepEqual(all[0].payload, { kind: 'summary', steps: 10, shards: 230, lines, totalsBefore: { shards: 0 } });
    assert.equal(all[0].payload.steps, all[0].payload.lines.length);
    assert.equal(all[0].payload.shards, all[0].payload.lines.reduce((sum, line) => sum + line.shards, 0));

    await service.ensureBackfill(userId);
    assert.equal(await shards(userId), 230);
    assert.equal((await database.getReveals(userId)).length, 1);

    await service.recordBattle(credit(userId));
    assert.equal((await counters(userId)).wins, 1001);
  });
});

describe('unseen reveals', () => {
  test('quest reveals from several battles merge into one per quest', async () => {
    const userId = await newPlayer({ dailies: ['d_play3', 'd_win2', 'd_crit2'] });

    await service.recordBattle(credit(userId, { ending: 'loss' }));
    await service.recordBattle(credit(userId, { ending: 'loss' }));

    const questReveals = await revealsOf(userId, 'quest');
    const play = questReveals.filter(r => r.payload.questId === 'd_play3');
    assert.equal(play.length, 1);
    assert.equal(play[0].merge_key, 'quest:daily:2026-11-28:d_play3');
    assert.deepEqual(play[0].payload, {
      kind: 'quest', questId: 'd_play3', scope: 'daily', text: 'Play 3 battles', target: 3,
      before: 0, after: 2, done: false, reward: { coins: 10, xp: 15 }, totalsBefore: { coins: 0, level: 1, xp: 0 },
    });
    const weekly = questReveals.filter(r => r.payload.questId === 'w_play20');
    assert.equal(weekly.length, 1);
    assert.equal(weekly[0].merge_key, 'quest:weekly:2026-11-23:w_play20');
    assert.equal(weekly[0].payload.before, 0);
    assert.equal(weekly[0].payload.after, 2);
  });

  test('seen reveals are deleted, others stay', async () => {
    const userId = await newPlayer();
    await service.recordBattle(credit(userId, { ending: 'loss', tally: tallyOf({}, ['h_monk']) }));
    await service.recordBattle(credit(userId, { ending: 'loss', tally: tallyOf({}, ['h_wizard']) }));

    const reveals = await service.getReveals(userId);
    const monk = reveals.find(r => r.achievementId === 'h_monk');
    assert.ok(Number.isInteger(monk.id));
    assert.equal(await service.markSeen(userId, [monk.id]), 1);

    const left = await service.getReveals(userId);
    assert.equal(left.length, reveals.length - 1);
    assert.ok(!left.some(r => r.achievementId === 'h_monk'));
    assert.ok(left.some(r => r.achievementId === 'h_wizard'));
    assert.ok(left.some(r => r.kind === 'quest' && r.questId === 'w_play20'));
  });

  test('a "seen" from a device that fetched before a merge cannot delete the merged reveal', async () => {
    const userId = await newPlayer({ dailies: ['d_play3', 'd_win2', 'd_crit2'] });
    await service.recordBattle(credit(userId, { ending: 'loss' }));

    // The first device fetches the reveals; a battle on the second device merges into them before the first says "seen"
    const fetched = await service.getReveals(userId);
    const oldPlay = fetched.find(r => r.questId === 'd_play3');
    assert.equal(oldPlay.after, 1);
    await service.recordBattle(credit(userId, { ending: 'loss' }));
    assert.equal(await service.markSeen(userId, fetched.map(r => r.id)), 0);

    const left = await service.getReveals(userId);
    const play = left.filter(r => r.questId === 'd_play3');
    assert.equal(play.length, 1);
    assert.notEqual(play[0].id, oldPlay.id);
    assert.equal(play[0].before, 0);
    assert.equal(play[0].after, 2);
    assert.ok(left.some(r => r.questId === 'w_play20' && r.before === 0 && r.after === 2));
  });

  test('getReveals runs the day-one credit first', async () => {
    const userId = await newPlayer({ backfill: false });
    await database._run('UPDATE player_stats SET total_wins = 12 WHERE user_id = ?', [userId]);

    const reveals = await service.getReveals(userId);

    assert.equal(reveals.length, 1);
    assert.ok(Number.isInteger(reveals[0].id));
    assert.deepEqual({ ...reveals[0], id: 0 }, {
      id: 0, kind: 'summary', steps: 1, shards: 10,
      lines: [{ id: 'g_wins:1', label: 'Win battles: 10', shards: 10 }], totalsBefore: { shards: 0 },
    });
    assert.equal((await steps(userId)).g_wins, 1);
  });
});

describe('the achievements view', () => {
  test('getAchievements shows each tab, steps done and shards earned', async () => {
    const userId = await newPlayer();
    await database.setCounter(userId, 'wins', 10);
    await service.checkLive(userId);
    await service.recordBattle(credit(userId, { ending: 'loss', tally: tallyOf({}, ['h_monk']) }));

    const view = await service.getAchievements(userId);

    assert.equal(view.tabs.general.length, 23);
    assert.equal(view.tabs.heroes.length, 41);
    assert.equal(view.tabs.rare.length, 7);
    assert.equal(view.stepsTotal, 182);
    assert.equal(view.stepsDone, 2);
    assert.equal(view.shardsEarned, 70);
    assert.deepEqual(view.tabs.general.find(a => a.id === 'g_wins'), {
      id: 'g_wins', text: 'Win battles', kind: 'career', steps: [10, 50, 200, 1000], value: 10, done: false, shards: 20,
    });
    assert.deepEqual(view.tabs.heroes.find(a => a.id === 'h_monk'), {
      id: 'h_monk', text: 'Deflect 2 attacks in one battle', kind: 'hard', hero: 'Monk', owned: true, done: true, shards: 60,
    });
    assert.deepEqual(view.tabs.rare.find(a => a.id === 'r_one_hp'), {
      id: 'r_one_hp', text: 'Win with a hero at exactly 1 HP', kind: 'hard', done: false, shards: 60,
    });
  });

  test('a hero not owned shows owned false', async () => {
    const userId = await newPlayer();
    const view = await service.getAchievements(userId);

    assert.deepEqual(view.tabs.heroes.find(a => a.id === 'h_ace'), {
      id: 'h_ace', text: 'Turn a roll of 1 into a crit with Ace Up The Sleeve', kind: 'career', hero: 'Ace',
      owned: false, steps: [3, 10, 30], value: 0, done: false, shards: 10,
    });
    assert.equal(view.tabs.heroes.find(a => a.id === 'h_monk').owned, true);
  });
});
