import { describe, it, expect } from 'vitest';
import { specialsOf, isSpecialOn } from './specials';
import type { Ability, Hero } from '../types';

const special = (name: string): Ability => ({ name, description: '', effects: [] });
const base = { name: 'Test', HP: 10, Defense: 10, Accuracy: '+0', BasicAttack: '1D4', Ability: [] };

describe('specialsOf', () => {
  it('wraps a single special and an array', () => {
    const one = { ...base, Special: special('Twin Daggers') as unknown as Ability[] } as Hero;
    expect(specialsOf(one)).toHaveLength(1);
    const two = { ...base, Special: [special('a'), special('b')] } as Hero;
    expect(specialsOf(two)).toHaveLength(2);
    expect(specialsOf(null)).toEqual([]);
  });

  it('is empty once specialLost is set', () => {
    const cleric = { ...base, name: 'Cleric', Special: [special('Bless')] } as Hero;
    expect(isSpecialOn(cleric)).toBe(true);
    cleric.specialLost = { by: '0-0', special: 'Bless' };
    expect(specialsOf(cleric)).toHaveLength(0);
    expect(isSpecialOn(cleric)).toBe(false);
  });
});
