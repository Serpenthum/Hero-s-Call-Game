import { describe, expect, it } from 'vitest';
import type { BattleEvent, BattleEventCommand } from '../battleAnimations';
import { CHRONO_LEAD_MS, chronoLeadMs, chronoPlan } from './chronoFx';
import { FIREBALL_HIT_MS, fireballPlays } from './areaFx';
import { shamanStrike } from './summonFx';
import { warPlan } from './decreeFx';
import { soundsForEvent } from '../sound/heroSounds';

function shift(commands: Partial<BattleEventCommand>[], extra: Partial<BattleEvent> = {}): BattleEvent {
  return {
    id: 't', kind: 'ability', cast: 'generic', abilityName: 'Chrono Shift', actor: { playerId: 'a', heroIndex: 1, key: 'a:1', name: 'Timekeeper' },
    hit: true, crit: false, targetName: 'Warden', targetKey: 'b:1', targets: [],
    commands: commands.map(c => ({ name: 'X', kind: 'ability', hit: true, crit: false, ...c }) as BattleEventCommand), ...extra,
  } as BattleEvent;
}

describe('Chrono Shift', () => {
  it('the ordered ability becomes the ally\'s own event', () => {
    const plan = chronoPlan(shift([{ key: 'a:0', name: 'Wizard', abilityName: 'Fireball', cast: 'damage', crit: true, targetKey: 'b:2' }]))!;
    expect(plan.allyKey).toBe('a:0');
    expect(plan.act.actor).toEqual({ playerId: 'a', heroIndex: 0, key: 'a:0', name: 'Wizard' });
    expect(plan.act).toMatchObject({ abilityName: 'Fireball', cast: 'damage', crit: true, targetKey: 'b:2', ordered: true });
    expect(plan.act.commands).toBeUndefined();
    // So the ally's own picture plays
    expect(fireballPlays(plan.act)).toBe(true);
  });

  it('Elemental Strike and Declare War keep what their pictures need', () => {
    const strike = chronoPlan(shift([{ key: 'a:2', name: 'Shaman', abilityName: 'Elemental Strike', cast: 'summon' }], { totemDice: [2, 3] }))!;
    expect(shamanStrike(strike.act)).toEqual({ heads: 2, added: false });
    const war = chronoPlan(shift([
      { key: 'a:0', name: 'Ranger', kind: 'attack', lost: 4 },
      { key: 'a:2', name: 'Diplomat', abilityName: 'Declare War', cast: 'generic' },
    ], { targets: [{ key: 'b:1', playerId: 'b', heroIndex: 1, name: 'Warden', delta: -4, hpAfter: 10, died: false, revived: false, statusesAdded: [] }] }))!;
    expect(war.allyKey).toBe('a:2');
    expect(warPlan(war.act)?.hits.map(h => [h.key, h.lost])).toEqual([['a:0', 4]]);
  });

  it('an older server: no cast style, the event\'s own target', () => {
    const plan = chronoPlan(shift([{ key: 'a:0', name: 'Ranger', abilityName: 'Piercing Shot', hit: false }]))!;
    expect(plan.act).toMatchObject({ cast: null, variant: null, hit: false, targetKey: 'b:1' });
  });

  it('not for other events, an ordered Hack, or an event without the ally', () => {
    expect(chronoPlan(shift([{ key: 'a:0' }], { abilityName: 'Declare War' }))).toBeNull();
    expect(chronoPlan(shift([{ key: 'a:0', name: 'Hacker', abilityName: 'Hack' }], { control: [{ kind: 'steal', heroKey: 'b:0', hackerKey: 'a:0' }] }))).toBeNull();
    expect(chronoPlan(shift([]))).toBeNull();
    expect(chronoLeadMs(shift([]))).toBe(0);
    expect(chronoLeadMs(shift([{ key: 'a:0' }]), false)).toBe(0);
  });

  it('the ally sounds at its own impact, after the clock', () => {
    const ev = shift([{ key: 'a:0', name: 'Wizard', abilityName: 'Fireball', cast: 'damage' }]);
    expect(soundsForEvent(ev, 'normal')).toEqual([{ sound: 'fire.hit', delayMs: CHRONO_LEAD_MS + FIREBALL_HIT_MS }]);
    // Nothing drawn: as before, at the ability's usual time
    expect(soundsForEvent(ev, 'off')).toEqual([{ sound: 'fire.hit', delayMs: 300 * 0.6 }]);
  });
});
