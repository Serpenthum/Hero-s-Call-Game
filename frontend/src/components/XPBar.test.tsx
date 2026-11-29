// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import XPBar from './XPBar';
import { cleanup, render, stubBrowserApis } from '../testing/dom';

describe('XPBar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    stubBrowserApis();
    // Frames on the fake clock
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 16));
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('a level up never shows a negative XP number: the new level fills from 0', () => {
    // 25 XP gained, 6 left over in level 3 (the old way started at "-19 / 75 XP")
    const root = render(<XPBar currentXP={6} level={3} xpGained={25} leveledUp />);
    const shown = () => Number(root.querySelector('.xp-current')?.textContent);
    const seen = [shown()];
    for (let t = 0; t < 2700; t += 50) {
      act(() => { vi.advanceTimersByTime(50); });
      seen.push(shown());
    }
    expect(seen[0]).toBe(0);
    expect(Math.min(...seen)).toBe(0);
    expect(seen[seen.length - 1]).toBe(6);
    expect(root.querySelector('.xp-max')?.textContent).toBe('75');
  });
});
