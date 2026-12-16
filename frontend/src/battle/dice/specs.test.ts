import { describe, expect, it } from 'vitest';
import type { LogEntry, LogRoll, LogRow } from '../log';
import { diceTimeMs, keyOf, rollGroups } from './specs';

const PLAYERS = [{ id: 'me', team: [{}, {}, {}] }, { id: 'them', team: [{}, {}, {}] }];

const roll = (extra: Partial<LogRoll> = {}): LogRoll => ({
  d20: 14, mod: 3, total: 17, vs: 12, adv: null, rolls: null, why: null, auto: null, ...extra,
});

const row = (side: number, slot: number, extra: Partial<LogRow> = {}): LogRow => ({
  target: { name: `H${side}${slot}`, side, slot },
  roll: null, outcome: 'effect', amount: null, dice: null, parts: null, chips: [], killed: false,
  ...extra,
});

const entry = (rows: LogRow[], extra: Partial<LogEntry> = {}): LogEntry => ({
  id: 1, turn: { n: 1, side: 0, hero: 'H00' }, actor: { name: 'H00', side: 0, slot: 0 }, action: 'Attack',
  kind: 'attack', when: null, note: null, rows, reactions: [], falls: [], revives: [], ...extra,
});

describe('rollGroups', () => {
  it('a hit: the check and the damage dice on the target, thrown from the attacker', () => {
    const groups = rollGroups([entry([row(1, 2, { roll: roll(), outcome: 'hit', amount: -7, dice: [3, 4], sides: [6, 6] })])], PLAYERS);
    expect(groups).toEqual([[{
      key: 'them:2', from: 'me:0',
      check: { rolls: [14], kept: 14, mod: 3, total: 17, vs: 12, outcome: 'hit', auto: null },
      amount: { kind: 'damage', dice: [3, 4], sides: [6, 6], total: 7 },
    }]]);
  });

  it('advantage rolls both D20s and keeps the one that counted', () => {
    const [[spec]] = rollGroups([entry([row(1, 0, { roll: roll({ d20: 15, adv: 'advantage', rolls: [6, 15] }), outcome: 'miss' })])], PLAYERS);
    expect(spec.check).toMatchObject({ rolls: [6, 15], kept: 15, outcome: 'miss' });
    expect(spec.amount).toBeNull();
  });

  it('a crit and an automatic result keep their outcome and reason', () => {
    const [[spec]] = rollGroups([entry([row(1, 0, {
      roll: roll({ d20: 1, total: null, auto: 'Ace Up The Sleeve' }), outcome: 'crit', amount: -8, dice: [8], sides: [8],
    })])], PLAYERS);
    expect(spec.check).toMatchObject({ outcome: 'crit', total: null, auto: 'Ace Up The Sleeve' });
    expect(spec.amount).toEqual({ kind: 'damage', dice: [8], sides: [8], total: 8 });
  });

  it('a rolled heal is green dice and no check', () => {
    const [[spec]] = rollGroups([entry([row(0, 1, { outcome: 'heal', amount: 5, dice: [3, 2], sides: [4, 4] })])], PLAYERS);
    expect(spec).toEqual({ key: 'me:1', from: 'me:0', check: null, amount: { kind: 'heal', dice: [3, 2], sides: [4, 4], total: 5 } });
  });

  it('a blocked or deflected hit shows its check but no damage roll', () => {
    const groups = rollGroups([entry([
      row(1, 0, { roll: roll(), outcome: 'blocked', amount: 0, dice: [4], sides: [6] }),
      row(1, 1, { roll: roll(), outcome: 'deflected', amount: 0, dice: [4], sides: [6] }),
    ])], PLAYERS);
    expect(groups[0].map(s => [s.check?.outcome, s.amount])).toEqual([['blocked', null], ['deflected', null]]);
  });

  it("a hit Arcane Shield stopped rolls as the hit it was: the check says Hit, then its damage dice", () => {
    const shield = { actor: { name: 'Wizard', side: 1, slot: 0 }, action: 'Arcane Shield', text: 'damage blocked', rows: [] };
    const blocked = () => row(1, 0, { roll: roll(), outcome: 'blocked', amount: 0, dice: [4, 4], sides: [4, 4] });
    const [spec] = rollGroups([entry([blocked()], { reactions: [shield] })], PLAYERS)[0];
    expect(spec.check?.outcome).toBe('hit');
    expect(spec.amount).toEqual({ kind: 'damage', dice: [4, 4], sides: [4, 4], total: 8 });
    // A critical keeps its stamp
    const [crit] = rollGroups([entry([{ ...blocked(), crit: true }], { reactions: [shield] })], PLAYERS)[0];
    expect(crit.check?.outcome).toBe('crit');
    // A server that sends no dice for it: still a hit, with nothing more to roll
    const [old] = rollGroups([entry([{ ...blocked(), dice: null, sides: null }], { reactions: [shield] })], PLAYERS)[0];
    expect([old.check?.outcome, old.amount]).toEqual(['hit', null]);
  });

  it('rows with neither a roll nor dice make nothing, and empty groups are dropped', () => {
    const groups = rollGroups([
      entry([row(0, 0, { chips: [{ text: 'Stunned', tone: 'bad' }] }), row(1, 0, { outcome: 'hit', amount: -2 })]),
    ], PLAYERS);
    expect(groups).toEqual([]);
  });

  it("an entry's rows first, then each reaction's rows, in order", () => {
    const groups = rollGroups([
      entry([row(1, 0, { roll: roll(), outcome: 'hit', amount: -3, dice: [3], sides: [4] })], {
        reactions: [
          { actor: { name: 'H10', side: 1, slot: 0 }, action: 'Retaliation', text: null, rows: [row(0, 0, { outcome: 'hit', amount: -2, dice: [2], sides: [6] })] },
          { actor: null, action: 'Twin Spell', text: 'may cast again', rows: [] },
          { actor: { name: 'H02', side: 0, slot: 2 }, action: 'Healing Word', text: null, rows: [row(0, 1, { outcome: 'heal', amount: 3, dice: [3], sides: [4] })] },
        ],
      }),
      entry([row(1, 1, { roll: roll(), outcome: 'miss' })], { id: 2, actor: { name: 'H01', side: 0, slot: 1 } }),
    ], PLAYERS);
    expect(groups.map(g => g.map(s => `${s.from}>${s.key}`))).toEqual([
      ['me:0>them:0'], ['them:0>me:0'], ['me:2>me:1'], ['me:1>them:1'],
    ]);
  });

  it('several targets roll in one group', () => {
    const groups = rollGroups([entry([
      row(1, 0, { roll: roll(), outcome: 'hit', amount: -4, dice: [4], sides: [6] }),
      row(1, 1, { roll: roll(), outcome: 'miss' }),
      row(1, 2, { roll: roll(), outcome: 'hit', amount: -4, dice: [4], sides: [6] }),
    ])], PLAYERS);
    expect(groups).toHaveLength(1);
    expect(groups[0].map(s => s.key)).toEqual(['them:0', 'them:1', 'them:2']);
  });

  it('a target with no card in its seat is left out', () => {
    const players = [{ id: 'me', team: [{}] }, { id: 'them', team: [{}] }];
    const groups = rollGroups([entry([
      row(1, 0, { roll: roll(), outcome: 'miss' }),
      row(1, 4, { roll: roll(), outcome: 'miss' }),
      row(2, 0, { roll: roll(), outcome: 'miss' }),
    ])], players);
    expect(groups[0].map(s => s.key)).toEqual(['them:0']);
  });

  it('an older server without sizes: the smallest of D4/D6/D8 that fits', () => {
    const groups = rollGroups([entry([
      row(1, 0, { outcome: 'hit', amount: -4, dice: [1, 3] }),
      row(1, 1, { outcome: 'hit', amount: -5, dice: [5] }),
      row(1, 2, { outcome: 'hit', amount: -9, dice: [2, 7] }),
    ])], PLAYERS);
    expect(groups[0].map(s => s.amount?.sides)).toEqual([[4, 4], [6], [8, 8]]);
  });

  it('sizes that do not match the dice are guessed; unknown sizes round up to one it can draw', () => {
    const groups = rollGroups([entry([
      row(1, 0, { outcome: 'hit', amount: -4, dice: [1, 3], sides: [6] }),
      row(1, 1, { outcome: 'hit', amount: -9, dice: [9], sides: [10] }),
    ])], PLAYERS);
    expect(groups[0].map(s => s.amount?.sides)).toEqual([[4, 4], [20]]);
  });
});

