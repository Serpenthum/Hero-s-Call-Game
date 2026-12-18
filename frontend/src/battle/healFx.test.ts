import { describe, expect, it } from 'vitest';
import type { BattleEvent, BattleEventTarget } from '../battleAnimations';
import type { LogEntry, LogRow } from './log';
import {
  HEAL_CRIT_BIG_MOTES, HEAL_CRIT_MOTES, HEAL_CRIT_SPAWN_MS, HEAL_HIT_MS, HEAL_MOTES, HEAL_SPAWN_MS,
  healCritKeys, healCritMotes, healMotes, healsOf,
} from './healFx';
import { SLASH_HIT_MS } from './slashFx';

const players = [{ id: 'a', team: [{}, {}, {}] }, { id: 'b', team: [{}, {}, {}] }];

function row(side: number, slot: number, extra: Partial<LogRow>): LogRow {
  return {
    target: { name: 'X', side, slot }, roll: null, outcome: 'heal', amount: 4, dice: null, sides: null,
    parts: null, chips: [], killed: false, ...extra,
  };
}
function entry(rows: LogRow[], reactions: LogEntry['reactions'] = []): LogEntry {
  return {
    id: 1, turn: { n: 1, side: 0, hero: 'X' }, actor: { name: 'X', side: 0, slot: 0 }, action: 'Heal', kind: 'ability',
    when: null, note: null, rows, reactions, falls: [], revives: [],
  };
}
function target(key: string, delta: number, extra: Partial<BattleEventTarget> = {}): BattleEventTarget {
  const [playerId, slot] = key.split(':');
  return { key, playerId, heroIndex: Number(slot), name: 'X', delta, hpAfter: 10, died: false, revived: false, statusesAdded: [], ...extra };
}
function event(extra: Partial<BattleEvent>): BattleEvent {
  return {
    id: 'e', kind: 'ability', cast: 'heal', abilityName: 'Healing Word',
    actor: { playerId: 'a', heroIndex: 0, key: 'a:0', name: 'Druid' },
    hit: true, crit: false, targetName: null, targetKey: null, targets: [], ...extra,
  } as BattleEvent;
}
// A fixed sequence in [0, 1)
const steps = () => { let i = 0; return () => ((i++ * 37) % 100) / 100; };

