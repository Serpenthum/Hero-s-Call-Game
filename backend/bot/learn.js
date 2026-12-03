// The team model learner (Node allowed). Bot v2 plan, Task 10. Run from backend/:
//   node bot/learn.js [--dir bot/out/report] [--model-out bot/teamModel.json] [--learn-out bot/out/learn.json]
//                     [--resamples 200] [--null-runs 10] [--null-resamples 40] [--seed 1]
// Reads a report run's saved games (dir/results.jsonl), fits the team score's weights (bot/teamScore.js features)
// and writes the model (--model-out) and everything else the combos page needs (--learn-out). Plays no games.
//
// The fit: logistic regression with a ridge pull towards zero, on seat 0's score (win 1, tie 0.5, loss 0).
// Objective = sum over games of the log loss + 1/2 * sum of pull x weight^2. Features seen in fewer than minGames
// games are left out. The solver is L-BFGS (no packages): a full game has about 825 non-zero features out of about
// 3,200 kept, so a Newton step (a 3,200 x 3,200 matrix built from 825^2 products per game) costs far more than the
// cheap gradient steps L-BFGS needs; every refit starts from an earlier answer to save steps.
//
// Two pulls, not one (what project 1's 8,568 games showed): the 41 hero terms are each in about 1,000 games and
// are measured well with a light pull, while the 3,000 combo terms overfit badly under the brief's grid (at l2 30
// the held-back loss was 0.683 against 0.623 for heroes alone). One shared pull strong enough for the combos
// (about 10,000) crushes the hero terms. So the hero terms get the pull that suits the hero-only fit (heroL2, picked
// from the grid on the held-back games), the combo terms get l2 from the grid, and `first` gets none (one
// well-measured number). The grid is the brief's [0.3 .. 30] carried on up to 100,000; it is walked from the
// strongest pull down and stops once the held-back loss has risen twice in a row (the weak-pull fits are the slow
// ones, and past the best they only get worse).
//
// Checks (spec step 3): games are split by pair (both games of a pair share their teams) 80 / 20 with a seeded
// rng; l2 is picked on the held-back fifth; the same fit with hero terms and `first` only is the yardstick;
// `base` is always saying 0.5. Every term's range comes from refits on resamples of the training pairs (drawn with
// replacement); the final weights are refitted on all games with the chosen pulls.
//
// The range is wider than the brief's 2.5th to 97.5th percentiles (those are kept as low95 / high95). With about
// 3,200 terms, a 95% range leaves out zero for about 1 term in 10 even when nothing is there: on synthetic games
// with no combo planted, 270 to 320 combo terms did. So the range is the resampled mean plus or minus rangeZ
// spreads, rangeZ chosen so that all the combo ranges together hold zero 95 times in 100 when nothing is real.
//
// rangeZ is measured, not only worked out. The worked-out cut (rangeZTheory: 5% shared out over the combo lines,
// a vs: mirror pair counted once, about 4.2 spreads) assumes the resampled spreads are the true spreads; they run
// about 13% narrow (on synthetic games with nothing planted the z-scores of the combo terms spread 1.13, not 1).
// So the learner also builds null worlds: the real matchups with winners drawn from the heroes-only fit (no combo
// is real there), runs the same fit-and-resample on each (nullRuns worlds of nullResamples resamples, seeded), and
// takes the largest |z| among the combo lines of each world (nullMaxZ). rangeZ is the 95th percentile of those
// largest |z|, never below rangeZTheory (rangeZCalibrated is that percentile before the floor). A null world has
// fewer resamples than the real fit, so its spreads are a little noisier and the cut leans a little wide.
const fs = require('fs');
const path = require('path');
const { createRng } = require('./rng');
const { isFinished, scoreOf, pairKeyOf } = require('./tally');
const { matchFeatures, createTeamScorer } = require('./teamScore');

