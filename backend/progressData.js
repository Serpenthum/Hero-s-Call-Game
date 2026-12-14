// The quest and achievement lines as data: what each one says, what it counts and what it pays.
// The tally, quests and achievements read these; amounts come from economy.js.
const {
  QUEST_COINS, QUEST_XP, WEEKLY_QUEST_COINS, WEEKLY_QUEST_XP, CAREER_SHARDS, FEAT_SHARDS,
} = require('./economy');

// Daily quests: three a day, one from each group. needsSurvival: offered only with Survival unlocked.
const DAILY_QUESTS = [
  { id: 'd_play3', scope: 'daily', group: 'play', text: 'Play 3 battles', target: 3, counts: 'battles' },
  { id: 'd_draft2', scope: 'daily', group: 'play', text: 'Play 2 Draft battles', target: 2, counts: 'draft_battles' },
  {
    id: 'd_survival2', scope: 'daily', group: 'play', text: 'Play 2 Survival matches', target: 2,
    counts: 'survival_matches', needsSurvival: true,
  },
  { id: 'd_win1', scope: 'daily', group: 'win', text: 'Win 1 battle', target: 1, counts: 'wins' },
  { id: 'd_win2', scope: 'daily', group: 'win', text: 'Win 2 battles', target: 2, counts: 'wins' },
  { id: 'd_damage40', scope: 'daily', group: 'battle', text: 'Deal 40 damage', target: 40, counts: 'damage' },
  { id: 'd_defeat4', scope: 'daily', group: 'battle', text: 'Defeat 4 enemy heroes', target: 4, counts: 'defeats' },
  { id: 'd_crit2', scope: 'daily', group: 'battle', text: 'Land 2 critical hits', target: 2, counts: 'crits' },
  { id: 'd_ability5', scope: 'daily', group: 'battle', text: 'Use 5 abilities', target: 5, counts: 'abilities' },
];

// Weekly quest: one a week, reset Monday 00:00 UTC.
const WEEKLY_QUESTS = [
  { id: 'w_win10', scope: 'weekly', text: 'Win 10 battles', target: 10, counts: 'wins' },
  { id: 'w_play20', scope: 'weekly', text: 'Play 20 battles', target: 20, counts: 'battles' },
  { id: 'w_defeat40', scope: 'weekly', text: 'Defeat 40 enemy heroes', target: 40, counts: 'defeats' },
  { id: 'w_dailies10', scope: 'weekly', text: 'Complete 10 daily quests', target: 10, counts: 'dailies' },
  {
    id: 'w_survival5', scope: 'weekly', text: 'Finish a Survival run with 5 or more wins', target: 1,
    counts: 'survival_run_5', needsSurvival: true,
  },
];

function questReward(scope) {
  return scope === 'weekly'
    ? { coins: WEEKLY_QUEST_COINS, xp: WEEKLY_QUEST_XP }
    : { coins: QUEST_COINS, xp: QUEST_XP };
}

// unit: a word after a step's target where the text alone doesn't say what it counts ("Best Survival run: 5 wins").
// shards: one per step, in place of CAREER_SHARDS; strength: the reveal's kicker ('normal' unless set).
const general = (id, text, steps, measure, unit = null, { shards, strength } = {}) =>
  ({ id, tab: 'general', text, kind: 'career', steps, measure, ...(unit && { unit }),
    ...(shards && { shards }), ...(strength && { strength }) });

const GENERAL = [
  general('g_wins', 'Win battles', [10, 50, 200, 1000], 'wins'),
  general('g_draft_wins', 'Win Draft battles', [10, 50, 200], 'draft_wins'),
  general('g_survival_wins', 'Win Survival matches', [10, 50, 200], 'survival_wins'),
  general('g_best_survival', 'Best Survival run', [3, 5, 7], 'best_survival', 'wins'),
  general('g_seven_wins', 'Win 7 in a Survival run', [1, 5, 10], 'perfect_runs', null,
    { shards: [300, 600, 1000], strength: 'hard' }),
  general('g_one_left', 'Win with one hero left', [5, 25, 100], 'win_one_left'),
  general('g_second', 'Win going second', [10, 50], 'win_second'),
  general('g_streak', 'Wins in a row', [3, 5, 10], 'best_streak'),
  general('g_won_heroes', 'Win with different heroes on your team', [10, 20, 40], 'won_heroes'),
  general('g_damage', 'Deal damage', [500, 5000, 25000], 'damage'),
  general('g_defeats', 'Defeat enemy heroes', [50, 500, 2500], 'defeats'),
  general('g_crits', 'Land critical hits', [25, 250, 1000], 'crits'),
  general('g_heals', 'Heal HP', [100, 1000, 5000], 'heals'),
  general('g_heroes', 'Own heroes', [20, 30, 40], 'heroes_owned'),
  general('g_holo', 'Own holographics', [1, 5, 10, 20, 40], 'holo_owned'),
  general('g_packs', 'Open packs', [10, 50, 200], 'packs'),
  general('g_crafts', 'Craft cards', [1, 5, 20], 'crafts'),
  general('g_dailies', 'Complete daily quests', [10, 50, 200], 'dailies'),
  general('g_weeklies', 'Complete weekly quests', [5, 20, 50], 'weeklies'),
  general('g_level', 'Reach level', [5, 10, 20, 30, 50], 'level'),
  // Hero looks (2026-11-29)
  general('g_legacies', 'Unlock legacies', [1, 5, 20, 50], 'legacies_unlocked'),
  general('g_enchanted', 'Own Enchanted cards', [1, 3, 10], 'enchanted_owned'),
  general('g_gilded', 'Gild heroes', [1, 5, 20], 'gilded_owned'),
];

