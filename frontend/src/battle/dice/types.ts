// What the dice layer is asked to show. Built from battle log entries by specs.ts, drawn by playDice.ts.

export type DieSides = 4 | 6 | 8 | 20;

// The D20 hit check against a target's Defense
export interface CheckSpec {
  rolls: number[]; // one D20, or two when the roll had advantage or disadvantage
  kept: number; // the D20 that counted
  mod: number; // accuracy added to it
  total: number | null; // null when the result was automatic (auto says why)
  vs: number | null; // the Defense it had to reach
  outcome: 'hit' | 'miss' | 'crit' | 'blocked' | 'deflected';
  auto: string | null; // e.g. 'Ace Up The Sleeve'
}

// Rolled damage (red dice) or rolled healing (green dice)
export interface AmountSpec {
  kind: 'damage' | 'heal';
  dice: number[]; // the value each die landed on
  sides: DieSides[]; // the size of each die, same order as dice
  total: number; // what the hero actually took or regained (always positive)
}

// Everything that rolls inside one hero's frame for one row of the log
export interface RollSpec {
  key: string; // the target card's data-anim-key ("<playerId>:<slot>")
  from: string | null; // the acting hero's key: the dice are thrown from that side
  check: CheckSpec | null;
  amount: AmountSpec | null;
  // Played before this spec's dice: 'deflect' sends the turned-aside blow flying from the from card to this one
  intro?: 'deflect' | null;
}

// Rolls that happen at the same moment. Specs with the same key play one after another.
export type RollGroup = RollSpec[];
