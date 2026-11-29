import { describe, expect, it } from 'vitest';
import { coinBalance, withCoinBalance } from './coinBalance';

// The app's state as far as coins go, and the two 'victory-points-update' listeners in App.tsx, in the order
// they run: the first (a Survival entry only moves the balance) and the second (every update sets the totals)
type Totals = { victoryPoints: number; user: { id: number; victory_points: number } | null };
const firstListener = (prev: Totals, data: { type?: string; newVictoryPoints?: number; totalVictoryPoints?: number }) =>
  (data.type === 'survival_entry' ? withCoinBalance(prev, data) : prev);
const secondListener = (prev: Totals, data: { newVictoryPoints?: number; totalVictoryPoints?: number }) =>
  withCoinBalance(prev, data);
const both = (prev: Totals, data: Parameters<typeof firstListener>[1]) => secondListener(firstListener(prev, data), data);

describe('the coin balance after a Survival entry or prize', () => {
  const before: Totals = { victoryPoints: 50, user: { id: 7, victory_points: 50 } };

  it('after survival_entry both the top bar and the account have the new balance', () => {
    const after = both(before, { type: 'survival_entry', newVictoryPoints: 30, totalVictoryPoints: 30 });
    expect(after.victoryPoints).toBe(30);
    expect(after.user?.victory_points).toBe(30);
  });

  it('after survival_prize both have the new balance', () => {
    const after = both({ victoryPoints: 30, user: { id: 7, victory_points: 30 } },
      { type: 'survival_prize', newVictoryPoints: 110, totalVictoryPoints: 110 });
    expect(after.victoryPoints).toBe(110);
    expect(after.user?.victory_points).toBe(110);
  });

  it('a message from an older server with only totalVictoryPoints still sets the balance, never blank', () => {
    const after = both(before, { type: 'survival_entry', totalVictoryPoints: 30 });
    expect(after.victoryPoints).toBe(30);
    expect(after.user?.victory_points).toBe(30);
  });

  it('a message with no balance leaves the totals as they are', () => {
    expect(withCoinBalance(before, {})).toBe(before);
    expect(coinBalance({})).toBeUndefined();
  });

  it('with nobody signed in only the top bar moves', () => {
    expect(withCoinBalance({ victoryPoints: 5, user: null }, { newVictoryPoints: 9 })).toEqual({ victoryPoints: 9, user: null });
  });
});
