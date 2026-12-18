// What the end-of-battle screen shows for a battle's rewards: the coin plaques (the win line split into its base
// and one coin for each hero alive), the level-up coins, and the XP bar's start and end. Every amount is the
// server's; nothing here knows what a battle pays.

import type { CoinLine } from '../types';
import type { IconName } from '../components/ui/Icon';
import { xpForLevel } from '../lobby/revealOrder';

export interface EndRewards {
  oldXP: number;
  newXP: number;
  xpGained: number;
  oldLevel: number;
  newLevel: number;
  oldVictoryPoints: number;
  newVictoryPoints: number;
  victoryPointsGained: number;
  leveledUp: boolean;
  coinLines?: CoinLine[]; // one line for each thing that paid coins; missing from old servers
}

export interface EndPlaque {
  label: string | null; // null: an amount with no name (an old server's single total)
  coins: number;
  bonus: boolean;
  icon: IconName;
  heroes: number[]; // the team places that each pay one coin after this plaque
}

export interface EndXP {
  level: number; // the level the bar starts on
  from: number;
  need: number;
  gain: number;
  to: number; // where the bar ends when no level is crossed
  up: { level: number; xp: number; need: number } | null;
}

export interface EndPlan {
  key: string; // the same rewards give the same key
  plaques: EndPlaque[];
  levelUpCoins: number;
  coinsFrom: number;
  coinsTo: number;
  xp: EndXP;
}

// The server's win line (backend/economy.js battleLine): "Win, 2 heroes alive"
const WIN_LINE = /^Win, (\d+) hero(?:es)? alive$/;
// The win rule pays its base plus one coin for each hero alive; these modes have other rules
const NO_HERO_COINS = ['survival', 'tutorial'];

/**
 * The win line as its base and the heroes that each pay one coin, or null when it cannot be told apart: the line
 * is not the win line, the mode has no such rule, the board's living heroes are not the number the line names
 * (a late board), or nothing would be left for the base.
 */
export function splitWinLine(line: CoinLine, alive: boolean[], mode?: string | null): { base: number; heroes: number[] } | null {
  if (line.bonus || (mode && NO_HERO_COINS.includes(mode))) return null;
  const match = WIN_LINE.exec(line.label);
  if (!match) return null;
  const heroes = alive.flatMap((lives, i) => (lives ? [i] : []));
  if (heroes.length === 0 || heroes.length !== Number(match[1])) return null;
  const base = line.coins - heroes.length;
  if (!Number.isInteger(base) || base < 1) return null;
  return { base, heroes };
}

function iconFor(line: CoinLine): IconName {
  if (line.bonus) {
    if (/in a row/i.test(line.label)) return 'flame';
    if (/first win/i.test(line.label)) return 'sun';
    return 'star';
  }
  return /^win/i.test(line.label) ? 'swords' : 'shield';
}

export function battleEndPlan(rewards: EndRewards, alive: boolean[], mode?: string | null): EndPlan {
  const lines = rewards.coinLines && rewards.coinLines.length > 0 ? rewards.coinLines : null;
  const gained = Math.max(0, rewards.victoryPointsGained);
  const plaques: EndPlaque[] = [];
  let levelUpCoins = 0;
  if (lines) {
    let split = false;
    for (const line of lines) {
      const parts = split ? null : splitWinLine(line, alive, mode);
      if (parts) {
        split = true;
        plaques.push({ label: 'Win', coins: parts.base, bonus: false, icon: 'swords', heroes: parts.heroes });
      } else {
        plaques.push({ label: line.label, coins: line.coins, bonus: line.bonus, icon: iconFor(line), heroes: [] });
      }
    }
    // A level up's coins are the coins gained that no line accounts for
    const fromLines = lines.reduce((sum, line) => sum + line.coins, 0);
    if (rewards.leveledUp) levelUpCoins = Math.max(0, gained - fromLines);
  } else if (gained > 0) {
    // No lines (an old server, the tutorial): the single amount
    plaques.push({ label: null, coins: gained, bonus: false, icon: 'swords', heroes: [] });
  }

  const crossed = rewards.leveledUp && rewards.newLevel > rewards.oldLevel;
  const gain = Math.max(0, rewards.xpGained);
  const level = crossed ? rewards.oldLevel : rewards.newLevel;
  const need = xpForLevel(level);
  const newNeed = xpForLevel(rewards.newLevel);
  const xp: EndXP = crossed
    ? {
      level, need, gain,
      from: Math.min(Math.max(0, rewards.oldXP), need),
      to: need,
      up: { level: rewards.newLevel, xp: Math.min(Math.max(0, rewards.newXP), newNeed), need: newNeed },
    }
    : {
      level, need, gain,
      // After a level up the XP left over can be less than the gain: the bar never starts below 0
      from: Math.min(Math.max(0, rewards.newXP - gain), need),
      to: Math.min(Math.max(0, rewards.newXP), need),
      up: null,
    };

  const key = [
    rewards.oldVictoryPoints, rewards.newVictoryPoints, gained, rewards.oldXP, rewards.newXP, gain,
    rewards.oldLevel, rewards.newLevel, rewards.leveledUp ? 1 : 0,
    plaques.map(p => `${p.label}|${p.coins}|${p.bonus ? 1 : 0}|${p.heroes.join('.')}`).join(';'),
  ].join(',');
  return { key, plaques, levelUpCoins, coinsFrom: rewards.oldVictoryPoints, coinsTo: rewards.newVictoryPoints, xp };
}

/** The coins every plaque, hero and level up of the plan pays, together. */
export const planCoins = (plan: EndPlan): number =>
  plan.plaques.reduce((sum, p) => sum + p.coins + p.heroes.length, 0) + plan.levelUpCoins;
