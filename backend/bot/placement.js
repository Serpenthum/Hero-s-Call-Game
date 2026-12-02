// Best placement for the balance report (Node allowed). Pure functions over the records of a report run: each
// record's teams[side] is the attack order the brain chose, position 0 the left end (the engine's team[index - 1]
// is the left ally). Rates and margins use pair units as the hero table does (tally.js), ties 0.5. No new games.
const { isFinished, scoreOf, pairKeyOf, unitTally, rateOf } = require('./tally');

const SPOTS = ['left', 'middle', 'right'];
const PLACEMENT_MIN_GAMES = 150; // games a spot needs to be the best spot or count towards "position matters"
const DEFENDER = 'Dual Defender';

// Every finished game's two team-sides in their chosen order: { team, score, pairKey }
function orderedSides(records) {
  const out = [];
  for (const r of records) {
    if (!isFinished(r)) continue;
    const pairKey = pairKeyOf(r);
    [0, 1].forEach(side => {
      const team = (r.teams && r.teams[side]) || [];
      if (team.length === 3) out.push({ team, score: scoreOf(r, side), pairKey });
    });
  }
  return out;
}

// placementSummary(records, minGames) -> { minGames, heroes: { [hero]: { spots, best, worst, matters, bestShare,
// games } } }. spots: [left, middle, right], each { spot, winRate, margin, games, units }. best / worst: the spots
// with the highest / lowest win rate among those with minGames games (best null when no spot has that many, worst
// null when fewer than two have). matters: best and worst both have minGames games and their win rates differ by
// more than their two margins added together (their ranges do not overlap). bestShare: the share of the hero's
// games the bot put it in its best spot (null without a best spot).
function placementSummary(records, minGames = PLACEMENT_MIN_GAMES) {
  const tally = unitTally();
  const games = {};
  for (const { team, score, pairKey } of orderedSides(records)) {
    team.forEach((hero, i) => {
      const key = `${hero}|${i}`;
      tally.add(key, pairKey, score);
      games[key] = (games[key] || 0) + 1;
    });
  }
  const names = [...new Set(Object.keys(games).map(k => k.slice(0, k.lastIndexOf('|'))))].sort();
  const heroes = {};
  for (const hero of names) {
    const spots = SPOTS.map((spot, i) => {
      const rate = rateOf(tally.units(`${hero}|${i}`));
      return { spot, winRate: rate.winRate, margin: rate.margin, games: games[`${hero}|${i}`] || 0, units: rate.units };
    });
    const total = spots.reduce((sum, s) => sum + s.games, 0);
    const enough = spots.filter(s => s.games >= minGames);
    const best = enough.length ? enough.reduce((a, b) => (b.winRate > a.winRate ? b : a)) : null;
    const worst = enough.length >= 2 ? enough.reduce((a, b) => (b.winRate < a.winRate ? b : a)) : null;
    const matters = !!worst && worst !== best && best.winRate - worst.winRate > best.margin + worst.margin;
    heroes[hero] = {
      spots, best: best ? best.spot : null, worst: worst ? worst.spot : null, matters,
      bestShare: best && total ? best.games / total : null, games: total
    };
  }
  return { minGames, heroes };
}

// defenderView(records, defenseOf, hero) -> null when the hero never played, else { on, off, onShare, gap,
// gapMargin, rightEnd }; gapMargin = on.margin + off.margin, the same rule as "position matters": Dual Defender lends its Defense to the ally on its right. on: its team's rate when its
// lowest-Defense ally (by base Defense; on a tie either ally counts as lowest) stands on its right; off: every other
// game (the other ally on its right, or Dual Defender at the right end). Each { winRate, margin, games, units }.
// rightEnd: the same for the games with Dual Defender at the right end (no one to lend to), a part of off.
// tiedGames: the on games where both allies have the same Defense.
function defenderView(records, defenseOf, hero = DEFENDER) {
  const tally = unitTally();
  const games = { on: 0, off: 0, end: 0 };
  let tied = 0;
  for (const { team, score, pairKey } of orderedSides(records)) {
    const i = team.indexOf(hero);
    if (i === -1) continue;
    const allies = team.filter((_, j) => j !== i);
    const lowest = Math.min(...allies.map(defenseOf));
    const right = team[i + 1];
    const on = right !== undefined && defenseOf(right) === lowest;
    tally.add(on ? 'on' : 'off', pairKey, score);
    games[on ? 'on' : 'off']++;
    if (on && allies.every(a => defenseOf(a) === lowest)) tied++;
    if (right === undefined) {
      tally.add('end', pairKey, score);
      games.end++;
    }
  }
  if (games.on + games.off === 0) return null;
  const cell = key => {
    const rate = rateOf(tally.units(key));
    return { winRate: rate.winRate, margin: rate.margin, games: games[key], units: rate.units };
  };
  const on = cell('on');
  const off = cell('off');
  return {
    hero, on, off, rightEnd: cell('end'), tiedGames: tied, onShare: on.games / (on.games + off.games),
    // Same rule as "position matters": the difference must beat the two margins added together
    gap: on.winRate - off.winRate, gapMargin: on.margin + off.margin
  };
}

module.exports = { SPOTS, PLACEMENT_MIN_GAMES, DEFENDER, placementSummary, defenderView };
