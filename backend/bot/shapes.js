// Team shapes for the balance report (Node allowed), spec 2026-12-01 "Team shapes section". Pure functions over the
// records of a report run (random teams, battle only). Rates and margins use pair units as the hero table does
// (tally.js), ties 0.5. Roles come from bot/roles.json; a hero not in it has the role 'none'.
const fs = require('fs');
const path = require('path');
const { isFinished, scoreOf, pairKeyOf, unitTally, rateOf, verdictOf } = require('./tally');

const ROLES = ['Tank', 'Support', 'Burst', 'AOE', 'Specialist', 'DPS'];
const NO_ROLE = 'none';
const ROLES_FILE = path.join(__dirname, 'roles.json');
const SHAPE_MIN_GAMES = 200; // team-games a shape needs to be shown (spec: my call)
const TEAMMATE_MIN_GAMES = 150; // games on each side (with / without) a hero-by-teammate-role cell needs
const RIDGE = 1; // the fair-rating fit's small pull towards 0, so the fit always has one answer
const FIT_MAX_STEPS = 50;

// loadRoles(file) -> { hero: role }; {} when the file is missing or unreadable
function loadRoles(file = ROLES_FILE) {
  try {
    const roles = JSON.parse(fs.readFileSync(file, 'utf8'));
    return roles && typeof roles === 'object' ? roles : {};
  } catch (err) {
    return {};
  }
}

const roleOf = (roles, hero) => (roles && ROLES.includes(roles[hero]) ? roles[hero] : NO_ROLE);
const roleRank = role => (ROLES.includes(role) ? ROLES.indexOf(role) : ROLES.length);

// shapeOf(roles, team) -> 'Tank + Support + Burst': the team's three roles in the ROLES order (order on the team
// ignored)
function shapeOf(roles, team) {
  return team.map(h => roleOf(roles, h)).sort((a, b) => roleRank(a) - roleRank(b) || (a < b ? -1 : a > b ? 1 : 0)).join(' + ');
}

// Every finished game's two team-sides: { team, score, pairKey }
function teamSides(records) {
  const out = [];
  for (const r of records) {
    if (!isFinished(r)) continue;
    const pairKey = pairKeyOf(r);
    [0, 1].forEach(side => {
      const team = (r.teams && r.teams[side]) || [];
      if (team.length) out.push({ team, score: scoreOf(r, side), pairKey });
    });
  }
  return out;
}

const byRate = (x, y) => y.winRate - x.winRate;

// roleSummary(records, roles) -> [{ role, winRate, margin, games, units, distance, withinMargin, verdict }]: all
// hero-games of the heroes in each role, best first. Role 'none' only when some hero has no role.
function roleSummary(records, roles) {
  const tally = unitTally();
  const games = {};
  for (const { team, score, pairKey } of teamSides(records)) {
    team.forEach(hero => {
      const role = roleOf(roles, hero);
      tally.add(role, pairKey, score);
      games[role] = (games[role] || 0) + 1;
    });
  }
  return tally.things().map(role => ({ role, ...rateOf(tally.units(role)), games: games[role] }))
    .sort((x, y) => byRate(x, y) || roleRank(x.role) - roleRank(y.role));
}

// shapeSummary(records, roles, minGames) -> { shown, tooFew, unseen, all }. all: one row per shape seen
// ({ shape, winRate, margin, games, units, verdict ... }, best first); shown: the rows with at least minGames
// team-games; tooFew: shapes seen with fewer; unseen: of the 56 shapes of six roles, those never dealt.
function shapeSummary(records, roles, minGames = SHAPE_MIN_GAMES) {
  const tally = unitTally();
  const games = {};
  for (const { team, score, pairKey } of teamSides(records)) {
    const shape = shapeOf(roles, team);
    tally.add(shape, pairKey, score);
    games[shape] = (games[shape] || 0) + 1;
  }
  const all = tally.things().map(shape => ({ shape, ...rateOf(tally.units(shape)), games: games[shape] }))
    .sort((x, y) => byRate(x, y) || (x.shape < y.shape ? -1 : 1));
  const shown = all.filter(s => s.games >= minGames);
  const seenOfSix = all.filter(s => !s.shape.includes(NO_ROLE)).length;
  return { shown, tooFew: all.length - shown.length, unseen: Math.max(0, 56 - seenOfSix), minGames, all };
}

