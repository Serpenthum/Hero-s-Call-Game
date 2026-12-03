// The judge brain (brain module: no Node-only features). Self-taught bot, Task 3; spec "The judge brain".
// A battle decision searches like brain.js decideBattle (probe on one shared seed, then halving rounds, earlyStop,
// slip), but a try is scored by a learned judge (judge.js) instead of a playout to the end: the move is played on
// a copy under the try's dice seed, then by dial.depth
//   'move'  the position is judged right away,
//   'turn'  random legal moves are played until the turn passes, then it is judged,
//   'reply' the same through the opponent's turn too.
// A game that ended on the copy scores 1 / 0.5 / 0, the turn cap 0.5. No quick routine, no playout, no typed-in
// strategy: the random moves are uniform over the legal ones.
// dial.explore: with this chance the move is a uniformly random candidate (of those the engine takes), no search
// (self-play only); the last
// decision's choice shows in stats.lastExplored, the Move itself stays as the engine knows it.
// Draft, setup and initiative (ban, pick, order, goFirst): a uniformly random candidate for now (Task 6).
const GameManager = require('../gameManager');
const { setRandomSource } = require('../utils');
const { createRng, nextSeed } = require('./rng');
const { copyGame, loadInto } = require('./copyGame');
const { TURN_CAP, listCandidates, playMove, autoEndIfIdle, turnsOf, sideToAct } = require('./moves');

// Same settings as brain.js: a slip leans toward candidates that scored almost as well as the best; earlyStop
// keeps the leader when its mean beats the second's by EARLY_MARGIN, both with EARLY_MIN_TRIES tries
const SLIP_SCALE = 0.05;
const EARLY_MARGIN = 0.25;
const EARLY_MIN_TRIES = 16;
// Turns played on a copy after the move: 'move' none, 'turn' to the end of this turn, 'reply' through the next
const DEPTH_TURNS = { move: 0, turn: 1, reply: 2 };
const BEFORE_BATTLE = ['draft', 'setup', 'initiative'];

const meanOf = row => (row.tries > 0 ? row.score / row.tries : 0);
const pickOne = (items, rng) => items[Math.floor(rng() * items.length)];

// Best mean first; equal means keep the candidates' list order
function byMean(rows) {
  return rows.slice().sort((a, b) => meanOf(b) - meanOf(a) || a.order - b.order);
}

// judgeOf(judges, name) -> the Judge, or null. `judges` is a plain object or a Map.
function judgeOf(judges, name) {
  if (!judges) return null;
  if (judges instanceof Map) return judges.get(name) || null;
  return Object.prototype.hasOwnProperty.call(judges, name) ? judges[name] : null;
}

