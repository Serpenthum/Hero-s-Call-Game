import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  expectFlight,
  flightsPending,
  landFlight,
  noteNumberStart,
  resetFlights,
  subscribeImpact,
  takeNumberStart,
  whenAllLanded,
  type ImpactEvent,
} from './hpImpact';

describe('hpImpact', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetFlights();
  });
  afterEach(() => {
    resetFlights();
    vi.useRealTimers();
  });

  it('land delivers hpAfter to that key only', () => {
    const a: ImpactEvent[] = [];
    const b: ImpactEvent[] = [];
    const offA = subscribeImpact('A', e => a.push(e));
    const offB = subscribeImpact('B', e => b.push(e));
    const id = expectFlight('A');
    expect(flightsPending('A')).toBe(1);
    landFlight('A', id, 7, 'hit');
    expect(a).toEqual([{ type: 'land', hpAfter: 7, kind: 'hit' }]);
    expect(b).toEqual([]);
    expect(flightsPending('A')).toBe(0);
    // A second landing for the same id is ignored.
    landFlight('A', id, 3, 'hit');
    expect(a).toHaveLength(1);
    offA();
    offB();
  });

  it('an unlanded flight snaps after 2500 ms', () => {
    const events: ImpactEvent[] = [];
    const off = subscribeImpact('A', e => events.push(e));
    const id = expectFlight('A');
    expectFlight('A');
    vi.advanceTimersByTime(2499);
    expect(events).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(events).toEqual([{ type: 'snap' }]);
    expect(flightsPending('A')).toBe(0);
    // A late landing after the snap is ignored.
    landFlight('A', id, 5, 'hit');
    expect(events).toEqual([{ type: 'snap' }]);
    off();
  });

  it('whenAllLanded resolves on the last landing, and after maxMs at the latest', async () => {
    const a = expectFlight('A');
    const b = expectFlight('B');
    let done = false;
    const p = whenAllLanded(3000).then(() => { done = true; });
    landFlight('A', a, 4, 'hit');
    await Promise.resolve();
    expect(done).toBe(false);
    landFlight('B', b, 9, 'heal');
    await p;
    expect(done).toBe(true);

    // Nothing pending: resolves at once.
    let idle = false;
    await whenAllLanded(3000).then(() => { idle = true; });
    expect(idle).toBe(true);

    // Never lands: resolves after maxMs (before the 2500 ms snap).
    expectFlight('C');
    let late = false;
    const q = whenAllLanded(1000).then(() => { late = true; });
    vi.advanceTimersByTime(999);
    await Promise.resolve();
    expect(late).toBe(false);
    vi.advanceTimersByTime(1);
    await q;
    expect(late).toBe(true);
    expect(flightsPending('C')).toBe(1);
  });

  it('resetFlights snaps every waiting card and resolves waiters', async () => {
    const a: ImpactEvent[] = [];
    const b: ImpactEvent[] = [];
    const c: ImpactEvent[] = [];
    const offA = subscribeImpact('A', e => a.push(e));
    const offB = subscribeImpact('B', e => b.push(e));
    const offC = subscribeImpact('C', e => c.push(e));
    const id = expectFlight('A');
    expectFlight('A');
    expectFlight('B');
    let done = false;
    const p = whenAllLanded(10000).then(() => { done = true; });
    vi.advanceTimersByTime(1000);
    resetFlights();
    await p;
    expect(done).toBe(true);
    expect(a).toEqual([{ type: 'snap' }]);
    expect(b).toEqual([{ type: 'snap' }]);
    expect(c).toEqual([]);
    expect(flightsPending('A')).toBe(0);
    expect(flightsPending('B')).toBe(0);
    landFlight('A', id, 1, 'crit');
    expect(a).toEqual([{ type: 'snap' }]);

    // The old snap timers were cleared: a new flight on A gets no snap at the
    // old deadline (1500 ms from now), only at its own (2500 ms from now).
    expectFlight('A');
    vi.advanceTimersByTime(1500);
    expect(a).toEqual([{ type: 'snap' }]);
    expect(flightsPending('A')).toBe(1);
    vi.advanceTimersByTime(999);
    expect(a).toEqual([{ type: 'snap' }]);
    vi.advanceTimersByTime(1);
    expect(a).toEqual([{ type: 'snap' }, { type: 'snap' }]);
    offA();
    offB();
    offC();
  });

  it('resetFlights clears number starts', () => {
    noteNumberStart('A', 1, 2);
    resetFlights();
    expect(takeNumberStart('A')).toBeNull();
  });

  it('a snap ends a whenAllLanded(3000) wait at 2500 ms', async () => {
    expectFlight('A');
    let done = false;
    const p = whenAllLanded(3000).then(() => { done = true; });
    vi.advanceTimersByTime(2499);
    await Promise.resolve();
    expect(done).toBe(false);
    vi.advanceTimersByTime(1);
    await p;
    expect(done).toBe(true);
  });

  it('a second flight on the same card keeps its own deadline', () => {
    const events: ImpactEvent[] = [];
    const off = subscribeImpact('A', e => events.push(e));
    const first = expectFlight('A');
    vi.advanceTimersByTime(1000);
    expectFlight('A');
    landFlight('A', first, 8, 'hit');
    expect(events).toEqual([{ type: 'land', hpAfter: 8, kind: 'hit' }]);
    // The first flight's deadline (2500 ms) passes with no snap.
    vi.advanceTimersByTime(1500);
    expect(events).toHaveLength(1);
    expect(flightsPending('A')).toBe(1);
    // The second flight snaps 2500 ms after its own announcement.
    vi.advanceTimersByTime(999);
    expect(events).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(events).toEqual([{ type: 'land', hpAfter: 8, kind: 'hit' }, { type: 'snap' }]);
    off();
  });

  it('a throwing listener does not stop the others or the waiters', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const b: ImpactEvent[] = [];
    const offA = subscribeImpact('A', () => { throw new Error('boom'); });
    const offB = subscribeImpact('B', e => b.push(e));
    expectFlight('A');
    expectFlight('B');
    let done = false;
    const p = whenAllLanded(10000).then(() => { done = true; });
    resetFlights();
    await p;
    expect(done).toBe(true);
    expect(b).toEqual([{ type: 'snap' }]);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    offA();
    offB();
  });

  it('a number start older than 3 s is not used', () => {
    noteNumberStart('A', 10, 20);
    vi.advanceTimersByTime(1000);
    expect(takeNumberStart('A')).toEqual({ x: 10, y: 20 });
    // Taking clears it.
    expect(takeNumberStart('A')).toBeNull();

    noteNumberStart('A', 30, 40);
    vi.advanceTimersByTime(3001);
    expect(takeNumberStart('A')).toBeNull();
    expect(takeNumberStart('B')).toBeNull();
  });
});
