// Player progress: the three daily quests and the weekly quest (chosen per player, stored, advanced by a
// battle's counts, paid once), the achievements (career steps and feats, paid in shards once), the first-win
// and win-streak bonuses, the day-one credit of old progress, and the reveals a player has not seen yet.
// The quest and achievement lines are data in progressData.js; the amounts in economy.js.
// Every write for one account runs one at a time through runExclusive.
const {
  DAILY_QUESTS, WEEKLY_QUESTS, questReward, ACHIEVEMENTS, achievementShards,
} = require('./progressData');
const { SURVIVAL_UNLOCK_HEROES, FIRST_WIN_COINS, applyXP, streakBonus } = require('./economy');
const { legaciesUnlockedCount, legacyAchievements, legaciesUnlockedBy } = require('./looks');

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
const ACHIEVEMENT_BY_ID = new Map(ACHIEVEMENTS.map(a => [a.id, a]));
const CAREERS = ACHIEVEMENTS.filter(a => a.kind === 'career');
// The general achievements the day-one credit pays from old stats.
const BACKFILL_IDS = ['g_wins', 'g_best_survival', 'g_heroes', 'g_holo', 'g_level'];
const WINS = new Set(['win', 'win_by_surrender']);

// Locking: runExclusive runs one task per account at a time and cannot be entered twice by the same caller.
// getQuests, recordBattle, recordSurvivalRun, afterPack, afterCraft, checkLive, ensureBackfill, getReveals and
// markSeen take the lock. ensureQuests, questsView, applyQuestProgress, getAchievements and every method whose
// name starts with an underscore do not: they expect to run inside a runExclusive task, or alone in a test.
class ProgressService {
  constructor({ database, getHeroes, now = () => new Date() }) {
    this.database = database;
    this.getHeroes = getHeroes;
    this.now = now;
    this.queues = new Map();
  }

  // Tasks for the same account run one at a time, in the order asked (as in shop.js). Sockets give the id as a
  // string ("5") and HTTP routes as a number (5), so the lock is keyed by the id as a string: both share it.
  runExclusive(userId, task) {
    const key = String(userId);
    const previous = this.queues.get(key) || Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.catch(() => {});
    this.queues.set(key, tail);
    tail.then(() => { if (this.queues.get(key) === tail) this.queues.delete(key); });
    return run;
  }

  // Survival is unlocked by owning SURVIVAL_UNLOCK_HEROES or more enabled heroes.
  async canSurvival(userId) {
    const user = await this.database.getUserById(userId);
    if (!user) return false;
    return this.enabledCount(user.available_heroes) >= SURVIVAL_UNLOCK_HEROES;
  }

  // How many of these hero names are enabled heroes (a disabled hero counts for nothing).
  enabledCount(names) {
    const enabled = new Set(this.enabledNames());
    return (names || []).filter(name => enabled.has(name)).length;
  }

