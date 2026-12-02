// David's checklist and the combos page (bot v2 plan, Task 10): the three verdicts on hand-made games, and plain
// sentences with no fact key in them.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const heroes = require('../heros.json');
const roles = require('../bot/roles.json');
const { createTeamScorer, matchFeatures } = require('../bot/teamScore');
const { CHECKLIST, checkItems, makeContext } = require('../bot/checklist');
const { teamHealthCuts, teamLevel } = require('../bot/teamScore');
const { combosPage, sentenceOf, parseTerm, MAX_ROWS } = require('../bot/combos');

const scorer = createTeamScorer({ heroes, roles, model: null });
const DIPLOMAT = CHECKLIST.filter(item => item.hero === 'Diplomat');
const OPPONENT = ['Mech', 'Cleric', 'Druid'];

// `wins` of `total` single-game pairs won by `team` (seat 0) against `opponent`
function games(team, wins, total, from, opponent = OPPONENT) {
  const out = [];
  for (let i = 0; i < total; i++) {
    const n = from + i;
    out.push({ run: 'report', match: 'full', gameNo: n, pairNo: n, teams: [team, opponent], firstSide: n % 2, status: 'done', winner: i < wins ? 0 : 1 });
  }
  return out;
}

test('the checklist has David\'s ten lines', () => {
  assert.equal(CHECKLIST.length, 10);
  for (const item of CHECKLIST) assert.equal(typeof item.has, 'function');
});

test('checkItems: 200 with at 70% against 200 without at 40% is found', () => {
  const records = [...games(['Ace', 'Diplomat', 'Ninja'], 140, 200, 0), ...games(['Diplomat', 'Ace', 'Ninja'], 80, 200, 1000)];
  const [row] = checkItems(records, scorer, { items: DIPLOMAT });
  assert.equal(row.withGames, 200);
  assert.equal(row.withoutGames, 200);
  assert.ok(Math.abs(row.withRate - 0.7) < 1e-12);
  assert.ok(Math.abs(row.withoutRate - 0.4) < 1e-12);
  assert.equal(row.verdict, 'found');
});

test('checkItems: 100 games with it is too few games; even rates are not found', () => {
  const few = [...games(['Ace', 'Diplomat', 'Ninja'], 70, 100, 0), ...games(['Diplomat', 'Ace', 'Ninja'], 80, 200, 1000)];
  assert.equal(checkItems(few, scorer, { items: DIPLOMAT })[0].verdict, 'too few games');
  const even = [...games(['Ace', 'Diplomat', 'Ninja'], 100, 200, 0), ...games(['Diplomat', 'Ace', 'Ninja'], 100, 200, 1000)];
  assert.equal(checkItems(even, scorer, { items: DIPLOMAT })[0].verdict, 'not found');
});

test('checkItems by default checks all ten lines, each with a verdict', () => {
  const rows = checkItems(games(['Ace', 'Diplomat', 'Ninja'], 1, 2, 0), scorer);
  assert.equal(rows.length, 10);
  for (const r of rows) assert.ok(['found', 'not found', 'too few games'].includes(r.verdict));
});

// Every combo key that real matchups produce
function realKeys() {
  const names = Object.keys(scorer.facts);
  const keys = new Set();
  for (let i = 0; i + 5 < names.length; i += 3) {
    const x = matchFeatures(names.slice(i, i + 3), names.slice(i + 3, i + 6), 0, scorer.facts, scorer.cards);
    const y = matchFeatures(names.slice(i + 3, i + 6), names.slice(i, i + 3), 1, scorer.facts, scorer.cards);
    for (const k of [...Object.keys(x), ...Object.keys(y)]) keys.add(k);
  }
  return [...keys];
}

