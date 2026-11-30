// Hack (Hacker) on the client, pure: who is controlled, where its card goes, which buttons it gets.
// The server decides everything (backend/gameManager.js, "Hack (Hacker)"); this only reads gameState.control.
import type { Ability, ControlState, GameState, Hero } from '../types';

export interface Seat {
  side: number;
  slot: number;
}

export const sameSeat = (a: Seat | null | undefined, b: Seat | null | undefined): boolean =>
  !!a && !!b && a.side === b.side && a.slot === b.slot;

/**
 * The control to draw on the board, or null. Null also when the state names a seat that holds no hero (an old or
 * broken state), so the board then stays exactly as it is without Hack.
 */
export function boardControl(gameState: Pick<GameState, 'control' | 'players'>): ControlState | null {
  const control = gameState.control;
  if (!control || !control.by || !control.hero || control.by.side === control.hero.side) return null;
  const stolen = gameState.players[control.hero.side]?.team?.[control.hero.slot];
  const hacker = gameState.players[control.by.side]?.team?.[control.by.slot];
  return stolen && hacker ? control : null;
}

/** The hero Hacker controls, or null. */
export function controlledHero(gameState: Pick<GameState, 'control' | 'players'>): Hero | null {
  const control = boardControl(gameState);
  return control ? gameState.players[control.hero.side].team[control.hero.slot] : null;
}

/** Hacker's Hack (the ability that takes control of an enemy hero). */
export function isHackAbility(ability: Pick<Ability, 'primary_effects'> | null | undefined): boolean {
  return !!ability?.primary_effects?.some(effect => effect?.type === 'take_turn_as_enemy');
}

/** The bar header while a hero is controlled: "Paladin · hacked by Hacker". */
export function controlHeader(heroName: string, control: ControlState): string {
  return `${heroName} · hacked by ${control.by.name || 'Hacker'}`;
}

/**
 * One line under the Chrono Shift ally picker for an ally that can't be ordered: "Warden: Silenced, can't be
 * ordered". Hacker's refusal label is already "Can't be ordered", so it reads "Hacker: can't be ordered".
 */
export function chronoBlockedLine(name: string, label: string): string {
  return label.trim().toLowerCase() === "can't be ordered" ? `${name}: can't be ordered` : `${name}: ${label}, can't be ordered`;
}
