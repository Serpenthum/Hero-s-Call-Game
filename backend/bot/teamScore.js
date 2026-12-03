// Team score (brain module: no Node-only features). Bot v2 plan, Task 9.
// Turns two ordered three-hero teams into features built from the hero fact sheets (bot/facts.js) and a fitted
// model (a map of feature weights) into the chance that one team beats the other. A later task fits the weights;
// another drafts with this score. Feature families (no hero is named in any rule; `hero:<name>` is only a data key):
//   hero:<name>            1 per hero
//   spot:<fact>@<spot>     1 per hero fact at its spot (left, middle, right; index 0 is the left end)
//   next:<left>><right>    1 per adjacent ordered pair of heroes, per fact pair (left hero's fact > right hero's)
//   with:<A>+<B>           (A, B sorted) number of unordered hero pairs where one has A and the other B
//   vs:<mine>x<theirs>     my team count times their team count; a team count is the number of its heroes with a
//                          fact (0 to 3), or a team level teamHealthLow|Mid|High as 0/1
// matchFeatures(a, b) = sideFeatures(a, b) - sideFeatures(b, a) plus `first`, so swapping the teams negates every
// feature: a vs: key with the same fact on both sides always cancels, and no constant term is left.
//
// Partial teams (the drafter scores teams of 1 or 2): their places in the final line are not decided, so a partial
// team is read as the average over the places it could take: each hero sits at each spot with 1/3, and each ordered
// pair of its heroes is adjacent left-to-right with 1/3 (2 of the 6 placements of two heroes in three slots). All
// orders of a partial team therefore score the same. Its team level uses its total health scaled up to three heroes.
// Unknown hero names have no facts and no health (they still get their own hero: term) and never throw.
//
// createTeamScorer precomputes per-hero and per-pair sums of the weights once, so its winChance is a few table
// reads; the plain functions below build the feature maps and are the reference the fast path must match.

const { buildFacts, thirds } = require('./facts');

const SPOTS = ['left', 'middle', 'right'];
const LEVELS = ['Low', 'Mid', 'High'];
const PARTIAL_SHARE = 1 / 3;
const Z_LIMIT = 30; // logistic input is clamped so the chance stays strictly inside (0, 1); symmetric, so swap-safe

const factsOf = (facts, name) => (facts && facts[name]) || [];
const healthOf = (cards, name) => (cards && cards[name] && Number(cards[name].health)) || 0;
const withKey = (x, y) => 'with:' + (x < y ? x + '+' + y : y + '+' + x);
const add = (out, key, v) => { out[key] = (out[key] || 0) + v; };

// The cut values come from facts.js (thirds). The grouping here is the plain rule (Low at or below the first cut,
// High above the second, Mid between) and does NOT take facts.js's equal-cuts turn: team health totals have distinct
// cuts (52 and 55 for 41 heroes), and keeping the plain rule leaves the empty-roster case ([0, 0] cuts) in Low as before
const levelIndex = (v, [low, high]) => (v <= low ? 0 : v > high ? 2 : 1);

// Total-health cuts at the thirds of all three-hero totals of the heroes in `cards` (10,660 teams for 41 heroes);
// cached per cards object
const cutCache = new WeakMap();
function teamHealthCuts(cards) {
  if (!cards || typeof cards !== 'object') return [0, 0];
  let cuts = cutCache.get(cards);
  if (cuts) return cuts;
  const hp = Object.keys(cards).map(n => healthOf(cards, n));
  const totals = [];
  for (let i = 0; i < hp.length; i++) {
    for (let j = i + 1; j < hp.length; j++) for (let k = j + 1; k < hp.length; k++) totals.push(hp[i] + hp[j] + hp[k]);
  }
  cuts = totals.length ? thirds(totals) : [0, 0];
  cutCache.set(cards, cuts);
  return cuts;
}

// Team level index (0 Low, 1 Mid, 2 High) of a list of names, or -1 for an empty team
function teamLevel(team, cards, cuts) {
  if (!team.length) return -1;
  let total = 0;
  for (const n of team) total += healthOf(cards, n);
  return levelIndex(total * 3 / team.length, cuts);
}

// Team counts: fact -> number of heroes with it, plus the team level as 0/1
function teamCounts(team, facts, cards) {
  const counts = {};
  for (const n of team) for (const f of factsOf(facts, n)) add(counts, f, 1);
  const lvl = teamLevel(team, cards, teamHealthCuts(cards));
  if (lvl >= 0) counts['teamHealth' + LEVELS[lvl]] = 1;
  return counts;
}

