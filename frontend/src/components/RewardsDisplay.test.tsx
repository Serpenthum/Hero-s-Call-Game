// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// "Battle animations" setting: 'off' is the still version (it also follows reduced motion)
const motion = vi.hoisted(() => ({ speed: 'normal' as 'off' | 'fast' | 'normal' }));
vi.mock('../battleAnimations', async importOriginal => ({
  ...(await importOriginal<typeof import('../battleAnimations')>()),
  getAnimSpeed: () => motion.speed,
}));

import RewardsDisplay from './RewardsDisplay';
import { rewardsFromXPUpdate, withSurvivalBonus } from '../app/battleRewards';
import type { CoinLine } from '../types';
import { cleanup, click, render, stubBrowserApis } from '../testing/dom';

const rewards = (oldVictoryPoints: number, victoryPointsGained: number) => ({
  oldXP: 0, newXP: 30, xpGained: 30, oldLevel: 3, newLevel: 3,
  oldVictoryPoints, newVictoryPoints: oldVictoryPoints + victoryPointsGained, victoryPointsGained,
  leveledUp: false,
});

function show(props: ReturnType<typeof rewards> & { coinLines?: CoinLine[] }): HTMLElement {
  const root = render(<RewardsDisplay {...props} />);
  act(() => { vi.advanceTimersByTime(1000); }); // the content appears after a second
  act(() => { vi.advanceTimersByTime(6000); }); // and every coin line has come in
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
    const runEnd = {
      ...rewardsFromXPUpdate(
        { xpGained: 40, newXP: 10, newLevel: 5, leveledUp: true, vpGained: 20 }, { xp: 60, level: 4, victoryPoints: 200 }),
      gameId: 'g7',
    };
    const bonus = {
      type: 'survival_bonus', gameId: 'g7', victoryPointsGained: 7, oldVictoryPoints: 293, newVictoryPoints: 300,
      lines: WIN_LINES.slice(1),
    };
    const shown = withSurvivalBonus(runEnd, bonus, { xp: 10, level: 5 }, 'g7')!;
    expect(shown).toMatchObject({
      oldXP: 60, newXP: 10, xpGained: 40, newLevel: 5, leveledUp: true,
      oldVictoryPoints: 273, newVictoryPoints: 300, victoryPointsGained: 27, gameId: 'g7',
    });

    const root = show(shown);
    expect(shownLines(root)).toEqual([
      { label: 'First win of the day', coins: '+5', bonus: true },
      { label: '3 wins in a row', coins: '+2', bonus: true },
      { label: 'Level up', coins: '+20', bonus: false },
    ]);
    expect(root.querySelector('.vp-gain')?.textContent).toBe('+27');
    cleanup();

    // A match won mid-run shows nothing else yet: the bonus alone
    expect(withSurvivalBonus(null, bonus, { xp: 10, level: 5 }, 'g7')).toEqual({
      oldXP: 10, newXP: 10, xpGained: 0, oldLevel: 5, newLevel: 5, leveledUp: false,
      oldVictoryPoints: 293, newVictoryPoints: 300, victoryPointsGained: 7, coinLines: WIN_LINES.slice(1),
      gameId: 'g7', survivalBonus: true,
    });
  });
});

