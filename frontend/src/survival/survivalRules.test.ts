import { describe, expect, it } from 'vitest';
import type { Hero } from '../types';
import { ENTRY, PACKS, PRIZE, handList, lifeWord, livesLeft, type HandOptions } from './survivalRules';

const hero = (name: string, HP: number, Defense: number, Accuracy: string, BasicAttack: string, disabled = false): Hero =>
  ({ name, HP, Defense, Accuracy, BasicAttack, Ability: [], Special: [], ...(disabled ? { disabled } : {}) });

const HEROES = [
  hero('Monk', 20, 12, '+3', '1D6'),
  hero('Archer', 16, 10, '+4', '1D8'),
  hero('Berserker', 24, 9, '+1', '2D6'),
  hero('Cleric', 18, 14, '+2', '1D4'),
  hero('Hidden', 99, 99, '+9', '9D9', true),
];
const OPTS: HandOptions = { usedHeroes: [], showUsed: false, favourites: [] };
const names = (opts: Partial<HandOptions>) => handList(HEROES, { ...OPTS, ...opts }).map(e => e.hero.name);

describe('survival numbers', () => {
  it('match the spec', () => {
    expect(ENTRY).toBe(20);
    expect(PRIZE).toEqual({ 0: 0, 1: 5, 2: 10, 3: 20, 4: 30, 5: 45, 6: 60, 7: 80 });
    expect(PACKS).toEqual({ 6: 1, 7: 2 });
  });

  it('counts lives left and words them', () => {
    expect(livesLeft(0)).toBe(3);
    expect(livesLeft(2)).toBe(1);
    expect(livesLeft(5)).toBe(0);
    expect(lifeWord(1)).toBe('life');
    expect(lifeWord(2)).toBe('lives');
    expect(lifeWord(0)).toBe('lives');
  });
});

describe('handList', () => {
  it('lists by name, never shows disabled heroes', () => {
    expect(names({})).toEqual(['Archer', 'Berserker', 'Cleric', 'Monk']);
  });

  it('puts favourites first', () => {
    expect(names({ favourites: ['Monk', 'Cleric'] })).toEqual(['Cleric', 'Monk', 'Archer', 'Berserker']);
  });

  it('hides used heroes unless showUsed, then shows them in their place, marked used', () => {
    expect(names({ usedHeroes: ['Berserker'] })).toEqual(['Archer', 'Cleric', 'Monk']);
    const list = handList(HEROES, { ...OPTS, usedHeroes: ['Berserker'], showUsed: true, favourites: ['Monk'] });
    expect(list.map(e => [e.hero.name, e.used])).toEqual([
      ['Monk', false], ['Archer', false], ['Berserker', true], ['Cleric', false],
    ]);
  });
});
