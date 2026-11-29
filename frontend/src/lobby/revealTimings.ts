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

// How a plaque's time is shared: it drops in, then is stamped; the shards take the rest of its time
export const PLAQUE_SPLIT_MS = {
  normal: { drop: 400, stamp: 1250 },
  hard: { drop: 580, stamp: 1650 },
  very_hard: { drop: 1280, stamp: 2050 },
};

// The pieces of an achievement plaque, by strength (the mockup's achieve and flyShards). Times with `At` count
// from the plaque's first sight; the shard times count from the start of `shards`.
//   normal: the plaque drops in under the top bar, its medal is stamped (a ring and sparks at the end of `drop`),
//     light crosses it, the shard amount pops; then three shards fan out, hang and fly to the Binder.
//   hard: the lobby dims, a wheel of light turns, the plaque is stamped down with an ember ring, six shards.
//   very hard: dark; a point of light opens into a flare; the plate slams down and shakes, two rings, two wheels
//     of light, a storm of sparks (`stormAt`), embers rise while it is read; twelve shards circle, then stream.
// `leaveAfter`: the plaque and its light go this long after the shards have hung, so the Binder is in plain view
// when they land (`leaveDelay` more for the small plaque); the light fades over `lightOut`.
export const ACHIEVEMENT_FX_MS = {
  normal: {
    plaqueAt: 0, plaqueIn: 400, medalAt: 160, medalIn: 360, linesAt: 180, lineGap: 70, glintAt: 430, glint: 760,
    rewardAt: 650, rewardIn: 320, stampRing: 420, stampSparks: 600,
    shardOut: 220, shardHang: 120, shardTravel: 540, shardStagger: 85, leaveDelay: 250, lightOut: 0,
  },
  hard: {
    scrimIn: 280, raysAt: 150, raysIn: 500, raysTurn: 16000,
    plaqueAt: 80, plaqueIn: 540, ringAt: 300, ring: 750, medalAt: 300, medalIn: 460, linesAt: 380, lineGap: 100,
    glintAt: 820, glint: 900, rewardAt: 960, rewardIn: 420, stampRing: 520, stampSparks: 850, edgeSparksDelay: 120,
    edgeSparks: 700,
    shardOut: 260, shardHang: 240, shardTravel: 620, shardStagger: 70, leaveDelay: 0, lightOut: 450,
  },
  very_hard: {
    scrimIn: 380, bloomAt: 120, bloom: 1000, flareAt: 180, flare: 800,
    plaqueAt: 480, plaqueIn: 620, shakeAt: 760, shake: 340, ringAt: 760, ring: 900, ring2At: 920,
    raysAt: 760, raysIn: 600, raysTurn: 20000, rays2At: 900, rays2In: 800, rays2Turn: 28000,
    medalAt: 940, medalIn: 560, medalBeatAt: 1580, medalBeat: 1400, linesAt: 1100, lineGap: 150,
    glintAt: 1730, glint: 1100, glint2At: 3180, rewardAt: 1520, rewardIn: 480,
    stormAt: 780, storm: 1200, stampRing: 600, stampSparks: 900, emberSpread: 2400, emberMin: 1500, emberMax: 2600,
    shardOut: 300, shardHang: 460, shardTravel: 660, shardStagger: 58, leaveDelay: 0, lightOut: 550,
  },
};

// Shared by the three strengths: a text line rising in, the plaque going, and the Binder tile's answer. Each
// shard landing bumps the tile's icon, flashes its glow and throws a few sparks (the bigger ones press the tile
// too); when the last has landed, rings open from the tile (one for a hard feat, two for a very hard one), the
// glow holds and the amount rises out of it. The glow and the amount last longer the stronger the feat.
export const SHARD_FX_MS = {
  lineIn: 300,
  leaveAfter: 120,
  plaqueOut: 300,
  tileBump: 230,
  tileFlash: 480,
  tilePress: 160,
  landSparks: 380,
  answerRing: 620,
  answerRingStagger: 180,
  answerGlow: 500,
  answerGlowPerTier: 350,
  amount: 1100,
  amountPerTier: 250,
};

