// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A fake socket: tests fire server events at the hook's listeners
type Handler = (data: any) => void;
const fake = vi.hoisted(() => {
  const handlers = new Map<string, Set<(data: any) => void>>();
  const socket = {
    on: (event: string, fn: (data: any) => void) => {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(fn);
    },
    off: (event: string, fn: (data: any) => void) => { handlers.get(event)?.delete(fn); },
  };
  const service = {
    getSocket: () => socket,
    onSocketChange: () => () => {},
    getSurvivalState: vi.fn(),
    startSurvivalRun: vi.fn(),
    markSurvivalPacksSeen: vi.fn(),
    resetSurvivalState: vi.fn(),
  };
  return { handlers, service };
});
vi.mock('../socketService', () => ({ socketService: fake.service }));

import { useSurvivalRun, type SurvivalRun } from './useSurvivalRun';
import type { SurvivalPackCard, SurvivalRunState } from '../types';
import { cleanup, render } from '../testing/dom';

const emit = (event: string, data: unknown) => act(() => {
  fake.handlers.get(event)?.forEach((fn: Handler) => fn(data));
});
const run = (over: Partial<SurvivalRunState> = {}): SurvivalRunState =>
  ({ wins: 0, losses: 0, usedHeroes: [], isActive: true, paid: true, run: 4, ...over });
const XP = { xpGained: 10, newXP: 30, newLevel: 2, leveledUp: false };
const CARD: SurvivalPackCard = { name: 'Monk', kind: 'holo', holo: true, hero: null };

let hook: SurvivalRun;
const Harness = () => {
  hook = useSurvivalRun({ id: 7 });
  return null;
};

