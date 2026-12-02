// Best placement (report, no new games): each hero's win rate at left, middle and right, the best spot, the
// "position matters" rule, and Dual Defender with its lowest-Defense ally on its right.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { placementSummary, defenderView, PLACEMENT_MIN_GAMES } = require('../bot/placement');
const { summarize, renderHtml } = require('../bot/report');

// A finished battle record (teams in attack order, position 0 = left); games 2k and 2k+1 are pair k
function rec(gameNo, teams, winner) {
  return {
    run: 'report', match: 'full', gameNo, pairNo: Math.floor(gameNo / 2), seed: gameNo + 1, kind: 'battle',
    teams, firstSide: gameNo % 2, status: 'done', winner, turns: 10
  };
}

// `pairs` pairs with seat 0's team `team0`, seat 0 winning the first `wins` games
function block(start, pairs, team0, wins) {
  return Array.from({ length: 2 * pairs }, (_, i) => rec(start + i, [team0, ['X1', 'X2', 'X3']], i < wins ? 0 : 1));
}

test('placement: win rate per spot in pair units, best spot, how often the bot put the hero there', () => {
  // Diplomat: middle 100 pairs winning 60%, left 80 pairs winning 30%, right 20 pairs (under 150 games)
  const records = [
    ...block(0, 100, ['A', 'Diplomat', 'B'], 120),
    ...block(200, 80, ['Diplomat', 'A', 'B'], 48),
    ...block(360, 20, ['A', 'B', 'Diplomat'], 40) // all won, but only 40 games
  ];
  const { heroes, minGames } = placementSummary(records);
  assert.equal(minGames, PLACEMENT_MIN_GAMES);
  const d = heroes.Diplomat;
  assert.deepEqual(d.spots.map(s => s.games), [160, 200, 40]);
  assert.ok(Math.abs(d.spots[1].winRate - 0.6) < 1e-12);
  assert.ok(Math.abs(d.spots[0].winRate - 0.3) < 1e-12);
  assert.equal(d.spots[2].winRate, 1);
  assert.equal(d.best, 'middle', 'the 40-game right spot is not eligible');
  assert.equal(d.worst, 'left');
  assert.equal(d.matters, true);
  assert.ok(Math.abs(d.bestShare - 200 / 400) < 1e-12);
  assert.equal(d.games, 400);
  // X1 always at the left: one spot only, nothing to compare
  assert.equal(heroes.X1.best, 'left');
  assert.equal(heroes.X1.worst, null);
  assert.equal(heroes.X1.matters, false);
});

test('placement: "position matters" needs the gap to beat both margins added, and 150 games each side', () => {
  // A close gap (52% v 48%) with big margins: not marked
  const close = [...block(0, 80, ['Mech', 'A', 'B'], 83), ...block(160, 80, ['A', 'Mech', 'B'], 77)];
  const m = placementSummary(close).heroes.Mech;
  assert.equal(m.spots[0].games >= 150 && m.spots[1].games >= 150, true);
  assert.equal(m.matters, false);
  // A clear gap but one side with 148 games: not marked
  const thin = [...block(0, 100, ['Mech', 'A', 'B'], 180), ...block(200, 74, ['A', 'Mech', 'B'], 20)];
  const t = placementSummary(thin).heroes.Mech;
  assert.equal(t.spots[1].games, 148);
  assert.equal(t.matters, false);
  // Lowering the rule to 100 games marks it
  assert.equal(placementSummary(thin, 100).heroes.Mech.matters, true);
});