// createJudgeBrain({ heroes, judges }) -> { decide(board, side, dial, rng) -> Move, stats, resetStats() }
// `judges`: name -> Judge (judge.js createJudge; only value(game, side) is used). dial: { judge: name, tries, depth
// ('move' default), slip, explore, earlyStop }.
function createJudgeBrain({ heroes, judges } = {}) {
  const scratch = new GameManager(JSON.parse(JSON.stringify(heroes)), null);
  scratch.recordBattleLog = false;
  const stats = { decisions: 0, tries: 0, tryErrors: 0, refusedCandidates: 0, lastExplored: false };

  function resetStats() {
    stats.decisions = 0;
    stats.tries = 0;
    stats.tryErrors = 0;
    stats.refusedCandidates = 0;
    stats.lastExplored = false;
  }

  // Every auto end-turn the server would run (each new turn may start idle)
  function settle(game) {
    while (game.phase === 'battle' && turnsOf(game) < TURN_CAP && autoEndIfIdle(scratch, game)) { /* next turn */ }
  }

  // Uniform random legal moves for whoever acts, until turn number `until` (turnsOf) has started, the game ended
  // or the turn cap. A refused move is dropped from that step's list and another is drawn.
  function playRandomUntil(game, until, rng) {
    for (;;) {
      settle(game);
      if (game.phase !== 'battle' || turnsOf(game) >= until || turnsOf(game) >= TURN_CAP) return;
      const seat = sideToAct(scratch, game);
      if (seat === null) throw new Error(`judgeBrain: no side to act in phase ${game.phase}`);
      let candidates = listCandidates(scratch, game, seat);
      let accepted = false;
      while (candidates.length > 0) {
        const move = pickOne(candidates, rng);
        const result = playMove(scratch, game, seat, move);
        if (result && result.success) { accepted = true; break; }
        candidates = candidates.filter(c => c !== move);
      }
      if (!accepted) throw new Error(`judgeBrain: every move refused in phase ${game.phase}`);
    }
  }

  // The score of `game` for `side`: 1 / 0.5 / 0 when it ended, 0.5 at the turn cap, else the judge's value
  function scoreOf(game, side, judge) {
    if (game.phase === 'ended') {
      if (game.winner === 'TIE') return 0.5;
      return game.winner === game.players[side].id ? 1 : 0;
    }
    if (turnsOf(game) >= TURN_CAP) return 0.5;
    return judge.value(game, side);
  }

  // One try: play `row.move` on a fresh copy of `root` with dice seed `seed`, the depth's random moves, then the
  // score. Returns false when the engine refused the move (the candidate is dropped), true otherwise (row scored:
  // a throw scores 0).
  function tryOnce(root, side, row, seed, judge, turns) {
    stats.tries++;
    const prev = setRandomSource(createRng(seed));
    try {
      const copy = loadInto(scratch, copyGame(root));
      const start = turnsOf(copy);
      const result = playMove(scratch, copy, side, row.move);
      if (!result || !result.success) return false;
      settle(copy);
      if (turns > 0) playRandomUntil(copy, start + turns, createRng((seed ^ 0xa5a5a5a5) >>> 0));
      row.score += scoreOf(copy, side, judge);
    } catch (err) {
      stats.tryErrors++;
    } finally {
      setRandomSource(prev);
    }
    row.tries++;
    return true;
  }

  // explorePick(root, side, candidates, rng) -> a candidate drawn uniformly from those the engine takes on a copy
  // (a refused move would end the real turn instead: play.js). Drawn one at a time, a refused one dropped. Every
  // candidate refused: End turn, as decideBattle.
  function explorePick(root, side, candidates, rng) {
    let left = candidates.slice();
    const seed = nextSeed(rng);
    while (left.length > 0) {
      const move = pickOne(left, rng);
      const prev = setRandomSource(createRng(seed));
      let taken = false;
      try {
        const result = playMove(scratch, loadInto(scratch, copyGame(root)), side, move);
        taken = !!(result && result.success);
      } catch (err) {
        taken = false;
      } finally {
        setRandomSource(prev);
      }
      if (taken) return move;
      left = left.filter(c => c !== move);
    }
    return candidates.find(c => c.type === 'endTurn') || candidates[0];
  }

  function decideBattle(board, side, dial, rng, judge) {
    // Candidates are listed on a copy: listing can move the turn past fallen heroes, and the board stays untouched
    const root = loadInto(scratch, copyGame(board));
    const candidates = listCandidates(scratch, root, side);
    if (candidates.length === 0) throw new Error(`judgeBrain: no candidates for seat ${side}`);
    if (candidates.length === 1) return candidates[0];
    if (dial.explore > 0 && rng() < dial.explore) {
      stats.lastExplored = true;
      return explorePick(root, side, candidates, rng);
    }
    const depth = dial.depth === undefined ? 'move' : dial.depth;
    if (!Object.prototype.hasOwnProperty.call(DEPTH_TURNS, depth)) {
      throw new Error(`judgeBrain: depth must be 'move', 'turn' or 'reply', got '${depth}'`);
    }
    const turns = DEPTH_TURNS[depth];

    // The budget, as brain.js: every try counts, the probes and refused attempts included
    const rows = candidates.map((move, order) => ({ move, order, score: 0, tries: 0, refused: false }));
    // Probe: one shared seed for every candidate drops the ones the engine refuses
    const probe = nextSeed(rng);
    for (const row of rows) {
      if (!tryOnce(root, side, row, probe, judge, turns)) {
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
          if (!tryOnce(root, side, row, seed, judge, turns)) {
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

    if (alive.length === 0) {
      // Every candidate was refused on the copies: End turn is the move the game falls back to anyway
      return candidates.find(c => c.type === 'endTurn') || candidates[0];
    }
    const scored = rows.filter(row => !row.refused && row.tries > 0);
    const best = byMean(alive)[0];
    const others = scored.filter(row => row !== best);
    if (dial.slip > 0 && others.length > 0 && rng() < dial.slip) {
      const top = Math.max(...scored.map(meanOf));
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

  // Ban, pick, attack order and go-first: a uniformly random candidate (Task 6 gives these a judge too).
  // Listing these moves only reads the board, so it lists on the board itself.
  function randomBeforeBattle(board, side, rng) {
    const candidates = listCandidates(scratch, board, side);
    if (candidates.length === 0) throw new Error(`judgeBrain: no candidates for seat ${side} in phase ${board.phase}`);
    return pickOne(candidates, rng);
  }

  // decide(board, side, dial, rng) -> Move. `board` is never changed; `rng` is the seat's bot stream.
  function decide(board, side, dial, rng) {
    const judge = judgeOf(judges, dial && dial.judge);
    if (!judge) throw new Error(`brain: no judge model '${dial && dial.judge}'`);
    const { log, warn } = console;
    console.log = () => {};
    console.warn = () => {};
    // Listing on the copy runs under its own source, so the real game's dice stream is never drawn from
    const prev = setRandomSource(createRng(nextSeed(rng)));
    try {
      stats.decisions++;
      stats.lastExplored = false;
      if (BEFORE_BATTLE.includes(board.phase)) return randomBeforeBattle(board, side, rng);
      if (board.phase !== 'battle') throw new Error(`judgeBrain: nothing to decide in phase ${board.phase}`);
      return decideBattle(board, side, dial, rng, judge);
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

module.exports = { createJudgeBrain, judgeOf, DEPTH_TURNS };
