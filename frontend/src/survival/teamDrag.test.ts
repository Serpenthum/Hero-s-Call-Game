import { describe, expect, it } from 'vitest';
import { moveHero, type DragFrom, type DropOn } from './teamDrag';

const GRID: DragFrom = { kind: 'grid' };
const slot = (index: number): DragFrom & DropOn => ({ kind: 'slot', index });
const TO_GRID: DropOn = { kind: 'grid' };
const NOWHERE: DropOn = { kind: 'none' };

describe('moveHero', () => {
  it('grid → an empty spot fills the next free spot (no gaps)', () => {
    expect(moveHero(['A', 'B'], 'C', GRID, slot(2))).toEqual(['A', 'B', 'C']);
    expect(moveHero(['A'], 'C', GRID, slot(2))).toEqual(['A', 'C']);
  });

  it('grid → a taken spot replaces the hero there', () => {
    expect(moveHero(['A', 'B'], 'C', GRID, slot(0))).toEqual(['C', 'B']);
    expect(moveHero(['A', 'B', 'C'], 'D', GRID, slot(1))).toEqual(['A', 'D', 'C']);
  });

  it('grid → the spot already holding that hero changes nothing', () => {
    expect(moveHero(['A', 'B'], 'B', GRID, slot(1))).toEqual(['A', 'B']);
  });

  it('a grid card already on the team moves to the spot it is dropped on', () => {
    expect(moveHero(['A', 'B'], 'A', GRID, slot(1))).toEqual(['B', 'A']);
  });

  it('spot → spot swaps; onto an empty spot the hero goes last', () => {
    expect(moveHero(['A', 'B'], 'A', slot(0), slot(1))).toEqual(['B', 'A']);
    expect(moveHero(['A', 'B'], 'B', slot(1), slot(2))).toEqual(['A', 'B']);
    expect(moveHero(['A', 'B', 'C'], 'A', slot(0), slot(2))).toEqual(['C', 'B', 'A']);
  });

  it('spot → grid takes the hero off', () => {
    expect(moveHero(['A', 'B'], 'A', slot(0), TO_GRID)).toEqual(['B']);
  });

  it('dropped nowhere, or a grid card dropped back on the grid, changes nothing', () => {
    expect(moveHero(['A', 'B'], 'A', slot(0), NOWHERE)).toEqual(['A', 'B']);
    expect(moveHero(['A', 'B'], 'C', GRID, TO_GRID)).toEqual(['A', 'B']);
  });

  it('never makes a team over three, never changes the team it was given', () => {
    const team = ['A', 'B', 'C'];
    expect(moveHero(team, 'D', GRID, slot(3))).toEqual(['A', 'B', 'C']);
    moveHero(team, 'D', GRID, slot(0));
    expect(team).toEqual(['A', 'B', 'C']);
  });
});
