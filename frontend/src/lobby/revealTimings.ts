// Every timing of the lobby reveals, in ms, in one place. The values follow the approved mockup
// (docs/superpowers/specs/2026-11-28-quests-achievements-mockup.html); the look and motion tasks tune them there,
// and the names stay.

// A quest reveal: the row glows, the bar fills, a finished quest is stamped done, its amounts pop up beside the
// row and hold, then fly to the top bar. A quest that only moved ends after the fill.
// `fill`: a finished quest's bar takes all of it; a quest that only moved fills in QUEST_FX_MS.fillMoved, then
// its small tick. `fly`: the coins and XP stars reach the top bar and the XP bar fills (1720), then a 200 ms
// breath. `levelUp` is added to `fly` when the XP crosses a level: the bar bursts, the level ribbon holds, and
// its 20 coins fly too.
export const QUEST_MS = { glow: 220, fill: 800, stamp: 480, hold: 1460, fly: 1920, levelUp: 3280 };

// The pieces inside those phases (the mockup's questStep, flyCoins, flyXP and xpGain)
export const QUEST_FX_MS = {
  // The row swells once as it starts to glow; the glow lasts a finished quest through its stamp
  rowPulse: 520,
  glowMoved: QUEST_MS.glow + QUEST_MS.fill,
  glowDone: 2600,
  // A quest that only moved: the bar fills, then the number jumps with a few sparks at the bar's new end
  fillMoved: 480,
  tickBump: 220,
  tickSparks: 420,
  // Stamped done: the tick lands, light crosses the bar, the row swells, then a ring and sparks from the tick
  stampTick: 380,
  glint: 620,
  glintDelay: 80,
  stampPulse: 460,
  stampPulseDelay: 180,
  stampBurstAt: 220,
  stampRing: 460,
  stampSparks: 620,
  // The amounts pop up beside the row, the XP one a beat after the coins; each fades as its pieces leave
  gainPop: 340,
  gainStagger: 120,
  gainFade: 280,
  gainFadeDelay: 260,
  // Coins leave one after another: out of the amount, a short hang, then the curve to the coin counter
  coinStagger: 75,
  coinOut: 230,
  coinHang: 130,
  coinTravel: 520,
  // Each coin landing: the number bumps and a ring opens on the counter
  landBump: 220,
  landRing: 320,
  // The XP stars leave a beat after the coins; the XP bar fills as the first one lands
  xpDelay: 240,
  xpStagger: 70,
  xpOut: 220,
  xpHang: 110,
  xpTravel: 500,
  xpFill: 650,
  // A level up: the bar fills to the end and bursts, the level changes, the bar refills from empty under a
  // ribbon that holds, then the ribbon's 20 coins fly and it goes
  levelFill: 480,
  levelBurst: 620,
  levelPause: 260,
  levelRefill: 700,
  ribbonIn: 380,
  levelCount: 500,
  ribbonHold: 950,
  ribbonOut: 260,
};

// When a flying quest's sounds play, counted from the start of `fly`: `coin` as the first coin lands on the
// counter, `levelup` as the XP bar bursts. Worked out from the pieces above, so they cannot drift apart.
export const QUEST_SOUND_MS = {
  coin: QUEST_FX_MS.coinOut + QUEST_FX_MS.coinHang + QUEST_FX_MS.coinTravel,
  levelup: QUEST_FX_MS.xpDelay + QUEST_FX_MS.xpOut + QUEST_FX_MS.xpHang + QUEST_FX_MS.xpTravel + QUEST_FX_MS.levelFill,
};

// Arriving in the lobby: the first reveal of a run waits this long, so the player sees the quest box before it
// moves. No wait between reveals, and none with animations off.
export const REVEAL_START_MS = 650;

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
