import { describe, expect, it } from 'vitest';
import { computeSurvivalLayout } from './useSurvivalLayout';

describe('computeSurvivalLayout', () => {
  it('a computer gets the table: five 212px cards and 92px team spots (the mockup)', () => {
    expect(computeSurvivalLayout(1280, 720)).toEqual({ layout: 'table', per: 5, handCard: 212, slot: 92, bigCard: 0 });
  });

  it('phones keep the mockup hands: five cards at 844x390, four at 640x360', () => {
    expect(computeSurvivalLayout(844, 390)).toMatchObject({ layout: 'focus', per: 5, handCard: 112 });
    expect(computeSurvivalLayout(640, 360)).toMatchObject({ layout: 'focus', per: 4, handCard: 97 });
  });

  it('a laptop window in the big-card layout fills the hand height with fewer, bigger cards', () => {
    const l = computeSurvivalLayout(1256, 628);
    expect(l.layout).toBe('focus');
    // The hand area is about 401px high: the card fills it at its full face size (260px wide, 391px high)
    expect(l).toMatchObject({ per: 3, handCard: 260 });
  });
});
