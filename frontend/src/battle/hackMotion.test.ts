// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BattleEvent } from '../battleAnimations';
import { HACK_MS, hackMotionMode, hackOps, hackSteps } from './hackMotion';

const HACKER = 'p1:2';
const KNIGHT = 'p2:0';
const ARCHER = 'p2:1';

// Only the Hack fields matter to hackSteps; the rest of an event is filler
const event = (extra: Partial<BattleEvent>): BattleEvent => ({
  type: 'attack',
  actor: { playerId: 'p1', heroIndex: 2, key: HACKER, name: 'Hacker' },
  hit: true,
  crit: false,
  targetName: null,
  targets: [],
  ...extra,
} as BattleEvent);

describe('hackSteps', () => {
  it('gives nothing for no event, or an event without Hack fields', () => {
    expect(hackSteps(null)).toEqual([]);
    expect(hackSteps(undefined)).toEqual([]);
    expect(hackSteps(event({}))).toEqual([]);
    expect(hackSteps(event({ control: [], specialLost: [] }))).toEqual([]);
  });

  it('a steal', () => {
    expect(hackSteps(event({ control: [{ kind: 'steal', heroKey: KNIGHT, hackerKey: HACKER }] })))
      .toEqual([{ kind: 'steal', heroKey: KNIGHT, hackerKey: HACKER }]);
  });

  it('a missed Hack', () => {
    expect(hackSteps(event({ control: [{ kind: 'miss', heroKey: KNIGHT, hackerKey: HACKER }] })))
      .toEqual([{ kind: 'miss', heroKey: KNIGHT, hackerKey: HACKER }]);
  });

  it.each(['done', 'button', 'hero_fell', 'hacker_fell', 'turn_end', 'game_over'])('a return (%s) keeps its reason', reason => {
    expect(hackSteps(event({ control: [{ kind: 'return', heroKey: KNIGHT, hackerKey: HACKER, reason }] })))
      .toEqual([{ kind: 'return', heroKey: KNIGHT, hackerKey: HACKER, reason }]);
  });

  it('a missing hacker key becomes null', () => {
    expect(hackSteps(event({ control: [{ kind: 'steal', heroKey: KNIGHT } as never] })))
      .toEqual([{ kind: 'steal', heroKey: KNIGHT, hackerKey: null }]);
  });

  it('skips control entries without a hero key, and lost specials without a key', () => {
    expect(hackSteps(event({
      control: [null as never, { kind: 'steal', heroKey: '', hackerKey: HACKER }],
      specialLost: [null as never, { key: '', special: 'Rage' }],
    }))).toEqual([]);
  });

  it('a steal and its return in one event, in that order', () => {
    expect(hackSteps(event({
      control: [
        { kind: 'steal', heroKey: KNIGHT, hackerKey: HACKER },
        { kind: 'return', heroKey: KNIGHT, hackerKey: HACKER, reason: 'done' },
      ],
    }))).toEqual([
      { kind: 'steal', heroKey: KNIGHT, hackerKey: HACKER },
      { kind: 'return', heroKey: KNIGHT, hackerKey: HACKER, reason: 'done' },
    ]);
  });

  it('System Failure alone', () => {
    expect(hackSteps(event({ specialLost: [{ key: KNIGHT, special: 'Shield Wall' }] })))
      .toEqual([{ kind: 'systemFailure', key: KNIGHT, special: 'Shield Wall' }]);
    expect(hackSteps(event({ specialLost: [{ key: KNIGHT } as never] })))
      .toEqual([{ kind: 'systemFailure', key: KNIGHT, special: null }]);
  });

  it('control moments come before the specials lost, whatever order the fields are in', () => {
    const e = event({
      specialLost: [{ key: KNIGHT, special: 'Shield Wall' }],
      control: [{ kind: 'return', heroKey: KNIGHT, hackerKey: HACKER, reason: 'hacker_fell' }],
    });
    expect(hackSteps(e)).toEqual([
      { kind: 'return', heroKey: KNIGHT, hackerKey: HACKER, reason: 'hacker_fell' },
      { kind: 'systemFailure', key: KNIGHT, special: 'Shield Wall' },
    ]);
  });
});

