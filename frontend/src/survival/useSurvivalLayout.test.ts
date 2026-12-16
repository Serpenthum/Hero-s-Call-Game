import { describe, expect, it } from 'vitest';
import { computeSurvivalLayout } from './useSurvivalLayout';

describe('computeSurvivalLayout', () => {
  it('a computer gets the table: five 212px cards and 92px team spots (the mockup)', () => {
    expect(computeSurvivalLayout(1280, 720)).toEqual({ layout: 'table', per: 5, handCard: 212, slot: 92, bigCard: 0 });
  });

  it('phones: the big card runs the full height on the left (as on Draft), so the hand shows four, or three', () => {
    expect(computeSurvivalLayout(844, 390)).toMatchObject({ layout: 'focus', per: 4, handCard: 118, bigCard: 248 });
    expect(computeSurvivalLayout(640, 360)).toMatchObject({ layout: 'focus', per: 3, handCard: 102, bigCard: 228 });
  });

  it('the big card fills the height less its 8px top and bottom padding', () => {
    for (const [w, h] of [[844, 390], [932, 430], [667, 375], [568, 320]]) {
      const { bigCard } = computeSurvivalLayout(w, h);
      expect(Math.ceil((bigCard * 391) / 260)).toBeLessThanOrEqual(h - 16);
      expect(Math.ceil(((bigCard + 1) * 391) / 260)).toBeGreaterThan(h - 16);
    }
  });

  it('a laptop window in the big-card layout fills the hand height with fewer, bigger cards', () => {
    const l = computeSurvivalLayout(1256, 628);
    expect(l.layout).toBe('focus');
    // The hand area is about 401px high: three cards nearly at their full face size
    expect(l).toMatchObject({ per: 3, handCard: 257 });
  });
});
