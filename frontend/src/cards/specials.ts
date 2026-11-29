// The one gate for specials on the client, the twin of specialsOf / isSpecialOn in backend/utils.js.
// A special lost to Hacker's System Failure (hero.specialLost) is off: no button, no "uses twice", no badge
// promise. Read a hero's specials through these, never through hero.Special.
import type { Ability, Hero } from '../types';

type SpecialHolder = Pick<Hero, 'Special' | 'specialLost'>;

/** The hero's specials as an array; [] when it has none or lost it to System Failure. */
export function specialsOf(hero: SpecialHolder | null | undefined): Ability[] {
  if (!hero || !hero.Special || hero.specialLost) return [];
  // The server sends a single special as an object and several as an array
  const raw = hero.Special as Ability[] | Ability;
  return (Array.isArray(raw) ? raw : [raw]).filter(Boolean);
}

/** True when the hero has a special and has not lost it. */
export function isSpecialOn(hero: SpecialHolder | null | undefined): boolean {
  return specialsOf(hero).length > 0;
}
