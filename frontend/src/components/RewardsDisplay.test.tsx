// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RewardsDisplay from './RewardsDisplay';
import { rewardsFromXPUpdate, withSurvivalBonus } from '../app/battleRewards';
import type { CoinLine } from '../types';
import { cleanup, render, stubBrowserApis } from '../testing/dom';

const rewards = (oldVictoryPoints: number, victoryPointsGained: number) => ({
  oldXP: 0, newXP: 30, xpGained: 30, oldLevel: 3, newLevel: 3,
  oldVictoryPoints, newVictoryPoints: oldVictoryPoints + victoryPointsGained, victoryPointsGained,
  leveledUp: false,
});

function show(props: ReturnType<typeof rewards> & { coinLines?: CoinLine[] }): HTMLElement {
  const root = render(<RewardsDisplay {...props} />);
  act(() => { vi.advanceTimersByTime(1000); }); // the content appears after a second
  return root;
}

describe('RewardsDisplay coins', () => {
  beforeEach(() => { vi.useFakeTimers(); stubBrowserApis(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('shows +2 coins for a loss and nothing for +0', () => {
    const loss = show(rewards(40, 2));
    expect(loss.querySelector('.vp-gain')?.textContent).toBe('+2');
    cleanup();

    const quitEarly = show(rewards(40, 0));
    expect(quitEarly.querySelector('.vp-gain')).toBeNull();
    expect(quitEarly.textContent).not.toContain('+0');
  });
});

const WIN_LINES: CoinLine[] = [
  { label: 'Win, 2 heroes alive', coins: 4, bonus: false },
  { label: 'First win of the day', coins: 5, bonus: true },
  { label: '3 wins in a row', coins: 2, bonus: true },
];

const shownLines = (root: HTMLElement) => Array.from(root.querySelectorAll('li.reward-line')).map(li => ({
  label: li.querySelector('.reward-line-label')?.textContent,
  coins: li.querySelector('.reward-line-coins')?.textContent?.trim(),
  bonus: li.classList.contains('reward-line--bonus'),
}));

describe('RewardsDisplay coin lines', () => {
  beforeEach(() => { vi.useFakeTimers(); stubBrowserApis(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('one line per payout, the bonus lines marked', () => {
    const root = show({ ...rewards(135, 11), coinLines: WIN_LINES });
    expect(shownLines(root)).toEqual([
      { label: 'Win, 2 heroes alive', coins: '+4', bonus: false },
      { label: 'First win of the day', coins: '+5', bonus: true },
      { label: '3 wins in a row', coins: '+2', bonus: true },
    ]);
    expect(root.querySelector('.vp-gain')?.textContent).toBe('+11');
    expect(root.textContent).not.toContain('VP');
  });

  it('the total is the sum of the lines plus level-up coins', () => {
    // The battle paid 11 and the XP crossed a level, which paid 20 more
    const root = show({ ...rewards(135, 31), leveledUp: true, coinLines: WIN_LINES });
    const lines = shownLines(root);
    expect(lines).toHaveLength(4);
    expect(lines[3]).toEqual({ label: 'Level up', coins: '+20', bonus: false });
    expect(root.querySelector('.vp-gain')?.textContent).toBe('+31');
  });

  it('no lines shows the old single amount', () => {
    // An old server sends no lines at all
    const old = show(rewards(40, 4));
    expect(old.querySelector('.reward-lines')).toBeNull();
    expect(old.querySelector('.vp-gain')?.textContent).toBe('+4');
    cleanup();

    // A friend left before any of their heroes fell: an empty list, and nothing paid
    const friendLeft = show({ ...rewards(40, 0), coinLines: [] });
    expect(friendLeft.querySelector('.reward-lines')).toBeNull();
    expect(friendLeft.querySelector('.vp-gain')).toBeNull();
    expect(friendLeft.querySelector('.vp-number')).not.toBeNull();
  });

  it('a Survival bonus shows on the Survival end screen', () => {
    // The run ends: its XP crosses a level (20 coins), then the match's bonus coins arrive after it
    const runEnd = rewardsFromXPUpdate(
      { xpGained: 40, newXP: 10, newLevel: 5, leveledUp: true, vpGained: 20 }, { xp: 60, level: 4, victoryPoints: 200 });
    const bonus = {
      type: 'survival_bonus', victoryPointsGained: 7, oldVictoryPoints: 293, newVictoryPoints: 300,
      lines: WIN_LINES.slice(1),
    };
    const shown = withSurvivalBonus(runEnd, bonus, { xp: 10, level: 5 });
    expect(shown).toMatchObject({
      oldXP: 60, newXP: 10, xpGained: 40, newLevel: 5, leveledUp: true,
      oldVictoryPoints: 273, newVictoryPoints: 300, victoryPointsGained: 27,
    });
    expect(withSurvivalBonus(shown, bonus, { xp: 10, level: 5 })).toBe(shown); // the same message twice adds nothing

    const root = show(shown);
    expect(shownLines(root)).toEqual([
      { label: 'First win of the day', coins: '+5', bonus: true },
      { label: '3 wins in a row', coins: '+2', bonus: true },
      { label: 'Level up', coins: '+20', bonus: false },
    ]);
    expect(root.querySelector('.vp-gain')?.textContent).toBe('+27');
    cleanup();

    // A match won mid-run shows nothing else yet: the bonus alone
    expect(withSurvivalBonus(null, bonus, { xp: 10, level: 5 })).toEqual({
      oldXP: 10, newXP: 10, xpGained: 0, oldLevel: 5, newLevel: 5, leveledUp: false,
      oldVictoryPoints: 293, newVictoryPoints: 300, victoryPointsGained: 7, coinLines: WIN_LINES.slice(1),
    });
  });
});
