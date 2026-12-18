import { describe, expect, it } from 'vitest';
import type { BattleEvent } from '../battleAnimations';
import { SLASH_CRIT_GAP_MS, SLASH_HIT_MS, slashCuts, slashPlays } from './slashFx';

function ability(extra: Partial<BattleEvent>): BattleEvent {
  return {
    id: 'e', kind: 'ability', cast: 'damage', abilityName: 'Colossal Strike',
    actor: { playerId: 'a', heroIndex: 0, key: 'a:0', name: 'Swordsman' },
    hit: true, crit: false, targetName: 'X', targetKey: 'b:0', targets: [], ...extra,
  } as BattleEvent;
}

describe('slashPlays', () => {
  it('is the Swordsman\'s Colossal Strike, hit or missed', () => {
    expect(slashPlays(ability({}))).toBe(true);
    expect(slashPlays(ability({ hit: false }))).toBe(true);
  });

  it('is not his basic attack, another ability, a turn change, or a Chrono Shift not yet turned into his own event', () => {
    expect(slashPlays(ability({ kind: 'attack', abilityName: null }))).toBe(false);
    expect(slashPlays(ability({ abilityName: 'Fireball' }))).toBe(false);
    expect(slashPlays(ability({ kind: 'tick' }))).toBe(false);
    expect(slashPlays(ability({ commands: [{ key: 'a:1', name: 'Swordsman', kind: 'ability', abilityName: 'Colossal Strike', hit: true, crit: false }] as BattleEvent['commands'] }))).toBe(false);
    expect(slashPlays(ability({ actor: null }))).toBe(false);
    expect(slashPlays(null)).toBe(false);
  });
});

describe('slashCuts', () => {
  it('a hit is one cut, done at the impact, from the Swordsman\'s side', () => {
    const cuts = slashCuts(true, false, -1);
    expect(cuts).toHaveLength(1);
    expect(cuts[0]).toMatchObject({ look: 'hit', dir: -1 });
    expect(cuts[0].startMs + cuts[0].sweepMs).toBe(SLASH_HIT_MS);
  });

  it('a critical is two crossing cuts, the second done at the impact', () => {
    const [first, second] = slashCuts(true, true, 1);
    expect(first.look).toBe('crit');
    expect(second.look).toBe('crit');
    expect(first.dir).toBe(1);
    expect(second.dir).toBe(-1);
    expect(second.startMs + second.sweepMs).toBe(SLASH_HIT_MS);
    expect(second.startMs - first.startMs).toBe(SLASH_CRIT_GAP_MS);
    expect(first.startMs).toBeGreaterThan(0);
  });

  it('a miss is one dim cut after the impact, whether or not the roll was a critical', () => {
    const cuts = slashCuts(false, true);
    expect(cuts).toHaveLength(1);
    expect(cuts[0].look).toBe('miss');
    expect(cuts[0].startMs).toBeGreaterThan(SLASH_HIT_MS);
  });
});