// sideFeatures(team, other, facts, cards) -> { [key]: number } for one side of a match
function sideFeatures(team, other, facts, cards) {
  const out = {};
  const n = team.length;
  for (const name of team) add(out, 'hero:' + name, 1);
  if (n === 3) {
    team.forEach((name, i) => { for (const f of factsOf(facts, name)) add(out, `spot:${f}@${SPOTS[i]}`, 1); });
    for (let i = 0; i + 1 < n; i++) {
      for (const l of factsOf(facts, team[i])) for (const r of factsOf(facts, team[i + 1])) add(out, `next:${l}>${r}`, 1);
    }
  } else {
    for (const name of team) {
      for (const f of factsOf(facts, name)) for (const s of SPOTS) add(out, `spot:${f}@${s}`, PARTIAL_SHARE);
    }
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        for (const l of factsOf(facts, team[i])) for (const r of factsOf(facts, team[j])) add(out, `next:${l}>${r}`, PARTIAL_SHARE);
      }
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const keys = new Set(); // a pair counts once per key, however many ways it makes it
      for (const x of factsOf(facts, team[i])) for (const y of factsOf(facts, team[j])) keys.add(withKey(x, y));
      for (const k of keys) add(out, k, 1);
    }
  }
  const mine = teamCounts(team, facts, cards);
  const theirs = teamCounts(other || [], facts, cards);
  for (const x of Object.keys(mine)) for (const y of Object.keys(theirs)) add(out, `vs:${x}x${y}`, mine[x] * theirs[y]);
  return out;
}

const firstValue = first => (first === 0 ? 1 : first === 1 ? -1 : 0);

// matchFeatures(a, b, first, facts, cards) -> { [key]: number }: side a minus side b, plus first; zeros dropped
function matchFeatures(a, b, first, facts, cards) {
  const out = sideFeatures(a, b, facts, cards);
  const minus = sideFeatures(b, a, facts, cards);
  for (const k of Object.keys(minus)) out[k] = (out[k] || 0) - minus[k];
  const f = firstValue(first);
  if (f) out.first = f;
  for (const k of Object.keys(out)) if (out[k] === 0) delete out[k];
  return out;
}

const weightsOf = model => (model && model.weights) || {};
function logistic(z) {
  const c = z > Z_LIMIT ? Z_LIMIT : z < -Z_LIMIT ? -Z_LIMIT : z;
  return 1 / (1 + Math.exp(-c));
}

// winChance(model, a, b, first, facts, cards) -> chance in (0, 1) that team a beats team b
function winChance(model, a, b, first, facts, cards) {
  const w = weightsOf(model);
  const feats = matchFeatures(a, b, first, facts, cards);
  let z = 0;
  for (const k of Object.keys(feats)) if (typeof w[k] === 'number') z += w[k] * feats[k];
  return logistic(z);
}

function permutations(list) {
  if (list.length <= 1) return [list.slice()];
  const out = [];
  list.forEach((x, i) => {
    for (const rest of permutations([...list.slice(0, i), ...list.slice(i + 1)])) out.push([x, ...rest]);
  });
  return out;
}
// A partial team scores the same in every order, so only its given order is tried
const ordersOf = team => (team.length === 3 ? permutations(team) : [team.slice()]);

// max over my orders of the min over theirs, given a chance(myOrder, theirOrder) function
function bestOf(mine, theirs, chance) {
  const theirOrders = ordersOf(theirs);
  let best = null;
  for (const o of ordersOf(mine)) {
    let worst = Infinity;
    for (const p of theirOrders) {
      const v = chance(o, p);
      if (v < worst) worst = v;
    }
    if (!best || worst > best.value) best = { order: o, value: worst };
  }
  return best;
}

// bestOrders(model, mine, theirs, facts, cards) -> { order, value } (first = null: nobody is known to go first)
function bestOrders(model, mine, theirs, facts, cards) {
  return bestOf(mine, theirs, (o, p) => winChance(model, o, p, null, facts, cards));
}

