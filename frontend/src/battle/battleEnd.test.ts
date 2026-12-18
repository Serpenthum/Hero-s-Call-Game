import { describe, expect, it } from 'vitest';
import { battleEndPlan, planCoins, splitWinLine, type EndRewards } from './battleEnd';

// The server's lines for a Random win with two heroes alive, the first win of the day and a streak
// (backend/economy.js: base 2 + 1 a hero; Draft's base is 3)
const WIN = { label: 'Win, 2 heroes alive', coins: 4, bonus: false };
const FIRST = { label: 'First win of the day', coins: 5, bonus: true };
const STREAK = { label: '3 wins in a row', coins: 2, bonus: true };
const rewards = (over: Partial<EndRewards> = {}): EndRewards => ({
  oldXP: 95, newXP: 105, xpGained: 10, oldLevel: 7, newLevel: 7, leveledUp: false,
  oldVictoryPoints: 135, newVictoryPoints: 146, victoryPointsGained: 11, coinLines: [WIN, FIRST, STREAK], ...over,
});

describe('splitWinLine', () => {
  it('the win line is its base plus one coin for each living hero, whatever the base', () => {
    expect(splitWinLine(WIN, [true, false, true], 'random')).toEqual({ base: 2, heroes: [0, 2] });
    expect(splitWinLine({ label: 'Win, 3 heroes alive', coins: 6, bonus: false }, [true, true, true], 'draft')).toEqual({ base: 3, heroes: [0, 1, 2] });
    expect(splitWinLine({ label: 'Win, 1 hero alive', coins: 3, bonus: false }, [false, true, false])).toEqual({ base: 2, heroes: [1] });
  });

  it('stays one line when it cannot be told apart', () => {
    // the board's living heroes are not the number the line names
    expect(splitWinLine(WIN, [true, true, true], 'random')).toBeNull();
    // nobody standing (sudden death)
    expect(splitWinLine({ label: 'Win, 0 heroes alive', coins: 2, bonus: false }, [false, false, false])).toBeNull();
    // nothing left for the base
    expect(splitWinLine({ label: 'Win, 2 heroes alive', coins: 2, bonus: false }, [true, true, false])).toBeNull();
    // other lines, and modes with other rules
    expect(splitWinLine({ label: 'Win by surrender', coins: 3, bonus: false }, [true, true, true])).toBeNull();
    expect(splitWinLine({ label: 'Good fight', coins: 2, bonus: false }, [true, false, false])).toBeNull();
    expect(splitWinLine(FIRST, [true, true, false])).toBeNull();
    expect(splitWinLine(WIN, [true, false, true], 'survival')).toBeNull();
  });
});

describe('battleEndPlan', () => {
  it('a win: the base plaque with its heroes, then the bonuses; every coin accounted for', () => {
    const plan = battleEndPlan(rewards(), [true, false, true], 'random');
    expect(plan.plaques.map(p => [p.label, p.coins, p.bonus, p.heroes])).toEqual([
      ['Win', 2, false, [0, 2]],
      ['First win of the day', 5, true, []],
      ['3 wins in a row', 2, true, []],
    ]);
    expect(plan.levelUpCoins).toBe(0);
    expect(planCoins(plan)).toBe(11);
    expect([plan.coinsFrom, plan.coinsTo]).toEqual([135, 146]);
    expect(plan.xp).toEqual({ level: 7, need: 175, gain: 10, from: 95, to: 105, up: null });
  });

  it('a line that cannot be split shows as the server sent it', () => {
    const plan = battleEndPlan(rewards(), [true, true, true], 'random');
    expect(plan.plaques[0]).toMatchObject({ label: 'Win, 2 heroes alive', coins: 4, heroes: [] });
    expect(planCoins(plan)).toBe(11);
  });

  it('a level up: its coins are the coins no line accounts for, and the bar crosses into the new level', () => {
    const plan = battleEndPlan(rewards({
      oldXP: 168, newXP: 3, newLevel: 8, leveledUp: true, newVictoryPoints: 166, victoryPointsGained: 31,
    }), [true, false, true], 'random');
    expect(plan.levelUpCoins).toBe(20);
    expect(planCoins(plan)).toBe(31);
    expect(plan.xp).toEqual({ level: 7, need: 175, gain: 10, from: 168, to: 175, up: { level: 8, xp: 3, need: 200 } });
  });

  it('a loss and a tie are one plain plaque', () => {
    const loss = battleEndPlan(rewards({ coinLines: [{ label: 'Good fight', coins: 2, bonus: false }], victoryPointsGained: 2, newVictoryPoints: 137 }), [false, false, false]);
    expect(loss.plaques.map(p => [p.label, p.coins, p.heroes])).toEqual([['Good fight', 2, []]]);
  });

  it('no lines (an old server, the tutorial): the single amount, with no name', () => {
    const plan = battleEndPlan(rewards({ coinLines: undefined }), [true, false, true]);
    expect(plan.plaques.map(p => [p.label, p.coins])).toEqual([[null, 11]]);
    expect(plan.levelUpCoins).toBe(0);
  });

  it('nothing paid (a friend left early): no plaques, the XP bar where it was', () => {
    const plan = battleEndPlan(rewards({ coinLines: [], victoryPointsGained: 0, newVictoryPoints: 135, newXP: 95, xpGained: 0 }), [true, true, true], 'friendly');
    expect(plan.plaques).toEqual([]);
    expect(plan.xp).toMatchObject({ from: 95, to: 95, gain: 0, up: null });
  });

  it('the same rewards give the same key; other rewards another', () => {
    const a = battleEndPlan(rewards(), [true, false, true]);
    expect(battleEndPlan(rewards(), [true, false, true]).key).toBe(a.key);
    expect(battleEndPlan(rewards({ coinLines: [WIN] }), [true, false, true]).key).not.toBe(a.key);
  });
});
