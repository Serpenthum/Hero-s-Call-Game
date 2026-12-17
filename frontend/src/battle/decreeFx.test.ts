import { describe, expect, it } from 'vitest';
import type { BattleEvent, BattleEventCommand, BattleEventTarget } from '../battleAnimations';
import { BLAST_HIT_MS, PEACE_HEAL_MS, WAR_FIRST_HIT_MS, WAR_HIT_GAP_MS, decreeImpactMs, ownPicture, warDeathSlamMs, warPlan } from './decreeFx';
import { soundsForEvent } from '../sound/heroSounds';

function row(key: string, delta: number, hpAfter: number, extra: Partial<BattleEventTarget> = {}): BattleEventTarget {
  return { key, playerId: key.split(':')[0], heroIndex: Number(key.split(':')[1]), name: 'X', delta, hpAfter, died: hpAfter <= 0, revived: false, statusesAdded: [], ...extra };
}
function event(extra: Partial<BattleEvent>): BattleEvent {
  return { id: 't', kind: 'ability', cast: null, actor: { playerId: 'a', heroIndex: 1, key: 'a:1', name: 'Diplomat' }, hit: true, crit: false, targetName: null, targets: [], ...extra } as BattleEvent;
}
const attack = (key: string, name: string, lost: number | undefined, extra: Partial<BattleEventCommand> = {}): BattleEventCommand =>
  ({ key, name, kind: 'attack', hit: (lost ?? 1) > 0, crit: false, ...(lost === undefined ? {} : { lost }), ...extra });
const war = (commands: BattleEventCommand[], targets: BattleEventTarget[]) =>
  event({ abilityName: 'Declare War', targetName: 'Warden', targetKey: 'b:1', commands, targets });

describe('Declare War', () => {
  it('two allies: each attack has its own number, time and the HP it leaves', () => {
    const plan = warPlan(war([attack('a:0', 'Ranger', 6), attack('a:2', 'Monk', 3, { crit: true })], [row('b:1', -9, 12)]))!;
    expect(plan.split).toBe(true);
    expect(plan.hits).toEqual([
      { key: 'a:0', hit: true, crit: false, lost: 6, hpAfter: 15, died: false, atMs: WAR_FIRST_HIT_MS },
      { key: 'a:2', hit: true, crit: true, lost: 3, hpAfter: 12, died: false, atMs: WAR_FIRST_HIT_MS + WAR_HIT_GAP_MS },
    ]);
  });

  it('a miss keeps its place in the order and takes nothing', () => {
    const plan = warPlan(war([attack('a:0', 'Ranger', 0), attack('a:2', 'Monk', 4)], [row('b:1', -4, 17)]))!;
    expect(plan.split).toBe(true);
    expect(plan.hits.map(h => [h.hit, h.lost, h.hpAfter])).toEqual([[false, 0, 21], [true, 4, 17]]);
  });

  it('both miss: no row for the target, still two charges', () => {
    const plan = warPlan(war([attack('a:0', 'Ranger', 0), attack('a:2', 'Monk', 0)], []))!;
    expect(plan.split).toBe(true);
    expect(plan.hits).toHaveLength(2);
  });

  it('the attack that defeats the target is the last one played', () => {
    const ev = war([attack('a:0', 'Ranger', 4), attack('a:0', 'Ranger', 0)], [row('b:1', -4, 0)]);
    const plan = warPlan(ev)!;
    expect(plan.hits).toHaveLength(1);
    expect(plan.hits[0]).toMatchObject({ lost: 4, hpAfter: 0, died: true });
    expect(warDeathSlamMs(ev)).toBe(0);
    const later = war([attack('a:0', 'Ranger', 2), attack('a:2', 'Monk', 2)], [row('b:1', -4, 0)]);
    expect(warDeathSlamMs(later)).toBe(WAR_HIT_GAP_MS);
  });

  it('without each attack\'s own number (an older server) the charges play and the row lands whole', () => {
    const plan = warPlan(war([attack('a:0', 'Ranger', undefined), attack('a:2', 'Monk', undefined)], [row('b:1', -9, 12)]))!;
    expect(plan.split).toBe(false);
    expect(plan.hits.map(h => h.lost)).toEqual([0, 0]);
  });

  it('numbers that do not add up to the target\'s change are not split', () => {
    expect(warPlan(war([attack('a:0', 'Ranger', 6), attack('a:2', 'Monk', 3)], [row('b:1', -7, 14)]))!.split).toBe(false);
    // Brought back inside the event: the usual two numbers
    expect(warPlan(war([attack('a:0', 'Ranger', 6)], [row('b:1', -6, 5, { revived: true })]))!.split).toBe(false);
  });

  it('is not planned for a commanded ability, without a target, or for another ability', () => {
    expect(warPlan(event({ abilityName: 'Declare War', commands: [attack('a:0', 'Ranger', 3)] }))).toBeNull();
    expect(warPlan(event({ abilityName: 'Chrono Shift', targetKey: 'b:1', commands: [attack('a:0', 'Ranger', 3)] }))).toBeNull();
    expect(warPlan(war([{ ...attack('a:0', 'Ranger', 3), kind: 'ability' }], []))).toBeNull();
    expect(warPlan(war([], []))).toBeNull();
  });

  it('each ally sounds as its charge lands, at the speed\'s pace', () => {
    const ev = war([attack('a:0', 'Ranger', 6), attack('a:2', 'Monk', 0)], [row('b:1', -6, 15)]);
    expect(soundsForEvent(ev, 'normal')).toEqual([
      { sound: 'bow.hit', delayMs: WAR_FIRST_HIT_MS },
      { sound: 'weapon.miss', delayMs: WAR_FIRST_HIT_MS + WAR_HIT_GAP_MS },
    ]);
    expect(soundsForEvent(ev, 'fast')[1].delayMs).toBeCloseTo((WAR_FIRST_HIT_MS + WAR_HIT_GAP_MS) * 0.6);
    // Not drawn (animations off): the old spacing
    expect(soundsForEvent(ev, 'off').map(c => c.sound)).toEqual(['bow.hit', 'weapon.miss']);
  });
});

