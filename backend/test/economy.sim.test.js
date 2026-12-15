// Pace simulation: plays simulated accounts through the real rule functions (packs, crafting, battle
// coins and XP, level-up coins, daily and weekly quests, the first-win and streak bonuses) and checks how
// many battles an average player needs to reach Survival (21 heroes) and the full collection. Every
// amount comes from the rule modules. Achievement shards are left out, so it is slightly slow if anything.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rollPack, PACK_PRICE, CRAFT_PRICE } = require('../packs');
const {
  applyXP, battleCoins, battleXP, streakBonus, QUEST_COINS, QUEST_XP, WEEKLY_QUEST_COINS, WEEKLY_QUEST_XP,
  FIRST_WIN_COINS, SURVIVAL_UNLOCK_HEROES, TUTORIAL_REWARD_COINS,
} = require('../economy');
const { GAUNTLET_STARTER_HEROES } = require('../database');
const heroes = require('../heros.json');

const ACCOUNTS = 2000;
const SEED = 20261123;
const DAY = 6; // battles a day: the dailies pay after each day, the first win of each day pays a bonus
const DAILIES = 3;
const WEEK = 42; // battles a week: the weekly pays after each week

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const enabled = heroes.filter(h => !h.disabled).map(h => h.name);

// One account from the end of the tutorial until it owns every enabled hero.
function playAccount(random) {
  const acct = {
    level: 2, xp: 0, coins: TUTORIAL_REWARD_COINS, shards: 0,
    owned: [...GAUNTLET_STARTER_HEROES], holo: []
  };
  const gainXP = amount => {
    const r = applyXP({ level: acct.level, xp: acct.xp }, amount);
    acct.level = r.level;
    acct.xp = r.xp;
    acct.coins += r.coinsGained;
  };
  const spend = () => {
    while (acct.coins >= PACK_PRICE && acct.owned.length < enabled.length) {
      acct.coins -= PACK_PRICE;
      const { card, shards } = rollPack({ heroes, owned: acct.owned, holo: acct.holo, random });
      if (card.kind === 'new' || card.kind === 'holo') acct.owned.push(card.name);
      if (card.kind === 'holo' || card.kind === 'holo_upgrade') acct.holo.push(card.name);
      acct.shards += shards;
    }
    while (acct.shards >= CRAFT_PRICE && acct.owned.length < enabled.length) {
      acct.shards -= CRAFT_PRICE;
      acct.owned.push(enabled.find(name => !acct.owned.includes(name)));
    }
  };

  let battles = 0;
  let toSurvival = null;
  let streak = 0;
  let wonToday = false;
  const record = () => {
    if (toSurvival === null && acct.owned.length >= SURVIVAL_UNLOCK_HEROES) toSurvival = battles;
  };
  spend();
  record();
  while (acct.owned.length < enabled.length) {
    battles += 1;
    const ending = random() < 0.5 ? 'win' : 'loss';
    const alive = 1 + Math.floor(random() * 3);
    acct.coins += battleCoins('random', ending, alive);
    if (ending === 'win') {
      streak += 1;
      acct.coins += streakBonus(streak);
      if (!wonToday) acct.coins += FIRST_WIN_COINS;
      wonToday = true;
    } else {
      streak = 0;
    }
    gainXP(battleXP(ending));
    if (battles % DAY === 0) {
      acct.coins += DAILIES * QUEST_COINS;
      gainXP(DAILIES * QUEST_XP);
      wonToday = false;
    }
    if (battles % WEEK === 0) {
      acct.coins += WEEKLY_QUEST_COINS;
      gainXP(WEEKLY_QUEST_XP);
    }
    spend();
    record();
  }
  return { toSurvival, toFull: battles };
}

const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
// Nearest-rank percentile
const percentile = (xs, p) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
};

// The full-collection bound was 100-170 battles for 41 heroes. David (2026-12-15): the pace is right and stays as it
// is when heroes are added (players craft them, and each new hero brings its own achievement shards), so the bound
// grows with the roster: 100-170 battles per 41 heroes.
const fullBound = n => [Math.round((100 * n) / 41), Math.round((170 * n) / 41)];

test('average player reaches Survival in 15-30 battles and the full collection in 100-170 per 41 heroes', t => {
  assert.equal(enabled.length, 43);
  const random = mulberry32(SEED);
  const runs = Array.from({ length: ACCOUNTS }, () => playAccount(random));
  const survival = runs.map(r => r.toSurvival);
  const full = runs.map(r => r.toFull);

  const summary = (label, xs) =>
    `${label}: mean ${mean(xs).toFixed(1)}, p10 ${percentile(xs, 10)}, p90 ${percentile(xs, 90)}`;
  t.diagnostic(summary('battles to 21 heroes', survival));
  t.diagnostic(summary('battles to all 43 heroes', full));

  const survivalMean = mean(survival);
  const fullMean = mean(full);
  assert.ok(survivalMean >= 15 && survivalMean <= 30, `Survival mean ${survivalMean} outside 15-30`);
  const [low, high] = fullBound(enabled.length);
  assert.ok(fullMean >= low && fullMean <= high, `full collection mean ${fullMean} outside ${low}-${high}`);
});