const L2_GRID = [0.3, 1, 3, 10, 30, 100, 300, 1000, 3000, 10000, 30000, 100000];
const MIN_GAMES = 150; // games a feature must appear in to be fitted
const HOLDOUT_SHARE = 0.2;
const RESAMPLES = 200;
const NULL_RUNS = 10; // null worlds for the calibrated cut
const NULL_RESAMPLES = 40; // resamples per null world
const COMBO_FAMILIES = ['with:', 'next:', 'spot:', 'vs:'];
const Z_LIMIT = 30; // same clamp as teamScore.js, so a held-out loss is the loss the scorer would give
const MAX_STEPS = 2000; // L-BFGS steps per fit (a safety stop; fits settle well before it)
// Stop when no rescaled weight's slope is above GRAD_TOL (see fitCompiled). On project 1's games (pull 10,000)
// this took 61 steps (2.6 s); against a fit run to 0.0003 every combo weight was within 3e-5 (the largest combo
// weight was 0.0063) and every hero weight within 0.003.
const GRAD_TOL = 0.003;
const HISTORY = 10; // L-BFGS memory
const UNPENALIZED = new Set(['first']);
const BOT_DIR = __dirname;
const HEROES_FILE = path.join(BOT_DIR, '..', 'heros.json');

// herosHash(text) -> the first 8 hex digits of the SHA-1 of heros.json's text (CRLF made LF first, as arena.js's
// tablesHash), or of the file itself when no text is given. teamModel.json and learn.json carry it, so a model fitted
// on other hero numbers can be noticed.
function herosHash(text = null) {
  const t = text === null ? fs.readFileSync(HEROES_FILE, 'utf8') : String(text);
  return require('crypto').createHash('sha1').update(t.replace(/\r\n/g, '\n')).digest('hex').slice(0, 8);
}

// modelHeroesWarning(model, currentHash) -> a warning line when the model names a heros.json hash other than the
// current one (or none), else null. A warning only: the model is still used.
function modelHeroesWarning(model, currentHash = herosHash()) {
  if (!model || typeof model !== 'object') return null;
  if (!model.herosHash) return `WARNING: the team model (${model.date || 'no date'}) does not say which heros.json it was fitted on; the hero numbers may have changed since. Refit with node bot/learn.js after a report run.`;
  if (model.herosHash !== currentHash) return `WARNING: the team model was fitted on heros.json ${model.herosHash}, but heros.json is now ${currentHash}: the hero numbers changed since. It is still used; refit with node bot/learn.js after a report run.`;
  return null;
}

const heroOnlyKey = k => k.startsWith('hero:') || k === 'first';

// comboLines(keys) -> the combo and counter keys among `keys` (families with/next/spot/vs), with only one half of
// each mirrored vs: pair (vs:AxB and vs:BxA are exact negatives in every game, so they are one line; the half kept
// is the one whose key sorts first, as on the combos page). Fact keys hold no 'x', so a vs: body splits on its 'x'.
function comboLines(keys) {
  const set = new Set(keys);
  return keys.filter(k => {
    if (!COMBO_FAMILIES.some(f => k.startsWith(f))) return false;
    if (!k.startsWith('vs:')) return true;
    const [a, b] = k.slice(3).split('x');
    const mirror = `vs:${b}x${a}`;
    return a === b || !set.has(mirror) || k < mirror;
  });
}

// rowsFrom(records, scorer) -> one row per finished game: { pair, x: matchFeatures(teams in attack order), y: seat 0's score }
function rowsFrom(records, scorer) {
  const rows = [];
  for (const r of records) {
    if (!isFinished(r) || !r.teams || !Array.isArray(r.teams[0]) || !Array.isArray(r.teams[1])) continue;
    rows.push({
      pair: pairKeyOf(r),
      x: matchFeatures(r.teams[0], r.teams[1], r.firstSide, scorer.facts, scorer.cards),
      y: scoreOf(r, 0)
    });
  }
  return rows;
}

// compile(rows) -> the rows as one sparse table (global columns, every key any row has) plus each key's typical
// size: the mean |value| over the rows where it is not zero
function compile(rows) {
  const index = new Map();
  const keys = [];
  let nnz = 0;
  for (const r of rows) {
    for (const k of Object.keys(r.x)) {
      if (!index.has(k)) { index.set(k, keys.length); keys.push(k); }
      nnz++;
    }
  }
  const start = new Int32Array(rows.length + 1);
  const col = new Int32Array(nnz);
  const val = new Float64Array(nnz);
  const y = new Float64Array(rows.length);
  const absSum = new Float64Array(keys.length);
  const seen = new Float64Array(keys.length);
  let at = 0;
  rows.forEach((r, i) => {
    start[i] = at;
    for (const [k, v] of Object.entries(r.x)) {
      const c = index.get(k);
      col[at] = c;
      val[at] = v;
      absSum[c] += Math.abs(v);
      seen[c]++;
      at++;
    }
    y[i] = r.y;
  });
  start[rows.length] = at;
  const size = {};
  keys.forEach((k, c) => { size[k] = seen[c] ? absSum[c] / seen[c] : 0; });
  return { keys, index, start, col, val, y, n: rows.length, size };
}