describe('useSurvivalRun', () => {
  beforeEach(() => {
    fake.handlers.clear();
    Object.values(fake.service).forEach(fn => (fn as any).mockClear?.());
    render(createElement(Harness));
  });
  afterEach(() => cleanup());

  it('asks for the run on mount and takes the state and pack reveal from the response', () => {
    expect(fake.service.getSurvivalState).toHaveBeenCalled();
    expect(hook.state).toBeNull();
    emit('survival-state-response', { state: run({ wins: 2 }), packReveal: [CARD] });
    expect(hook.state?.wins).toBe(2);
    expect(hook.packReveal).toEqual([CARD]);
    expect(hook.pending).toBeNull();
  });

  it('turns a win into a pending result that plays from the state shown', () => {
    emit('survival-state-response', { state: run({ wins: 3, usedHeroes: ['A', 'B', 'C'] }), packReveal: [] });
    emit('survival-state-update', { type: 'win', state: run({ wins: 4, usedHeroes: ['A', 'B', 'C', 'D'] }), runEnded: false, xp: XP });
    expect(hook.pending?.type).toBe('win');
    expect(hook.pending?.before.wins).toBe(3);
    expect(hook.pending?.after.wins).toBe(4);
    expect(hook.pending?.xp).toEqual(XP);
    expect(hook.pending?.runEnded).toBe(false);
    expect(hook.state?.wins).toBe(4);
    act(() => hook.ackResult());
    expect(hook.pending).toBeNull();
  });

  it('turns a tie into a pending tie with equal states', () => {
    emit('survival-state-response', { state: run({ wins: 1, losses: 1 }), packReveal: [] });
    emit('survival-state-update', { type: 'tie', state: run({ wins: 1, losses: 1 }), runEnded: false, xp: XP });
    expect(hook.pending?.type).toBe('tie');
    expect(hook.pending?.before).toEqual(hook.pending?.after);
  });

  it('keeps the settlement of a run that ended and shows its packs', () => {
    emit('survival-state-response', { state: run({ wins: 6 }), packReveal: [] });
    const settlement = { wins: 7, coins: 80, packs: [CARD, CARD], shards: 0, newBalance: 100, bestRun: 7, perfectRuns: 1, newBest: true };
    emit('survival-state-update', { type: 'win', state: run({ wins: 0, isActive: false, paid: false }), runEnded: true, settlement, xp: XP });
    expect(hook.pending?.runEnded).toBe(true);
    expect(hook.pending?.settlement).toEqual(settlement);
    expect(hook.packReveal).toEqual([CARD, CARD]);
    act(() => hook.ackPacks());
    expect(fake.service.markSurvivalPacksSeen).toHaveBeenCalledTimes(1);
    expect(hook.packReveal).toEqual([]);
  });

  it("adds a settlement's packs after openings not played yet, so none is lost", () => {
    const OLD: SurvivalPackCard = { name: 'Bard', kind: 'holo_upgrade', holo: true, hero: null };
    emit('survival-state-response', { state: run({ wins: 6 }), packReveal: [OLD] });
    const settlement = { wins: 7, coins: 80, packs: [CARD], shards: 0, newBalance: 100, bestRun: 7, perfectRuns: 1, newBest: true };
    emit('survival-state-update', { type: 'win', state: run({ wins: 0, isActive: false, paid: false }), runEnded: true, settlement, xp: XP });
    expect(hook.packReveal).toEqual([OLD, CARD]);
  });

  it("a stale result (an older run's seat) plays nothing: it only syncs the run", () => {
    emit('survival-state-response', { state: run({ wins: 2, losses: 1 }), packReveal: [] });
    emit('survival-state-update', { type: 'loss', state: run({ wins: 2, losses: 1, run: 5 }), runEnded: false, xp: XP, stale: true });
    expect(hook.pending).toBeNull();
    expect(hook.state?.run).toBe(5);
  });

  it('starts a run, shows why a start failed, and abandons', () => {
    act(() => hook.start());
    expect(fake.service.startSurvivalRun).toHaveBeenCalledTimes(1);
    emit('survival-start-failed', { message: 'Need 20 coins' });
    expect(hook.startError).toBe('Need 20 coins');
    act(() => hook.start());
    expect(hook.startError).toBeNull();
    emit('survival-state-update', { type: 'start', state: run(), runEnded: false });
    expect(hook.state?.paid).toBe(true);
    expect(hook.pending).toBeNull();
    act(() => hook.abandon());
    expect(fake.service.resetSurvivalState).toHaveBeenCalledTimes(1);
    emit('survival-state-update', { type: 'reset', state: run({ isActive: false, paid: false }), runEnded: true });
    expect(hook.state?.paid).toBe(false);
    expect(hook.pending).toBeNull();
  });

  it('stops listening when unmounted', () => {
    cleanup();
    expect(fake.handlers.get('survival-state-update')?.size ?? 0).toBe(0);
  });
});

describe('useSurvivalRun when the player changes', () => {
  let setId: (id: number) => void = () => {};
  const Switching = () => {
    const [id, set] = useState(7);
    setId = set;
    hook = useSurvivalRun({ id });
    return null;
  };
  beforeEach(() => {
    fake.handlers.clear();
    Object.values(fake.service).forEach(fn => (fn as any).mockClear?.());
    render(createElement(Switching));
  });
  afterEach(() => cleanup());

  it('drops the last player\'s run, result and packs, and asks for the new player\'s run', () => {
    emit('survival-state-response', { state: run({ wins: 3 }), packReveal: [CARD] });
    emit('survival-state-update', { type: 'loss', state: run({ wins: 3, losses: 1 }), runEnded: false, xp: XP });
    expect(hook.pending).not.toBeNull();
    act(() => setId(8));
    expect(hook.state).toBeNull();
    expect(hook.pending).toBeNull();
    expect(hook.packReveal).toEqual([]);
    expect(fake.service.getSurvivalState).toHaveBeenCalledTimes(2);
    // The new player's first result plays from their own run, not the last player's
    emit('survival-state-update', { type: 'win', state: run({ wins: 1 }), runEnded: false, xp: XP });
    expect(hook.pending?.before.wins).toBe(1);
  });
});
