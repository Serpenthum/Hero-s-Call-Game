import { describe, expect, it } from 'vitest';
import { orderOpeners, type BattleEvent, type BattleEventTarget, type BattleOpener } from '../battleAnimations';
import { TURRET_SHOT_GAP_MS, areaDeathSlamMs, areaPlan, turretHitMs, turretShotMs, turretShotTimes } from './areaFx';
import { BEAST_CLAW_MS, openerStepMs, shamanStrike, summonImpactMs } from './summonFx';
import { soundsForEvent } from '../sound/heroSounds';

function row(key: string, delta: number, hpAfter: number, extra: Partial<BattleEventTarget> = {}): BattleEventTarget {
  return { key, playerId: key.split(':')[0], heroIndex: Number(key.split(':')[1]), name: 'X', delta, hpAfter, died: hpAfter <= 0, revived: false, statusesAdded: [], ...extra };
}
function event(extra: Partial<BattleEvent>): BattleEvent {
  return { id: 't', kind: 'tick', cast: null, actor: null, hit: true, crit: false, targetName: null, targets: [], ...extra } as BattleEvent;
}
const turrets = (hits: { key: string; lost: number }[]) => ({ key: 'a:0', name: 'Engineer', special: 'Turrets', hits });

describe('the Turrets\' volley', () => {
  it('three Turrets, two on the same hero: three shots in order, each with its own number and HP', () => {
    const plan = areaPlan(event({
      targets: [row('b:0', -5, 5), row('b:2', -1, 9)],
      triggers: [turrets([{ key: 'b:0', lost: 3 }, { key: 'b:2', lost: 1 }, { key: 'b:0', lost: 2 }])],
    }))!;
    expect(plan.rests.map(r => r.delta)).toEqual([0, 0]);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]).toMatchObject({ kind: 'turret', sourceKey: 'a:0', startMs: 0 });
    expect(plan.steps[0].hits).toEqual([
      { key: 'b:0', lost: 3, hpAfter: 7, died: false },
      { key: 'b:2', lost: 1, hpAfter: 9, died: false },
      { key: 'b:0', lost: 2, hpAfter: 5, died: false },
    ]);
  });

  it('a shot that took nothing (a Turret given up, a shield) is still a shot, with no number', () => {
    const plan = areaPlan(event({ targets: [row('b:0', -2, 8)], triggers: [turrets([{ key: 'b:1', lost: 0 }, { key: 'b:0', lost: 2 }])] }))!;
    expect(plan.steps[0].hits.map(h => h.lost)).toEqual([0, 2]);
  });

  it('the hero the second shot defeats falls when that shot lands; the volley comes before the next hero\'s aura', () => {
    const ev = event({
      targets: [row('b:0', -4, 0), row('a:0', -1, 9)],
      triggers: [
        { key: 'b:1', name: 'Plague Spreader', special: 'Aura of Death', hits: [{ key: 'a:0', lost: 1 }] },
        turrets([{ key: 'b:0', lost: 1 }, { key: 'b:0', lost: 3 }]),
      ],
    });
    const plan = areaPlan(ev)!;
    expect(plan.steps.map(s => s.kind)).toEqual(['turret', 'aura']);
    expect(plan.steps[0].hits[1]).toMatchObject({ hpAfter: 0, died: true });
    expect(plan.steps[1].startMs).toBeGreaterThan(turretHitMs(1));
    expect(areaDeathSlamMs(ev)).toBe(turretHitMs(1));
  });

  it('one shot sound per Turret, each when its Turret fires; close together when nothing is drawn', () => {
    const ev = event({
      targets: [row('b:0', -5, 5), row('b:2', -1, 9)], turretKeys: ['b:0', 'b:2', 'b:0'],
      triggers: [turrets([{ key: 'b:0', lost: 3 }, { key: 'b:2', lost: 1 }, { key: 'b:0', lost: 2 }])],
    });
    expect(turretShotTimes(ev)).toEqual([turretShotMs(0), turretShotMs(1), turretShotMs(2)]);
    expect(turretShotMs(1) - turretShotMs(0)).toBe(TURRET_SHOT_GAP_MS);
    const drawn = soundsForEvent(ev, 'normal').filter(c => c.sound === 'laserPistol.hit');
    expect(drawn.map(c => c.delayMs)).toEqual([80 + turretShotMs(0), 80 + turretShotMs(1), 80 + turretShotMs(2)]);
    const off = soundsForEvent(ev, 'off').filter(c => c.sound === 'laserPistol.hit');
    expect(off).toHaveLength(3);
    expect(off[2].delayMs - off[0].delayMs).toBeLessThan(400);
    // An older server lists no shots: one sound for the volley, as before
    expect(soundsForEvent(event({ targets: [row('b:0', -2, 8)], turretKeys: ['b:0', 'b:0'] }), 'normal').filter(c => c.sound === 'laserPistol.hit')).toHaveLength(1);
    expect(turretShotTimes(event({}))).toEqual([]);
  });
});

