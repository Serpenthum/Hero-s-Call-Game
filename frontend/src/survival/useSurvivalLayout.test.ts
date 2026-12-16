import { describe, expect, it } from 'vitest';
import { computeSurvivalLayout } from './useSurvivalLayout';

describe('computeSurvivalLayout', () => {
  it('a computer gets full cards in the grid: six across at 1280, and 92px team spots', () => {
    const l = computeSurvivalLayout(1280, 720);
    expect(l).toMatchObject({ layout: 'table', cols: 6, slot: 92, bigCard: 0 });
    expect(l.gridCard).toBeGreaterThanOrEqual(190);
  });

  it('phones: the big card runs the full height on the left, tiny cards fill the rest', () => {
    expect(computeSurvivalLayout(844, 390)).toMatchObject({ layout: 'focus', gridCard: 86, bigCard: 248 });
    expect(computeSurvivalLayout(640, 360)).toMatchObject({ layout: 'focus', gridCard: 79, bigCard: 228 });
  });

  it('the big card fills the height less its 8px top and bottom padding', () => {
    for (const [w, h] of [[844, 390], [932, 430], [667, 375], [568, 320]]) {
      const { bigCard } = computeSurvivalLayout(w, h);
      expect(Math.ceil((bigCard * 391) / 260)).toBeLessThanOrEqual(h - 16);
      expect(Math.ceil(((bigCard + 1) * 391) / 260)).toBeGreaterThan(h - 16);
    }
  });

  it('the grid columns fit the width beside the big card', () => {
    const l = computeSurvivalLayout(844, 390);
    expect(l.cols * l.gridCard + (l.cols - 1) * 8).toBeLessThanOrEqual(844 - l.bigCard - 16 - 20 - 6);
  });
});
