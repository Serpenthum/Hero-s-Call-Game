// The team drafter (brain module: no Node-only features). Bot v2 plan, Task 11.
// Scores whole teams with the team score (teamScore.js) and searches the rest of the draft to its end. Each pick
// round is a game of two simultaneous secret choices, so a round is a zero-sum matrix game: my card m against
// their card t leads to the next round with the hands swapped. Its value is found by fictitious play. Only
// complete teams (3 v 3, attack orders chosen by bestOrders) are ever scored: partial-team scores are averaged
// over placements and are not comparable with full-team scores.
// The ban: the hand I will pick from next is unknown, so it is sampled from the heroes not in my hand.

const TEAM = 3;
const FP_ROUNDS = 300;
const SAMPLE_HAND = 4; // the opponent's hand after its ban: five cards less one

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = list => list.slice().sort(byName);
const without = (list, name) => list.filter(n => n !== name);

// solveMatrix(V) -> { value, rowWeights, colWeights } for the zero-sum game where the row player gets V[i][j]
// and the column player wants it low. Fictitious play, FP_ROUNDS rounds, no randomness: round 1 is the row with
// the best average and the column with the lowest average; every later round each side best-responds to the
// other's mix so far (ties: the lower index). Value = the average of the two bounds after the last round: the
// best row against the columns' mix (upper) and the best column against the rows' mix (lower).
function solveMatrix(V) {
  const R = V.length;
  const C = V[0].length;
  const rowCount = new Array(R).fill(0);
  const colCount = new Array(C).fill(0);
  const rowSum = new Array(R).fill(0); // row i's total against the columns played so far
  const colSum = new Array(C).fill(0); // column j's total against the rows played so far
  let r = 0;
  let c = 0;
  let best = -Infinity;
  for (let i = 0; i < R; i++) {
    let s = 0;
    for (let j = 0; j < C; j++) s += V[i][j];
    if (s > best) { best = s; r = i; }
  }
  best = Infinity;
  for (let j = 0; j < C; j++) {
    let s = 0;
    for (let i = 0; i < R; i++) s += V[i][j];
    if (s < best) { best = s; c = j; }
  }
  for (let round = 0; round < FP_ROUNDS; round++) {
    rowCount[r]++;
    colCount[c]++;
    for (let i = 0; i < R; i++) rowSum[i] += V[i][c];
    for (let j = 0; j < C; j++) colSum[j] += V[r][j];
    let nr = 0;
    for (let i = 1; i < R; i++) if (rowSum[i] > rowSum[nr]) nr = i;
    let nc = 0;
    for (let j = 1; j < C; j++) if (colSum[j] < colSum[nc]) nc = j;
    r = nr;
    c = nc;
  }
  let upper = -Infinity;
  for (let i = 0; i < R; i++) if (rowSum[i] > upper) upper = rowSum[i];
  let lower = Infinity;
  for (let j = 0; j < C; j++) if (colSum[j] < lower) lower = colSum[j];
  return {
    value: (upper + lower) / (2 * FP_ROUNDS),
    rowWeights: rowCount.map(n => n / FP_ROUNDS),
    colWeights: colCount.map(n => n / FP_ROUNDS)
  };
}

// createDrafter(scorer, { banSamples, allHeroes }) -> { pick(state, rng), ban(state, rng) }
// scorer: createTeamScorer's result (bestOrders is used). allHeroes: every hero name that can be dealt.
function createDrafter(scorer, { banSamples = 24, allHeroes = [] } = {}) {
  const pool = sorted([...new Set(allHeroes)]);

  // value(mine, theirs, myHand, theirHand, memo) -> my chance with both sides playing the rest of the draft well
  function value(mine, theirs, myHand, theirHand, memo) {
    if (mine.length >= TEAM && theirs.length >= TEAM) return scorer.bestOrders(mine, theirs).value;
    return node(sorted(mine), sorted(theirs), sorted(myHand), sorted(theirHand), memo).value;
  }

  // One round's matrix game, memoised on the four sorted lists. Rows are my cards, columns theirs, in name order.
  function node(mine, theirs, myHand, theirHand, memo) {
    const key = `${mine.join(',')}|${theirs.join(',')}|${myHand.join(',')}|${theirHand.join(',')}`;
    const hit = memo.get(key);
    if (hit) return hit;
    if (myHand.length === 0 || theirHand.length === 0) {
      throw new Error(`drafter: a hand ran out before the teams were full (${key})`);
    }
    const V = myHand.map(m => theirHand.map(t =>
      value([...mine, m], [...theirs, t], without(theirHand, t), without(myHand, m), memo)));
    const solved = solveMatrix(V);
    const out = { ...solved, matrix: V, rows: myHand, cols: theirHand };
    memo.set(key, out);
    return out;
  }

  const rowMean = row => row.reduce((s, v) => s + v, 0) / row.length;

  // pick({ mine, theirs, myHand, theirHand }) -> { card, value, weights: { [card]: share }, rows: { [card]:
  // average row value } }. The card with the largest weight in my mix at the root; ties: the higher average row
  // value, then name order. rng is not used (the search has no randomness).
  function pick(state) {
    const memo = new Map();
    const root = node(sorted(state.mine || []), sorted(state.theirs || []), sorted(state.myHand),
      sorted(state.theirHand), memo);
    const weights = {};
    const rows = {};
    root.rows.forEach((card, i) => {
      weights[card] = root.rowWeights[i];
      rows[card] = rowMean(root.matrix[i]);
    });
    const ranked = root.rows.slice().sort((a, b) => weights[b] - weights[a] || rows[b] - rows[a] || byName(a, b));
    return { card: ranked[0], value: root.value, weights, rows };
  }

  // ban({ hand }, rng) -> { card, value, means: { [card]: mean } }. After both ban, the hands swap: I pick next
  // from the opponent's hand less its ban (unknown: banSamples hands of SAMPLE_HAND names drawn with rng from the
  // heroes not in my hand), the opponent from my hand less my ban. The ban with the highest mean value over the
  // samples (the same samples for every ban; ties: name order).
  function ban(state, rng) {
    const hand = sorted(state.hand);
    const others = pool.filter(n => !hand.includes(n));
    const size = Math.min(SAMPLE_HAND, others.length);
    const samples = [];
    for (let s = 0; s < banSamples; s++) {
      const deck = others.slice();
      for (let i = 0; i < size; i++) {
        const j = i + Math.floor(rng() * (deck.length - i));
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
      samples.push(deck.slice(0, size));
    }
    const memo = new Map();
    const means = {};
    let card = null;
    for (const b of hand) {
      const left = without(hand, b);
      let sum = 0;
      for (const sample of samples) sum += value([], [], sample, left, memo);
      means[b] = samples.length > 0 ? sum / samples.length : 0;
      if (card === null || means[b] > means[card]) card = b;
    }
    return { card, value: card === null ? 0 : means[card], means };
  }

  return { pick, ban };
}

module.exports = { createDrafter, solveMatrix, FP_ROUNDS };
