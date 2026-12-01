// The look-ahead brain (brain module: no Node-only features). Spec "Look-ahead" and "Strength dial".
// A battle decision tries each candidate on copies of the board, lets the fast policy play both sides to the
// end, and keeps the candidate with the best average, splitting the tries in rounds that drop the worse half
// ("sequential halving"). Every candidate faces the same seeds within a round. Draft, order and go-first come
// in Task 6.
const GameManager = require('../gameManager');
const { setRandomSource } = require('../utils');
const { createRng, nextSeed } = require('./rng');
const { copyGame, loadInto } = require('./copyGame');
const { listCandidates, playMove, autoEndIfIdle } = require('./moves');
const { playout } = require('./policies');

// Named strength levels (spec anchors 1 / 5 / 10; the dial run measures what each is worth).
// earlyStop / cutoff are the speed fallbacks, off unless set. Speed runs 2026-12-01 (11 workers, tries spent
// in full): level 10 at 0.26 games/s without earlyStop, 0.29 with it, short of 0.5; earlyStop kept (47.5% ±5.4
// v without); cutoff 8 (33.3%) and 128 tries (40.3%, measured before the budget fix) were weaker, so level 10
// stays at 256 tries (spec: strength first).
const DIAL_LEVELS = {
  1: { tries: 4, slip: 0.4 },
  2: { tries: 6, slip: 0.33 },
  3: { tries: 8, slip: 0.27 },
  4: { tries: 16, slip: 0.2 },
  5: { tries: 32, slip: 0.15 },
  6: { tries: 48, slip: 0.1 },
  7: { tries: 64, slip: 0.06 },
  8: { tries: 96, slip: 0.03 },
  9: { tries: 128, slip: 0.01 },
  10: { tries: 256, slip: 0, earlyStop: true }
};
const FULL = DIAL_LEVELS[10];

// A slip leans toward candidates that scored almost as well as the best: weight exp(-(best - mean) / SLIP_SCALE)
const SLIP_SCALE = 0.05;
// earlyStop: the leader is clearly ahead when its mean beats the second's by this much, both with enough tries
const EARLY_MARGIN = 0.25;
const EARLY_MIN_TRIES = 16;

const meanOf = row => (row.tries > 0 ? row.score / row.tries : 0);

// Best mean first; equal means keep the candidates' list order
function byMean(rows) {
  return rows.slice().sort((a, b) => meanOf(b) - meanOf(a) || a.order - b.order);
}