// teammateRoles(records, roles, minGames) -> { grid, perHero }.
// grid[hero][role] = { with, without, gap, gapMargin, outside, enough }: the hero's rate when at least one
// teammate has the role, and when none has (each { winRate, margin, games, units }); gap = with - without; its
// margin is sqrt(m_with^2 + m_without^2); outside = |gap| > gapMargin; enough = both sides have minGames games.
// perHero: [{ hero, best, worst }] (rows of the grid with `role` added, among the cells with enough games; null
// when none), by hero name.
function teammateRoles(records, roles, minGames = TEAMMATE_MIN_GAMES) {
  const tally = unitTally();
  const games = {};
  const heroes = new Set();
  const usedRoles = new Set();
  for (const { team, score, pairKey } of teamSides(records)) {
    team.forEach(hero => {
      heroes.add(hero);
      const mates = new Set(team.filter(h => h !== hero).map(h => roleOf(roles, h)));
      mates.forEach(r => usedRoles.add(r));
      [...ROLES, NO_ROLE].forEach(role => {
        const key = `${hero}|${role}|${mates.has(role) ? 'with' : 'without'}`;
        tally.add(key, pairKey, score);
        games[key] = (games[key] || 0) + 1;
      });
    });
  }
  const roleList = [...ROLES, ...(usedRoles.has(NO_ROLE) ? [NO_ROLE] : [])];
  const cell = key => {
    const rate = rateOf(tally.units(key));
    return { winRate: rate.winRate, margin: rate.margin, games: games[key] || 0, units: rate.units };
  };
  const grid = {};
  const perHero = [];
  for (const hero of [...heroes].sort()) {
    grid[hero] = {};
    for (const role of roleList) {
      const w = cell(`${hero}|${role}|with`);
      const wo = cell(`${hero}|${role}|without`);
      const gap = w.winRate - wo.winRate;
      const gapMargin = Math.sqrt(w.margin ** 2 + wo.margin ** 2);
      const enough = w.games >= minGames && wo.games >= minGames;
      grid[hero][role] = { with: w, without: wo, gap, gapMargin, outside: enough && Math.abs(gap) > gapMargin, enough };
    }
    const ok = roleList.filter(role => grid[hero][role].enough).map(role => ({ role, ...grid[hero][role] }));
    const best = ok.length ? ok.reduce((a, b) => (b.gap > a.gap ? b : a)) : null;
    const worst = ok.length ? ok.reduce((a, b) => (b.gap < a.gap ? b : a)) : null;
    perHero.push({ hero, best, worst });
  }
  return { grid, perHero, minGames };
}

const sigmoid = x => 1 / (1 + Math.exp(-x));

// solve(A, b) -> x with A x = b (A symmetric positive definite, small): Gaussian elimination with partial pivoting
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r][n];
    for (let k = r + 1; k < n; k++) sum -= M[r][k] * x[k];
    x[r] = sum / M[r][r];
  }
  return x;
}

