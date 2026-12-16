// Battle log entries to the dice the board shows for them (types.ts). Plain logic: no DOM, no timers.
import type { LogEntry, LogHero, LogRow } from '../log';
import type { AmountSpec, CheckSpec, DieSides, RollGroup, RollSpec } from './types';

// What the dice need to know about the board: who sits on each side, and (when known) which seats hold a card
export interface DicePlayer {
  id: string;
  team?: unknown[];
}

const SIZES: DieSides[] = [4, 6, 8, 20];

// The card key of a hero in the log, the same as HeroCard's animKey in BattlePhase ("<playerId>:<slot>").
// A hero Hacker controls keeps its own seat's key. null when that seat has no card.
export function keyOf(hero: LogHero | null | undefined, players: DicePlayer[]): string | null {
  if (!hero) return null;
  const player = players[hero.side];
  if (!player || !player.id) return null;
  if (player.team && !player.team[hero.slot]) return null;
  return `${player.id}:${hero.slot}`;
}

// A size the dice can draw: the size itself, or the next one up (the game only rolls D4, D6, D8 and D20)
const drawable = (n: number): DieSides => SIZES.find(s => s >= n) ?? 20;

// A server from before 2026-11-30 sends no sizes: the smallest of D4/D6/D8 that every value fits
function guessSides(dice: number[]): DieSides[] {
  const top = Math.max(...dice);
  const size: DieSides = top <= 4 ? 4 : top <= 6 ? 6 : 8;
  return dice.map(() => size);
}

// shielded: the hit landed and Arcane Shield stopped its damage. The dice show it as the hit it was (the check says
// Hit, the damage rolls); the bubble breaking on the card (BattleFX) is what says it was blocked.
function checkOf(row: LogRow, shielded = false): CheckSpec | null {
  const roll = row.roll;
  if (!roll) return null;
  const outcome = shielded ? (row.crit ? 'crit' : 'hit')
    : row.outcome === 'heal' || row.outcome === 'effect' ? 'hit' : row.outcome;
  return {
    rolls: roll.adv && roll.rolls ? [roll.rolls[0], roll.rolls[1]] : [roll.d20],
    kept: roll.d20,
    mod: roll.mod,
    total: roll.total,
    vs: roll.vs,
    outcome,
    auto: roll.auto,
  };
}

function amountOf(row: LogRow, shielded = false): AmountSpec | null {
  const dice = row.dice;
  if (!dice || dice.length === 0) return null;
  // A hit that was stopped or missed shows its stamp, not a damage roll
  if (!shielded && (row.outcome === 'miss' || row.outcome === 'blocked' || row.outcome === 'deflected')) return null;
  const sides = row.sides && row.sides.length === dice.length ? row.sides.map(drawable) : guessSides(dice);
  const amount = row.amount ?? 0;
  // The shield took it all: the total is what was rolled
  if (shielded) return { kind: 'damage', dice: [...dice], sides, total: dice.reduce((sum, d) => sum + d, 0) };
  return { kind: amount > 0 ? 'heal' : 'damage', dice: [...dice], sides, total: Math.abs(amount) };
}

// intro: what plays before each spec's dice ('deflect': Monk's turned-aside blow flies to the attacker)
// shields: the cards whose Arcane Shield stopped a hit in this entry
function groupOf(
  rows: LogRow[], actor: LogHero | null | undefined, players: DicePlayer[], intro: RollSpec['intro'] = null,
  shields: Set<string> | null = null,
): RollGroup {
  const from = keyOf(actor, players);
  const group: RollSpec[] = [];
  rows.forEach(row => {
    const key = keyOf(row.target, players);
    const shielded = !!key && row.outcome === 'blocked' && !!shields && shields.has(key);
    const check = checkOf(row, shielded);
    const amount = amountOf(row, shielded);
    if (!check && !amount) return;
    if (!key) return;
    group.push(intro ? { key, from, check, amount, intro } : { key, from, check, amount });
  });
  return group;
}

// Each entry's own rows roll together, then a lifesteal heal, then each reaction's rows, then a recoil, in that
// order. Groups with nothing to roll are left out.
// A deflected attack: the entry's check (stamped Deflected, no damage) on the hero it was aimed at, then Deflect's
// damage on the attacker, thrown from the Monk with the 'deflect' intro. Retaliation and Command Beast are ordinary.
export function rollGroups(entries: LogEntry[], players: DicePlayer[]): RollGroup[] {
  const groups: RollGroup[] = [];
  entries.forEach(entry => {
    const rows = entry.rows || [];
    // Lifesteal (Vitality Drain, Sanguine Renewal): the heal is the damage drained, so it rolls after that hit,
    // thrown from the hero it was drained from
    const drains = rows.filter(r => r.drainedFrom);
    const shields = new Set<string>();
    (entry.reactions || []).forEach(reaction => {
      const key = reaction.action === 'Arcane Shield' ? keyOf(reaction.actor, players) : null;
      if (key) shields.add(key);
    });
    groups.push(groupOf(rows.filter(r => !r.drainedFrom && !r.recoil), entry.actor, players, null, shields));
    groups.push(drains.flatMap(r => groupOf([r], r.drainedFrom, players)));
    (entry.reactions || []).forEach(reaction => groups.push(
      groupOf(reaction.rows || [], reaction.actor, players, reaction.action === 'Deflect' ? 'deflect' : null),
    ));
    // Recoil: the ability's cost to its own hero, rolled after the hit and what answered it (as in the engine),
    // dropping in from the top (from null)
    groups.push(groupOf(rows.filter(r => r.recoil), null, players));
  });
  return groups.filter(group => group.length > 0);
}

// About how long playDice takes for these groups, in ms (normal speed: a check about 4.5 s at most, a roll about
// 3 s, an intro 0.7 s; rolls on one card play one after another, cards in a group at the same time). Used for the
// gate's safety timer.
export function diceTimeMs(groups: RollGroup[], speed: 'fast' | 'normal'): number {
  const f = speed === 'fast' ? 0.6 : 1;
  const total = groups.reduce((sum, group) => {
    const perCard = new Map<string, number>();
    group.forEach(spec => {
      const ms = (spec.intro ? 700 : 0) + (spec.check ? 4500 : 0) + (spec.amount ? 3000 : 0);
      perCard.set(spec.key, (perCard.get(spec.key) || 0) + ms);
    });
    return sum + Math.max(0, ...perCard.values());
  }, 0);
  return total * f;
}
