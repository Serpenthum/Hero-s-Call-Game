// Impact registry for battle numbers.
//
// A flying damage/heal number announces itself with expectFlight(key) before it
// leaves, and calls landFlight(...) when it reaches the card's health number.
// The card (keyed by its animKey) subscribes and only changes its health
// display on 'land'. If a flight never lands (tab hidden, BattleFX unmounted,
// reconnect flush), the card gets a 'snap' 2500 ms after the announcement and
// counts straight to its real health.

export type ImpactKind = 'hit' | 'crit' | 'heal' | 'poison';

// A number's timing at Normal speed (ms), shared by BattleFX (the number) and the battle sounds (the defeat cue
// at the landing): it hangs on the picture until NUMBER_HANG_MS (crit NUMBER_HANG_CRIT_MS), then flies
// NUMBER_FLIGHT_MS into the health gem. Multiply by the speed factor.
export const NUMBER_HANG_MS = 460;
export const NUMBER_HANG_CRIT_MS = 620;
export const NUMBER_FLIGHT_MS = 300;

/** Time from a number's slam to its landing at Normal speed (ms). */
export function numberLandMs(kind: ImpactKind): number {
  return (kind === 'crit' ? NUMBER_HANG_CRIT_MS : NUMBER_HANG_MS) + NUMBER_FLIGHT_MS;
}

export type ImpactEvent =
  | { type: 'land'; hpAfter: number; kind: ImpactKind }
  | { type: 'snap' };

export type ImpactListener = (e: ImpactEvent) => void;

const SNAP_MS = 2500;
const NUMBER_START_MAX_AGE_MS = 3000;

let nextId = 1;
/** animKey -> (flight id -> its snap timer) */
const pending = new Map<string, Map<number, ReturnType<typeof setTimeout>>>();
const listeners = new Map<string, Set<ImpactListener>>();
const numberStarts = new Map<string, { x: number; y: number; at: number }>();
const waiters = new Set<{ resolve: () => void; timer: ReturnType<typeof setTimeout> }>();
const resetListeners = new Set<() => void>();

function emit(key: string, e: ImpactEvent): void {
  const set = listeners.get(key);
  if (!set) return;
  for (const l of Array.from(set)) {
    try {
      l(e);
    } catch (err) {
      console.error('hpImpact listener failed', err);
    }
  }
}

function totalPending(): number {
  let n = 0;
  for (const m of pending.values()) n += m.size;
  return n;
}

function settleWaitersIfIdle(): void {
  if (totalPending() > 0) return;
  for (const w of Array.from(waiters)) {
    clearTimeout(w.timer);
    waiters.delete(w);
    w.resolve();
  }
}

/** Drops every pending flight of one card and tells it to snap. */
function snapCard(key: string): void {
  const flights = pending.get(key);
  if (!flights) return;
  for (const t of flights.values()) clearTimeout(t);
  pending.delete(key);
  emit(key, { type: 'snap' });
  settleWaitersIfIdle();
}

/** Announces a flight to the card `key`; returns its id. Arms the snap (2500 ms unless a longer sequence asks for more). */
export function expectFlight(key: string, snapMs: number = SNAP_MS): number {
  const id = nextId++;
  let flights = pending.get(key);
  if (!flights) {
    flights = new Map();
    pending.set(key, flights);
  }
  flights.set(id, setTimeout(() => snapCard(key), snapMs));
  return id;
}

/** The flight `id` reached card `key`. Ignored if it was already snapped or reset. */
export function landFlight(key: string, id: number, hpAfter: number, kind: ImpactKind): void {
  const flights = pending.get(key);
  const timer = flights?.get(id);
  if (!flights || timer === undefined) return;
  clearTimeout(timer);
  flights.delete(id);
  if (flights.size === 0) pending.delete(key);
  emit(key, { type: 'land', hpAfter, kind });
  settleWaitersIfIdle();
}

export function subscribeImpact(key: string, listener: ImpactListener): () => void {
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(listener);
  return () => {
    const s = listeners.get(key);
    if (!s) return;
    s.delete(listener);
    if (s.size === 0) listeners.delete(key);
  };
}

export function flightsPending(key: string): number {
  return pending.get(key)?.size ?? 0;
}

/** Resolves when no flight is pending anywhere, or after `maxMs` at the latest. */
export function whenAllLanded(maxMs: number): Promise<void> {
  if (totalPending() === 0) return Promise.resolve();
  return new Promise<void>(resolve => {
    const w = {
      resolve,
      timer: setTimeout(() => {
        waiters.delete(w);
        resolve();
      }, Math.max(0, maxMs)),
    };
    waiters.add(w);
  });
}

/** Drops every pending flight and number start, snaps each card that had a flight, resolves waiters. */
export function resetFlights(): void {
  numberStarts.clear();
  for (const key of Array.from(pending.keys())) snapCard(key);
  settleWaitersIfIdle();
  for (const l of Array.from(resetListeners)) {
    try {
      l();
    } catch (err) {
      console.error('hpImpact reset listener failed', err);
    }
  }
}

/** Called after every resetFlights() (gate flush/clear, battle start/end): BattleFX drops the numbers on screen. */
export function onFlightsReset(listener: () => void): () => void {
  resetListeners.add(listener);
  return () => { resetListeners.delete(listener); };
}

/** Remembers where card `key`'s next number should start (viewport px). */
export function noteNumberStart(key: string, x: number, y: number): void {
  numberStarts.set(key, { x, y, at: Date.now() });
}

/** Takes (and clears) card `key`'s start point; null if none or older than 3000 ms. */
export function takeNumberStart(key: string): { x: number; y: number } | null {
  const s = numberStarts.get(key);
  if (!s) return null;
  numberStarts.delete(key);
  if (Date.now() - s.at > NUMBER_START_MAX_AGE_MS) return null;
  return { x: s.x, y: s.y };
}
