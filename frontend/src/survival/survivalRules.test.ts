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
const OPTS: HandOptions = { usedHeroes: [], showUsed: false, sort: 'name', query: '', favourites: [], favouritesFirst: false };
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
  it('sorts by each key, never shows disabled heroes', () => {
    expect(names({ sort: 'name' })).toEqual(['Archer', 'Berserker', 'Cleric', 'Monk']);
    expect(names({ sort: 'hp' })).toEqual(['Berserker', 'Monk', 'Cleric', 'Archer']);
    expect(names({ sort: 'defense' })).toEqual(['Cleric', 'Monk', 'Archer', 'Berserker']);
    expect(names({ sort: 'accuracy' })).toEqual(['Archer', 'Monk', 'Cleric', 'Berserker']);
    // max of the dice: 2D6 = 12, 1D8 = 8, 1D6 = 6, 1D4 = 4
    expect(names({ sort: 'damage' })).toEqual(['Berserker', 'Archer', 'Monk', 'Cleric']);
  });

  it('puts favourites first when asked', () => {
    expect(names({ favourites: ['Monk', 'Cleric'], favouritesFirst: true })).toEqual(['Cleric', 'Monk', 'Archer', 'Berserker']);
    expect(names({ favourites: ['Monk', 'Cleric'], favouritesFirst: false })).toEqual(['Archer', 'Berserker', 'Cleric', 'Monk']);
  });

  it('hides used heroes unless showUsed, then puts them last and unpickable', () => {
    expect(names({ usedHeroes: ['Archer'] })).toEqual(['Berserker', 'Cleric', 'Monk']);
    const list = handList(HEROES, { ...OPTS, usedHeroes: ['Archer'], showUsed: true, favourites: ['Archer'], favouritesFirst: true });
    expect(list.map(e => [e.hero.name, e.used])).toEqual([
      ['Berserker', false], ['Cleric', false], ['Monk', false], ['Archer', true],
    ]);
  });

  it('filters by the query, ignoring case', () => {
    expect(names({ query: 'ER' })).toEqual(['Archer', 'Berserker', 'Cleric']);
    expect(names({ query: '  MONK ' })).toEqual(['Monk']);
  });
});
