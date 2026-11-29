import { QuestView, QuestsUpdate, Reveal } from '../types';

// Level-up coins, as the server pays them (economy.js LEVEL_UP_COINS)
export const LEVEL_UP_COINS = 20;

// Mirrors XPBar: level N needs min(N, 20) * 25 XP, so 500 a level from 20 on. Levels have no cap.
export const xpForLevel = (level: number) => Math.min(level, 20) * 25;

export const toAbsoluteXP = (level: number, xp: number) => {
  let total = xp;
  for (let l = 1; l < level; l++) total += xpForLevel(l);
  return total;
};

export const fromAbsoluteXP = (absolute: number) => {
  let level = 1;
  let xp = absolute;
  while (xp >= xpForLevel(level)) {
    xp -= xpForLevel(level);
    level++;
  }
  return { level, xp };
};

// The order reveals play in: quests that only moved, then finished quests, then the day-one summary, then
// achievements smallest first. Within a group the server's order (oldest first) is kept.
const rank = (reveal: Reveal) => {
  switch (reveal.kind) {
    case 'quest': return reveal.done ? 1 : 0;
    case 'summary': return 2;
    case 'achievement':
      return reveal.strength === 'very_hard' ? 5 : reveal.strength === 'hard' ? 4 : 3;
    default: return 6;
  }
};

export function orderReveals(reveals: Reveal[]): Reveal[] {
  return reveals
    .map((reveal, index) => ({ reveal, index }))
    .sort((a, b) => rank(a.reveal) - rank(b.reveal) || a.index - b.index)
    .map(({ reveal }) => reveal);
}

// One quest row's key, the same for its reveal and its row in the quest box
export const questKey = (scope: 'daily' | 'weekly', id: string) => `${scope}:${id}`;

// A quest reveal the quest box cannot play: left from an earlier day or week (its quest is not in today's box),
// or behind the row's live progress (the same quest drawn again later). Its pay is already in the live totals.
// The same test as the row's own guard (PlayerPanel QuestRow).
export function staleQuestReveal(reveal: Reveal, daily: QuestView[], weekly: QuestView | null): boolean {
  if (reveal.kind !== 'quest') return false;
  const key = questKey(reveal.scope, reveal.questId);
  const row = (weekly ? [...daily, weekly] : daily).find(quest => questKey(quest.scope, quest.id) === key);
  return !row || reveal.after > row.progress || (reveal.done && !row.completed);
}

export type Totals = { coins: number; level: number; xp: number };

// The top bar's totals while reveals have not played yet: the live totals minus what the unplayed finished
// quests paid (their coins, their XP, and 20 coins for each level that XP crossed). Never below 0.
export function displayTotals(live: Totals, unplayed: Reveal[]): Totals {
  let coins = 0;
  let xp = 0;
  for (const reveal of unplayed) {
    if (reveal.kind !== 'quest' || !reveal.done) continue;
    coins += reveal.reward.coins;
    xp += reveal.reward.xp;
  }
  if (coins === 0 && xp === 0) return live;

  const before = fromAbsoluteXP(Math.max(0, toAbsoluteXP(live.level, live.xp) - xp));
  const levelsCrossed = Math.max(0, live.level - before.level);
  return {
    coins: Math.max(0, live.coins - coins - levelsCrossed * LEVEL_UP_COINS),
    level: before.level,
    xp: before.xp,
  };
}

// Today's dailies and the week's weekly. An old server sends only `quests` (dailies, with `reward: { xp, vp }`).
export function questsOf(update: QuestsUpdate): { daily: QuestView[]; weekly: QuestView | null } {
  if (update.daily) return { daily: update.daily, weekly: update.weekly ?? null };
  return { daily: (update.quests || []).map(fromOldQuest), weekly: null };
}

function fromOldQuest(quest: QuestView): QuestView {
  const reward = (quest.reward || {}) as { coins?: number; vp?: number; xp?: number };
  return {
    ...quest,
    scope: quest.scope || 'daily',
    reward: { coins: reward.coins ?? reward.vp ?? 0, xp: reward.xp ?? 0 },
  };
}