// createTeamScorer({ heroes, roles, model }) -> { winChance(a, b, first), bestOrders(mine, theirs), facts, cards }
// Same numbers as the plain functions (up to float error), from tables built once here
function createTeamScorer({ heroes, roles, model }) {
  const { facts, cards } = buildFacts(heroes, roles);
  const w = weightsOf(model);
  const wt = k => (typeof w[k] === 'number' ? w[k] : 0);
  const names = Object.keys(facts);
  const N = names.length;
  const index = new Map(names.map((n, i) => [n, i]));
  const F = names.map(n => factsOf(facts, n));
  const cuts = teamHealthCuts(cards);
  const hp = names.map(n => healthOf(cards, n));
  const levelKeys = LEVELS.map(l => 'teamHealth' + l);

  const spot = new Float64Array(N * 3); // hero term + spot terms of hero i at spot p
  const spotAvg = new Float64Array(N); // hero term + the average of its three spots (partial teams)
  const next = new Float64Array(N * N); // next: terms of i left of j
  const pair = new Float64Array(N * N); // with: terms of the unordered pair i, j
  const vs = new Float64Array(N * N); // vs: terms of my hero i against their hero j
  const heroLvl = new Float64Array(N * 3); // vs: my hero's facts x their team level
  const lvlHero = new Float64Array(3 * N); // vs: my team level x their hero's facts
  const lvlLvl = new Float64Array(9); // vs: my team level x their team level

  for (let i = 0; i < N; i++) {
    const h = wt('hero:' + names[i]);
    let sum = 0;
    for (let p = 0; p < 3; p++) {
      let s = 0;
      for (const f of F[i]) s += wt(`spot:${f}@${SPOTS[p]}`);
      spot[i * 3 + p] = h + s;
      sum += s;
    }
    spotAvg[i] = h + sum * PARTIAL_SHARE;
    for (let l = 0; l < 3; l++) {
      let a = 0;
      let b = 0;
      for (const f of F[i]) {
        a += wt(`vs:${f}x${levelKeys[l]}`);
        b += wt(`vs:${levelKeys[l]}x${f}`);
      }
      heroLvl[i * 3 + l] = a;
      lvlHero[l * N + i] = b;
    }
    for (let j = 0; j < N; j++) {
      let nx = 0;
      let v = 0;
      const keys = new Set();
      for (const x of F[i]) {
        for (const y of F[j]) {
          nx += wt(`next:${x}>${y}`);
          v += wt(`vs:${x}x${y}`);
          keys.add(withKey(x, y));
        }
      }
      let pw = 0;
      for (const k of keys) pw += wt(k);
      next[i * N + j] = nx;
      vs[i * N + j] = v;
      pair[i * N + j] = pw;
    }
  }
  for (let l = 0; l < 3; l++) for (let m = 0; m < 3; m++) lvlLvl[l * 3 + m] = wt(`vs:${levelKeys[l]}x${levelKeys[m]}`);
  const wFirst = wt('first');

  // Index list of a team, or null when a name is unknown (the plain path handles those)
  const idsOf = team => {
    const ids = [];
    for (const n of team) {
      const i = index.get(n);
      if (i === undefined) return null;
      ids.push(i);
    }
    return ids;
  };
  const levelOfIds = ids => {
    if (!ids.length) return -1;
    let t = 0;
    for (const i of ids) t += hp[i];
    return levelIndex(t * 3 / ids.length, cuts);
  };
  // Opponent-free part of one side: hero, spot, next and with
  const own = ids => {
    const n = ids.length;
    if (n === 3) {
      const [x, y, z] = ids;
      return spot[x * 3] + spot[y * 3 + 1] + spot[z * 3 + 2] + next[x * N + y] + next[y * N + z] +
        pair[x * N + y] + pair[x * N + z] + pair[y * N + z];
    }
    let s = 0;
    for (const i of ids) s += spotAvg[i];
    if (n === 2) s += (next[ids[0] * N + ids[1]] + next[ids[1] * N + ids[0]]) * PARTIAL_SHARE + pair[ids[0] * N + ids[1]];
    return s;
  };
  // vs part of one side against the other (order-free)
  const against = (my, myLvl, their, theirLvl) => {
    let s = 0;
    for (const i of my) for (const j of their) s += vs[i * N + j];
    if (theirLvl >= 0) for (const i of my) s += heroLvl[i * 3 + theirLvl];
    if (myLvl >= 0) {
      for (const j of their) s += lvlHero[myLvl * N + j];
      if (theirLvl >= 0) s += lvlLvl[myLvl * 3 + theirLvl];
    }
    return s;
  };
  // Same shape as the swap: (mine + mine vs theirs) - (theirs + theirs vs mine), so swapping negates z exactly
  const zOf = (ownA, vsAB, ownB, vsBA, first) => (ownA + vsAB) - (ownB + vsBA) + wFirst * firstValue(first);

  function fastWinChance(a, b, first) {
    const ia = idsOf(a);
    const ib = idsOf(b);
    if (!ia || !ib) return winChance(model, a, b, first, facts, cards);
    const la = levelOfIds(ia);
    const lb = levelOfIds(ib);
    return logistic(zOf(own(ia), against(ia, la, ib, lb), own(ib), against(ib, lb, ia, la), first));
  }

  function fastBestOrders(mine, theirs) {
    const im = idsOf(mine);
    const it = idsOf(theirs);
    if (!im || !it) return bestOrders(model, mine, theirs, facts, cards);
    // the vs part does not depend on order: work it out once
    const lm = levelOfIds(im);
    const lt = levelOfIds(it);
    const vsMT = against(im, lm, it, lt);
    const vsTM = against(it, lt, im, lm);
    const theirOwn = ordersOf(it).map(own);
    let best = null;
    for (const o of ordersOf(im)) {
      const mineOwn = own(o);
      let worst = Infinity;
      for (const t of theirOwn) {
        const v = logistic(zOf(mineOwn, vsMT, t, vsTM, null));
        if (v < worst) worst = v;
      }
      if (!best || worst > best.value) best = { order: o.map(i => names[i]), value: worst };
    }
    return best;
  }

  return { winChance: fastWinChance, bestOrders: fastBestOrders, facts, cards };
}

module.exports = { sideFeatures, matchFeatures, winChance, bestOrders, createTeamScorer, teamHealthCuts, teamLevel };