describe('the activated specials', () => {
  const peace = event({ abilityName: 'Peace Treaty', targets: [row('a:0', 7, 15), row('b:0', 3, 9)] });
  const blast = event({
    abilityName: 'Self Destruct', actor: { playerId: 'a', heroIndex: 2, key: 'a:2', name: 'Mech' },
    targets: [row('b:0', -6, 9), row('a:2', -5, 0)],
  });

  it('are known by the ability\'s name', () => {
    expect(ownPicture(peace)).toBe('peace');
    expect(ownPicture(blast)).toBe('blast');
    expect(ownPicture(event({ abilityName: 'Charged Fist' }))).toBeNull();
    expect(ownPicture(event({ kind: 'tick', abilityName: 'Peace Treaty' }))).toBeNull();
    expect(ownPicture(null)).toBeNull();
  });

  it('land when their pictures do, and at the usual time when nothing is drawn', () => {
    expect(decreeImpactMs(peace)).toBe(PEACE_HEAL_MS);
    expect(decreeImpactMs(blast)).toBe(BLAST_HIT_MS);
    expect(decreeImpactMs(peace, false)).toBeNull();
    expect(decreeImpactMs(event({ abilityName: 'Charged Fist' }))).toBeNull();
  });

  it('Peace Treaty sounds as the light heals; Self Destruct booms at the blast, then Mech\'s death', () => {
    expect(soundsForEvent(peace, 'normal')).toEqual([{ sound: 'heal', delayMs: PEACE_HEAL_MS }]);
    const cues = soundsForEvent(blast, 'normal');
    expect(cues[0]).toEqual({ sound: 'explosion.hit', delayMs: BLAST_HIT_MS });
    expect(cues.map(c => c.sound)).toContain('synth.death');
    expect(soundsForEvent(blast, 'off')[0]).toEqual({ sound: 'explosion.hit', delayMs: 300 * 0.6 });
  });
});
