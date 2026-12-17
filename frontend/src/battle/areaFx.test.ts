import { describe, expect, it } from 'vitest';
import type { BattleEvent, BattleEventTarget } from '../battleAnimations';
import { AREA_AFTER_REST_MS, areaDeathSlamMs, areaPlan, fireballPlays, impactShiftMs, FIREBALL_HIT_MS } from './areaFx';

function row(key: string, delta: number, hpAfter: number, extra: Partial<BattleEventTarget> = {}): BattleEventTarget {
  return { key, playerId: key.split(':')[0], heroIndex: Number(key.split(':')[1]), name: 'X', delta, hpAfter, died: hpAfter <= 0, revived: false, statusesAdded: [], ...extra };
}
function tick(extra: Partial<BattleEvent>): BattleEvent {
  return { id: 't', kind: 'tick', cast: null, actor: null, hit: true, crit: false, targetName: null, targets: [], ...extra } as BattleEvent;
}
const burn = (hits: { key: string; lost: number }[]) => ({ key: 'a:1', name: 'Pyromancer', special: 'Endless Burn', hits });
const aura = (hits: { key: string; lost: number }[]) => ({ key: 'b:0', name: 'Plague Spreader', special: 'Aura of Death', hits });

describe('areaPlan', () => {
  it('is null without an area special, without hits (older server), and outside a turn change', () => {
    expect(areaPlan(tick({ targets: [row('a:0', -1, 9)] }))).toBeNull();
    expect(areaPlan(tick({ targets: [row('a:0', -1, 9)], triggers: [{ key: 'b:0', name: 'Plague Spreader', special: 'Aura of Death' }] }))).toBeNull();
    expect(areaPlan({ ...tick({ targets: [row('b:0', -2, 8)], triggers: [burn([{ key: 'b:0', lost: 2 }])] }), kind: 'ability' })).toBeNull();
  });

  it('Endless Burn alone: every loss is the burn, nothing is left for the tick, and it starts at once', () => {
    const plan = areaPlan(tick({
      targets: [row('b:0', -2, 8), row('b:1', -4, 0), row('a:1', -1, 12)],
      triggers: [burn([{ key: 'b:0', lost: 2 }, { key: 'b:1', lost: 4 }, { key: 'a:1', lost: 1 }])],
    }))!;
    expect(plan.rests.map(r => r.delta)).toEqual([0, 0, 0]);
    expect(plan.rests.some(r => r.died)).toBe(false);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]).toMatchObject({ kind: 'burn', sourceKey: 'a:1', startMs: 0 });
    expect(plan.steps[0].hits).toEqual([
      { key: 'b:0', lost: 2, hpAfter: 8, died: false },
      { key: 'b:1', lost: 4, hpAfter: 0, died: true },
      { key: 'a:1', lost: 1, hpAfter: 12, died: false },
    ]);
  });

  it('Poison, the burn and the next hero\'s aura in one turn change: three parts in order, each with its own HP', () => {
    const plan = areaPlan(tick({
      // Pyromancer a:1: 14 -> Poison 1 -> burn 2 -> aura 3 = 8. Enemy b:1: burn 1, aura 4. Ally a:0: aura only.
      targets: [row('a:1', -6, 8, { poisoned: true }), row('b:1', -5, 5), row('a:0', -2, 9)],
      triggers: [
        aura([{ key: 'a:1', lost: 3 }, { key: 'b:1', lost: 4 }, { key: 'a:0', lost: 2 }]),
        burn([{ key: 'b:1', lost: 1 }, { key: 'a:1', lost: 2 }]),
      ],
    }))!;
    expect(plan.rests.map(r => [r.key, r.delta, r.hpAfter, !!r.poisoned])).toEqual([['a:1', -1, 13, true], ['b:1', 0, 10, false], ['a:0', 0, 11, false]]);
    expect(plan.steps.map(s => s.kind)).toEqual(['burn', 'aura']);
    expect(plan.steps[0].startMs).toBe(AREA_AFTER_REST_MS);
    expect(plan.steps[1].startMs).toBeGreaterThan(plan.steps[0].startMs);
    expect(plan.steps[0].hits).toEqual([{ key: 'b:1', lost: 1, hpAfter: 9, died: false }, { key: 'a:1', lost: 2, hpAfter: 11, died: false }]);
    expect(plan.steps[1].hits).toEqual([
      { key: 'a:1', lost: 3, hpAfter: 8, died: false }, { key: 'b:1', lost: 4, hpAfter: 5, died: false }, { key: 'a:0', lost: 2, hpAfter: 9, died: false },
    ]);
  });

  it('a heal and the burn on the same hero play as a heal and then a loss', () => {
    const plan = areaPlan(tick({ targets: [row('b:0', 1, 11)], triggers: [burn([{ key: 'b:0', lost: 2 }])] }))!;
    expect(plan.rests[0]).toMatchObject({ delta: 3, hpAfter: 13 });
    expect(plan.steps[0].hits[0]).toEqual({ key: 'b:0', lost: 2, hpAfter: 11, died: false });
  });

  it('a hero reached for nothing, or with no row, gets no number', () => {
    const plan = areaPlan(tick({ targets: [row('b:0', -2, 8)], triggers: [burn([{ key: 'b:0', lost: 2 }, { key: 'b:1', lost: 0 }, { key: 'b:2', lost: 3 }])] }))!;
    expect(plan.steps[0].hits.map(h => h.lost)).toEqual([2, 0, 0]);
  });

  it('is null when the numbers do not add up, on a revive, and on sudden death\'s own step', () => {
    expect(areaPlan(tick({ targets: [row('b:0', -2, 8)], triggers: [burn([{ key: 'b:0', lost: -1 }])] }))).toBeNull();
    expect(areaPlan(tick({ targets: [row('b:0', 3, 3, { revived: true })], triggers: [burn([{ key: 'b:0', lost: 2 }])] }))).toBeNull();
    expect(areaPlan(tick({
      targets: [row('b:0', -2, 8)],
      triggers: [burn([{ key: 'b:0', lost: 2 }]), { key: 'b:2', name: 'Angel', special: 'Resurrect', targetKey: 'b:1' }],
    }))).toBeNull();
    expect(areaPlan(tick({ suddenDeath: 2, targets: [row('b:0', -2, 8)], triggers: [burn([{ key: 'b:0', lost: 2 }])] }))).toBeNull();
  });
});

