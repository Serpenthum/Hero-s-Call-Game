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

export type HandSort = 'name' | 'hp' | 'defense' | 'accuracy' | 'damage';

export interface HandOptions {
  usedHeroes: string[];
  showUsed: boolean;
  sort: HandSort;
  query: string;
  favourites: string[];
  favouritesFirst: boolean;
}

export interface HandEntry {
  hero: Hero;
  used: boolean;
}

// "2D4" -> 8: the most the basic attack can roll
export function maxDamage(attack: string): number {
  const match = /(\d+)\s*D\s*(\d+)/i.exec(attack || '');
  return match ? Number(match[1]) * Number(match[2]) : 0;
}

// "+2" -> 2, "-1" -> -1
export function accuracyValue(accuracy: string): number {
  const match = /([+-]?)\s*(\d+)/.exec(accuracy || '');
  if (!match) return 0;
  return match[1] === '-' ? -Number(match[2]) : Number(match[2]);
}

const statOf: Record<Exclude<HandSort, 'name'>, (hero: Hero) => number> = {
  hp: hero => hero.HP,
  defense: hero => hero.Defense,
  accuracy: hero => accuracyValue(hero.Accuracy),
  damage: hero => maxDamage(hero.BasicAttack),
};

// The heroes to show in the hand: disabled heroes never, names matching the query only, favourites first when asked,
// sorted by the key (stats highest first, then by name). Used heroes come last, marked used (they cannot be picked),
// and only when showUsed.
export function handList(heroes: Hero[], options: HandOptions): HandEntry[] {
  const { usedHeroes, showUsed, sort, query, favourites, favouritesFirst } = options;
  const used = new Set(usedHeroes);
  const favs = new Set(favourites);
  const needle = query.trim().toLowerCase();

  const byName = (a: Hero, b: Hero) => a.name.localeCompare(b.name);
  const compare = (a: Hero, b: Hero) => {
    if (favouritesFirst) {
      const fav = Number(favs.has(b.name)) - Number(favs.has(a.name));
      if (fav !== 0) return fav;
    }
    if (sort !== 'name') {
      const diff = statOf[sort](b) - statOf[sort](a);
      if (diff !== 0) return diff;
    }
    return byName(a, b);
  };

  const shown = heroes.filter(hero => !hero.disabled && (!needle || hero.name.toLowerCase().includes(needle)));
  const free = shown.filter(hero => !used.has(hero.name)).sort(compare);
  const spent = showUsed ? shown.filter(hero => used.has(hero.name)).sort(compare) : [];
  return [
    ...free.map(hero => ({ hero, used: false })),
    ...spent.map(hero => ({ hero, used: true })),
  ];
}