const softplus = z => (z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z)));
const sigmoid = z => 1 / (1 + Math.exp(-z));

// L-BFGS with a backtracking (Armijo) line search. fg(w, g) returns the objective and fills g with its gradient.
function minimize(fg, w0, tol = GRAD_TOL) {
  const p = w0.length;
  const w = Float64Array.from(w0);
  const g = new Float64Array(p);
  let f = fg(w, g);
  const S = [];
  const Y = [];
  const R = [];
  const d = new Float64Array(p);
  const wNew = new Float64Array(p);
  const gNew = new Float64Array(p);
  const alpha = new Float64Array(HISTORY);
  const maxAbs = v => { let m = 0; for (let i = 0; i < v.length; i++) { const a = Math.abs(v[i]); if (a > m) m = a; } return m; };
  let steps = 0;
  for (; steps < MAX_STEPS && maxAbs(g) > tol; steps++) {
    // two-loop recursion: d = -H g
    for (let i = 0; i < p; i++) d[i] = -g[i];
    for (let j = S.length - 1; j >= 0; j--) {
      let s = 0;
      for (let i = 0; i < p; i++) s += S[j][i] * d[i];
      alpha[j] = R[j] * s;
      for (let i = 0; i < p; i++) d[i] -= alpha[j] * Y[j][i];
    }
    if (S.length) {
      const last = S.length - 1;
      let sy = 0;
      let yy = 0;
      for (let i = 0; i < p; i++) { sy += S[last][i] * Y[last][i]; yy += Y[last][i] * Y[last][i]; }
      const scale = sy / yy;
      for (let i = 0; i < p; i++) d[i] *= scale;
    } else {
      const scale = 1 / Math.max(1, maxAbs(g));
      for (let i = 0; i < p; i++) d[i] *= scale;
    }
    for (let j = 0; j < S.length; j++) {
      let s = 0;
      for (let i = 0; i < p; i++) s += Y[j][i] * d[i];
      const beta = R[j] * s;
      for (let i = 0; i < p; i++) d[i] += S[j][i] * (alpha[j] - beta);
    }
    let slope = 0;
    for (let i = 0; i < p; i++) slope += g[i] * d[i];
    if (!(slope < 0)) { // not a descent direction: restart from the plain gradient
      S.length = 0; Y.length = 0; R.length = 0;
      for (let i = 0; i < p; i++) d[i] = -g[i] / Math.max(1, maxAbs(g));
      slope = 0;
      for (let i = 0; i < p; i++) slope += g[i] * d[i];
    }
    let t = 1;
    let fNew = Infinity;
    for (let tries = 0; tries < 40; tries++, t /= 2) {
      for (let i = 0; i < p; i++) wNew[i] = w[i] + t * d[i];
      fNew = fg(wNew, gNew);
      if (fNew <= f + 1e-4 * t * slope) break;
    }
    if (!(fNew < f)) break; // no progress possible at float precision
    const s = new Float64Array(p);
    const yv = new Float64Array(p);
    let sy = 0;
    for (let i = 0; i < p; i++) {
      s[i] = wNew[i] - w[i];
      yv[i] = gNew[i] - g[i];
      sy += s[i] * yv[i];
    }
    if (sy > 1e-12) {
      if (S.length === HISTORY) { S.shift(); Y.shift(); R.shift(); }
      S.push(s); Y.push(yv); R.push(1 / sy);
    }
    w.set(wNew);
    g.set(gNew);
    f = fNew;
  }
  return { w, f, steps };
}