const heroId = hero => `h_${hero.toLowerCase().replace(/ /g, '_')}`;
// A hero career counts under 'hero:<Hero Name>'; a feat's measure is its own id.
const career = (hero, text, steps) =>
  ({ id: heroId(hero), tab: 'heroes', text, kind: 'career', steps, measure: `hero:${hero}`, hero });
const feat = (hero, text, kind) => ({ id: heroId(hero), tab: 'heroes', text, kind, measure: heroId(hero), hero });

const HEROES = [
  career('Ace', 'Turn a roll of 1 into a crit with Ace Up The Sleeve', [3, 10, 30]),
  feat('Angel', 'Resurrect an ally that then defeats an enemy', 'hard'),
  career('Arcane Archer', 'Hit with Far Shot at full HP', [5, 25, 100]),
  career('Assassin', 'Give Poison with Poison Strike', [15, 75, 300]),
  career('Barbarian', 'Defeat heroes with Reckless Swing', [3, 15, 60]),
  career('Beast Tamer', 'Deal damage with Command Attack', [40, 200, 800]),
  feat('Berserker', 'Deal 10 damage in one hit', 'hard'),
  career('Blood Hunter', 'Deal damage with Crimson Rite', [40, 200, 800]),
  feat('Bomber', 'Defeat the hero that defeated Bomber, with Explosion', 'hard'),
  career('Brawler', 'Hit with both attacks in one turn', [10, 40, 150]),
  career('Cavalier', 'Allies hit Ridden Down enemies', [5, 25, 100]),
  feat('Champion', 'Win with Champion as your last hero standing', 'hard'),
  career('Cleric', 'Allies hit thanks to Bless', [5, 25, 100]),
  career('Crusher', "Land Pummel's extra 1D6", [5, 25, 100]),
  career('Diplomat', 'Allies deal damage with Declare War', [30, 150, 600]),
  career('Dragon Rider', 'Defeat heroes with Fire Breath', [3, 15, 60]),
  career('Druid', 'Heal HP', [30, 150, 600]),
  career('Dual Defender', 'Disarm enemies', [10, 40, 150]),
  career('Elementalist', 'Hit 2 enemies with one Thunderclap', [10, 40, 150]),
  feat('Engineer', 'Turrets deal 10 damage in one battle', 'hard'),
  feat('Fighter', 'Defeat 2 heroes with one Cleave', 'hard'),
  career('Hacker', 'Defeat heroes with hacked heroes', [3, 15, 60]),
  career('Hoarder', 'Collect Weapons', [10, 40, 150]),
  feat('Mech', 'Defeat 2 enemies with Self Destruct', 'hard'),
  career('Medic', 'Heal HP with Emergency Heal', [30, 150, 600]),
  feat('Monk', 'Deflect 2 attacks in one battle', 'hard'),
  career('Ninja', 'Vanish', [10, 40, 150]),
  career('Paladin', 'Taunt enemies with Shield of Faith', [5, 25, 100]),
  career('Piercer', "Deal Piercing Strike's extra 1D6", [5, 25, 100]),
  feat('Plague Spreader', 'Give 8 Poison in one battle', 'hard'),
  career('Planar', 'Silence enemies with Plane of Silence', [10, 40, 150]),
  feat('Pyromancer', 'Defeat 2 heroes with one Incinerate', 'very_hard'),
  career('Ranger', 'Deal damage with Ranger', [50, 250, 1000]),
  career('Reaper', 'Heal to full with Soul Harvest', [3, 15, 60]),
  career('Shaman', 'Hit with Elemental Strike at 3 Totems', [5, 25, 100]),
  career('Shroomguard', 'Remove Poison from allies with Cleansing Spores', [5, 25, 100]),
  career('Silencer', 'Silence enemies', [10, 40, 150]),
  career('Sorcerer', 'Cast again with Twin Spell', [5, 25, 100]),
  career('Swordsman', 'Land critical hits', [5, 25, 100]),
  career('Timekeeper', 'Defeat heroes with Chrono Shift', [3, 15, 60]),
  career('Warden', 'Retaliate against attackers', [10, 40, 150]),
  career('Warlock', 'Heal HP with Vitality Drain', [25, 120, 500]),
  feat('Wizard', 'Defeat 2 heroes with one Fireball', 'hard'),
];

const rare = (id, text, kind) => ({ id, tab: 'rare', text, kind, measure: id });

const RARE = [
  rare('r_all_alive', 'Win with all three heroes alive', 'hard'),
  rare('r_one_hp', 'Win with a hero at exactly 1 HP', 'hard'),
  rare('r_two_one_action', 'Defeat 2 enemies with one action', 'hard'),
  rare('r_eight_turns', 'Win within 8 of your turns', 'hard'),
  rare('r_three_one_action', 'Defeat all 3 enemies with one action', 'very_hard'),
  rare('r_last_vs_three', 'Win with your last hero after the enemy still had all three', 'very_hard'),
  rare('r_full_hp_crit', 'Land a crit that defeats a hero at full HP', 'very_hard'),
];

const ACHIEVEMENTS = [...GENERAL, ...HEROES, ...RARE];

// Measures read from the account when checked, not counted up by the tally.
const LIVE_MEASURES = ['won_heroes', 'heroes_owned', 'holo_owned', 'level', 'legacies_unlocked', 'enchanted_owned', 'gilded_owned'];

// Shards for one career step (stepIndex 0 to 4) or for a feat.
function achievementShards(a, stepIndex) {
  return a.kind === 'career' ? (a.shards || CAREER_SHARDS)[stepIndex] : FEAT_SHARDS[a.kind];
}

module.exports = { DAILY_QUESTS, WEEKLY_QUESTS, questReward, ACHIEVEMENTS, LIVE_MEASURES, achievementShards };