describe('Deflect, Retaliation, Command Beast, heals', () => {
  // Monk's Deflect as the server logs it: the attack's row on the hero it was aimed at, then Deflect's damage on the attacker
  const deflected = entry([row(0, 1, { roll: roll({ d20: 5, total: 7, vs: 9 }), outcome: 'deflected', amount: 0 })], {
    actor: { name: 'Fighter', side: 1, slot: 0 },
    reactions: [{ actor: { name: 'Monk', side: 0, slot: 2 }, action: 'Deflect', text: null, rows: [row(1, 0, { outcome: 'hit', amount: -3, dice: [3], sides: [4] })] }],
  });

  it('a deflected attack: the Deflected check first, then the deflect damage on the attacker with the intro', () => {
    const groups = rollGroups([deflected], PLAYERS);
    expect(groups).toEqual([
      [{ key: 'me:1', from: 'them:0', check: expect.objectContaining({ outcome: 'deflected', kept: 5 }), amount: null }],
      [{ key: 'them:0', from: 'me:2', check: null, amount: { kind: 'damage', dice: [3], sides: [4], total: 3 }, intro: 'deflect' }],
    ]);
  });

  it('Retaliation rolls on the attacker from the Warden, with no intro', () => {
    const groups = rollGroups([entry([row(0, 0, { roll: roll({ d20: 2, total: 4 }), outcome: 'miss' })], {
      actor: { name: 'Fighter', side: 1, slot: 0 },
      reactions: [{ actor: { name: 'Warden', side: 0, slot: 0 }, action: 'Retaliation', text: null, rows: [row(1, 0, { outcome: 'hit', amount: -4, dice: [4], sides: [6] })] }],
    })], PLAYERS);
    expect(groups[1]).toEqual([{ key: 'them:0', from: 'me:0', check: null, amount: { kind: 'damage', dice: [4], sides: [6], total: 4 } }]);
  });

  it('Command Beast: its check and its 2D8 on the target', () => {
    const [[spec]] = rollGroups([entry([row(1, 1, { roll: roll(), outcome: 'hit', amount: -10, dice: [5, 5], sides: [8, 8] })], { action: 'Command Attack' })], PLAYERS);
    expect(spec.check?.outcome).toBe('hit');
    expect(spec.amount).toEqual({ kind: 'damage', dice: [5, 5], sides: [8, 8], total: 10 });
  });

  it("every heal rolls in the frame of the hero it healed, thrown from the healer", () => {
    const healer = { name: 'Paladin', side: 0, slot: 0 };
    const groups = rollGroups([
      // Divine Smite: damage on the enemy, the heal on an ally
      entry([row(1, 0, { roll: roll(), outcome: 'hit', amount: -3, dice: [3], sides: [4] }), row(0, 1, { outcome: 'heal', amount: 3, dice: [3], sides: [4] })], { actor: healer }),
      // a self heal
      entry([row(0, 0, { outcome: 'heal', amount: 4, dice: [4], sides: [6] })], { id: 2, actor: healer }),
      // Healing Word / Emergency Heal: an entry of the healer at the end of its turn, the row on the ally
      entry([row(0, 2, { outcome: 'heal', amount: 6, dice: [3, 3], sides: [4, 4] })], { id: 3, actor: { name: 'Medic', side: 0, slot: 1 }, kind: 'special', when: 'end' }),
    ], PLAYERS);
    expect(groups.map(g => g.map(s => [s.key, s.from, s.amount?.kind]))).toEqual([
      [['them:0', 'me:0', 'damage'], ['me:1', 'me:0', 'heal']],
      [['me:0', 'me:0', 'heal']],
      [['me:2', 'me:1', 'heal']],
    ]);
  });
});