// fitCompiled(mat, rowList, { l2, heroL2 = l2, minGames, keep, init, tol }) -> { w: Float64Array over mat's columns
// (0 = left out), active: Uint8Array, steps }. rowList: [rowIndex, multiplicity] pairs (a resample repeats rows).
// l2 pulls the combo terms, heroL2 the hero: terms, first is not pulled. keep(key) limits the families (hero-only
// fit). init: a starting point over mat's columns.
function fitCompiled(mat, rowList, { l2, heroL2 = l2, minGames = MIN_GAMES, keep = null, init = null, tol = GRAD_TOL }) {
  const P = mat.keys.length;
  const count = new Float64Array(P);
  for (const [i, m] of rowList) for (let a = mat.start[i]; a < mat.start[i + 1]; a++) count[mat.col[a]] += m;
  const local = new Int32Array(P).fill(-1);
  const activeKeys = [];
  for (let c = 0; c < P; c++) {
    if (count[c] >= minGames && (!keep || keep(mat.keys[c]))) { local[c] = activeKeys.length; activeKeys.push(c); }
  }
  // the rows again, on the kept columns only
  let nnz = 0;
  for (const [i] of rowList) for (let a = mat.start[i]; a < mat.start[i + 1]; a++) if (local[mat.col[a]] >= 0) nnz++;
  const n = rowList.length;
  const start = new Int32Array(n + 1);
  const col = new Int32Array(nnz);
  const val = new Float64Array(nnz);
  const y = new Float64Array(n);
  const mult = new Float64Array(n);
  let at = 0;
  rowList.forEach(([i, m], r) => {
    start[r] = at;
    for (let a = mat.start[i]; a < mat.start[i + 1]; a++) {
      const c = local[mat.col[a]];
      if (c >= 0) { col[at] = c; val[at] = mat.val[a]; at++; }
    }
    y[r] = mat.y[i];
    mult[r] = m;
  });
  start[n] = at;
  const p = activeKeys.length;
  const pen = new Float64Array(p);
  activeKeys.forEach((c, j) => {
    const k = mat.keys[c];
    pen[j] = UNPENALIZED.has(k) ? 0 : k.startsWith('hero:') ? heroL2 : l2;
  });
  // Rescale each weight so the objective's curvature along it is about 1 (the pull plus a quarter of the summed
  // squared values: the logistic's curvature is at most 1/4). Hero, spot and with: terms overlap heavily, and
  // without this the hero terms crawl to their answer under a light pull while the combos sit under a heavy one.
  const scale = new Float64Array(p);
  for (let r = 0; r < n; r++) for (let a = start[r]; a < start[r + 1]; a++) scale[col[a]] += 0.25 * mult[r] * val[a] * val[a];
  for (let j = 0; j < p; j++) scale[j] = 1 / Math.sqrt(scale[j] + pen[j] || 1);
  for (let a = 0; a < nnz; a++) val[a] *= scale[col[a]];
  for (let j = 0; j < p; j++) pen[j] *= scale[j] * scale[j];

  const fg = (w, g) => {
    let f = 0;
    g.fill(0);
    for (let r = 0; r < n; r++) {
      let z = 0;
      for (let a = start[r]; a < start[r + 1]; a++) z += val[a] * w[col[a]];
      f += mult[r] * (softplus(z) - y[r] * z);
      const res = mult[r] * (sigmoid(z) - y[r]);
      for (let a = start[r]; a < start[r + 1]; a++) g[col[a]] += res * val[a];
    }
    for (let j = 0; j < p; j++) {
      f += 0.5 * pen[j] * w[j] * w[j];
      g[j] += pen[j] * w[j];
    }
    return f;
  };
  const w0 = new Float64Array(p);
  if (init) activeKeys.forEach((c, j) => { w0[j] = init[c] / scale[j]; });
  const { w, steps } = minimize(fg, w0, tol);
  const full = new Float64Array(P);
  const active = new Uint8Array(P);
  activeKeys.forEach((c, j) => { full[c] = w[j] * scale[j]; active[c] = 1; });
  return { w: full, active, steps };
}

const toObject = (mat, fitted) => {
  const out = {};
  const keys = [];
  for (let c = 0; c < mat.keys.length; c++) if (fitted.active[c]) keys.push(mat.keys[c]);
  for (const k of keys.sort()) out[k] = fitted.w[mat.index.get(k)];
  return out;
};

// fit(rows, { l2, minGames = 150 }) -> weights { key: number } (sorted keys; features under minGames left out)
function fit(rows, { l2, minGames = MIN_GAMES, keep = null } = {}) {
  if (!(l2 >= 0)) throw new Error('fit needs an l2 of 0 or more');
  const mat = compile(rows);
  return toObject(mat, fitCompiled(mat, rows.map((_, i) => [i, 1]), { l2, minGames, keep }));
}

const clampZ = z => (z > Z_LIMIT ? Z_LIMIT : z < -Z_LIMIT ? -Z_LIMIT : z);
const zOf = (weights, x) => {
  let z = 0;
  for (const k of Object.keys(x)) if (typeof weights[k] === 'number') z += weights[k] * x[k];
  return z;
};
// One game's log loss for a chance p of seat 0 winning and score y (a tie, 0.5, scores both ways at half)
const rowLoss = (z, y) => {
  const c = clampZ(z);
  return y * softplus(-c) + (1 - y) * softplus(c);
};