// fitStrengths(records, { ridge, maxSteps }) -> { strengths: { hero: s }, first, games, steps, converged }.
// The model: P(seat 0 wins) = sigmoid(sum of s over seat 0's heroes - sum over seat 1's + first * (+1 when seat 0
// went first, -1 when seat 1 did, 0 when unknown)). Fitted on every finished game (a tie counts half a win) by
// Newton steps on the log-loss plus ridge/2 * (every s^2 + first^2). Heroes in name order, games in the order
// given: the same records always give the same numbers. converged is false when the steps were still moving after
// maxSteps (the numbers are then the last step's, and the page shows a warning).
function fitStrengths(records, { ridge = RIDGE, maxSteps = FIT_MAX_STEPS } = {}) {
  const games = records.filter(r => isFinished(r) && r.teams && r.teams[0] && r.teams[0].length && r.teams[1] && r.teams[1].length);
  const heroes = [...new Set(games.flatMap(r => [...r.teams[0], ...r.teams[1]]))].sort();
  const index = new Map(heroes.map((h, i) => [h, i]));
  const n = heroes.length + 1; // the last parameter is the first-player term
  const rows = games.map(r => {
    const x = new Map();
    r.teams[0].forEach(h => x.set(index.get(h), (x.get(index.get(h)) || 0) + 1));
    r.teams[1].forEach(h => x.set(index.get(h), (x.get(index.get(h)) || 0) - 1));
    const firstSign = r.firstSide === 0 ? 1 : r.firstSide === 1 ? -1 : 0;
    if (firstSign) x.set(n - 1, firstSign);
    return { x: [...x.entries()].filter(([, v]) => v !== 0), y: scoreOf(r, 0) };
  });
  const theta = new Array(n).fill(0);
  let steps = 0;
  let converged = false;
  for (; steps < maxSteps; steps++) {
    const grad = theta.map(t => ridge * t);
    const H = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j) => (i === j ? ridge : 0)));
    for (const { x, y } of rows) {
      let z = 0;
      for (const [i, v] of x) z += theta[i] * v;
      const p = sigmoid(z);
      const w = p * (1 - p);
      for (const [i, vi] of x) {
        grad[i] += (p - y) * vi;
        for (const [j, vj] of x) H[i][j] += w * vi * vj;
      }
    }
    const step = solve(H, grad);
    let biggest = 0;
    step.forEach((d, i) => { theta[i] -= d; biggest = Math.max(biggest, Math.abs(d)); });
    if (biggest < 1e-10) { steps++; converged = true; break; }
  }
  const strengths = {};
  heroes.forEach((h, i) => { strengths[h] = theta[i]; });
  return { strengths, first: theta[n - 1], games: games.length, steps, converged };
}

// fairRatingOf(fit, hero) -> the fitted chance that the hero's team wins with average teammates against an average
// team, half the games going first (the mean of the two first-player cases). null for a hero the fit never saw.
function fairRatingOf(fit, hero) {
  if (!(hero in fit.strengths)) return null;
  const values = Object.values(fit.strengths);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const d = fit.strengths[hero] - mean;
  return (sigmoid(d + fit.first) + sigmoid(d - fit.first)) / 2;
}

// withFairRatings(heroes, fit) -> the hero table rows with fair (the fair rating), fairVerdict (the raw rate's
// margin used as "about ±") and fairFlag: true when fair and raw fall on different sides of a verdict line.
function withFairRatings(heroes, fit) {
  return heroes.map(h => {
    const fair = fairRatingOf(fit, h.name);
    if (fair === null) return { ...h, fair: null, fairVerdict: null, fairFlag: false };
    const fairVerdict = verdictOf(fair, h.margin, h.units).verdict;
    return { ...h, fair, fairVerdict, fairFlag: fairVerdict !== h.verdict };
  });
}

// teamStrength(fit, team) -> the sum of the team's fitted strengths (a hero the fit never saw counts 0)
const teamStrength = (fit, team) => (team || []).reduce((sum, h) => sum + (fit.strengths[h] || 0), 0);

module.exports = {
  ROLES, NO_ROLE, SHAPE_MIN_GAMES, TEAMMATE_MIN_GAMES, loadRoles, roleOf, shapeOf, roleSummary, shapeSummary,
  teammateRoles, fitStrengths, fairRatingOf, withFairRatings, teamStrength
};