// When a plaque's `coin` sound plays, counted from the start of `shards`: as its first shard reaches the Binder.
// Worked out from the pieces above, so they cannot drift apart.
export const SHARD_SOUND_MS = {
  normal: ACHIEVEMENT_FX_MS.normal.shardOut + ACHIEVEMENT_FX_MS.normal.shardHang + ACHIEVEMENT_FX_MS.normal.shardTravel,
  hard: ACHIEVEMENT_FX_MS.hard.shardOut + ACHIEVEMENT_FX_MS.hard.shardHang + ACHIEVEMENT_FX_MS.hard.shardTravel,
  very_hard: ACHIEVEMENT_FX_MS.very_hard.shardOut + ACHIEVEMENT_FX_MS.very_hard.shardHang + ACHIEVEMENT_FX_MS.very_hard.shardTravel,
};

// Animations off: a plaque simply shows for this long, then goes
export const STILL_PLAQUE_MS = 2000;

// The day-one summary plaque (the mockup's dayOne): as strong as a hard feat. The lobby dims, a wheel of light
// turns, the plaque is stamped down in the middle of the screen and its medal lands (`stampAt`, with a ring and
// sparks). Its lines tick in from `linesAt`, one every `lineStep` (faster when there are many, so all of them take
// `linesSpan` at most), and the total counts up with them; light crosses the plaque and the total swells as the
// last one is in. Then it is read: `read`, plus `readPerLine` for each line up to `readMax`. Then one shard for
// every `shardsPer` shards (`shardsMin` to `shardsMax` of them) ring the total, hang and stream into the Binder.
// Animations off: the plaque stands for `still`, plus `stillPerLine` for each line.
export const SUMMARY_FX_MS = {
  scrimIn: 280, raysAt: 150, raysIn: 500, raysTurn: 16000,
  plaqueAt: 80, plaqueIn: 540, ringAt: 300, ring: 800, medalAt: 300, medalIn: 440,
  stampAt: 560, stampRing: 520, stampSparks: 850,
  linesAt: 620, lineStep: 90, linesSpan: 1100, dayLineIn: 240, glint: 1000, rewardIn: 420,
  read: 1500, readPerLine: 90, readMax: 1500,
  shardOut: 260, shardHang: 260, shardTravel: 620, shardStagger: 65, shardsPer: 45, shardsMin: 4, shardsMax: 12,
  leaveDelay: 0, lightOut: 450, after: 350,
  still: 2200, stillPerLine: 60,
};

// One day-one plaque's times, from how many lines it lists and how many shards it pays. `step`: between two
// lines. `counted`: the total has finished counting, from the plaque's first sight. `drop`, `stamp` and `shards`
// are its three phases (it drops in, its medal is stamped and it is read, its shards fly); `firstLand` and
// `lastLand` count from the start of `shards`. 2 lines last about 4.2 s, 12 about 6.4 s, 20 about 6.9 s.
export function summaryTimes(lineCount: number, shards: number) {
  const F = SUMMARY_FX_MS;
  const step = lineCount > 0 ? Math.min(F.lineStep, F.linesSpan / lineCount) : 0;
  const counted = F.linesAt + lineCount * step;
  const shardCount = Math.max(F.shardsMin, Math.min(F.shardsMax, Math.round(shards / F.shardsPer)));
  const drop = F.stampAt;
  const stamp = counted - F.stampAt + F.read + Math.min(F.readMax, F.readPerLine * lineCount);
  const firstLand = F.shardOut + F.shardHang + F.shardTravel;
  const lastLand = (shardCount - 1) * F.shardStagger + firstLand;
  const shardsMs = lastLand + F.after;
  return {
    step, counted, shardCount, drop, stamp, shards: shardsMs, total: drop + stamp + shardsMs, firstLand, lastLand,
    still: F.still + F.stillPerLine * lineCount,
  };
}

// After a battle the top bar holds the totals from before it until the server's list of reveals arrives (asked
// for as the battle ends, so it is normally there before the lobby opens). An old server never answers: the
// lobby then shows the live totals after this long.
export const REVEALS_WAIT_MS = 2000;