describe('lifesteal (Vitality Drain, Sanguine Renewal)', () => {
  const warlock = { name: 'Warlock', side: 0, slot: 0 };
  const drainRows = (marked = true) => [
    row(1, 1, { roll: roll(), outcome: 'hit', amount: -4, dice: [4], sides: [6] }),
    row(0, 0, {
      outcome: 'heal', amount: 4, dice: [4], sides: [6], chips: [{ text: 'self heal', tone: 'good' }],
      drainedFrom: marked ? { name: 'Swordsman', side: 1, slot: 1 } : null,
    }),
  ];

  it("the caster's heal rolls after the hit, in its own group, thrown from the drained target", () => {
    const groups = rollGroups([entry(drainRows(), { actor: warlock, action: 'Sanguine Renewal', kind: 'ability' })], PLAYERS);
    expect(groups.map(g => g.map(s => [s.key, s.from, s.check ? 'check' : '-', s.amount?.kind]))).toEqual([
      [['them:1', 'me:0', 'check', 'damage']],
      [['me:0', 'them:1', '-', 'heal']],
    ]);
    expect(groups[1][0].amount).toEqual({ kind: 'heal', dice: [4], sides: [6], total: 4 });
  });

  it('a heal the server does not mark as drained stays in the same group as the hit', () => {
    const groups = rollGroups([entry(drainRows(false), { actor: warlock, action: 'Divine Smite', kind: 'ability' })], PLAYERS);
    expect(groups.map(g => g.length)).toEqual([2]);
  });

  it('the drained heal comes before the reactions', () => {
    const groups = rollGroups([entry(drainRows(), {
      actor: warlock, action: 'Vitality Drain', kind: 'ability',
      reactions: [{ actor: { name: 'Warden', side: 1, slot: 1 }, action: 'Retaliation', text: null, rows: [row(0, 0, { outcome: 'hit', amount: -2, dice: [2], sides: [6] })] }],
    })], PLAYERS);
    expect(groups.map(g => g[0].amount?.kind)).toEqual(['damage', 'heal', 'damage']);
  });
});

