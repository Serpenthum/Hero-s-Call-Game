// Balance report maths (Node allowed). Only the margin so far; Task 7 adds the report itself.

// margin(units) -> the 95% margin of the mean of `units` (e.g. pair scores): 1.96 * sample sd / sqrt(n); 0 for n < 2
function margin(units) {
  const n = units.length;
  if (n < 2) return 0;
  const mean = units.reduce((sum, u) => sum + u, 0) / n;
  const variance = units.reduce((sum, u) => sum + (u - mean) ** 2, 0) / (n - 1);
  return 1.96 * Math.sqrt(variance) / Math.sqrt(n);
}

module.exports = { margin };