test('combosPage sentences hold no fact key (no camelCase word, no colon)', () => {
  const keys = realKeys().filter(k => /^(with|next|spot|vs):/.test(k));
  assert.ok(keys.length > 100);
  const terms = {};
  keys.forEach((k, i) => { terms[k] = { weight: i % 2 ? 0.1 : -0.1, low: i % 2 ? 0.05 : -0.2, high: i % 2 ? 0.2 : -0.05, size: 1 }; });
  terms['hero:Ace'] = { weight: 0.3, low: 0.1, high: 0.5, size: 1 };
  const learnOut = { holdout: { full: 0.6, heroOnly: 0.62, base: Math.log(2) }, games: 4, terms };
  const records = [...games(['Ace', 'Diplomat', 'Ninja'], 1, 2, 0), ...games(['Wizard', 'Medic', 'Bomber'], 1, 2, 10)];
  const page = combosPage(learnOut, records, scorer, { maxRows: keys.length });
  // hero terms are not combos; a vs: counter and its mirror (vs:YxX) make one line
  const mirrors = keys.filter(k => k.startsWith('vs:') && keys.includes('vs:' + k.slice(3).split('x').reverse().join('x'))).length;
  assert.equal(page.rows.length, keys.length - mirrors / 2);
  for (const r of page.rows) {
    assert.ok(!/[a-z][A-Z]/.test(r.sentence), r.sentence);
    assert.ok(!r.sentence.includes(':'), r.sentence);
    assert.ok(r.examples.length <= 3);
  }
  for (const k of keys) assert.ok(!/[a-z][A-Z]|:/.test(sentenceOf(parseTerm(k))), k);
  assert.equal(combosPage(learnOut, records, scorer).rows.length, MAX_ROWS);
  assert.equal(page.checklist.length, 10);
});

test('combosPage: strongest first, only ranges that leave out zero, nothing listed when nothing was learned', () => {
  const terms = {
    'with:area+healsAllies': { weight: 0.05, low: 0.01, high: 0.09, size: 1 },
    'vs:areaxhealthLow': { weight: -0.03, low: -0.05, high: -0.01, size: 4 },
    'next:neighbour>defenseLow': { weight: 0.5, low: -0.1, high: 0.9, size: 1 }
  };
  // the opponent has no area damage and no ally healing, so only the Wizard team has the with: combo
  const records = games(['Wizard', 'Medic', 'Bomber'], 3, 4, 0, ['Ace', 'Cleric', 'Ninja']);
  const page = combosPage({ holdout: { full: 0.6, heroOnly: 0.62, base: 0.69 }, games: 4, terms }, records, scorer);
  assert.deepEqual(page.rows.map(r => r.key), ['vs:areaxhealthLow', 'with:area+healsAllies']);
  assert.equal(page.rows[0].good, false);
  assert.equal(page.rows[1].good, true);
  assert.equal(page.rows[0].sentence, 'A hero with area damage against a team with a hero with low Health');
  assert.equal(page.rows[1].sentence, 'A hero with area damage and a hero that heals allies on the same team');
  assert.equal(page.rows[1].games, 4); // Wizard (area) + Medic (heals allies) in every game
  assert.equal(page.rows[1].withRate, 0.75);
  assert.equal(page.rows[1].withoutRate, 0.25); // the Ace team's sides
  assert.equal(page.rows[0].games, 4); // Wizard and Bomber (area) against Ninja (low Health)
  const mirrored = combosPage({ holdout: { full: 0.6, heroOnly: 0.62, base: 0.69 }, games: 4, terms: {
    'vs:areaxhealthLow': { weight: -0.03, low: -0.05, high: -0.01, size: 4 },
    'vs:healthLowxarea': { weight: 0.03, low: 0.01, high: 0.05, size: 4 }
  } }, records, scorer);
  assert.deepEqual(mirrored.rows.map(r => [r.key, r.good]), [['vs:healthLowxarea', true]]);
  assert.equal(mirrored.candidates, 1);
  const flat = combosPage({ holdout: { full: 0.62, heroOnly: 0.62, base: 0.69 }, games: 4, terms }, records, scorer);
  assert.equal(flat.learned, false);
  assert.deepEqual(flat.rows, []);
});

test('the checklist and combos page read team health levels from teamScore.js itself', () => {
  const ctx = makeContext(scorer);
  const cuts = teamHealthCuts(scorer.cards);
  const names = Object.keys(scorer.facts);
  for (let i = 0; i + 2 < names.length; i++) {
    const team = names.slice(i, i + 3);
    const level = teamLevel(team, scorer.cards, cuts);
    assert.equal(ctx.teamLevelOf(team), ['teamHealthLow', 'teamHealthMid', 'teamHealthHigh'][level]);
    assert.equal(ctx.highHealth(team), level === 2);
  }
  assert.equal(ctx.teamLevelOf(['Ace', 'Ninja']), null);
});
