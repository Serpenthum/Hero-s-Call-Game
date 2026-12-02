// Team shapes (spec 2026-12-01 "Team shapes section"): roles, shape counting and its threshold, hero by teammate
// role, and the fair-rating fit.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  ROLES, NO_ROLE, roleOf, shapeOf, roleSummary, shapeSummary, teammateRoles, fitStrengths, fairRatingOf,
  withFairRatings, teamStrength
} = require('../bot/shapes');
const { createRng } = require('../bot/rng');

const ROLE_OF = { T1: 'Tank', T2: 'Tank', S1: 'Support', B1: 'Burst', B2: 'Burst', A1: 'AOE' };

// A finished battle record; games 2k and 2k+1 are pair k
function rec(gameNo, teams, winner, over = {}) {
  return {
    run: 'report', match: 'full', gameNo, pairNo: Math.floor(gameNo / 2), seed: gameNo + 1, kind: 'battle',
    teams, firstSide: gameNo % 2, status: 'done', winner, turns: 10, ...over
  };
}

// n pairs (2n games) of the same two teams; the first `wins0` games won by seat 0, the rest by seat 1
function series(start, n, teams, wins0) {
  return Array.from({ length: 2 * n }, (_, i) => rec(start + i, teams, i < wins0 ? 0 : 1));
}

test('roleOf and shapeOf: roles in the fixed order, order on the team ignored; no role is "none"', () => {
  assert.equal(roleOf(ROLE_OF, 'T1'), 'Tank');
  assert.equal(roleOf(ROLE_OF, 'Nobody'), NO_ROLE);
  assert.equal(roleOf({ X: 'Wizardry' }, 'X'), NO_ROLE, 'a role that is not one of the six counts as none');
  assert.equal(shapeOf(ROLE_OF, ['A1', 'T1', 'S1']), 'Tank + Support + AOE');
  assert.equal(shapeOf(ROLE_OF, ['S1', 'A1', 'T1']), 'Tank + Support + AOE');
  assert.equal(shapeOf(ROLE_OF, ['T2', 'Nobody', 'T1']), 'Tank + Tank + none');
  assert.equal(ROLES.length, 6);
});

test('shapes: team-games counted per shape, pair units, ties half; under the threshold only counted', () => {
  const tanks = ['T1', 'T2', 'S1']; // Tank + Tank + Support
  const burst = ['B1', 'B2', 'A1']; // Burst + Burst + AOE
  const records = [
    ...series(0, 3, [tanks, burst], 2), // 6 games: seat 0 (tanks) wins 2 of 6
    rec(6, [tanks, burst], 'tie'), rec(7, [tanks, burst], 'tie'),
    rec(8, [tanks, burst], 0, { status: 'unfinished', winner: null }) // left out
  ];
  const out = shapeSummary(records, ROLE_OF, 8);
  const row = name => out.all.find(s => s.shape === name);
  assert.equal(row('Tank + Tank + Support').games, 8);
  assert.equal(row('Burst + Burst + AOE').games, 8);
  // tanks' pair units: (1+1)/2, 0, 0, (0.5+0.5)/2 -> mean 0.375
  assert.ok(Math.abs(row('Tank + Tank + Support').winRate - 0.375) < 1e-12);
  assert.ok(Math.abs(row('Burst + Burst + AOE').winRate - 0.625) < 1e-12);
  assert.equal(out.shown.length, 2);
  assert.equal(out.shown[0].shape, 'Burst + Burst + AOE', 'best first');
  assert.equal(out.unseen, 54);

  const strict = shapeSummary(records, ROLE_OF, 9);
  assert.equal(strict.shown.length, 0);
  assert.equal(strict.tooFew, 2);
});

test('roles: every hero-game of a role counts; a hero without a role is under none', () => {
  const records = series(0, 2, [['T1', 'T2', 'X'], ['B1', 'B2', 'A1']], 4); // seat 0 wins all 4
  const rows = roleSummary(records, ROLE_OF);
  const row = role => rows.find(r => r.role === role);
  assert.equal(row('Tank').games, 8, 'two tanks in four games');
  assert.equal(row('Tank').winRate, 1);
  assert.equal(row(NO_ROLE).games, 4);
  assert.equal(row('Burst').winRate, 0);
  assert.equal(row('Support'), undefined, 'a role never dealt has no row');
});

test('hero by teammate role: with and without, the gap, and the 150-game rule on each side', () => {
  // T1 with a Support teammate (S1) wins every game; with no Support (B1, A1) loses every game
  const withSupport = series(0, 4, [['T1', 'S1', 'B2'], ['T2', 'B1', 'A1']], 8);
  const without = series(8, 4, [['T1', 'B1', 'A1'], ['T2', 'S1', 'B2']], 0);
  const records = [...withSupport, ...without];
  const loose = teammateRoles(records, ROLE_OF, 8);
  const cell = loose.grid.T1.Support;
  assert.equal(cell.with.games, 8);
  assert.equal(cell.without.games, 8);
  assert.equal(cell.with.winRate, 1);
  assert.equal(cell.without.winRate, 0);
  assert.equal(cell.gap, 1);
  assert.equal(cell.enough, true);
  assert.equal(cell.outside, true);
  const t1 = loose.perHero.find(h => h.hero === 'T1');
  assert.equal(t1.best.role, 'Support');
  assert.ok(t1.worst.gap < 0);
  assert.equal(loose.grid.T1.Tank.with.games, 0, 'T1 never had a Tank teammate');
  assert.equal(loose.grid.T1.Tank.enough, false);

  const strict = teammateRoles(records, ROLE_OF); // 150 games each way: none here
  assert.equal(strict.minGames, 150);
  assert.equal(strict.grid.T1.Support.enough, false);
  assert.equal(strict.grid.T1.Support.outside, false);
  assert.equal(strict.perHero.find(h => h.hero === 'T1').best, null);
});

