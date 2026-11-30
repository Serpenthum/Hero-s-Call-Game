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
    subscribeImpact('A', e => a.push(e));
    subscribeImpact('B', e => b.push(e));
    subscribeImpact('C', e => c.push(e));
    const id = expectFlight('A');
    expectFlight('A');
    expectFlight('B');
    let done = false;
    const p = whenAllLanded(10000).then(() => { done = true; });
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
    // The old snap timers were cleared.
    vi.advanceTimersByTime(3000);
    expect(a).toEqual([{ type: 'snap' }]);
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