describe('recoil', () => {
  const barbarian = { name: 'Barbarian', side: 0, slot: 0 };
  const swing = (extra: Partial<LogEntry> = {}) => entry([
    row(1, 1, { roll: roll(), outcome: 'hit', amount: -8, dice: [4, 4], sides: [6, 6] }),
    row(0, 0, { outcome: 'hit', amount: -6, dice: [3, 3], sides: [4, 4], recoil: true, chips: [{ text: 'recoil', tone: 'bad' }] }),
  ], { actor: barbarian, action: 'Reckless Swing', kind: 'ability', ...extra });

  it("rolls in the acting hero's frame after the hit, dropping in from the top", () => {
    const groups = rollGroups([swing()], PLAYERS);
    expect(groups.map(g => g.map(s => [s.key, s.from, s.check ? 'check' : '-', s.amount?.kind]))).toEqual([
      [['them:1', 'me:0', 'check', 'damage']],
      [['me:0', null, '-', 'damage']],
    ]);
    expect(groups[1][0].amount).toEqual({ kind: 'damage', dice: [3, 3], sides: [4, 4], total: 6 });
  });

  it("comes after the entry's reactions, and the next entry's dice after it", () => {
    const groups = rollGroups([
      swing({ reactions: [{ actor: { name: 'Bomber', side: 1, slot: 1 }, action: 'Explosion', text: null, rows: [row(0, 0, { outcome: 'hit', amount: -3, dice: [3], sides: [6] })] }] }),
      entry([row(1, 0, { roll: roll(), outcome: 'miss' })], { id: 2 }),
    ], PLAYERS);
    expect(groups.map(g => g[0].from)).toEqual(['me:0', 'them:1', null, 'me:0']);
  });
});

describe('keyOf', () => {
  it('matches the cards: "<playerId>:<slot>" of the seat the hero sits in', () => {
    expect(keyOf({ name: 'Knight', side: 1, slot: 2 }, PLAYERS)).toBe('them:2');
    // A hero Hacker controls is still logged at its own seat, and its card keeps that seat's key
    expect(keyOf({ name: 'Knight', side: 0, slot: 0 }, PLAYERS)).toBe('me:0');
    expect(keyOf(null, PLAYERS)).toBeNull();
    // Without the teams, any seat counts
    expect(keyOf({ name: 'X', side: 0, slot: 5 }, [{ id: 'me' }])).toBe('me:5');
  });
});

describe('diceTimeMs', () => {
  it('an intro adds 0.7 s', () => {
    const amount = { kind: 'damage' as const, dice: [1], sides: [4 as const], total: 1 };
    expect(diceTimeMs([[{ key: 'a', from: 'b', check: null, amount, intro: 'deflect' as const }]], 'normal')).toBe(3700);
  });

  it('cards in a group roll together, rolls on one card one after another, Fast is 0.6x', () => {
    const check = { rolls: [10], kept: 10, mod: 0, total: 10, vs: 10, outcome: 'hit' as const, auto: null };
    const amount = { kind: 'damage' as const, dice: [1], sides: [4 as const], total: 1 };
    const groups = [
      [{ key: 'a', from: null, check, amount }, { key: 'b', from: null, check, amount: null }],
      [{ key: 'a', from: null, check: null, amount }, { key: 'a', from: null, check: null, amount }],
    ];
    expect(diceTimeMs(groups, 'normal')).toBe(7500 + 6000);
    expect(diceTimeMs(groups, 'fast')).toBeCloseTo((7500 + 6000) * 0.6);
    expect(diceTimeMs([], 'normal')).toBe(0);
  });
});