// Synthetic games from known strengths: P(seat 0 wins) = sigmoid(sum seat 0 - sum seat 1)
function syntheticGames(truth, games, seed) {
  const rng = createRng(seed);
  const names = Object.keys(truth);
  const out = [];
  for (let g = 0; g < games; g++) {
    const pool = names.slice();
    for (let i = 0; i < 6; i++) {
      const j = i + Math.floor(rng() * (pool.length - i));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const teams = [pool.slice(0, 3), pool.slice(3, 6)];
    const z = teams[0].reduce((s, h) => s + truth[h], 0) - teams[1].reduce((s, h) => s + truth[h], 0);
    out.push(rec(g, teams, rng() < 1 / (1 + Math.exp(-z)) ? 0 : 1));
  }
  return out;
}

test('fair-rating fit: recovers a known strength order from synthetic games, and the same games give the same numbers', () => {
  const truth = { H1: -0.9, H2: -0.6, H3: -0.3, H4: 0, H5: 0.3, H6: 0.6, H7: 0.9, H8: 1.2 };
  const records = syntheticGames(truth, 6000, 4242);
  const fit = fitStrengths(records);
  assert.equal(fit.games, 6000);
  const order = Object.keys(fit.strengths).sort((a, b) => fit.strengths[a] - fit.strengths[b]);
  assert.deepEqual(order, ['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'H8']);
  // The spacing comes back close too (strengths are only known up to a shift: compare differences)
  assert.ok(Math.abs((fit.strengths.H8 - fit.strengths.H1) - 2.1) < 0.35, `spread ${fit.strengths.H8 - fit.strengths.H1}`);
  assert.ok(Math.abs(fit.first) < 0.15, 'no first-player effect was built in');

  assert.deepEqual(fitStrengths(records), fit, 'deterministic');
  assert.ok(fairRatingOf(fit, 'H8') > 0.5 && fairRatingOf(fit, 'H1') < 0.5);
  assert.equal(fairRatingOf(fit, 'Nobody'), null);
  assert.ok(Math.abs(teamStrength(fit, ['H1', 'H8', 'Nobody']) - (fit.strengths.H1 + fit.strengths.H8)) < 1e-12);
});

test('fair-rating fit: a first-player edge is found and kept out of the hero strengths', () => {
  const truth = { H1: 0, H2: 0, H3: 0, H4: 0, H5: 0, H6: 0, H7: 0, H8: 0 };
  const rng = createRng(77);
  const records = syntheticGames(truth, 4000, 99).map(r => ({ ...r, winner: rng() < 1 / (1 + Math.exp(r.firstSide === 0 ? -0.8 : 0.8)) ? 0 : 1 }));
  const fit = fitStrengths(records);
  assert.ok(Math.abs(fit.first - 0.8) < 0.15, `first ${fit.first}`);
  Object.values(fit.strengths).forEach(s => assert.ok(Math.abs(s) < 0.2));
});

test('withFairRatings: a hero whose fair rating gets another verdict than its win rate is flagged', () => {
  const fit = { strengths: { A: 0.5, B: -0.5, C: 0 }, first: 0 };
  const rows = withFairRatings([
    { name: 'A', winRate: 0.51, margin: 0.03, units: 100, verdict: 'even, within the margin' },
    { name: 'B', winRate: 0.4, margin: 0.03, units: 100, verdict: 'too weak' },
    { name: 'D', winRate: 0.5, margin: 0.03, units: 100, verdict: 'even, within the margin' }
  ], fit);
  assert.ok(rows[0].fair > 0.6);
  assert.equal(rows[0].fairVerdict, 'too strong');
  assert.equal(rows[0].fairFlag, true);
  assert.equal(rows[1].fairFlag, false);
  assert.equal(rows[2].fair, null, 'a hero the fit never saw');
  assert.equal(rows[2].fairFlag, false);
});

test('fair-rating fit: converged says whether the steps settled, and the page warns when they did not', () => {
  const { summarize, renderHtml } = require('../bot/report');
  const truth = { H1: -0.9, H2: -0.6, H3: -0.3, H4: 0, H5: 0.3, H6: 0.6, H7: 0.9, H8: 1.2 };
  const records = syntheticGames(truth, 2000, 4243);
  const settled = fitStrengths(records);
  assert.equal(settled.converged, true);
  assert.ok(settled.steps < 50);
  const cut = fitStrengths(records, { maxSteps: 1 });
  assert.equal(cut.converged, false);
  assert.equal(cut.steps, 1);

  const report = summarize(records, {});
  assert.equal(report.fit.converged, true);
  assert.doesNotMatch(renderHtml(report), /did not settle/);
  assert.match(renderHtml({ ...report, fit: cut }), /The fair ratings below did not settle: they were still changing after 1 round of working out/);
});
