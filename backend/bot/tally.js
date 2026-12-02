// Shared counting for the balance report and its sections (Node allowed). Spec "Margins": only `status: 'done'`
// games count; games 2k and 2k+1 (one pairNo) share their teams, so a pair is one unit, the mean of its finished
// games' scores (win 1, tie 0.5, loss 0) from the view being measured.

// margin(units) -> the 95% margin of the mean of `units` (e.g. pair scores): 1.96 * sample sd / sqrt(n); 0 for n < 2
function margin(units) {
  const n = units.length;
  if (n < 2) return 0;
  const mean = units.reduce((sum, u) => sum + u, 0) / n;
  const variance = units.reduce((sum, u) => sum + (u - mean) ** 2, 0) / (n - 1);
  return 1.96 * Math.sqrt(variance) / Math.sqrt(n);
}

const average = list => (list.length ? list.reduce((sum, x) => sum + x, 0) / list.length : 0);

const isFinished = r => r.status === 'done' && (r.winner === 0 || r.winner === 1 || r.winner === 'tie');
// Score of `side` in a finished game: win 1, tie 0.5, loss 0
const scoreOf = (r, side) => (r.winner === 'tie' ? 0.5 : r.winner === side ? 1 : 0);
const pairKeyOf = r => `${r.run}|${r.match}|${r.pairNo != null ? r.pairNo : Math.floor(r.gameNo / 2)}`;

// Collects scores per thing measured, grouped by pair; units(thing) gives one mean per pair
function unitTally() {
  const things = new Map(); // thing -> Map(pairKey -> { sum, n })
  return {
    add(thing, pairKey, score) {
      if (!things.has(thing)) things.set(thing, new Map());
      const pairs = things.get(thing);
      const cell = pairs.get(pairKey) || { sum: 0, n: 0 };
      cell.sum += score;
      cell.n++;
      pairs.set(pairKey, cell);
    },
    things: () => [...things.keys()],
    units: thing => [...(things.get(thing) || new Map()).values()].map(c => c.sum / c.n)
  };
}

// verdictOf(winRate, m, units) -> { distance, withinMargin, verdict }: the hero table's wording. Under 2 units
// there is no margin to speak of, so nothing firm is said.
function verdictOf(winRate, m, units) {
  const distance = winRate - 0.5;
  const withinMargin = units < 2 || Math.abs(distance) <= m;
  return { distance, withinMargin, verdict: withinMargin ? 'even, within the margin' : distance > 0 ? 'too strong' : 'too weak' };
}

// rateOf(units) -> { winRate, margin, units, ...verdictOf }
function rateOf(units) {
  const winRate = average(units);
  const m = margin(units);
  return { winRate, margin: m, units: units.length, ...verdictOf(winRate, m, units.length) };
}

module.exports = { margin, average, isFinished, scoreOf, pairKeyOf, unitTally, verdictOf, rateOf };