// createBrain({ heroes, tables }) -> { decide(board, side, dial, rng) -> Move, stats, resetStats() }
// `tables` (hero and pair win rates) are for the draft, which Task 6 adds.
function createBrain({ heroes, tables } = {}) {
  const scratch = new GameManager(JSON.parse(JSON.stringify(heroes)), null);
  scratch.recordBattleLog = false;
  const stats = { decisions: 0, tries: 0, tryErrors: 0, refusedCandidates: 0 };

  function resetStats() {
    stats.decisions = 0;
    stats.tries = 0;
    stats.tryErrors = 0;
    stats.refusedCandidates = 0;
  }

  // One try: play `row.move` on a fresh copy of `root` with dice seed `seed`, then playout. Returns false when
  // the engine refused the move (the candidate is dropped), true otherwise (row scored: a throw scores 0).
  function tryOnce(root, side, row, seed, dial) {
    stats.tries++;
    const prev = setRandomSource(createRng(seed));
    try {
      const copy = loadInto(scratch, copyGame(root));
      const result = playMove(scratch, copy, side, row.move);
      if (!result || !result.success) return false;
      autoEndIfIdle(scratch, copy);
      row.score += playout(scratch, copy, side, createRng((seed ^ 0xa5a5a5a5) >>> 0), { cutoff: dial.cutoff });
    } catch (err) {
      stats.tryErrors++;
    } finally {
      setRandomSource(prev);
    }
    row.tries++;
    return true;
  }

  function decideBattle(board, side, dial, rng) {
    // Candidates are listed on a copy: listing can move the turn past fallen heroes, and the board stays untouched
    const root = loadInto(scratch, copyGame(board));
    const candidates = listCandidates(scratch, root, side);
    if (candidates.length === 0) throw new Error(`brain: no candidates for seat ${side}`);
    if (candidates.length === 1) return candidates[0];

    // The budget: every try counts, the probes and refused attempts included. Without earlyStop, and with
    // dial.tries >= K (listed candidates), a decision spends more than dial.tries - S tries and at most
    // dial.tries (S = candidates left after the probe): each round's share is what is left over the rounds
    // still to come, and the last round spends all but fewer than its candidate count. Low dials still give
    // every candidate its probe try, so a dial under K spends exactly K (accepted overspend).
    const rows = candidates.map((move, order) => ({ move, order, score: 0, tries: 0, refused: false }));
    // Probe: one shared seed for every candidate drops the ones the engine refuses (a refusal costs no
    // playout); the probe is each standing candidate's first scored try.
    const probe = nextSeed(rng);
    for (const row of rows) {
      if (!tryOnce(root, side, row, probe, dial)) {
        row.refused = true;
        stats.refusedCandidates++;
      }
    }
    let left = dial.tries - rows.length;
    let alive = byMean(rows.filter(row => !row.refused));
    const rounds = alive.length > 1 ? Math.ceil(Math.log2(alive.length)) : 0;
    for (let round = 0; round < rounds && alive.length > 1 && left >= alive.length; round++) {
      // Every alive candidate gets the same seeds, so means stay over equal seed sets
      const per = Math.max(1, Math.floor(left / ((rounds - round) * alive.length)));
      const seeds = Array.from({ length: per }, () => nextSeed(rng));
      for (const row of alive) {
        for (const seed of seeds) {
          // Not expected after the probe (the move is played first, on the same state), but it drops it too
          if (!tryOnce(root, side, row, seed, dial)) {
            row.refused = true;
            stats.refusedCandidates++;
            break;
          }
        }
      }
      left -= per * alive.length;
      alive = byMean(alive.filter(row => !row.refused));
      if (dial.earlyStop && alive.length > 1) {
        const [lead, second] = alive;
        if (lead.tries >= EARLY_MIN_TRIES && second.tries >= EARLY_MIN_TRIES &&
          meanOf(lead) - meanOf(second) > EARLY_MARGIN) {
          alive = [lead];
          break;
        }
      }
      alive = alive.slice(0, Math.ceil(alive.length / 2));
    }

    const scored = rows.filter(row => !row.refused && row.tries > 0);
    if (alive.length === 0) {
      // Every candidate was refused on the copies: End turn is the move the game falls back to anyway
      return candidates.find(c => c.type === 'endTurn') || candidates[0];
    }
    const best = byMean(alive)[0];
    const others = scored.filter(row => row !== best);
    if (dial.slip > 0 && others.length > 0 && rng() < dial.slip) {
      const top = meanOf(best);
      const weights = others.map(row => Math.exp(-(top - meanOf(row)) / SLIP_SCALE));
      let pick = rng() * weights.reduce((sum, w) => sum + w, 0);
      for (let i = 0; i < others.length; i++) {
        pick -= weights[i];
        if (pick < 0) return others[i].move;
      }
      return others[others.length - 1].move;
    }
    return best.move;
  }

  // decide(board, side, dial, rng) -> Move. `board` is never changed; `rng` is the seat's bot stream.
  function decide(board, side, dial, rng) {
    const { log, warn } = console;
    console.log = () => {};
    console.warn = () => {};
    // Listing on the copy runs under its own source, so the real game's dice stream is never drawn from
    const prev = setRandomSource(createRng(nextSeed(rng)));
    try {
      stats.decisions++;
      if (board.phase !== 'battle') throw new Error(`brain: phase ${board.phase} is not supported yet`);
      return decideBattle(board, side, dial, rng);
    } finally {
      setRandomSource(prev);
      scratch.games.clear();
      scratch.playerGameMap.clear();
      console.log = log;
      console.warn = warn;
    }
  }

  return { decide, stats, resetStats };
}

module.exports = { DIAL_LEVELS, FULL, createBrain };