describe('hackOps', () => {
  it('nothing in, nothing out', () => {
    expect(hackOps([])).toEqual([]);
  });

  it('a steal followed by the same hero going back is one bounce, carrying the reason', () => {
    expect(hackOps([
      { kind: 'steal', heroKey: KNIGHT, hackerKey: HACKER },
      { kind: 'return', heroKey: KNIGHT, hackerKey: HACKER, reason: 'done' },
    ])).toEqual([{ kind: 'bounce', heroKey: KNIGHT, hackerKey: HACKER, reason: 'done' }]);
  });

  it('a bounce takes the hacker key from the return when the steal has none', () => {
    expect(hackOps([
      { kind: 'steal', heroKey: KNIGHT, hackerKey: null },
      { kind: 'return', heroKey: KNIGHT, hackerKey: HACKER },
    ])).toEqual([{ kind: 'bounce', heroKey: KNIGHT, hackerKey: HACKER }]);
  });

  it('a steal and a different hero going back stay two steps', () => {
    const steps = [
      { kind: 'return', heroKey: ARCHER, hackerKey: HACKER, reason: 'turn_end' },
      { kind: 'steal', heroKey: KNIGHT, hackerKey: HACKER },
      { kind: 'return', heroKey: ARCHER, hackerKey: HACKER, reason: 'button' },
    ] as const;
    expect(hackOps([...steps])).toEqual([...steps]);
  });

  it('steal, miss, return and System Failure on their own pass through unchanged', () => {
    const steps = [
      { kind: 'miss', heroKey: ARCHER, hackerKey: HACKER },
      { kind: 'steal', heroKey: KNIGHT, hackerKey: HACKER },
      { kind: 'systemFailure', key: KNIGHT, special: 'Shield Wall' },
    ] as const;
    expect(hackOps([...steps])).toEqual([...steps]);
  });

  it('a bounce followed by System Failure: the return and the failure, in order', () => {
    const steps = hackSteps(event({
      control: [
        { kind: 'steal', heroKey: KNIGHT, hackerKey: HACKER },
        { kind: 'return', heroKey: KNIGHT, hackerKey: HACKER, reason: 'hero_fell' },
      ],
      specialLost: [{ key: KNIGHT, special: 'Shield Wall' }],
    }));
    expect(hackOps(steps)).toEqual([
      { kind: 'bounce', heroKey: KNIGHT, hackerKey: HACKER, reason: 'hero_fell' },
      { kind: 'systemFailure', key: KNIGHT, special: 'Shield Wall' },
    ]);
  });

  it('a return with System Failure (Hacker fell to the stolen hero): two steps', () => {
    const steps = hackSteps(event({
      control: [{ kind: 'return', heroKey: KNIGHT, hackerKey: HACKER, reason: 'hacker_fell' }],
      specialLost: [{ key: KNIGHT, special: 'Shield Wall' }],
    }));
    expect(hackOps(steps).map(op => op.kind)).toEqual(['return', 'systemFailure']);
  });
});

describe('HACK_MS', () => {
  it('has a positive length for every animation', () => {
    for (const name of ['steal', 'miss', 'return', 'bounce', 'systemFailure', 'lastAttack', 'lastAbility', 'failureWait'] as const) {
      expect(HACK_MS[name]).toBeGreaterThan(0);
    }
  });

  it('a bounce lasts longer than a steal or a return alone', () => {
    expect(HACK_MS.bounce).toBeGreaterThan(HACK_MS.steal);
    expect(HACK_MS.bounce).toBeGreaterThan(HACK_MS.return);
  });
});

describe('hackMotionMode', () => {
  const reducedMotion = (reduced: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduced && query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('full when animations are on and the system asks for nothing', () => {
    reducedMotion(false);
    expect(hackMotionMode()).toBe('full');
    localStorage.setItem('heroscall.animSpeed', 'fast');
    expect(hackMotionMode()).toBe('full');
  });

  it('off when animations are switched off, even without reduced motion', () => {
    reducedMotion(false);
    localStorage.setItem('heroscall.animSpeed', 'off');
    expect(hackMotionMode()).toBe('off');
  });

  it('off with reduced motion and no speed chosen (the game turns animations off then)', () => {
    reducedMotion(true);
    expect(hackMotionMode()).toBe('off');
  });

  it('reduced when the player turned animations on but the system asks for less motion', () => {
    reducedMotion(true);
    localStorage.setItem('heroscall.animSpeed', 'normal');
    expect(hackMotionMode()).toBe('reduced');
    localStorage.setItem('heroscall.animSpeed', 'fast');
    expect(hackMotionMode()).toBe('reduced');
  });
});
