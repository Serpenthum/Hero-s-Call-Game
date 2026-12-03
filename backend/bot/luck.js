// Luck section of the balance report (Node allowed), spec 2026-12-01 "Luck section". Pure functions.
// From the report run: replay agreement (the two games of a pair have the same teams, fresh dice and the other
// side first). From the luck run (records with `rolls`, see rollTap.js): miss rate, how often the luckier side won,
// win rate by size of the luck gap, upsets. A side's luck score is its hits minus its expected hits.
const { isFinished, scoreOf, pairKeyOf, unitTally, rateOf, margin, average } = require('./tally');
const { teamStrength } = require('./shapes');

const LUCK_BANDS = 4;

// replayAgreement(records) -> { pairs, ties, agreement, margin, favoured }. Only pairs whose two games both
// finished with a winner count (a pair with a tie is counted in `ties` and left out). agreement: share of those
// where the same side won both. favoured: p with p^2 + (1-p)^2 = agreement, the rough chance the favoured side of a
// typical matchup wins (0.5 when agreement is 50% or less).
function replayAgreement(records) {
  const pairs = new Map();
  for (const r of records) {
    if (!isFinished(r)) continue;
    const key = pairKeyOf(r);
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key).push(r);
  }
  const units = [];
  let ties = 0;
  for (const games of pairs.values()) {
    if (games.length !== 2) continue;
    if (games.some(g => g.winner === 'tie')) { ties++; continue; }
    units.push(games[0].winner === games[1].winner ? 1 : 0);
  }
  const agreement = average(units);
  return { pairs: units.length, ties, agreement, margin: margin(units), favoured: favouredFrom(agreement) };
}

// favouredFrom(agreement) -> p in [0.5, 1] with p^2 + (1-p)^2 = agreement
function favouredFrom(agreement) {
  if (!(agreement > 0.5)) return 0.5;
  return (1 + Math.sqrt(Math.min(1, 2 * agreement - 1))) / 2;
}

// skillEdges(stamp, draftcheck) -> [{ label, winRate, margin, games, codeVersion, date }]: the edges measured so far
// (sanity: the full bot against its quick routine and the tutorial routine; draftcheck: the team drafter against
// the strength-list drafter and against random drafting, or, in a draftcheck.json from before bot v2, drafting from
// the strength list against random drafting). Either input may be null.
const DRAFT_LABELS = { 'team v tables': 'Team drafter v strength-list drafter', 'team v random': 'Team drafter v drafting at random' };
function skillEdges(stamp, draftcheck) {
  const out = [];
  const labels = { fast: 'Full bot v its own quick routine', tutorial: 'Full bot v the tutorial routine' };
  for (const match of ['fast', 'tutorial']) {
    const r = stamp && Array.isArray(stamp.results) ? stamp.results.find(x => x.match === match) : null;
    if (r) out.push({ label: labels[match], winRate: r.winRate, margin: r.margin, games: r.games, codeVersion: stamp.codeVersion, date: stamp.date });
  }
  if (draftcheck && Array.isArray(draftcheck.results)) {
    for (const r of draftcheck.results) {
      if (!DRAFT_LABELS[r.match] || !Number.isFinite(r.winRate)) continue;
      out.push({
        label: DRAFT_LABELS[r.match], winRate: r.winRate, margin: r.margin, games: r.games,
        codeVersion: draftcheck.codeVersion, date: draftcheck.date
      });
    }
  } else if (draftcheck && Number.isFinite(draftcheck.winRate)) {
    out.push({
      label: 'Drafting with the report’s numbers v drafting at random', winRate: draftcheck.winRate, margin: draftcheck.margin,
      games: draftcheck.games, codeVersion: draftcheck.codeVersion, date: draftcheck.date
    });
  }
  return out;
}

// luckOf(record) -> null, or { hit: [seat 0, seat 1], damage: [seat 0, seat 1], sides }: hit luck = hits - expected
// hits; damage luck = damage rolled - expected damage of the dice rolled
function luckOf(record) {
  const sides = record && record.rolls && Array.isArray(record.rolls.sides) ? record.rolls.sides : null;
  if (!sides || sides.length !== 2) return null;
  return {
    hit: sides.map(s => s.hits - s.expectedHits),
    damage: sides.map(s => s.damageRolled - s.damageExpected),
    sides
  };
}

const EXCLUDED_KEYS = ['ownTeam', 'unknownSide', 'foreign', 'unpaired', 'mismatch', 'critDamage', 'otherDamage'];

// luckierRate(games, pick) -> { winRate, margin, games, units, even }: the win rate of the side pick(game) names (0 /
// 1), pair units, ties 0.5; games where pick gives null are counted in `even`
function luckierRate(games, pick) {
  const tally = unitTally();
  let n = 0;
  let even = 0;
  for (const g of games) {
    const side = pick(g);
    if (side === null) { even++; continue; }
    tally.add('x', pairKeyOf(g.r), scoreOf(g.r, side));
    n++;
  }
  const rate = rateOf(tally.units('x'));
  return { winRate: rate.winRate, margin: rate.margin, games: n, units: rate.units, even };
}