describe('healCritKeys', () => {
  it('one die: a critical only at its highest face', () => {
    expect(healCritKeys([entry([row(0, 1, { dice: [4], sides: [4] })])], players)).toEqual(['a:1']);
    expect(healCritKeys([entry([row(0, 1, { dice: [3], sides: [4] })])], players)).toEqual([]);
    expect(healCritKeys([entry([row(0, 1, { dice: [4], sides: [6] })])], players)).toEqual([]);
  });

  it('two dice (Triage 2D4, 2D6): both must show their highest face', () => {
    expect(healCritKeys([entry([row(0, 0, { amount: 8, dice: [4, 4], sides: [4, 4] })])], players)).toEqual(['a:0']);
    expect(healCritKeys([entry([row(0, 0, { amount: 7, dice: [4, 3], sides: [4, 4] })])], players)).toEqual([]);
  });

  it('a heal capped by missing health is still a critical when its dice are at their highest', () => {
    expect(healCritKeys([entry([row(0, 0, { amount: 2, dice: [6], sides: [6] })])], players)).toEqual(['a:0']);
  });

  it('a lifesteal is a critical when the damage it drained rolled its highest (Warlock 1D6, Blood Hunter 1D4)', () => {
    const from = { name: 'Y', side: 1, slot: 2 };
    expect(healCritKeys([entry([row(0, 0, { amount: 6, dice: [6], sides: [6], drainedFrom: from })])], players)).toEqual(['a:0']);
    expect(healCritKeys([entry([row(0, 0, { amount: 4, dice: [4], sides: [4], drainedFrom: from })])], players)).toEqual(['a:0']);
    expect(healCritKeys([entry([row(0, 0, { amount: 5, dice: [5], sides: [6], drainedFrom: from })])], players)).toEqual([]);
  });

  it('a heal to full on a kill (Soul Harvest) is always a critical; a lifesteal that tops up goes by its dice', () => {
    const full = [{ text: 'healed to full', tone: 'good' as const }];
    const from = { name: 'Y', side: 1, slot: 2 };
    expect(healCritKeys([entry([row(1, 0, { outcome: 'hit', amount: -5, dice: [5], sides: [8], killed: true }), row(0, 0, { amount: 12, chips: full })])], players)).toEqual(['a:0']);
    expect(healCritKeys([entry([row(0, 0, { amount: 1, chips: full })])], players)).toEqual(['a:0']);
    expect(healCritKeys([entry([row(0, 0, { amount: 3, dice: [3], sides: [6], drainedFrom: from, chips: full })])], players)).toEqual([]);
    expect(healCritKeys([entry([row(0, 0, { amount: 3, chips: [{ text: 'self heal', tone: 'good' }] })])], players)).toEqual([]);
  });

  it('any other heal that rolled nothing (a flat heal) or has no die sizes is never a critical', () => {
    expect(healCritKeys([entry([row(0, 0, { amount: 12 })])], players)).toEqual([]);
    expect(healCritKeys([entry([row(0, 0, { dice: [], sides: [] })])], players)).toEqual([]);
    expect(healCritKeys([entry([row(0, 0, { dice: [4], sides: null })])], players)).toEqual([]);
  });

  it('damage rows and misses never count, whatever their dice', () => {
    expect(healCritKeys([entry([
      row(1, 0, { outcome: 'hit', amount: -6, dice: [6], sides: [6] }),
      row(1, 1, { outcome: 'crit', amount: -8, dice: [4, 4], sides: [4, 4] }),
      row(1, 2, { outcome: 'miss', amount: null, dice: [6], sides: [6] }),
    ])], players)).toEqual([]);
  });

  it('each healed card is judged on its own (Last Rites heals every ally with its own die), reactions included', () => {
    const rites = { actor: { name: 'Medic', side: 0, slot: 0 }, action: 'Last Rites', text: null, rows: [
      row(0, 0, { dice: [6], sides: [6] }), row(0, 1, { dice: [2], sides: [6] }),
    ] };
    expect(healCritKeys([entry([row(1, 0, { dice: [4], sides: [4] })], [rites])], players)).toEqual(['b:0', 'a:0']);
  });

  it('two heals on one card in the same reply: a critical only when both rolled their highest', () => {
    expect(healCritKeys([entry([row(0, 0, { dice: [4], sides: [4] })]), entry([row(0, 0, { dice: [1], sides: [6] })])], players)).toEqual([]);
    expect(healCritKeys([entry([row(0, 0, { dice: [4], sides: [4] })]), entry([row(0, 0, { dice: [6], sides: [6] })])], players)).toEqual(['a:0']);
    expect(healCritKeys([entry([row(0, 0, { dice: [4], sides: [4] })]), entry([row(0, 0, { amount: 9 })])], players)).toEqual([]);
  });

  it('a seat with no card, no entries, or no players gives nothing', () => {
    expect(healCritKeys([entry([row(0, 5, { dice: [4], sides: [4] })])], players)).toEqual([]);
    expect(healCritKeys(null, players)).toEqual([]);
    expect(healCritKeys([entry([row(0, 0, { dice: [4], sides: [4] })])], [])).toEqual([]);
  });
});

