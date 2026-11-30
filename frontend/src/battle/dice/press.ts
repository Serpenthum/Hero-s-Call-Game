// A press on Attack, an ability or End turn while dice still play.
//
// The press hurries the dice (gate.rush()) and is remembered; once the result is on the board (the gate is idle)
// BattlePhase takes it and carries it out as if it were pressed then, but only if it is still allowed
// (actionAllowed, against the hero that was acting when it was pressed). Only the latest press is kept.
// App binds its dice gate here (bindDiceGate); with no gate bound, dice are never busy and nothing is remembered.
import type { ActorSeat, Press } from '../actionButtons';
import type { DiceGate } from './gate';

let gate: DiceGate | null = null;
let unsubscribe: (() => void) | null = null;
let remembered: { press: Press; actor: ActorSeat } | null = null;
const listeners = new Set<() => void>();

const notifyIdle = () => {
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

// Dice play, or replies wait behind them
export function diceBusy(): boolean {
  return !!gate && gate.busy();
}

// Keeps this press (in place of any earlier one) and hurries the dice
export function rememberPress(press: Press, actor: ActorSeat): void {
  remembered = { press, actor };
  gate?.rush();
}

// The remembered press, once: it is forgotten as it is taken
export function takePress(): { press: Press; actor: ActorSeat } | null {
  const taken = remembered;
  remembered = null;
  return taken;
}

export function dropPress(): void {
  remembered = null;
}

// Called after the last state of a drain is on the board; returns the unsubscribe
export function onDiceIdle(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