test('Dual Defender: with its lowest-Defense ally on its right v not; a tie counts, the right end is "not"', () => {
  const defense = { 'Dual Defender': 10, Low: 6, High: 12, Same1: 8, Same2: 8 };
  const defenseOf = name => defense[name] || 0;
  const records = [
    ...block(0, 10, ['Dual Defender', 'Low', 'High'], 15), // on
    ...block(20, 5, ['Same1', 'Dual Defender', 'Same2'], 10), // on (tie)
    ...block(30, 10, ['Dual Defender', 'High', 'Low'], 5), // off: the higher one on its right
    ...block(50, 5, ['Low', 'High', 'Dual Defender'], 0) // off: right end
  ];
  const v = defenderView(records, defenseOf);
  assert.equal(v.on.games, 30);
  assert.equal(v.off.games, 30);
  assert.equal(v.tiedGames, 10);
  assert.equal(v.rightEnd.games, 10);
  assert.ok(Math.abs(v.on.winRate - 25 / 30) < 1e-12);
  assert.ok(Math.abs(v.off.winRate - 5 / 30) < 1e-12);
  assert.ok(Math.abs(v.onShare - 0.5) < 1e-12);
  assert.ok(Math.abs(v.gap - (25 / 30 - 5 / 30)) < 1e-12);
  assert.equal(defenderView(block(0, 2, ['A', 'B', 'C'], 2), defenseOf), null, 'never played');
});

test('the page: best spot and "Bot put it there" in the hero table, the reading sentence, the matters table, Dual Defender', () => {
  const records = [
    ...block(0, 100, ['Paladin', 'Diplomat', 'Dual Defender'], 140),
    ...block(200, 80, ['Diplomat', 'Paladin', 'Dual Defender'], 30)
  ];
  const report = summarize(records, {});
  assert.ok(report.placement.heroes.Diplomat);
  assert.ok(report.placement.defender);
  const html = renderHtml(report);
  assert.match(html, /<th>Best spot<\/th><th class="num">Bot put it there<\/th>/);
  assert.match(html, /<td>Middle 70\.0% \(200\) <span class="flag">position matters<\/span><\/td><td class="num">55\.6%<\/td>/);
  assert.match(html, /Picking the best of three spots flatters every hero a little, so read it as “where it belongs”, not as a new overall win rate\./);
  assert.match(html, /<h3>Heroes where position matters<\/h3>/);
  assert.match(html, /<h3>Dual Defender and the ally on its right<\/h3>/);
  assert.match(html, /The bot put the lower-Defense ally on its right in 0\.0% of games\./);
});

test('placement: no spot with 150 games gives no best spot, and the hero table says "few games"', () => {
  const few = placementSummary(block(0, 20, ['Ace', 'Ranger', 'Monk'], 30)).heroes.Ace;
  assert.equal(few.best, null);
  assert.equal(few.bestShare, null);
  assert.equal(few.matters, false);
  const html = renderHtml(summarize(block(0, 20, ['Ace', 'Ranger', 'Monk'], 30), {}));
  assert.match(html, /<td>few games<\/td><td class="num">—<\/td>/);
  assert.doesNotMatch(html, /<td>Left \d/);
});

test('the page: Dual Defender in the middle with a lower-Defense ally (real heros.json Defense) on its right', () => {
  // Cleric (Defense 10) left, Medic (Defense 6) right: "on"; 150 of 200 won. Medic left, Cleric right: "off"; 50 of 200.
  const records = [
    ...block(0, 100, ['Cleric', 'Dual Defender', 'Medic'], 150),
    ...block(200, 100, ['Medic', 'Dual Defender', 'Cleric'], 50)
  ];
  const report = summarize(records, {});
  const d = report.placement.defender;
  assert.equal(d.on.games, 200);
  assert.equal(d.off.games, 200);
  assert.equal(d.tiedGames, 0);
  assert.ok(Math.abs(d.gapMargin - (d.on.margin + d.off.margin)) < 1e-12, 'same rule as "position matters"');
  const html = renderHtml(report);
  assert.match(html, new RegExp(`With its lower-Defense ally on its right, its team won 75\.0% ±${(d.on.margin * 100).toFixed(1)} of 200 games; otherwise 25\.0%`));
  assert.match(html, /The bot put the lower-Defense ally on its right in 50\.0% of games\./);
  assert.match(html, /That is a difference of 50\.0 points \(better with the lower-Defense ally on its right\), more than the two margins added together/);
});