describe('Elemental Strike and the Beast\'s attack', () => {
  const strike = (extra: Partial<BattleEvent> = {}) => event({
    kind: 'ability', cast: 'summon', abilityName: 'Elemental Strike', actor: { playerId: 'a', heroIndex: 1, key: 'a:1', name: 'Shaman' },
    targetKey: 'b:0', targets: [row('b:0', -6, 4)], summons: [{ key: 'a:1', kind: 'totem', count: 2, added: 1 }], totemDice: [4, 2], ...extra,
  });

  it('knows the pole: the Totems now, and whether one was added', () => {
    expect(shamanStrike(strike())).toEqual({ heads: 2, added: true });
    // All three already out: nothing is added, the dice say how many fire
    expect(shamanStrike(strike({ summons: undefined, totemDice: [1, 2, 3] }))).toEqual({ heads: 3, added: false });
    // A commanded strike, another ability and an older server (no Totems known) play as before
    expect(shamanStrike(strike({ commands: [{ key: 'a:1', name: 'Shaman', kind: 'ability', hit: true, crit: false }] }))).toBeNull();
    expect(shamanStrike(strike({ abilityName: 'Fireball' }))).toBeNull();
    expect(shamanStrike(strike({ summons: undefined, totemDice: undefined }))).toBeNull();
  });

  it('the impact waits for the last bolt: later with more Totems, and the strike sound waits with it', () => {
    const two = summonImpactMs(strike())!;
    const three = summonImpactMs(strike({ summons: [{ key: 'a:1', kind: 'totem', count: 3, added: 1 }], totemDice: [1, 1, 1] }))!;
    expect(two).toBeGreaterThan(300);
    expect(three).toBeGreaterThan(two);
    expect(soundsForEvent(strike(), 'normal')[0]).toEqual({ sound: 'earth.hit', delayMs: two });
    // With animations off nothing is drawn: the sound keeps the usual ability time
    expect(summonImpactMs(strike(), false)).toBeNull();
    expect(soundsForEvent(strike(), 'off')[0].delayMs).toBe(300 * 0.6);
    expect(summonImpactMs(event({ kind: 'ability', cast: 'damage', abilityName: 'Fireball' }))).toBeNull();
  });

  it('the Beast\'s attack lands with its claws, a critical with the critical sound', () => {
    const claw = event({ kind: 'ability', cast: 'damage', variant: 'beast_attack', crit: true, actor: { playerId: 'a', heroIndex: 2, key: 'a:2', name: 'Beast Tamer' }, targets: [row('b:0', -9, 1)] });
    expect(summonImpactMs(claw)).toBe(BEAST_CLAW_MS);
    expect(soundsForEvent(claw, 'normal')[0]).toEqual({ sound: 'weapon.crit', delayMs: BEAST_CLAW_MS });
  });
});

describe('the battle\'s start', () => {
  const opener = (key: string): BattleOpener => ({ key, name: 'X', special: 'S', tone: 'buff', gem: 'defense', delta: 1, targets: [key] });

  it('plays quicker the more specials there are', () => {
    expect(openerStepMs(1)).toBe(1200);
    expect(openerStepMs(2)).toBe(1200);
    expect(openerStepMs(3)).toBe(800);
    expect(openerStepMs(4)).toBe(800);
    expect(openerStepMs(5)).toBe(500);
    expect(openerStepMs(6)).toBe(500);
  });

  it('my team goes first, each team from its left card', () => {
    const list = [opener('them:2'), opener('me:1'), opener('them:0'), opener('me:0')];
    expect(orderOpeners(list, 'me').map(o => o.key)).toEqual(['me:0', 'me:1', 'them:0', 'them:2']);
    expect(orderOpeners(list, 'them').map(o => o.key)).toEqual(['them:0', 'them:2', 'me:0', 'me:1']);
    expect(orderOpeners(list, null).map(o => o.key)).toEqual(['me:0', 'me:1', 'them:0', 'them:2']);
  });
});