const luckierSide = values => (values[0] > values[1] ? 0 : values[1] > values[0] ? 1 : null);

// luckSummary(records, fit) -> null when no finished game has rolls; else
// { games, toHit, hits, expectedHits, missRate, expectedMissRate, damage: { rolls, rolled, expected, luckier },
//   luckier, bands, upsets, excluded, verdict }. fit: the fair-rating fit (shapes.fitStrengths) for upsets, or null.
function luckSummary(records, fit = null) {
  const games = records.filter(isFinished).map(r => ({ r, luck: luckOf(r) })).filter(g => g.luck);
  if (games.length === 0) return null;
  const sum = key => games.reduce((total, g) => total + g.luck.sides[0][key] + g.luck.sides[1][key], 0);
  const toHit = sum('toHit');
  const hits = sum('hits');
  const expectedHits = sum('expectedHits');
  const excluded = {};
  EXCLUDED_KEYS.forEach(k => { excluded[k] = 0; });
  records.forEach(r => {
    const ex = r.rolls && r.rolls.excluded;
    if (ex) EXCLUDED_KEYS.forEach(k => { excluded[k] += ex[k] || 0; });
  });

  const luckier = luckierRate(games, g => luckierSide(g.luck.hit));
  const damageLuckier = luckierRate(games, g => luckierSide(g.luck.damage));

  // Bands: games sorted by the size of the hit-luck gap, cut into four equal parts (games with equal luck left out)
  const uneven = games.filter(g => luckierSide(g.luck.hit) !== null)
    .map(g => ({ ...g, gap: Math.abs(g.luck.hit[0] - g.luck.hit[1]) }))
    .sort((a, b) => a.gap - b.gap || a.r.gameNo - b.r.gameNo);
  const bands = [];
  for (let b = 0; b < LUCK_BANDS; b++) {
    const slice = uneven.slice(Math.floor((b * uneven.length) / LUCK_BANDS), Math.floor(((b + 1) * uneven.length) / LUCK_BANDS));
    if (!slice.length) continue;
    const rate = luckierRate(slice, g => luckierSide(g.luck.hit));
    bands.push({ from: slice[0].gap, to: slice[slice.length - 1].gap, ...rate });
  }

  // Upsets: the favourite is the side whose team has the higher sum of fair strengths; ties and equal teams left out
  let upsets = null;
  if (fit) {
    let decided = 0;
    let underdogWins = 0;
    let underdogLuckier = 0;
    const tally = unitTally();
    for (const g of games) {
      if (g.r.winner === 'tie') continue;
      const strength = [0, 1].map(s => teamStrength(fit, g.r.teams && g.r.teams[s]));
      if (strength[0] === strength[1]) continue;
      const underdog = strength[0] < strength[1] ? 0 : 1;
      decided++;
      tally.add('u', pairKeyOf(g.r), g.r.winner === underdog ? 1 : 0);
      if (g.r.winner === underdog) {
        underdogWins++;
        if (g.luck.hit[underdog] > g.luck.hit[1 - underdog]) underdogLuckier++;
      }
    }
    const rate = rateOf(tally.units('u'));
    upsets = {
      games: decided, underdogWins, underdogRate: rate.winRate, margin: rate.margin,
      underdogLuckier, luckierShare: underdogWins ? underdogLuckier / underdogWins : null
    };
  }

  return {
    games: games.length, toHit, hits, expectedHits,
    missRate: toHit ? 1 - hits / toHit : 0,
    expectedMissRate: toHit ? 1 - expectedHits / toHit : 0,
    damage: { rolls: sum('damageRolls'), rolled: sum('damageRolled'), expected: sum('damageExpected'), luckier: damageLuckier },
    luckier, bands, upsets, excluded,
    verdict: luckVerdict(luckier, upsets)
  };
}

const pctText = x => `${Math.round(x * 100)}%`;

// luckVerdict(luckier, upsets) -> one plain sentence from how often the luckier side won and the upsets
function luckVerdict(luckier, upsets) {
  if (!luckier || !luckier.games) return 'Not enough games yet to say how much luck matters.';
  const rate = luckier.winRate;
  const lead = rate >= 0.7 ? 'Dice luck decides a lot of games'
    : rate >= 0.6 ? 'Dice luck matters, but it does not decide most games'
      : 'Dice luck matters only a little';
  let text = `${lead}: the side that hit more often than expected won ${pctText(rate)} of games.`;
  if (upsets && upsets.games && upsets.luckierShare !== null) {
    text += ` The weaker team won ${pctText(upsets.underdogRate)} of games, and in ${pctText(upsets.luckierShare)} of those wins it was also the luckier side.`;
  }
  return text;
}

module.exports = { replayAgreement, favouredFrom, skillEdges, luckOf, luckSummary, luckVerdict, LUCK_BANDS };
