// What the battle rewards screen shows once a battle's XP arrives.

import type { CoinLine } from '../types';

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
}

interface SurvivalBonus { victoryPointsGained?: number; newVictoryPoints?: number; lines?: CoinLine[] }

/**
 * Survival's first-win and streak coins, which arrive after the match's (or the run's) own rewards: added to
 * what the box already shows, never replacing it. With nothing shown yet (a match that did not end the run),
 * the box shows the bonus alone, at the player's current XP. The lines' total is the box's total, and the
 * counter ends at the new balance. Applying the same message twice changes nothing.
 */
export function withSurvivalBonus(
  shown: ShownRewards | null,
  bonus: SurvivalBonus,
  now: { xp: number; level: number },
): ShownRewards {
  const lines = bonus.lines || [];
  if (shown && lines.length > 0 && shown.coinLines?.includes(lines[0])) return shown;
  const base: ShownRewards = shown || {
    oldXP: now.xp, newXP: now.xp, xpGained: 0, oldLevel: now.level, newLevel: now.level,
    oldVictoryPoints: 0, newVictoryPoints: 0, victoryPointsGained: 0, leveledUp: false,
  };
  const gained = base.victoryPointsGained + (bonus.victoryPointsGained || 0);
  const balance = bonus.newVictoryPoints ?? base.newVictoryPoints + (bonus.victoryPointsGained || 0);
  return {
    ...base,
    oldVictoryPoints: balance - gained,
    newVictoryPoints: balance,
    victoryPointsGained: gained,
    coinLines: [...(base.coinLines || []), ...lines],
  };
}
