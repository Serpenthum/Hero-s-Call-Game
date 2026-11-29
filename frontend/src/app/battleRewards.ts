// What the battle rewards screen shows once a battle's XP arrives.

import type { CoinLine, Reveal } from '../types';
import { LEVEL_UP_COINS, displayTotals, fromAbsoluteXP, toAbsoluteXP } from '../lobby/revealOrder';

export interface BattleRewards {
  oldXP: number;
  newXP: number;
  xpGained: number;
  oldLevel: number;
  newLevel: number;
  oldVictoryPoints: number;
  newVictoryPoints: number;
  victoryPointsGained: number;
  leveledUp: boolean;
}

interface XPUpdate { xpGained?: number; newXP: number; newLevel: number; leveledUp?: boolean; vpGained?: number }

/**
 * The rewards from an 'xp-update' alone. Coins start from the current balance and count only the
 * level-up coins the update carries; a 'victory-points-update' for the same battle, when one follows,
 * replaces them. Nothing is carried over from an earlier battle's rewards.
 */
export function rewardsFromXPUpdate(
  data: XPUpdate,
  before: { xp: number; level: number; victoryPoints: number },
): BattleRewards {
  const coins = data.vpGained || 0;
  return {
    oldXP: before.xp,
    newXP: data.newXP,
    xpGained: data.xpGained || 0,
    oldLevel: before.level,
    newLevel: data.newLevel,
    oldVictoryPoints: before.victoryPoints,
    newVictoryPoints: before.victoryPoints + coins,
    victoryPointsGained: coins,
    leveledUp: data.leveledUp || false,
  };
}

export interface ShownRewards extends BattleRewards {
  coinLines?: CoinLine[]; // each thing that paid coins; missing from old servers
  gameId?: string | null; // the battle these rewards are for
}

/**
 * The rewards as the end screen shows them: with the quest pay a reveal has yet to play counted as paid last, the
 * same "quest paid last" totals the lobby's top bar shows (displayTotals), so nothing goes down between the end
 * screen and the lobby. The box ends on what the lobby shows on arrival; its quests' coins and XP arrive in the
 * lobby's reveal, and a level their XP crosses is the reveal's level up, not the battle's. The server paid the
 * quest first, so a level the battle's XP crossed there may be the quest's here: its 20 coins move with it.
 * `reveals` are all the reveals not played yet (an earlier battle's too, which the top bar also holds back).
 */
export function questPaidLast(rewards: ShownRewards, reveals: Reveal[]): ShownRewards {
  const questXP = reveals.reduce((sum, r) => sum + (r.kind === 'quest' && r.done ? r.reward.xp : 0), 0);
  const questCoins = reveals.reduce((sum, r) => sum + (r.kind === 'quest' && r.done ? r.reward.coins : 0), 0);
  if (questXP === 0 && questCoins === 0) return rewards;

  const live = { coins: rewards.newVictoryPoints, level: rewards.newLevel, xp: rewards.newXP };
  const end = displayTotals(live, reveals);
  const start = fromAbsoluteXP(Math.max(0, toAbsoluteXP(end.level, end.xp) - rewards.xpGained));
  // The levels the battle's own XP crossed: on the server (quest XP first) and as shown (quest XP last)
  const serverStart = fromAbsoluteXP(Math.max(0, toAbsoluteXP(live.level, live.xp) - rewards.xpGained)).level;
  const levelsShown = end.level - start.level;
  const levelCoins = LEVEL_UP_COINS * (levelsShown - (live.level - serverStart));
  const gained = Math.max(0, rewards.victoryPointsGained + levelCoins);
  return {
    ...rewards,
    oldXP: start.xp,
    newXP: end.xp,
    oldLevel: start.level,
    newLevel: end.level,
    leveledUp: levelsShown > 0,
    oldVictoryPoints: Math.max(0, end.coins - gained),
    newVictoryPoints: end.coins,
    victoryPointsGained: gained,
  };
}
