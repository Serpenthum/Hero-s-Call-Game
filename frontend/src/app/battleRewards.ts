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
  gameId?: string | null; // the battle these rewards are for
  survivalBonus?: boolean; // that battle's Survival bonus is already in
}

interface SurvivalBonus { gameId?: string; victoryPointsGained?: number; newVictoryPoints?: number; lines?: CoinLine[] }

/**
 * Survival's first-win and streak coins, which arrive after the match's (or the run's) own rewards: added to
 * the box for the same battle, never replacing it. A box from another battle (or none: a match that did not
 * end the run) gives way to the bonus alone, at the player's current XP. The lines' total is the box's total,
 * and the counter ends at the new balance. A battle's bonus goes in once, however often it arrives, and a
 * bonus for an earlier battle than the latest one (`currentGame`) is left out.
 */
export function withSurvivalBonus(
  shown: ShownRewards | null,
  bonus: SurvivalBonus,
  now: { xp: number; level: number },
  currentGame: string | null,
): ShownRewards | null {
  if (bonus.gameId && currentGame && bonus.gameId !== currentGame) return shown;
  const gameId = bonus.gameId ?? currentGame;
  const sameGame = shown && shown.gameId === gameId ? shown : null;
  if (sameGame?.survivalBonus) return shown;
  const base: ShownRewards = sameGame || {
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
    coinLines: [...(base.coinLines || []), ...(bonus.lines || [])],
    gameId,
    survivalBonus: true,
  };
}
