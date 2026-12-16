// Survival's numbers and hand rules for the site. The values are copied from the spec (the server holds the same):
// this is the one place on the site that knows them.
import type { Hero } from '../types';

// Coins to start a run
export const ENTRY = 20;
// Coins a finished run pays, by its wins
export const PRIZE: Readonly<Record<number, number>> = { 0: 0, 1: 5, 2: 10, 3: 20, 4: 30, 5: 45, 6: 60, 7: 80 };
// Special packs a finished run gives, by its wins (none below 6)
export const PACKS: Readonly<Record<number, number>> = { 6: 1, 7: 2 };
// A run ends at this many wins, or at this many losses
export const MAX_WINS = 7;
export const MAX_LOSSES = 3;

export function livesLeft(losses: number): number {
  return Math.max(0, MAX_LOSSES - losses);
}

export function lifeWord(n: number): 'life' | 'lives' {
  return n === 1 ? 'life' : 'lives';
}

export interface HandOptions {
  usedHeroes: string[];
  showUsed: boolean;
  favourites: string[];
}

export interface HandEntry {
  hero: Hero;
  used: boolean;
}

// The heroes to show in the grid: disabled heroes never, favourites first, then by name. Used heroes are marked used
// (they cannot be picked) and shown only when showUsed, in their place among the others.
export function handList(heroes: Hero[], options: HandOptions): HandEntry[] {
  const { usedHeroes, showUsed, favourites } = options;
  const used = new Set(usedHeroes);
  const favs = new Set(favourites);
  return heroes
    .filter(hero => !hero.disabled && (showUsed || !used.has(hero.name)))
    .sort((a, b) => Number(favs.has(b.name)) - Number(favs.has(a.name)) || a.name.localeCompare(b.name))
    .map(hero => ({ hero, used: used.has(hero.name) }));
}