describe('healsOf', () => {
  it('is every hero whose health went up, with the HP gained, whoever healed it', () => {
    const ev = event({ targets: [target('a:0', 3), target('a:1', 5), target('b:0', -4), target('b:1', 0, { statusesAdded: ['poison'] })] });
    expect(healsOf(ev)).toEqual([{ key: 'a:0', amount: 3, crit: false }, { key: 'a:1', amount: 5, crit: false }]);
  });

  it('plays on a basic attack (lifesteal) and on a turn change too', () => {
    expect(healsOf(event({ kind: 'attack', cast: null, abilityName: null, targets: [target('a:0', 4), target('b:0', -4)] })).map(h => h.key)).toEqual(['a:0']);
    expect(healsOf(event({ kind: 'tick', cast: null, abilityName: null, actor: null, targets: [target('b:2', 2)] })).map(h => h.key)).toEqual(['b:2']);
  });

  it('marks the critical ones from the event\'s note or the list given', () => {
    const ev = event({ healCrits: ['a:1'], targets: [target('a:0', 3), target('a:1', 6)] });
    expect(healsOf(ev).map(h => h.crit)).toEqual([false, true]);
    expect(healsOf(ev, ['a:0']).map(h => h.crit)).toEqual([true, false]);
    expect(healsOf(ev, null).map(h => h.crit)).toEqual([false, false]);
  });

  it('leaves Peace Treaty alone: it has its own picture', () => {
    const ev = event({ abilityName: 'Peace Treaty', actor: { playerId: 'a', heroIndex: 0, key: 'a:0', name: 'Diplomat' }, healCrits: ['a:1'], targets: [target('a:0', 7), target('a:1', 12), target('b:0', 6)] });
    expect(healsOf(ev)).toEqual([]);
  });

  it('leaves the ally Angel brings back alone (the pillar of light), and still plays the other heals of that event', () => {
    const ev = event({
      triggers: [{ key: 'a:2', name: 'Angel', special: 'Resurrect', targetKey: 'a:1' }],
      targets: [target('a:1', 2), target('a:0', 3), target('b:1', 5, { revived: true })],
    });
    expect(healsOf(ev).map(h => h.key)).toEqual(['a:0']);
  });

  it('nothing for no event or an event with no heal', () => {
    expect(healsOf(null)).toEqual([]);
    expect(healsOf(event({ targets: [target('b:0', -3)] }))).toEqual([]);
  });
});

describe('the motes', () => {
  it('the impact is the ability\'s usual one, the same as the slash', () => {
    expect(HEAL_HIT_MS).toBe(SLASH_HIT_MS);
  });

  it('a heal: 18 green motes, a third of them plus signs, no stars and no gold', () => {
    const motes = healMotes(false, steps());
    expect(motes).toHaveLength(HEAL_MOTES);
    expect(motes.filter(m => m.kind === 'plus')).toHaveLength(6);
    expect(motes.some(m => m.kind === 'star' || m.gold)).toBe(false);
    motes.forEach(m => {
      expect(m.atMs).toBeGreaterThanOrEqual(0);
      expect(m.atMs).toBeLessThanOrEqual(HEAL_SPAWN_MS);
      expect(m.x).toBeGreaterThan(0.05);
      expect(m.x).toBeLessThan(0.95);
      expect(m.y).toBeGreaterThanOrEqual(0.6);
    });
  });

  it('a critical: more motes, half of them gold, with stars among them, all out by the impact or just after', () => {
    const motes = healMotes(true, steps());
    expect(motes).toHaveLength(HEAL_CRIT_MOTES);
    expect(motes.filter(m => m.gold)).toHaveLength(HEAL_CRIT_MOTES / 2);
    expect(motes.some(m => m.kind === 'star')).toBe(true);
    expect(Math.max(...motes.map(m => m.atMs))).toBeLessThanOrEqual(HEAL_CRIT_SPAWN_MS);
  });

  it('most motes are in the air at the impact', () => {
    [false, true].forEach(crit => {
      const motes = healMotes(crit);
      expect(motes.filter(m => m.atMs < HEAL_HIT_MS).length).toBeGreaterThan(motes.length / 2);
    });
  });

  it('a critical\'s big crosses and stars: nine, one after another, larger than any small mote', () => {
    const big = healCritMotes(steps());
    expect(big).toHaveLength(HEAL_CRIT_BIG_MOTES);
    expect(big.every(m => m.kind !== 'dot')).toBe(true);
    expect(big.every((m, i) => i === 0 || m.atMs > big[i - 1].atMs)).toBe(true);
    expect(Math.min(...big.map(m => m.size))).toBeGreaterThanOrEqual(0.16);
  });
});
