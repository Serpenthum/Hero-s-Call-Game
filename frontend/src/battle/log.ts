// The battle log as the server sends it (backend/battleLog.js): data, not sentences.

export interface LogHero {
  name: string;
  side: number; // player index
  slot: number; // position in the team
}

export interface LogRoll {
  d20: number;
  mod: number;
  total: number | null;
  vs: number | null; // the defense the roll had to reach
  adv: 'advantage' | 'disadvantage' | null;
  rolls: [number, number] | null;
  why: string | null; // the special that gave advantage or widened the crit range
  auto: string | null; // 'Ace Up The Sleeve'
}

export type LogTone = 'poison' | 'bad' | 'good' | 'buff' | 'defense';
export type LogOutcome = 'hit' | 'crit' | 'miss' | 'blocked' | 'deflected' | 'heal' | 'effect';

export interface LogRow {
  target: LogHero;
  roll: LogRoll | null;
  outcome: LogOutcome;
  amount: number | null; // negative = damage
  dice: number[] | null;
  sides?: number[] | null; // each die's size, same order as dice (missing from servers before 2026-11-30)
  drainedFrom?: LogHero | null; // a lifesteal heal: the hero whose damage it was (its dice are that damage's)
  crit?: boolean; // a blocked hit that was a critical (the outcome itself reads 'blocked')
  recoil?: boolean; // damage a hero's own ability rolled against it (Reckless Swing, Crimson Rite)
  parts: Array<{ label: string; value: number }> | null;
  chips: Array<{ text: string; tone: LogTone }>;
  killed: boolean;
}

export interface LogReaction {
  actor: LogHero | null;
  action: string;
  text: string | null;
  rows: LogRow[];
  controlledBy?: LogHero | null; // the stolen hero's own reaction while Hacker controlled it
}

export interface LogEntry {
  id: number;
  turn: { n: number; side: number; hero: string };
  actor: LogHero | null;
  action: string;
  kind: 'attack' | 'ability' | 'special' | 'effect';
  when: 'start' | 'end' | null;
  note: string | null;
  rows: LogRow[];
  reactions: LogReaction[];
  falls: LogHero[];
  revives: LogHero[];
  // Made by a hero Hacker controlled: the Hacker (only in a match with Hacker). The actor is the stolen hero.
  controlledBy?: LogHero | null;
  // Sudden death's loss at the end of a turn (actor null, a row per hero that was standing)
  // tieBreak: it left nobody standing on either team; health = each side's standing health just before it,
  // winnerSide = the side with more (null: equal, a tie)
  suddenDeath?: { turn: number; loss: number; tieBreak?: { health: [number, number]; winnerSide: number | null } };
}

// The server sends only the newest entries with each game state; the client keeps the whole match.
// Entries arrive in order, so anything with an id we have not seen goes on the end.
export function mergeLog(have: LogEntry[], incoming: LogEntry[] | undefined): LogEntry[] {
  if (!incoming) return have; // a server that does not send the log yet
  if (incoming.length === 0) return have.length ? [] : have; // a new battle
  // Ids only grow within a battle; smaller ones mean the log started over
  if (have.length && incoming[incoming.length - 1].id < have[have.length - 1].id) return incoming;
  const seen = new Set(have.map(e => e.id));
  const fresh = incoming.filter(e => !seen.has(e.id));
  return fresh.length === 0 ? have : [...have, ...fresh];
}

export const sameHero = (a: LogHero | null, b: LogHero | null) =>
  !!a && !!b && a.side === b.side && a.slot === b.slot;

// "−3", "+8", "Miss": the outcome column
export function outcomeText(row: LogRow): string {
  if (row.outcome === 'miss') return 'Miss';
  if (row.outcome === 'blocked') return 'Blocked';
  if (row.outcome === 'deflected') return 'Deflected';
  if (!row.amount) return '';
  return row.amount > 0 ? `+${row.amount}` : `−${Math.abs(row.amount)}`;
}

// "(3+3 +1 Dark Pact)": shown only when the dice alone would not explain the number
export function diceText(row: LogRow): string {
  if (!row.dice || row.dice.length === 0) return '';
  // A stopped hit shows its word alone
  if (row.outcome === 'blocked') return '';
  if (row.dice.length < 2 && !row.parts) return '';
  const bonus = (row.parts || []).map(p => ` +${p.value} ${p.label}`).join('');
  return `${row.dice.join('+')}${bonus}`;
}

// What the tutorial needs to know about an entry
export const tutorialEntry = (e: LogEntry) => ({
  id: String(e.id),
  crit: e.rows.some(r => r.outcome === 'crit'),
  attacker: e.actor?.name,
});

// "Both teams fell. You had more health (12 to 9) and win." The line under a sudden-death entry that ended the match
// with nobody standing. names: player names by side; mySide: the viewer's side (null for a spectator).
export function tieBreakText(
  tieBreak: { health: [number, number]; winnerSide: number | null },
  names: string[],
  mySide: number | null,
): string {
  const { winnerSide } = tieBreak;
  if (winnerSide !== 0 && winnerSide !== 1) return `${tieBreakEndText(tieBreak, names, mySide)} It's a tie.`;
  return tieBreakEndText(tieBreak, names, mySide);
}

// The same sentence as the end screen's subtitle; a tie says only the count (the title already says "It's a tie!")
export function tieBreakEndText(
  tieBreak: { health: [number, number]; winnerSide: number | null },
  names: string[],
  mySide: number | null,
): string {
  const { health, winnerSide } = tieBreak;
  if (winnerSide !== 0 && winnerSide !== 1) return `Both teams fell with the same health (${health[0]} to ${health[1]}).`;
  const won = health[winnerSide];
  const lost = health[1 - winnerSide];
  if (mySide === winnerSide) return `Both teams fell. You had more health (${won} to ${lost}) and win.`;
  const name = names[winnerSide] || (mySide === null ? 'One player' : 'Your opponent');
  return `Both teams fell. ${name} had more health (${won} to ${lost}) and wins.`;
}