describe('Fireball', () => {
  const cast = (extra: Partial<BattleEvent> = {}) => ({
    ...tick({}), kind: 'ability', cast: 'damage', abilityName: 'Fireball',
    actor: { playerId: 'a', heroIndex: 2, key: 'a:2', name: 'Wizard' }, ...extra,
  }) as BattleEvent;

  it('plays for the Wizard\'s own cast, not for a commanded one or another ability', () => {
    expect(fireballPlays(cast())).toBe(true);
    expect(fireballPlays(cast({ abilityName: 'Chrono Shift', commands: [{ key: 'a:2', name: 'Wizard', kind: 'ability', abilityName: 'Fireball', hit: true, crit: false }] }))).toBe(false);
    expect(fireballPlays(cast({ abilityName: 'Incinerate' }))).toBe(false);
    expect(fireballPlays(tick({}))).toBe(false);
  });

  it('moves the impact from 300 ms to the orb\'s arrival', () => {
    expect(impactShiftMs(cast(), 300)).toBe(FIREBALL_HIT_MS - 300);
    expect(impactShiftMs(cast({ abilityName: 'Incinerate' }), 300)).toBe(0);
  });
});

describe('areaDeathSlamMs', () => {
  it('is 0 for a plain tick and later for a hero the burn defeats', () => {
    expect(areaDeathSlamMs(tick({ targets: [row('b:0', -2, 0)] }))).toBe(0);
    expect(areaDeathSlamMs(tick({ targets: [row('b:0', -2, 0)], triggers: [burn([{ key: 'b:0', lost: 2 }])] }))).toBeGreaterThan(500);
  });
});