  enabledNames() {
    return this.getHeroes().filter(h => !h.disabled).map(h => h.name);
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

  // ---- Battles, Survival runs, packs and crafts ----

  // Credits one counted battle to one account and pays its quests, bonuses and achievements, each once.
  // credit: { userId, mode: 'random' | 'draft' | 'survival', ending, wentSecond, team: string[], tally }.
  // Resolves { bonusCoins, lines }: the first-win and streak coins (already paid) as their own coin lines.
  // The day-one credit runs first. The caller pays the battle and adds the win to player_stats.total_wins
  // only after this resolves, so the credit never already holds this battle's win (it would count twice).
  recordBattle(credit) {
    return this.runExclusive(credit.userId, () => this._recordBattle(credit));
  }

  async _recordBattle({ userId, mode, ending, wentSecond, team, tally, legacy }) {
    const date = this.now();
    await this._backfill(userId);

    const won = WINS.has(ending);
    // Survival pays its coins at the end of a run: its matches pay no first-win or streak coins and
    // neither advance nor end the streak. Counters and quests count them like any match.
    const survival = mode === 'survival';
    const stats = await this.database.getPlayerStats(userId);
    const streak = survival ? (stats.win_streak || 0) : (won ? (stats.win_streak || 0) + 1 : 0);
    if (!survival) await this.database.setWinStreak(userId, streak);
    if (ending === 'quit_early') return { bonusCoins: 0, lines: [] };

    const counts = (tally && tally.counters) || {};
    const pending = [];
    // Each hero's legacy stats (looks.js), before the achievements read "Unlock legacies". A legacy a hero reaches
    // in this battle is its legacy achievement done: its reward is the legacy, shown as a reveal (no shards).
    if (legacy) {
      const before = await this.database.getUserById(userId);
      await this.database.addHeroLegacy(userId, legacy);
      for (const { hero, legacy: l, value } of legaciesUnlockedBy(before, legacy)) {
        pending.push({ kind: 'achievement', payload: legacyReveal(l, hero, value, before.shards || 0) });
      }
    }

    // Counters
    if (won) {
      await this.database.addCounters(userId, {
        wins: 1,
        draft_wins: mode === 'draft' ? 1 : 0,
        survival_wins: mode === 'survival' ? 1 : 0,
        win_second: wentSecond ? 1 : 0,
      });
      if (!survival) await this.database.raiseCounter(userId, 'best_streak', streak);
      await this.database.addWonHeroes(userId, team || []);
    }
    await this.database.addCounters(userId, counts);

    // Quest progress, coins and XP
    await this._questProgress(userId, {
      battles: 1,
      draft_battles: mode === 'draft' ? 1 : 0,
      survival_matches: mode === 'survival' ? 1 : 0,
      wins: won ? 1 : 0,
      damage: counts.damage || 0,
      defeats: counts.defeats || 0,
      crits: counts.crits || 0,
      abilities: counts.abilities || 0,
    }, date, pending);

    // Bonus coins on wins
    const lines = [];
    if (won && !survival) {
      if (await this.database.claimFirstWin(userId, dayKey(date))) {
        lines.push({ label: 'First win of the day', coins: FIRST_WIN_COINS, bonus: true });
      }
      const streakCoins = streakBonus(streak);
      if (streakCoins > 0) lines.push({ label: `${streak} wins in a row`, coins: streakCoins, bonus: true });
    }
    const bonusCoins = lines.reduce((sum, line) => sum + line.coins, 0);
    if (bonusCoins > 0) await this.database.updateUserVictoryPoints(userId, bonusCoins);

    // Feats and career steps with their shards, then the reveals
    const paid = await this.database.getAchievementSteps(userId);
    for (const id of new Set((tally && tally.feats) || [])) {
      const a = ACHIEVEMENT_BY_ID.get(id);
      if (a && a.kind !== 'career' && !(paid[id] > 0)) await this._payStep(userId, a, 0, pending);
    }
    await this._payReachedSteps(userId, pending);
    await this._writeReveals(userId, pending);

    return { bonusCoins, lines };
  }

  // A settled Survival run: raises "Best Survival run" and, at 5 wins or more, moves the weekly Survival quest.
  recordSurvivalRun(userId, wins) {
    return this.runExclusive(userId, async () => {
      await this._backfill(userId);
      await this.database.raiseCounter(userId, 'best_survival', wins);
      if (wins >= 5) {
        const pending = [];
        await this._questProgress(userId, { survival_run_5: 1 }, this.now(), pending);
        await this._writeReveals(userId, pending);
      }
      await this._checkLive(userId);
    });
  }

  // A pack opened: "Open packs" +1, then the live check ("Own heroes", "Own holographics").
  afterPack(userId) {
    return this._addAndCheck(userId, { packs: 1 });
  }

  // A hero or holographic crafted: "Craft cards" +1, then the live check.
  afterCraft(userId) {
    return this._addAndCheck(userId, { crafts: 1 });
  }

  _addAndCheck(userId, deltas) {
    return this.runExclusive(userId, async () => {
      await this._backfill(userId);
      await this.database.addCounters(userId, deltas);
      await this._checkLive(userId);
    });
  }

  // Pays every career step reached and not yet paid: the live measures (heroes won with, heroes owned,
  // holographics owned, level) and every counter.
  checkLive(userId) {
    return this.runExclusive(userId, async () => {
      await this._backfill(userId);
      await this._checkLive(userId);
    });
  }

  async _checkLive(userId) {
    const pending = [];
    await this._payReachedSteps(userId, pending);
    await this._writeReveals(userId, pending);
  }

  // ---- Day-one credit ----

  // Credits old progress once per account: wins and the best Survival run from the old stats, and every step
  // already reached of the general achievements they (and the collection and level) measure, shown as one
  // summary reveal rather than one per step.
  ensureBackfill(userId) {
    return this.runExclusive(userId, () => this._backfill(userId));
  }

  async _backfill(userId) {
    if (!await this.database.claimBackfill(userId)) return;
    const stats = await this.database.getPlayerStats(userId);
    await this.database.setCounter(userId, 'wins', stats.total_wins || 0);
    await this.database.setCounter(userId, 'best_survival', stats.highest_survival_run || 0);

    const shardsBefore = (await this.database.getUserById(userId)).shards || 0;
    const { steps, shards, lines } = await this._payReachedSteps(userId, null, BACKFILL_IDS);
    if (steps > 0) {
      await this.database.addReveal(userId, 'summary', null,
        { kind: 'summary', steps, shards, lines, totalsBefore: { shards: shardsBefore } });
    }
  }

  // ---- Achievements ----

  // Every measure an achievement reads: the counters, plus the live ones read from the account.
  async _measures(userId) {
    const counters = await this.database.getCounters(userId);
    const user = await this.database.getUserById(userId);
    return {
      ...counters,
      won_heroes: await this.database.addWonHeroes(userId, []),
      heroes_owned: this.enabledCount(user.available_heroes),
      holo_owned: this.enabledCount(user.holo_heroes),
      level: user.level || 1,
      enchanted_owned: this.enabledCount(user.enchanted_heroes || []),
      gilded_owned: this.enabledCount(user.gilded_heroes || []),
      legacies_unlocked: legaciesUnlockedCount(user, this.enabledNames()),
    };
  }

  // Pays one step (a career's stepIndex, or 0 for a feat) if it is still unpaid: the compare-and-set on
  // steps_paid makes it pay once. Adds its reveal to `pending` (unless null). Resolves the shards paid, or
  // null if the step was already paid.
  async _payStep(userId, a, stepIndex, pending) {
    if (!await this.database.markAchievementSteps(userId, a.id, stepIndex, stepIndex + 1)) return null;
    const shards = achievementShards(a, stepIndex);
    const balance = await this.database.addShards(userId, shards);
    if (pending) {
      pending.push({ kind: 'achievement', payload: achievementReveal(a, stepIndex, shards, balance - shards) });
    }
    return shards;
  }

  // Pays every career step reached and not yet paid (only the achievements in `only`, if given).
  // Resolves { steps, shards, lines } paid: one line per step, in the order paid.
  async _payReachedSteps(userId, pending, only = null) {
    const values = await this._measures(userId);
    const paid = await this.database.getAchievementSteps(userId);
    const lines = [];
    let steps = 0;
    let shards = 0;
    for (const a of CAREERS) {
      if (only && !only.includes(a.id)) continue;
      const value = values[a.measure] || 0;
      const reached = a.steps.filter(target => value >= target).length;
      for (let stepIndex = paid[a.id] || 0; stepIndex < reached; stepIndex++) {
        const got = await this._payStep(userId, a, stepIndex, pending);
        if (got === null) break;
        steps += 1;
        shards += got;
        lines.push({ id: `${a.id}:${stepIndex + 1}`, label: stepLabel(a, stepIndex), shards: got });
      }
    }
    return { steps, shards, lines };
  }

  // The three tabs with each line's progress, and the steps and shards so far. Reads only.
  async getAchievements(userId) {
    const values = await this._measures(userId);
    const paid = await this.database.getAchievementSteps(userId);
    const owned = new Set((await this.database.getUserById(userId)).available_heroes);
    const tabs = { general: [], heroes: [], rare: [] };
    let stepsDone = 0;
    let stepsTotal = 0;
    let shardsEarned = 0;

    for (const a of ACHIEVEMENTS) {
      const view = { id: a.id, text: a.text, kind: a.kind };
      if (a.hero) {
        view.hero = a.hero;
        view.owned = owned.has(a.hero);
      }
      if (a.kind === 'career') {
        const stepsPaid = Math.min(paid[a.id] || 0, a.steps.length);
        view.steps = a.steps;
        view.value = values[a.measure] || 0;
        view.done = stepsPaid >= a.steps.length;
        view.shards = view.done ? 0 : achievementShards(a, stepsPaid);
        stepsDone += stepsPaid;
        stepsTotal += a.steps.length;
        for (let i = 0; i < stepsPaid; i++) shardsEarned += achievementShards(a, i);
      } else {
        view.done = (paid[a.id] || 0) > 0;
        view.shards = achievementShards(a, 0);
        stepsTotal += 1;
        if (view.done) {
          stepsDone += 1;
          shardsEarned += view.shards;
        }
      }
      tabs[a.tab].push(view);
    }
    // Legacies: one line per legacy, its reward the legacy itself (not counted in the steps or the shards)
    const user = await this.database.getUserById(userId);
    tabs.legacies = legacyAchievements(user, this.enabledNames());
    return { tabs, stepsDone, stepsTotal, shardsEarned };
  }

  // ---- Unseen reveals ----

  // Applies quest progress and adds one quest reveal per quest that moved. Each reveal's totalsBefore is the
  // account just before that quest paid (a quest finished earlier in the same call already counted).
  async _questProgress(userId, amounts, date, pending) {
    const user = await this.database.getUserById(userId);
    let totals = { coins: user.victory_points || 0, level: user.level || 1, xp: user.xp || 0 };
    const changes = await this.applyQuestProgress(userId, amounts, date);
    for (const change of changes) {
      pending.push({
        kind: 'quest',
        mergeKey: `quest:${change.quest.scope}:${change.date}:${change.quest.id}`,
        payload: questReveal(change, totals),
      });
      if (change.done) {
        const reward = questReward(change.quest.scope);
        const levelled = applyXP({ level: totals.level, xp: totals.xp }, reward.xp);
        totals = { coins: totals.coins + reward.coins + levelled.coinsGained, level: levelled.level, xp: levelled.xp };
      }
    }
  }

  // Stores the reveals. A quest reveal merges into an unseen one for the same quest: the first before and
  // totalsBefore stay, the last after and done win. The merged reveal gets a new id, so a "seen" from a device
  // that fetched the older version cannot delete it before it was shown.
  async _writeReveals(userId, pending) {
    if (pending.length === 0) return;
    const stored = pending.some(r => r.mergeKey) ? await this.database.getReveals(userId) : [];
    for (const { kind, mergeKey, payload } of pending) {
      const existing = mergeKey ? stored.find(row => row.merge_key === mergeKey) : null;
      if (existing) {
        const merged = { ...payload, before: existing.payload.before, totalsBefore: existing.payload.totalsBefore };
        existing.id = await this.database.replaceReveal(userId, existing.id, kind, mergeKey, merged);
        existing.payload = merged;
      } else {
        const id = await this.database.addReveal(userId, kind, mergeKey || null, payload);
        if (mergeKey) stored.push({ id, kind, merge_key: mergeKey, payload });
      }
    }
  }

  // The reveals not seen yet, oldest first. The day-one credit and a live check run first.
  getReveals(userId) {
    return this.runExclusive(userId, async () => {
      await this._backfill(userId);
      await this._checkLive(userId);
      const rows = await this.database.getReveals(userId);
      return rows.map(row => ({ ...row.payload, id: row.id, kind: row.kind }));
    });
  }

  // Deletes the caller's seen reveals (for every device). Resolves how many went.
  markSeen(userId, ids) {
    return this.runExclusive(userId, () => this.database.deleteReveals(userId, ids));
  }
}

function questReveal({ quest, before, after, done }, totalsBefore) {
  return {
    kind: 'quest',
    questId: quest.id,
    scope: quest.scope,
    text: quest.text,
    target: quest.target,
    before,
    after,
    done,
    reward: questReward(quest.scope),
    totalsBefore: { ...totalsBefore },
  };
}

// A career step as one plaque line: "Win battles: 1,000", "Best Survival run: 5 wins".
function stepLabel(a, stepIndex) {
  const target = String(a.steps[stepIndex]).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${a.text}: ${target}${a.unit ? ` ${a.unit}` : ''}`;
}

// A legacy unlocked for a hero: an achievement reveal as strong as a hard feat, paying the legacy, not shards.
function legacyReveal(l, hero, value, shardsBefore) {
  return {
    kind: 'achievement',
    achievementId: `l_${l.key}`,
    tab: 'legacies',
    text: l.text,
    strength: 'hard',
    step: null,
    stepTarget: null,
    shards: 0,
    totalsBefore: { shards: shardsBefore },
    hero,
    legacy: { key: l.key, value },
  };
}

function achievementReveal(a, stepIndex, shards, shardsBefore) {
  const career = a.kind === 'career';
  const reveal = {
    kind: 'achievement',
    achievementId: a.id,
    tab: a.tab,
    text: a.text,
    strength: career ? (a.strength || 'normal') : a.kind,
    step: career ? stepIndex + 1 : null,
    stepTarget: career ? a.steps[stepIndex] : null,
    shards,
    totalsBefore: { shards: shardsBefore },
  };
  if (a.hero) reveal.hero = a.hero;
  return reveal;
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
