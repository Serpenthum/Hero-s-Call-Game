import { describe, expect, it } from 'vitest';
import { CRAFT_PRICE, HOLO_CRAFT_PRICE, craftState, holoCraftState } from './craftRules';

describe('craftState', () => {
  it('a hero costs 100 shards', () => {
    expect(CRAFT_PRICE).toBe(100);
  });

  it('100 shards and not owned: can craft, nothing short', () => {
    expect(craftState(100, false)).toEqual({ canCraft: true, shortfall: 0 });
  });

  it('60 shards and not owned: cannot craft, 40 short', () => {
    expect(craftState(60, false)).toEqual({ canCraft: false, shortfall: 40 });
  });

  it('an owned hero is never crafted, however many shards', () => {
    expect(craftState(500, true)).toEqual({ canCraft: false, shortfall: 0 });
  });
});

describe('holoCraftState', () => {
  it('a holographic costs 200 shards', () => {
    expect(HOLO_CRAFT_PRICE).toBe(200);
  });

  it('200 shards, owned, no holographic: can craft', () => {
    expect(holoCraftState(200, true, false)).toEqual({ show: true, canCraft: true, shortfall: 0 });
  });

  it('150 shards, owned, no holographic: shown, cannot craft, 50 short', () => {
    expect(holoCraftState(150, true, false)).toEqual({ show: true, canCraft: false, shortfall: 50 });
  });

  it('a hero not owned, or already holographic, is not shown', () => {
    expect(holoCraftState(500, false, false)).toEqual({ show: false, canCraft: false, shortfall: 0 });
    expect(holoCraftState(500, true, true)).toEqual({ show: false, canCraft: false, shortfall: 0 });
  });
});
