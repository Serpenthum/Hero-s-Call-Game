import { describe, it, expect } from 'vitest';
import { questPaidLast, rewardsFromXPUpdate, type ShownRewards } from './battleRewards';
import { displayTotals } from '../lobby/revealOrder';
import type { CoinLine, Reveal } from '../types';

describe('rewardsFromXPUpdate', () => {
  const before = { xp: 10, level: 3, victoryPoints: 57 };

  it('an xp-update with no coin update for this battle shows no coin gain', () => {
    // A friend-room battle: XP only, and no coin update follows
    expect(rewardsFromXPUpdate({ xpGained: 15, newXP: 25, newLevel: 3, leveledUp: false }, before)).toEqual({
      oldXP: 10, newXP: 25, xpGained: 15, oldLevel: 3, newLevel: 3,
      oldVictoryPoints: 57, newVictoryPoints: 57, victoryPointsGained: 0,
      leveledUp: false,
    });
  });

  it('counts the level-up coins the xp-update carries', () => {
    expect(rewardsFromXPUpdate({ xpGained: 70, newXP: 5, newLevel: 4, leveledUp: true, vpGained: 3 }, before)).toMatchObject({
      oldVictoryPoints: 57, newVictoryPoints: 60, victoryPointsGained: 3, leveledUp: true,
    });
  });
});

describe('questPaidLast: the end screen ends where the lobby starts', () => {
  // A quest the battle finished: 10 coins and 15 XP, paid by the server before the battle's own rewards
  const questReveal = (id: number, before: { coins: number; level: number; xp: number }): Reveal => ({
    id, kind: 'quest', questId: 'd_win2', scope: 'daily', text: 'Win 2 battles', target: 2, before: 1, after: 2, done: true,
    reward: { coins: 10, xp: 15 }, totalsBefore: before,
  });
  const lines: CoinLine[] = [{ label: 'Win, 2 heroes alive', coins: 4, bonus: false }];

  it('a battle that finishes a quest: no coin or XP drop from the end screen to the lobby', () => {
    // Before: 100 coins, level 5 with 45 of 125 XP. Quest +10 coins +15 XP, then the battle +4 coins +10 XP.
    const server: ShownRewards = {
      oldXP: 45, newXP: 70, xpGained: 10, oldLevel: 5, newLevel: 5,
      oldVictoryPoints: 110, newVictoryPoints: 114, victoryPointsGained: 4, leveledUp: false, coinLines: lines,
    };
    const reveals = [questReveal(1, { coins: 100, level: 5, xp: 45 })];
    const shown = questPaidLast(server, reveals);
    // The box counts 100 -> 104 and fills 45 -> 55 XP: what the lobby's top bar shows on arrival
    expect(shown).toMatchObject({
      oldVictoryPoints: 100, newVictoryPoints: 104, victoryPointsGained: 4,
      oldLevel: 5, oldXP: 45, newLevel: 5, newXP: 55, xpGained: 10, leveledUp: false, coinLines: lines,
    });
    const lobbyOpens = displayTotals({ coins: 114, level: 5, xp: 70 }, reveals);
    expect(lobbyOpens).toEqual({ coins: shown.newVictoryPoints, level: shown.newLevel, xp: shown.newXP });
    // The reveal then climbs to the live totals: never below what the end screen ended on
    expect(114).toBeGreaterThanOrEqual(shown.newVictoryPoints);
    expect(70).toBeGreaterThanOrEqual(shown.newXP);
  });

  it('a quest that crosses the level: the end screen shows no level up, the lobby reveal does, once', () => {
    // Before: 100 coins, level 2 with 30 of 50 XP. Quest +15 XP (45), then the battle +10 XP: level 3 with 5 XP.
    // The server counted the level (and its 20 coins) as the battle's.
    const server: ShownRewards = {
      oldXP: 45, newXP: 5, xpGained: 10, oldLevel: 2, newLevel: 3,
      oldVictoryPoints: 110, newVictoryPoints: 134, victoryPointsGained: 24, leveledUp: true, coinLines: lines,
    };
    const reveal = questReveal(1, { coins: 100, level: 2, xp: 30 });
    const shown = questPaidLast(server, [reveal]);
    // Quest paid last: the battle's 10 XP take 30 to 40 of 50, no level, and only the battle's 4 coins
    expect(shown).toMatchObject({
      oldVictoryPoints: 100, newVictoryPoints: 104, victoryPointsGained: 4,
      oldLevel: 2, oldXP: 30, newLevel: 2, newXP: 40, leveledUp: false,
    });
    // The lobby opens on that, and the level up is the quest's: its flight bursts the bar to level 3 (the hook's
    // levelsUp, tested in useLobbyReveals.test.ts)
    const live = { coins: 134, level: 3, xp: 5 };
    expect(displayTotals(live, [reveal])).toEqual({ coins: 104, level: 2, xp: 40 });
  });

  it('the battle crosses the level only when the quest is paid last: the end screen shows it, the reveal does not', () => {
    // Before: level 2 with 40 of 50 XP. On the server the quest's 15 XP crossed the level (its 20 coins with it), then
    // the battle +10 XP: level 3 with 15. Shown with the quest last, the battle's 10 XP fill the bar to level 3.
    const server: ShownRewards = {
      oldXP: 5, newXP: 15, xpGained: 10, oldLevel: 3, newLevel: 3,
      oldVictoryPoints: 130, newVictoryPoints: 134, victoryPointsGained: 4, leveledUp: false, coinLines: lines,
    };
    const reveal = questReveal(1, { coins: 100, level: 2, xp: 40 });
    const shown = questPaidLast(server, [reveal]);
    expect(shown).toMatchObject({
      oldVictoryPoints: 100, newVictoryPoints: 124, victoryPointsGained: 24,
      oldLevel: 2, oldXP: 40, newLevel: 3, newXP: 0, leveledUp: true,
    });
    const live = { coins: 134, level: 3, xp: 15 };
    expect(displayTotals(live, [reveal])).toEqual({ coins: 124, level: 3, xp: 0 });
  });

  it('no quest pay waiting: the rewards are shown as the server sent them', () => {
    const server: ShownRewards = rewardsFromXPUpdate({ xpGained: 10, newXP: 20, newLevel: 3, leveledUp: false }, { xp: 10, level: 3, victoryPoints: 57 });
    expect(questPaidLast(server, [])).toBe(server);
  });
});
