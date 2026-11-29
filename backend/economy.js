// The economy rules in one place: XP needed per level, coins for a level up, coins and XP for a battle,
// the daily and weekly quests, the win bonuses, achievement shards, the Survival run prize and the
// tutorial payout. Nothing here changes a hero or a battle.
const LEVEL_UP_COINS = 20;
const TUTORIAL_REWARD_COINS = 80;
const QUEST_COINS = 10;
const QUEST_XP = 15;
const WEEKLY_QUEST_COINS = 50;
const WEEKLY_QUEST_XP = 50;
// First win of the UTC day, and the win streak: +2 coins for each win from the third in a row onward.
const FIRST_WIN_COINS = 5;
const STREAK_COINS = 2;
const STREAK_FROM = 3;
// Achievement shards: career steps 1 to 5, and feats by kind.
const CAREER_SHARDS = [10, 20, 40, 80, 150];
const FEAT_SHARDS = { hard: 60, very_hard: 120 };
// Survival is offered once a player owns this many heroes (a full run uses 7 wins x 3 heroes)
const SURVIVAL_UNLOCK_HEROES = 21;
// Coins paid to start a Survival run.
const SURVIVAL_ENTRY = 20;
// Survival run prize in coins, by wins in the run (0 to 7).
const SURVIVAL_PRIZE = { 0: 0, 1: 5, 2: 10, 3: 20, 4: 30, 5: 45, 6: 60, 7: 80 };
// Special packs won at the end of a Survival run, by wins (only 6 and 7 wins give any).
const SURVIVAL_PACKS = { 6: 1, 7: 2 };

// level x 25 up to level 20, then 500 for every level after; levels have no cap.
function xpForNextLevel(level) {
  return Math.min(level, 20) * 25;
}

// Adds XP, carrying the leftover across as many levels as it covers.
function applyXP({ level, xp }, gain) {
  let lvl = level;
  let total = xp + gain;
  let levelsGained = 0;
  while (total >= xpForNextLevel(lvl)) {
    total -= xpForNextLevel(lvl);
    lvl += 1;
    levelsGained += 1;
  }
  return { level: lvl, xp: total, levelsGained, coinsGained: levelsGained * LEVEL_UP_COINS };
}

// Ending: 'win' | 'win_by_surrender' | 'loss' | 'quit_early' | 'tie'.
// reason: 'victory' | 'surrender' | 'disconnect' | 'tie'.
// Leaving (surrender or disconnect) before any of your own heroes is down is quitting early.
function endingFor({ reason, isWinner, ownHeroesDown }) {
  if (reason === 'tie') return 'tie';
  const left = reason === 'surrender' || reason === 'disconnect';
  if (isWinner) return left ? 'win_by_surrender' : 'win';
  return left && ownHeroesDown === 0 ? 'quit_early' : 'loss';
}

// mode: 'random' | 'draft'. A full win pays a base plus 1 per hero alive; a win by surrender is flat.
function battleCoins(mode, ending, heroesAlive) {
  const draft = mode === 'draft';
  switch (ending) {
    case 'win': return (draft ? 3 : 2) + heroesAlive;
    case 'win_by_surrender': return draft ? 4 : 3;
    case 'loss': return 2;
    case 'tie': return 2;
    default: return 0; // quit_early
  }
}

// The battle's own line on the end screen (CoinLine: { label, coins, bonus }), or null for quitting early.
function battleLine(ending, heroesAlive, coins) {
  switch (ending) {
    case 'win': return { label: `Win, ${heroesAlive} ${heroesAlive === 1 ? 'hero' : 'heroes'} alive`, coins, bonus: false };
    case 'win_by_surrender': return { label: 'Win by surrender', coins, bonus: false };
    case 'loss': return { label: 'Good fight', coins, bonus: false };
    case 'tie': return { label: 'Tie', coins, bonus: false };
    default: return null; // quit_early
  }
}

// Streak coins for a win, given the streak including that win.
function streakBonus(streak) {
  return streak >= STREAK_FROM ? STREAK_COINS : 0;
}

function battleXP(ending) {
  switch (ending) {
    case 'win':
    case 'win_by_surrender':
    case 'tie':
      return 10;
    case 'loss': return 5;
    default: return 0; // quit_early
  }
}

module.exports = {
  LEVEL_UP_COINS, TUTORIAL_REWARD_COINS, QUEST_COINS, QUEST_XP, WEEKLY_QUEST_COINS, WEEKLY_QUEST_XP,
  FIRST_WIN_COINS, STREAK_COINS, STREAK_FROM, CAREER_SHARDS, FEAT_SHARDS, SURVIVAL_UNLOCK_HEROES,
  SURVIVAL_ENTRY, SURVIVAL_PRIZE, SURVIVAL_PACKS, xpForNextLevel, applyXP, endingFor, battleCoins, battleLine, battleXP, streakBonus,
};
