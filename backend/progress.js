// Player progress: the three daily quests and the weekly quest (chosen per player, stored, advanced by a
// battle's counts, paid once). The quest lines are data in progressData.js; the amounts in economy.js.
// Every write for one account runs one at a time through runExclusive.
const { DAILY_QUESTS, WEEKLY_QUESTS, questReward } = require('./progressData');
const { SURVIVAL_UNLOCK_HEROES } = require('./economy');

const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_GROUPS = ['play', 'win', 'battle'];

const utcMidnight = date => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
// Monday 00:00 UTC of the date's week (getUTCDay: Sunday 0 ... Saturday 6).
const utcMonday = date => utcMidnight(date) - ((date.getUTCDay() + 6) % 7) * DAY_MS;

function dayKey(date) {
  return new Date(utcMidnight(date)).toISOString().slice(0, 10);
}

function weekKey(date) {
  return new Date(utcMonday(date)).toISOString().slice(0, 10);
}

// A small seeded random (mulberry32) over a string hash, so the same player and day always choose the same set.
function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function seededRandom(seedText) {
  let a = hashString(seedText);
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (list, random) => list[Math.min(list.length - 1, Math.floor(random() * list.length))];

// Daily pool: one quest from each group, in the order play, win, battle. Weekly pool (no groups): one quest.
// Quests that need Survival are left out unless the player has it.
function chooseQuests(pool, canSurvival, random) {
  const allowed = pool.filter(q => canSurvival || !q.needsSurvival);
  if (!pool.some(q => q.group)) return allowed.length ? [pick(allowed, random)] : [];
  return DAILY_GROUPS
    .map(group => allowed.filter(q => q.group === group))
    .filter(candidates => candidates.length > 0)
    .map(candidates => pick(candidates, random));
}

const DAILY_BY_ID = new Map(DAILY_QUESTS.map(q => [q.id, q]));
const WEEKLY_BY_ID = new Map(WEEKLY_QUESTS.map(q => [q.id, q]));

// Locking: runExclusive runs one task per account at a time and cannot be entered twice by the same caller.
// getQuests takes the lock. ensureQuests, questsView and applyQuestProgress do not: they expect to run inside
// a runExclusive task (as recordBattle does), or alone in a test.
class ProgressService {
  constructor({ database, getHeroes, now = () => new Date() }) {
    this.database = database;
    this.getHeroes = getHeroes;
    this.now = now;
    this.queues = new Map();
  }

  // Tasks for the same account run one at a time, in the order asked (as in shop.js).
  runExclusive(userId, task) {
    const previous = this.queues.get(userId) || Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.catch(() => {});
    this.queues.set(userId, tail);
    tail.then(() => { if (this.queues.get(userId) === tail) this.queues.delete(userId); });
    return run;
  }

  // Survival is unlocked by owning SURVIVAL_UNLOCK_HEROES or more enabled heroes.
  async canSurvival(userId) {
    const user = await this.database.getUserById(userId);
    if (!user) return false;
    const enabled = new Set(this.getHeroes().filter(h => !h.disabled).map(h => h.name));
    return user.available_heroes.filter(name => enabled.has(name)).length >= SURVIVAL_UNLOCK_HEROES;
  }

  // Chooses and stores the day's dailies and the week's weekly when none are stored yet. The choice is seeded
  // by the player and the day (or week), so two choosers at once pick the same set and the insert ignores the
  // second. Call inside runExclusive.
  async ensureQuests(userId, date) {
    const day = dayKey(date);
    const week = weekKey(date);
    let survival;
    const hasSurvival = async () => {
      if (survival === undefined) survival = await this.canSurvival(userId);
      return survival;
    };

    const dailyRows = await this.database.getQuestRows(userId, day, 'daily');
    if (dailyRows.length === 0) {
      const chosen = chooseQuests(DAILY_QUESTS, await hasSurvival(), seededRandom(`${userId}:daily:${day}`));
      await this.database.insertQuestRows(userId, day, 'daily', chosen.map(q => q.id));
    }

    const weeklyRows = await this.database.getQuestRows(userId, week, 'weekly');
    if (weeklyRows.length === 0) {
      const chosen = chooseQuests(WEEKLY_QUESTS, await hasSurvival(), seededRandom(`${userId}:weekly:${week}`));
      await this.database.insertQuestRows(userId, week, 'weekly', chosen.map(q => q.id));
    }
  }

  // The day's three dailies (play, win, battle), the week's weekly, and when each resets. Takes the lock:
  // never call it from inside a runExclusive task (the queue is not re-entrant); use questsView there.
  getQuests(userId) {
    return this.runExclusive(userId, () => this.questsView(userId, this.now()));
  }

  // The same view without the lock, for code already inside runExclusive (chooses the quests if needed).
  async questsView(userId, date = this.now()) {
    await this.ensureQuests(userId, date);
    const dailyRows = await this.database.getQuestRows(userId, dayKey(date), 'daily');
    const weeklyRows = await this.database.getQuestRows(userId, weekKey(date), 'weekly');

    const order = id => DAILY_QUESTS.findIndex(q => q.id === id);
    const daily = dailyRows
      .filter(row => DAILY_BY_ID.has(row.quest_id))
      .sort((a, b) => order(a.quest_id) - order(b.quest_id))
      .map(row => questView(DAILY_BY_ID.get(row.quest_id), row));
    const weeklyRow = weeklyRows.find(row => WEEKLY_BY_ID.has(row.quest_id));

    return {
      daily,
      weekly: weeklyRow ? questView(WEEKLY_BY_ID.get(weeklyRow.quest_id), weeklyRow) : null,
      dailyResetAt: new Date(utcMidnight(date) + DAY_MS).toISOString(),
      weeklyResetAt: new Date(utcMonday(date) + 7 * DAY_MS).toISOString(),
    };
  }

  // Advances the quests of the day and week that `date` falls in (chosen then if needed) by a battle's counts.
  // Progress stops at the target; each write is guarded (WHERE completed = 0) and a quest pays its reward only
  // when its guarded write changed a row, so the same counts applied again pay nothing. A finished daily adds 1
  // to the `dailies` counter and to "Complete 10 daily quests"; a finished weekly adds 1 to `weeklies`.
  // Returns the quests that moved. Call inside runExclusive (it does not take the lock itself).
  async applyQuestProgress(userId, amounts, date = this.now()) {
    await this.ensureQuests(userId, date);
    const changes = [];

    const advance = async (quest, row, questDate, amount) => {
      if (!row || row.completed || !(amount > 0)) return false;
      const before = row.progress || 0;
      const after = Math.min(quest.target, before + amount);
      const done = after >= quest.target;
      const written = await this.database.saveQuestProgress(userId, quest.id, questDate, after, done);
      if (!written) return false;
      changes.push({ quest, date: questDate, before, after, done });
      if (done) {
        const reward = questReward(quest.scope);
        await this.database.updateUserVictoryPoints(userId, reward.coins);
        await this.database.updatePlayerXP(userId, reward.xp);
      }
      return done;
    };

    const day = dayKey(date);
    let dailiesDone = 0;
    for (const row of await this.database.getQuestRows(userId, day, 'daily')) {
      const quest = DAILY_BY_ID.get(row.quest_id);
      if (quest && await advance(quest, row, day, amounts[quest.counts])) dailiesDone += 1;
    }
    if (dailiesDone > 0) await this.database.addCounters(userId, { dailies: dailiesDone });

    const week = weekKey(date);
    const weeklyAmounts = { ...amounts, dailies: (amounts.dailies || 0) + dailiesDone };
    let weekliesDone = 0;
    for (const row of await this.database.getQuestRows(userId, week, 'weekly')) {
      const quest = WEEKLY_BY_ID.get(row.quest_id);
      if (quest && await advance(quest, row, week, weeklyAmounts[quest.counts])) weekliesDone += 1;
    }
    if (weekliesDone > 0) await this.database.addCounters(userId, { weeklies: weekliesDone });

    return changes;
  }
}

function questView(quest, row) {
  return {
    id: quest.id,
    scope: quest.scope,
    text: quest.text,
    progress: row.progress || 0,
    target: quest.target,
    completed: !!row.completed,
    reward: questReward(quest.scope),
  };
}

module.exports = { ProgressService, dayKey, weekKey, chooseQuests, seededRandom };
