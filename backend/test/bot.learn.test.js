// The team model learner (bot v2 plan, Task 10): it finds two planted combos in synthetic games and few others,
// finds nothing when nothing is planted, and never splits the two games of one pair across the hold-out line.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const heroes = require('../heros.json');
const roles = require('../bot/roles.json');
const { createTeamScorer, matchFeatures } = require('../bot/teamScore');
const { rowsFrom, fit, logLoss, learn, splitPairs, percentile, normalQuantile, rangeZFor } = require('../bot/learn');

const scorer = createTeamScorer({ heroes, roles, model: null });
const names = Object.keys(scorer.facts).sort();
const PLANTED = ['with:area+healsAllies', 'with:controls+defenseHigh'];
const COMBO_FAMILIES = ['with:', 'next:', 'spot:', 'vs:'];

// Small seeded random numbers so a failure can be replayed
function seeded(seed) {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
}

// Synthetic report records: `pairs` pairs of two games with the same random teams, each side going first once.
// The winner is drawn from the planted model: hero terms, `first`, and the given combo weights.
function synthetic(pairs, combo, seed) {
  const rnd = seeded(seed);
  const heroW = {};
  for (const n of names) heroW['hero:' + n] = (rnd() - 0.5) * 0.8;
  const weights = { ...heroW, first: 0.1, ...combo };
  const pick = () => {
    const pool = names.slice();
    return [0, 1, 2].map(() => pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
  };
  const records = [];
  for (let p = 0; p < pairs; p++) {
    const teams = [pick(), pick()];
    for (const firstSide of [0, 1]) {
      const x = matchFeatures(teams[0], teams[1], firstSide, scorer.facts, scorer.cards);
      let z = 0;
      for (const k of Object.keys(x)) if (weights[k]) z += weights[k] * x[k];
      const winner = rnd() < 1 / (1 + Math.exp(-z)) ? 0 : 1;
      records.push({ run: 'report', match: 'full', gameNo: 2 * p + firstSide, pairNo: p, teams, firstSide, status: 'done', winner });
    }
  }
  return records;
}

const isCombo = k => COMBO_FAMILIES.some(f => k.startsWith(f));
const excludesZero = t => t.low > 0 || t.high < 0;

test('learn finds two planted combos (weight 0.6) and few others; combos beat heroes alone, which beat 0.5', () => {
  const records = synthetic(3000, { [PLANTED[0]]: 0.6, [PLANTED[1]]: 0.6 }, 7);
  const out = learn(records, scorer, { seed: 1, resamples: 40 });
  for (const k of PLANTED) {
    assert.ok(out.terms[k], `${k} was fitted`);
    assert.ok(out.terms[k].low > 0, `${k} range above 0: ${JSON.stringify(out.terms[k])}`);
  }
  // Lines as the combos page lists them: a vs: counter and its mirror (vs:YxX, always its exact negative) are one
  // line. Terms built from both planted facts in another family are not counted: near-copies of a planted pair are
  // the same effect seen through another term. Checked on these games (2026-12-02): 6 terms, 5 lines, 4 once
  // next:controls>defenseHigh is left out.
  const plantedFacts = PLANTED.map(k => k.slice(5).split('+').sort().join('|'));
  const factsOf = k => k.slice(k.indexOf(':') + 1).split(/[+>x@]/).sort().join('|');
  const lineOf = k => (k.startsWith('vs:') ? 'vs:' + k.slice(3).split('x').sort().join('x') : k);
  const others = [...new Set(Object.keys(out.terms)
    .filter(k => isCombo(k) && !PLANTED.includes(k) && excludesZero(out.terms[k]) && !plantedFacts.includes(factsOf(k)))
    .map(lineOf))];
  assert.ok(others.length <= 5, `unplanted combo lines with a range off zero: ${others.join(', ')}`);
  assert.ok(out.holdout.full < out.holdout.heroOnly, JSON.stringify(out.holdout));
  assert.ok(out.holdout.heroOnly < out.holdout.base, JSON.stringify(out.holdout));
  assert.ok(Math.abs(out.holdout.base - Math.log(2)) < 1e-12);
});

test('with nothing planted, combos do not beat heroes alone by more than 0.001', () => {
  const records = synthetic(3000, {}, 11);
  const out = learn(records, scorer, { seed: 1, resamples: 0 });
  assert.ok(out.holdout.full >= out.holdout.heroOnly - 0.001, JSON.stringify(out.holdout));
});

test('the 80/20 split never puts two games of one pair on different sides, and is seeded', () => {
  const records = synthetic(500, {}, 3);
  const rows = rowsFrom(records, scorer);
  assert.equal(rows.length, 1000);
  const split = splitPairs(rows, 5);
  const side = new Map();
  for (const i of split.train) side.set(i, 'train');
  for (const i of split.test) {
    assert.ok(!side.has(i));
    side.set(i, 'test');
  }
  assert.equal(side.size, rows.length);
  const pairSide = new Map();
  rows.forEach((r, i) => {
    if (pairSide.has(r.pair)) assert.equal(pairSide.get(r.pair), side.get(i), `pair ${r.pair} split`);
    else pairSide.set(r.pair, side.get(i));
  });
  assert.equal(split.testPairs.length, 100);
  assert.deepEqual(splitPairs(rows, 5).test, split.test);
  assert.notDeepEqual(splitPairs(rows, 6).test, split.test);
});

test('rowsFrom: one row per finished game, seat 0 score, ties 0.5; unfinished and error games left out', () => {
  const t = [['Mech', 'Cleric', 'Druid'], ['Bomber', 'Medic', 'Ninja']];
  const base = { run: 'report', match: 'full', teams: t, firstSide: 0, status: 'done' };
  const rows = rowsFrom([
    { ...base, gameNo: 0, pairNo: 0, winner: 0 },
    { ...base, gameNo: 1, pairNo: 0, winner: 'tie', firstSide: 1 },
    { ...base, gameNo: 2, pairNo: 1, winner: 1 },
    { ...base, gameNo: 3, pairNo: 1, status: 'unfinished', winner: null },
    { ...base, gameNo: 4, pairNo: 2, status: 'error', winner: null }
  ], scorer);
  assert.deepEqual(rows.map(r => r.y), [1, 0.5, 0]);
  assert.equal(rows[0].pair, rows[1].pair);
  assert.equal(rows[0].x.first, 1);
  assert.equal(rows[1].x.first, -1);
});

test('fit leaves out features under minGames and logLoss of an empty model is ln 2', () => {
  const rows = rowsFrom(synthetic(200, {}, 5), scorer);
  const w = fit(rows, { l2: 10, minGames: 150 });
  const counts = {};
  for (const r of rows) for (const k of Object.keys(r.x)) counts[k] = (counts[k] || 0) + 1;
  for (const k of Object.keys(w)) assert.ok(counts[k] >= 150, `${k} seen in ${counts[k]} rows`);
  assert.ok(Object.keys(counts).some(k => counts[k] < 150 && !(k in w)));
  assert.ok(Math.abs(logLoss({}, rows) - Math.log(2)) < 1e-12);
  assert.ok(logLoss(w, rows) < Math.log(2));
});

test('percentile steps in a straight line between neighbours', () => {
  assert.equal(percentile([0, 10], 0.5), 5);
  assert.equal(percentile([1, 2, 3, 4, 5], 0.025), 1.1);
  assert.equal(percentile([3], 0.975), 3);
});

test('normalQuantile matches the normal table; the range width grows with the number of terms', () => {
  assert.ok(Math.abs(normalQuantile(0.975) - 1.959964) < 1e-5);
  assert.ok(Math.abs(normalQuantile(0.5)) < 1e-12);
  assert.ok(Math.abs(normalQuantile(0.001) + 3.090232) < 1e-5);
  assert.ok(Math.abs(rangeZFor(1) - 1.959964) < 1e-5);
  assert.ok(rangeZFor(3200) > 4.2 && rangeZFor(3200) < 4.4);
});
