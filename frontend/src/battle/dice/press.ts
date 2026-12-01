// A press on Attack, an ability or End turn while dice still play.
//
// The press hurries the dice (gate.rush()) and is remembered; once the result is on the board (the gate is idle)
// BattlePhase takes it and carries it out as if it were pressed then, but only if it is still allowed
// (actionAllowed, against the hero that was acting when it was pressed). Only the latest press is kept.
// App binds its dice gate here (bindDiceGate); with no gate bound, dice are never busy and nothing is remembered.
// A kept press is carried out only after a drain that ended on its own (the gate's onIdle): a flush() or clear()
// (resync, surrender, forfeit, leaving) ends the drain without it, and the press is forgotten.
import type { ActorSeat, Press } from '../actionButtons';
import type { DiceGate } from './gate';

let gate: DiceGate | null = null;
let unsubscribe: (() => void) | null = null;
interface Kept { press: Press; actor: ActorSeat; ready: boolean } // ready: its drain ended on its own
let remembered: Kept | null = null;
const listeners = new Set<() => void>();

const notifyIdle = () => {
  if (remembered) remembered.ready = true;
  listeners.forEach(listener => {
    try {
      listener();
    } catch (error) {
      console.error('A dice idle listener failed:', error);
    }
  });
};

// The gate on screen (App, once); null unbinds it and forgets any remembered press
export function bindDiceGate(next: DiceGate | null): void {
  if (next === gate) return;
  unsubscribe?.();
  unsubscribe = null;
  remembered = null;
  gate = next;
  if (gate) unsubscribe = gate.onIdle(notifyIdle);
}

// The gate bound now (null with none), so a screen that binds its own can put it back
export function boundDiceGate(): DiceGate | null {
  return gate;
}

// Dice play, or replies wait behind them
export function diceBusy(): boolean {
  return !!gate && gate.busy();
}

// Keeps this press (in place of any earlier one) and hurries the dice
export function rememberPress(press: Press, actor: ActorSeat): void {
  if (!gate) return;
  const kept: Kept = { press, actor, ready: false };
  remembered = kept;
  gate.rush();
  // idle() also resolves when the gate is flushed or cleared. A drain that ends on its own calls onIdle first
  // (kept.ready), and idle()'s waiters run after it; one that was stopped never does: the press is dropped.
  void gate.idle().then(() => {
    if (remembered === kept && !kept.ready) remembered = null;
  });
}

// The remembered press, once, if its drain ended on its own (null otherwise): it is forgotten as it is taken.
// Call it once the dice are no longer busy.
export function takePress(): { press: Press; actor: ActorSeat } | null {
  const taken = remembered;
  remembered = null;
  return taken && taken.ready ? { press: taken.press, actor: taken.actor } : null;
}

export function dropPress(): void {
  remembered = null;
}

// Called after the last state of a drain is on the board; returns the unsubscribe
export function onDiceIdle(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