// logLoss(weights, rows) -> the mean log loss per game (ln 2 = 0.693 for always saying 0.5)
function logLoss(weights, rows) {
  if (!rows.length) return 0;
  let sum = 0;
  for (const r of rows) sum += rowLoss(zOf(weights, r.x), r.y);
  return sum / rows.length;
}

// Over a compiled table: the mean log loss, the share of games whose winner was the side
// given the better chance (a tie or an exact 0.5 counts half), and the largest |z|
function scoreCompiled(mat, w, rowIdx) {
  let loss = 0;
  let hit = 0;
  let maxZ = 0;
  for (const i of rowIdx) {
    let z = 0;
    for (let a = mat.start[i]; a < mat.start[i + 1]; a++) z += mat.val[a] * w[mat.col[a]];
    if (Math.abs(z) > maxZ) maxZ = Math.abs(z);
    loss += rowLoss(z, mat.y[i]);
    hit += mat.y[i] === 0.5 || z === 0 ? 0.5 : (z > 0) === (mat.y[i] === 1) ? 1 : 0;
  }
  return { loss: rowIdx.length ? loss / rowIdx.length : 0, hit: rowIdx.length ? hit / rowIdx.length : 0, maxZ };
}

// normalQuantile(p) -> z with P(Z < z) = p for a standard normal (Acklam's rational approximation, relative error
// about 1e-9; plenty for a range width)
function normalQuantile(p) {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lowP = 0.02425;
  if (p < lowP) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lowP) return -normalQuantile(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
    (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

// rangeZFor(nTerms) -> the worked-out half-width of every term's range, in spreads of its resampled values: wide
// enough that, with nothing real in any of the nTerms terms, all their ranges together hold zero 95 times in 100
// (5% shared out over the terms, each side). About 4.3 for 3,200 terms. learn() uses it as the floor of the measured
// cut (see the top of this file).
const rangeZFor = nTerms => normalQuantile(1 - 0.025 / Math.max(1, nTerms));

// percentile(sorted, q) with straight-line steps between neighbours
function percentile(sorted, q) {
  if (!sorted.length) return 0;
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

// splitPairs(rows, seed) -> { train: rowIndex[], test: rowIndex[], trainPairs: pairKey[], pairRows: Map } split by
// pair with a seeded shuffle: every game of a pair lands on the same side
function splitPairs(rows, seed) {
  const pairRows = new Map();
  rows.forEach((r, i) => {
    if (!pairRows.has(r.pair)) pairRows.set(r.pair, []);
    pairRows.get(r.pair).push(i);
  });
  const pairs = [...pairRows.keys()];
  const rng = createRng(seed >>> 0);
  for (let i = pairs.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
  }
  const nTest = Math.round(pairs.length * HOLDOUT_SHARE);
  const testPairs = pairs.slice(0, nTest);
  const trainPairs = pairs.slice(nTest);
  const rowsOf = list => list.flatMap(p => pairRows.get(p));
  return { train: rowsOf(trainPairs), test: rowsOf(testPairs), trainPairs, testPairs, pairRows };
}

// learn(records, scorer, { seed = 1, resamples = 200, l2Grid, minGames, onProgress }) -> { weights, l2, holdout:
// { full, heroOnly, base }, terms: { key: { weight, low, high, size } }, ... }. size: the typical |value| of the
// key in a game where it is not zero, so weight x size is how much the key moves a typical game (the combos page
// sorts by it). Also: games, pairs, the per-pull grid, heroL2 (the hero terms' pull), picked (share of held-back
// games whose winner had the better chance: full, heroOnly), maxZ (largest |z| on held-back games), resamples, and
// the range cut: rangeZ (used), rangeZTheory, rangeZCalibrated, nullMaxZ (one per null world), nullZSpread (the
// spread of all combo-line z-scores in the null worlds; 1 if the resampled spreads were right), comboLines.
function learn(records, scorer, {
  seed = 1, resamples = RESAMPLES, l2Grid = L2_GRID, minGames = MIN_GAMES, nullRuns = NULL_RUNS, nullResamples = NULL_RESAMPLES,
  onProgress = null
} = {}) {
  const say = msg => { if (onProgress) onProgress(msg); };
  const rows = rowsFrom(records, scorer);
  if (!rows.length) throw new Error('No finished games to learn from');
  const mat = compile(rows);
  const split = splitPairs(rows, seed);
  const ones = idx => idx.map(i => [i, 1]);
  const trainList = ones(split.train);

  const down = [...l2Grid].sort((x, y) => y - x); // strongest pull first: each fit starts from the one before

  // The yardstick: hero terms and first only, every pull on the grid
  const heroFits = new Map();
  let warm = null;
  for (const l2 of down) {
    const fitted = fitCompiled(mat, trainList, { l2, minGames, keep: heroOnlyKey, init: warm });
    warm = fitted.w;
    heroFits.set(l2, { fitted, score: scoreCompiled(mat, fitted.w, split.test) });
  }
  const heroL2 = down.reduce((x, y) => (heroFits.get(y).score.loss < heroFits.get(x).score.loss ? y : x));
  const heroBest = heroFits.get(heroL2).score;
  say(`heroes only: held-back loss ${heroBest.loss.toFixed(5)} (pull ${heroL2})`);

  // The full fit: hero terms at heroL2, combo terms at each pull from the strongest down, until the held-back
  // loss has risen twice in a row
  const grid = [];
  const trainFits = new Map();
  warm = heroFits.get(heroL2).fitted.w;
  let bestL2 = null;
  let worse = 0;
  for (const l2 of down) {
    const fitted = fitCompiled(mat, trainList, { l2, heroL2, minGames, init: warm });
    warm = fitted.w;
    trainFits.set(l2, fitted);
    const sc = scoreCompiled(mat, fitted.w, split.test);
    const h = heroFits.get(l2).score;
    // heroOnly here is the hero-only fit at this same pull (for the record); the yardstick is the best of them
    grid.push({
      l2, full: sc.loss, heroOnly: h.loss, pickedFull: sc.hit, pickedHeroOnly: h.hit, maxZ: sc.maxZ, steps: fitted.steps
    });
    say(`pull ${l2}: held-back loss ${sc.loss.toFixed(5)}, ${fitted.steps} steps`);
    const best = bestL2 === null ? null : grid.find(g => g.l2 === bestL2);
    if (!best || sc.loss < best.full) { bestL2 = l2; worse = 0; } else if (++worse >= 2) break;
  }
  grid.sort((x, y) => x.l2 - y.l2);
  const best = grid.find(g => g.l2 === bestL2);
  const zero = new Float64Array(mat.keys.length);
  const base = scoreCompiled(mat, zero, split.test).loss;
  const l2 = bestL2;

  const final = fitCompiled(mat, ones(rows.map((_, i) => i)), { l2, heroL2, minGames, init: trainFits.get(l2).w });
  say(`final fit on all ${rows.length} games: ${final.steps} steps`);

  // Refits on resamples of the training pairs (with replacement), on table m (the real games or a null world)
  const resampleFits = (m, count, rng, init, label) => {
    const out = [];
    const t0 = Date.now();
    for (let b = 0; b < count; b++) {
      const mult = new Map();
      for (let k = 0; k < split.trainPairs.length; k++) {
        const pair = split.trainPairs[Math.floor(rng() * split.trainPairs.length)];
        for (const i of split.pairRows.get(pair)) mult.set(i, (mult.get(i) || 0) + 1);
      }
      const list = [...mult.entries()].sort((x, y) => x[0] - y[0]);
      out.push(fitCompiled(m, list, { l2, heroL2, minGames, init }).w);
      if ((b + 1) % 10 === 0 || b + 1 === count) say(`${label}resample ${b + 1} of ${count} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    }
    return out;
  };
  // Mean and spread of one column over a set of resampled fits
  const column = new Float64Array(Math.max(resamples, nullResamples));
  const meanSd = (fits, c) => {
    const n = fits.length;
    for (let b = 0; b < n; b++) column[b] = fits[b][c];
    let mean = 0;
    for (let b = 0; b < n; b++) mean += column[b];
    mean /= n || 1;
    let ss = 0;
    for (let b = 0; b < n; b++) ss += (column[b] - mean) ** 2;
    return { mean, sd: n > 1 ? Math.sqrt(ss / (n - 1)) : 0, n };
  };

  // Ranges: refits on resamples of the real training pairs
  const draws = resampleFits(mat, resamples, createRng((seed ^ 0x5bd1e995) >>> 0), trainFits.get(l2).w, '');
  const weights = toObject(mat, final);
  const lines = comboLines(Object.keys(weights));
  const rangeZTheory = rangeZFor(lines.length);

  // Null worlds: the same matchups, winners drawn from the heroes-only fit, the same fit and resamples
  const nullMaxZ = [];
  const nullZ = [];
  if (nullRuns > 0 && nullResamples > 1) {
    const heroW = heroFits.get(heroL2).fitted.w;
    const chance = new Float64Array(mat.n);
    for (let i = 0; i < mat.n; i++) {
      let z = 0;
      for (let a = mat.start[i]; a < mat.start[i + 1]; a++) z += mat.val[a] * heroW[mat.col[a]];
      chance[i] = sigmoid(clampZ(z));
    }
    const lineCols = lines.map(k => mat.index.get(k));
    for (let run = 0; run < nullRuns; run++) {
      const rng = createRng((seed * 7919 + 104729 * (run + 1)) >>> 0);
      const y = new Float64Array(mat.n);
      for (let i = 0; i < mat.n; i++) y[i] = rng() < chance[i] ? 1 : 0;
      const nullMat = { ...mat, y };
      const start = fitCompiled(nullMat, trainList, { l2, heroL2, minGames, init: heroW }).w;
      const fits = resampleFits(nullMat, nullResamples, rng, start, `null world ${run + 1} of ${nullRuns}: `);
      let max = 0;
      for (const c of lineCols) {
        const { mean, sd } = meanSd(fits, c);
        if (!(sd > 0)) continue;
        const z = mean / sd;
        nullZ.push(z);
        if (Math.abs(z) > max) max = Math.abs(z);
      }
      nullMaxZ.push(max);
      say(`null world ${run + 1} of ${nullRuns}: largest |z| ${max.toFixed(2)}`);
    }
  }
  const sortedMax = [...nullMaxZ].sort((a, b) => a - b);
  const rangeZCalibrated = sortedMax.length ? percentile(sortedMax, 0.95) : null;
  const rangeZ = rangeZCalibrated === null ? rangeZTheory : Math.max(rangeZTheory, rangeZCalibrated);
  const zMean = nullZ.length ? nullZ.reduce((a, b) => a + b, 0) / nullZ.length : 0;
  const nullZSpread = nullZ.length > 1 ? Math.sqrt(nullZ.reduce((a, b) => a + (b - zMean) ** 2, 0) / (nullZ.length - 1)) : null;
  say(`range cut: worked out ${rangeZTheory.toFixed(2)} (${lines.length} combo lines), measured ${rangeZCalibrated === null ? 'none' : rangeZCalibrated.toFixed(2)}, used ${rangeZ.toFixed(2)}`);

  const terms = {};
  for (const k of Object.keys(weights)) {
    const c = mat.index.get(k);
    const { mean: m0, sd, n } = meanSd(draws, c);
    const sorted = Array.from(column.subarray(0, n)).sort((a, c2) => a - c2);
    const mean = n ? m0 : weights[k];
    terms[k] = {
      weight: weights[k],
      low: n > 1 ? mean - rangeZ * sd : weights[k],
      high: n > 1 ? mean + rangeZ * sd : weights[k],
      low95: n ? percentile(sorted, 0.025) : weights[k],
      high95: n ? percentile(sorted, 0.975) : weights[k],
      size: mat.size[k]
    };
  }
  return {
    weights, l2,
    holdout: { full: best.full, heroOnly: heroBest.loss, base },
    picked: { full: best.pickedFull, heroOnly: heroBest.hit },
    heroL2,
    grid,
    games: rows.length, pairs: split.pairRows.size, trainPairs: split.trainPairs.length, testPairs: split.testPairs.length,
    testGames: split.test.length, maxZ: best.maxZ, finalSteps: final.steps, resamples, minGames, seed, rangeZ,
    rangeZTheory, rangeZCalibrated, nullMaxZ, nullZSpread, nullRuns: nullMaxZ.length, nullResamples, comboLines: lines.length,
    terms
  };
}

// Same sort as tables.json: keys in order, two-space JSON
function sortedJson(obj) {
  const sortKeys = v => {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
      return out;
    }
    return v;
  };
  return JSON.stringify(sortKeys(obj), null, 2) + '\n';
}

function argOf(argv, name, fallback) {
  const at = argv.indexOf(name);
  if (at === -1) return fallback;
  const v = argv[at + 1];
  if (v === undefined || v.startsWith('--')) throw new Error(`${name} needs a value`);
  return v;
}

// main(argv) -> exit code: 0 when learned, 2 when nothing beyond single heroes was learned (no model written)
function main(argv) {
  const dir = path.resolve(argOf(argv, '--dir', path.join(BOT_DIR, 'out', 'report')));
  const modelOut = path.resolve(argOf(argv, '--model-out', path.join(BOT_DIR, 'teamModel.json')));
  const learnOut = path.resolve(argOf(argv, '--learn-out', path.join(BOT_DIR, 'out', 'learn.json')));
  const resamples = Number(argOf(argv, '--resamples', String(RESAMPLES)));
  const seed = Number(argOf(argv, '--seed', '1'));
  const nullRuns = Number(argOf(argv, '--null-runs', String(NULL_RUNS)));
  const nullResamples = Number(argOf(argv, '--null-resamples', String(NULL_RESAMPLES)));
  if (!Number.isInteger(nullRuns) || nullRuns < 0) throw new Error('--null-runs needs a whole number, 0 or more');
  if (!Number.isInteger(nullResamples) || nullResamples < 0) throw new Error('--null-resamples needs a whole number, 0 or more');
  if (!Number.isInteger(resamples) || resamples < 0) throw new Error('--resamples needs a whole number, 0 or more');
  if (!Number.isInteger(seed)) throw new Error('--seed needs a whole number');
  const { readResults } = require('./report');
  const file = path.join(dir, 'results.jsonl');
  if (!fs.existsSync(file)) throw new Error(`No results: ${file} does not exist`);
  let runMeta = null;
  try { runMeta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch (err) { /* none */ }
  const scorer = createTeamScorer({ heroes: require('../heros.json'), roles: require('./roles.json'), model: null });
  const t0 = Date.now();
  const out = learn(readResults(file), scorer, { seed, resamples, nullRuns, nullResamples, onProgress: msg => console.log(msg) });
  const seconds = (Date.now() - t0) / 1000;
  const codeVersion = (runMeta && runMeta.codeVersion) || require('./report').currentCodeVersion();
  const date = new Date().toISOString();
  const heroes = herosHash();
  const { weights, ...rest } = out;
  fs.mkdirSync(path.dirname(learnOut), { recursive: true });
  fs.writeFileSync(learnOut, sortedJson({ ...rest, codeVersion, date, dir, herosHash: heroes, run: runMeta ? runMeta.run : null, seconds }));
  const h = out.holdout;
  console.log(`Held-back games (${out.testGames}): log loss with combos ${h.full.toFixed(5)}, heroes only ${h.heroOnly.toFixed(5)}, always 0.5 ${h.base.toFixed(5)}`);
  console.log(`Range cut: worked out ${out.rangeZTheory.toFixed(2)} spreads (${out.comboLines} combo lines), measured ${out.rangeZCalibrated === null ? 'none' : out.rangeZCalibrated.toFixed(2)} (null worlds' largest |z|: ${out.nullMaxZ.map(z => z.toFixed(2)).join(', ')}), used ${out.rangeZ.toFixed(2)}`);
  console.log(`Winner picked: with combos ${(out.picked.full * 100).toFixed(1)}%, heroes only ${(out.picked.heroOnly * 100).toFixed(1)}% (l2 ${out.l2}; ${seconds.toFixed(0)} s)`);
  console.log(`${learnOut} written.`);
  if (!(h.full < h.heroOnly)) {
    console.log('NOTHING LEARNED BEYOND SINGLE HEROES');
    console.log(fs.existsSync(modelOut)
      ? `${modelOut} was NOT rewritten: the one there is left in place and comes from earlier games.`
      : `No model was written (${modelOut} does not exist).`);
    return 2;
  }
  fs.writeFileSync(modelOut, sortedJson({ codeVersion, date, games: out.games, herosHash: heroes, weights }));
  console.log(`${modelOut} written (${Object.keys(weights).length} terms).`);
  return 0;
}

module.exports = { herosHash, modelHeroesWarning, comboLines, compile, fitCompiled, scoreCompiled, normalQuantile, rangeZFor, L2_GRID, MIN_GAMES, rowsFrom, fit, logLoss, learn, splitPairs, percentile, main };

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(err && err.message ? err.message : err);
    process.exitCode = 1;
  }
}