describe('Survival bonus boxes stay with their battle', () => {
  beforeEach(() => { vi.useFakeTimers(); stubBrowserApis(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  const now = { xp: 10, level: 5 };
  const bonusFor = (gameId: string, line: CoinLine, balance: number) => ({
    type: 'survival_bonus', gameId, victoryPointsGained: line.coins,
    oldVictoryPoints: balance - line.coins, newVictoryPoints: balance, lines: [line],
  });

  it('two mid-run wins: the second screen shows only its own bonus', () => {
    // Match 1 pays the first win; the player is sent back to Survival without the box being cleared
    const first = withSurvivalBonus(null, bonusFor('g1', WIN_LINES[1], 105), now, 'g1');
    // Match 2 has started (the latest battle is g2) and pays the streak
    const second = withSurvivalBonus(first, bonusFor('g2', WIN_LINES[2], 107), now, 'g2')!;
    expect(second).toMatchObject({ gameId: 'g2', victoryPointsGained: 2, oldVictoryPoints: 105, newVictoryPoints: 107 });

    const root = show(second);
    expect(shownLines(root)).toEqual([{ label: '3 wins in a row', coins: '+2', bonus: true }]);
    expect(root.querySelector('.vp-gain')?.textContent).toBe('+2');
  });

  it('the run-ending match keeps its coins and gains only its own bonus lines', () => {
    // An earlier match's bonus box (g1) is still stored when the run-ending match (g2) sends its XP
    const stale = withSurvivalBonus(null, bonusFor('g1', WIN_LINES[1], 105), now, 'g1');
    expect(stale?.gameId).toBe('g1');
    const runEnd = {
      ...rewardsFromXPUpdate({ xpGained: 40, newXP: 10, newLevel: 5, leveledUp: true, vpGained: 20 },
        { xp: 60, level: 4, victoryPoints: 105 }),
      gameId: 'g2',
    };
    const shown = withSurvivalBonus(runEnd, bonusFor('g2', WIN_LINES[2], 127), now, 'g2')!;
    expect(shown).toMatchObject({ xpGained: 40, leveledUp: true, victoryPointsGained: 22, oldVictoryPoints: 105, newVictoryPoints: 127 });

    const root = show(shown);
    expect(shownLines(root)).toEqual([
      { label: '3 wins in a row', coins: '+2', bonus: true },
      { label: 'Level up', coins: '+20', bonus: false },
    ]);
    expect(root.querySelector('.vp-gain')?.textContent).toBe('+22');
  });

  it('the same bonus arriving twice counts once', () => {
    const once = withSurvivalBonus(null, bonusFor('g1', WIN_LINES[1], 105), now, 'g1');
    // A second copy of the message (a new object with the same contents)
    expect(withSurvivalBonus(once, bonusFor('g1', WIN_LINES[1], 105), now, 'g1')).toBe(once);
  });

  it("a late bonus for the previous battle stays out of the new battle's box", () => {
    // g2 has started, and its box was emptied; then g1's bonus arrives late
    expect(withSurvivalBonus(null, bonusFor('g1', WIN_LINES[1], 105), now, 'g2')).toBeNull();
    // ...or after g2's own rewards are in: they are left as they are
    const g2 = withSurvivalBonus(null, bonusFor('g2', WIN_LINES[2], 107), now, 'g2');
    expect(withSurvivalBonus(g2, bonusFor('g1', WIN_LINES[1], 112), now, 'g2')).toBe(g2);
  });
});

describe('RewardsDisplay coin lines motion', () => {
  beforeEach(() => { vi.useFakeTimers(); stubBrowserApis(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); motion.speed = 'normal'; });

  const linesIn = (root: HTMLElement) => Array.from(root.querySelectorAll('li.reward-line'))
    .map(li => !li.classList.contains('reward-line--waiting'));
  const gain = (root: HTMLElement) => root.querySelector('.vp-gain')?.textContent?.trim();
  const total = (root: HTMLElement) => root.querySelector('.vp-number')?.textContent;
  const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

  it('the coin lines come in one after another and the total climbs', () => {
    const root = render(<RewardsDisplay {...rewards(135, 11)} coinLines={WIN_LINES} />);
    tick(1000); // the content appears: every line has its place, none is in yet
    expect(linesIn(root)).toEqual([false, false, false]);
    expect(gain(root)).toBe('+0');
    expect(total(root)).toBe('135');

    tick(400 + 250 - 1); // the XP bar's moment, then the pause before a plain line
    expect(linesIn(root)).toEqual([false, false, false]);
    tick(1);
    expect(linesIn(root)).toEqual([true, false, false]);
    expect(root.querySelectorAll('li.reward-line--in')).toHaveLength(1);
    expect(gain(root)).toBe('+4');
    tick(300); // the total has climbed by the line's coins
    expect(total(root)).toBe('139');

    tick(520 - 1); // a bonus line waits longer
    expect(linesIn(root)).toEqual([true, false, false]);
    tick(1);
    expect(linesIn(root)).toEqual([true, true, false]);
    expect(gain(root)).toBe('+9');
    tick(300);
    expect(total(root)).toBe('144');

    tick(520);
    expect(linesIn(root)).toEqual([true, true, true]);
    expect(gain(root)).toBe('+11');
    tick(300);
    expect(total(root)).toBe('146');
  });

  it('animations off: every line and the final total show at once', () => {
    motion.speed = 'off';
    const root = render(<RewardsDisplay {...rewards(135, 11)} coinLines={WIN_LINES} />);
    // No clock step at all: the content is there from the first draw
    expect(root.querySelector('.rewards-display')?.classList.contains('rewards-display--still')).toBe(true);
    expect(linesIn(root)).toEqual([true, true, true]);
    expect(root.querySelectorAll('li.reward-line--in')).toHaveLength(0);
    expect(gain(root)).toBe('+11');
    expect(total(root)).toBe('146');
    tick(6000);
    expect(gain(root)).toBe('+11');
    expect(total(root)).toBe('146');
  });

  it('a tap ends the motion with every line in and the true total', () => {
    const root = render(<RewardsDisplay {...rewards(135, 11)} coinLines={WIN_LINES} />);
    tick(1000); // the content appears
    tick(400 + 250); // the first line is in, the total has not moved yet
    expect(linesIn(root)).toEqual([true, false, false]);
    expect(total(root)).toBe('135');

    click(root.querySelector('.rewards-display'));
    expect(linesIn(root)).toEqual([true, true, true]);
    expect(gain(root)).toBe('+11');
    expect(total(root)).toBe('146');
    tick(6000); // nothing is left running
    expect(total(root)).toBe('146');
  });

  it('a tap before the content appears shows it at once, finished', () => {
    const root = render(<RewardsDisplay {...rewards(135, 31)} leveledUp coinLines={WIN_LINES} />);
    expect(root.querySelector('.rewards-content')).toBeNull();
    click(root.querySelector('.rewards-display'));
    expect(linesIn(root)).toEqual([true, true, true, true]);
    expect(gain(root)).toBe('+31');
    expect(total(root)).toBe('166');
  });
});

describe('RewardsDisplay: coin lines that arrive late', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    stubBrowserApis();
    // The single amount counts by animation frames: here they come every 16 ms of the fake clock
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => setTimeout(() => frame(Date.now()), 16));
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  type Props = ReturnType<typeof rewards> & { coinLines?: CoinLine[] };
  let setProps: (props: Props) => void = () => undefined;
  const Host = ({ first }: { first: Props }) => {
    const [props, set] = useState(first);
    setProps = set;
    return <RewardsDisplay {...props} />;
  };

  it('the total and the "+N" carry on upward from what is showing, to the right final values', () => {
    // A Survival run ends with a level up (20 coins): the box shows the single amount and starts to count
    const root = render(<Host first={{ ...rewards(273, 20), leveledUp: true }} />);
    const seen: { total: number; gain: number }[] = [];
    const look = () => seen.push({
      total: Number(root.querySelector('.vp-number')?.textContent),
      gain: Number(root.querySelector('.vp-gain')?.textContent?.trim().replace('+', '')),
    });
    const run = (ms: number) => {
      for (let t = 0; t < ms; t += 50) {
        act(() => { vi.advanceTimersByTime(50); });
        look();
      }
    };
    act(() => { vi.advanceTimersByTime(1000); }); // the content appears
    look();
    expect(seen[0]).toEqual({ total: 273, gain: 20 });
    run(1500);
    // The single amount is well on its way (not there yet)
    const before = seen[seen.length - 1];
    expect(before.total).toBeGreaterThan(280);
    expect(before.total).toBeLessThan(293);
    expect(before.gain).toBe(20);

    // The match's bonus lines arrive late: 7 more coins, 27 in all, the balance 300
    act(() => setProps({ ...rewards(273, 27), leveledUp: true, coinLines: WIN_LINES.slice(1) }));
    look();
    expect(seen[seen.length - 1]).toEqual(before); // nothing steps back as the lines join
    expect(root.querySelectorAll('li.reward-line')).toHaveLength(3);
    expect(root.querySelectorAll('li.reward-line--waiting')).toHaveLength(3);
    run(4000);

    // No number shown was ever lower than one shown before it
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i].total).toBeGreaterThanOrEqual(seen[i - 1].total);
      expect(seen[i].gain).toBeGreaterThanOrEqual(seen[i - 1].gain);
    }
    // And the end is right: every line in, +27, 300
    expect(root.querySelectorAll('li.reward-line--waiting')).toHaveLength(0);
    expect(shownLines(root).map(line => line.label)).toEqual(['First win of the day', '3 wins in a row', 'Level up']);
    expect(seen[seen.length - 1]).toEqual({ total: 300, gain: 27 });
  });
});
