// Every timing of the lobby reveals, in ms, in one place. The values follow the approved mockup
// (docs/superpowers/specs/2026-11-28-quests-achievements-mockup.html); the look and motion tasks tune them there,
// and the names stay.

// A quest reveal: the row glows, the bar fills, a finished quest is stamped done, its amounts pop up beside the
// row and hold, then fly to the top bar. A quest that only moved ends after the fill.
export const QUEST_MS = { glow: 220, fill: 1000, stamp: 480, hold: 1460, fly: 1500 };

// An achievement plaque from first sight to the shards reaching the Binder, by strength
export const ACHIEVEMENT_MS = { normal: 3000, hard: 4000, very_hard: 5800 };

// The day-one summary plaque: about as long as a hard feat
export const SUMMARY_MS = 4000;

// How a plaque's time is shared: it drops in, then is stamped; the shards take the rest of its time
export const PLAQUE_SPLIT_MS = {
  normal: { drop: 400, stamp: 1250 },
  hard: { drop: 580, stamp: 1650 },
  very_hard: { drop: 1280, stamp: 2050 },
  summary: { drop: 580, stamp: 1650 },
};

// Animations off: a plaque simply shows for this long, then goes
export const STILL_PLAQUE_MS = 2000;

// After a battle the top bar holds the totals from before it until the server's list of reveals arrives (asked
// for as the battle ends, so it is normally there before the lobby opens). An old server never answers: the
// lobby then shows the live totals after this long.
export const REVEALS_WAIT_MS = 2000;
