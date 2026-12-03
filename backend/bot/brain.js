// The look-ahead brain (brain module: no Node-only features). Spec "Look-ahead" and "Strength dial".
// A battle decision tries each candidate on copies of the board, lets the fast policy play both sides to the
// end, and keeps the candidate with the best average, splitting the tries in rounds that drop the worse half
// ("sequential halving"); a close call goes to the quick routine's move (leanChoice). Every candidate faces the
// same seeds within a round. With dial.play.lines (bot v2, an experiment) the candidates are whole-turn lines
// (moves.js turnLines) and the decision is the first move of the best line: the brain thinks again after it.
// With dial.play.bind 'special' (bot v2 Task 4b) the special-timing rule (danger.js specialPlan) narrows the
// candidates before the search, so the look-ahead can't overrule it (bindSpecial).
// Before the battle (spec "Draft, order and go-first"): ban and picks from the hero and pair win rates in
// `tables`; attack order and go-first from quick games on copies. With dial.drafter 'team' (bot v2) and a team
// model, ban and picks come from the team drafter (drafter.js) instead.
const GameManager = require('../gameManager');
const { setRandomSource } = require('../utils');
const { createRng, nextSeed } = require('./rng');
const { copyGame, loadInto } = require('./copyGame');
const { permutations, listCandidates, playMove, autoEndIfIdle, moveKey, turnLines, playLine } = require('./moves');
const { playout, quickRoutine } = require('./policies');
const { specialPlan, specialLeadsTurn } = require('./danger');
const { createTeamScorer } = require('./teamScore');
const { createDrafter } = require('./drafter');
const { createJudgeBrain, judgeOf } = require('./judgeBrain');

// Named strength levels (spec anchors 1 / 5 / 10; the dial run measures what each is worth).
// earlyStop / cutoff are the speed fallbacks, off unless set. `play` (bot v2) holds the quick routine's play
// options (policies.js), used in every playout and in leanChoice's routine move; absent or {} is the v1 routine.
// Its keys lines and bind are the brain's own (decideBattle); the routine ignores them.
// Speed runs 2026-12-01 (11 workers, tries spent in full): level 10 at 0.26 games/s without earlyStop, 0.29
// with it, short of 0.5; earlyStop kept (47.5% ±5.4 v without); cutoff 8 (33.3%) and 128 tries (40.3%, measured
// before the budget fix) were weaker, so level 10 stays at 256 tries (spec: strength first).
// V2_PLAY: the play set kept by the keep-or-drop runs 2026-12-02 (each option against the old play, 800 games at
// 128 tries: focus 49.9%, ally 53.4%, special 53.1%, lines 48.6% so lines is off; focus+ally+special 51.0% on
// 1,600 games). 128 tries scored 46.8% against 256, so 256 stays. V2_PLAY is no level's default (see below).
// V1_FULL is the bot before v2 (no play key: the v1 routine).
const V2_PLAY = Object.freeze({ focus: 'danger', ally: 'best', special: 'timed' });
const V1_FULL = { tries: 256, slip: 0, earlyStop: true };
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
  10: { ...V1_FULL }
};
// The old play: the v2 set was measured not better (proof run 2026-12-02, see README) and is off by the owner's decision
const FULL = DIAL_LEVELS[10];

// A slip leans toward candidates that scored almost as well as the best: weight exp(-(top - mean) / SLIP_SCALE),
// top = the best mean of any scored candidate
const SLIP_SCALE = 0.05;
// earlyStop: the leader is clearly ahead when its mean beats the second's by this much, both with enough tries
const EARLY_MARGIN = 0.25;
const EARLY_MIN_TRIES = 16;
// Lean on the quick routine where the tries can't tell moves apart (a sanity run 2026-12-01 had FULL at 62.9% v
// the tutorial policy, short of 75%; on paired seeds these two rules took it from 61.0% to 71.0%, see leanChoice):
// End turn or Return control with another move still listed must lead the best other move by END_MARGIN, and
// any move must lead the quick routine's own choice by ROUTINE_MARGIN
const END_MARGIN = 0.1;
const ROUTINE_MARGIN = 0.05;
// Attack order: quick games per (my order, opponent's order) cell, every cell on the same seed list
const ORDER_GAMES_PER_CELL = 30;
// Go first or second: quick games each way, both ways on the same seed list
const GO_FIRST_GAMES = 200;
// A pair's bonus counts only with this many games behind it
const PAIR_MIN_GAMES = 150;
const BEFORE_BATTLE = ['draft', 'setup', 'initiative'];

const meanOf = row => (row.tries > 0 ? row.score / row.tries : 0);

// Best mean first; equal means keep the candidates' list order
function byMean(rows) {
  return rows.slice().sort((a, b) => meanOf(b) - meanOf(a) || a.order - b.order);
}

// Ending moves: End turn, and Return control (it ends the Hacker's turn of control)
const isEnding = row => row.move.type === 'endTurn' || row.move.type === 'returnControl';

// leanChoice(best, scored, routineMove) -> the row to play. `best` has the best mean among the candidates still in
// the running, `scored` is every candidate row with a scored try, `routineMove` the quick routine's choice (or
// null). A row is only switched to if it has at least half of best's tries (every row still in the running at the
// end has as many), so a mean from a handful of tries never decides. Rules, in order:
// 1. best is an ending move: the best-mean non-ending row takes over unless best leads it by END_MARGIN.
// 2. Only if rule 1 did not switch: the routine's row takes over unless the pick leads it by ROUTINE_MARGIN; it
//    never switches to an ending move while a non-ending row is scored.
// Noise in the tries made the brain end about one turn in ten with an attack or ability still unused, and change
// focus or move order on gaps of a few hundredths.
function leanChoice(best, scored, routineMove) {
  const eligible = row => row.tries * 2 >= best.tries;
  if (isEnding(best)) {
    const action = byMean(scored.filter(row => !isEnding(row) && eligible(row)))[0];
    if (action && meanOf(best) - meanOf(action) < END_MARGIN) return action;
  }
  if (routineMove) {
    const key = moveKey(routineMove);
    const routine = scored.find(row => moveKey(row.move) === key);
    const endsEarly = routine && isEnding(routine) && scored.some(row => !isEnding(row));
    if (routine && routine !== best && eligible(routine) && !endsEarly &&
      meanOf(best) - meanOf(routine) < ROUTINE_MARGIN) return routine;
  }
  return best;
}

// firstMoveRows(winner, scored) -> one line row per first move: the winning line for its own first move; for
// each other first move the best-mean line among those with at least half the winner's tries (the rows
// leanChoice may switch to), else its best-mean line. A line's score counts for its first move. List order kept.
function firstMoveRows(winner, scored) {
  const groups = new Map();
  for (const row of scored) {
    const key = moveKey(row.move);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const winnerKey = moveKey(winner.move);
  const out = [];
  for (const [key, group] of groups) {
    if (key === winnerKey) {
      out.push(winner);
      continue;
    }
    const eligible = group.filter(row => row.tries * 2 >= winner.tries);
    out.push(byMean(eligible.length > 0 ? eligible : group)[0]);
  }
  return out.sort((a, b) => a.order - b.order);
}

// bindSpecial(gm, game, side, candidates) -> the candidates the special-timing rule allows (dial.play.bind
// 'special'). A run with the look-ahead free to choose had a self-destruct used at 13.5 health of 22 and a
// heal-all before its hero's ability and attack in only 24% of its uses; the owner wants the rule kept.
// 'no' or 'later': the special is dropped (offered again at the turn's next decision). 'now' for a special the
// rest of the turn builds on (specialLeadsTurn): ability and attack are dropped for this decision, so it comes
// before them (focus stays: the engine wants a focus first; ending moves stay). Any other 'now' (a self-destruct
// once attack and ability are spent, damage, other): nothing dropped, the look-ahead chooses. Draws no rng.
function bindSpecial(gm, game, side, candidates) {
  if (!candidates.some(c => c.type === 'special')) return candidates;
  const acting = gm.getActingHero(game);
  const plan = specialPlan(gm, game, side, acting, candidates);
  if (plan !== 'now') return candidates.filter(c => c.type !== 'special');
  if (!specialLeadsTurn(acting)) return candidates;
  // Trade-off: the look-ahead then only weighs the special against ending the turn (ability first is never tried)
  return candidates.filter(c => c.type !== 'ability' && c.type !== 'attack');
}

// Pair key in the tables: the two names sorted, joined by '|'
const pairKey = (a, b) => [a, b].sort().join('|');

// A shuffled copy, drawn from the seat's stream
function shuffled(items, rng) {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// createBrain({ heroes, tables, teamModel, roles }) -> { decide(board, side, dial, rng) -> Move, stats, resetStats() }
// `tables` = { codeVersion, date, games, heroes: { [name]: { winRate, games } }, pairs: { 'A|B': { winRate,
// games } } } (bot/tables.json), used by the ban and the picks. `teamModel` (bot/teamModel.json, or null) and
// `roles` (bot/roles.json) feed the team drafter; without a model that has weights the tables drafter runs.
// `judges` (name -> Judge, judge.js) serve any dial with a `judge` key: decide hands it to the judge brain
// (judgeBrain.js), whose counts are added to `stats`; stats.lastExplored says whether its last move was explored.
function createBrain({ heroes, tables, teamModel = null, roles = null, judges = null } = {}) {
  const hasWeights = !!(teamModel && teamModel.weights && typeof teamModel.weights === 'object' &&
    Object.keys(teamModel.weights).length > 0);
  // Every enabled hero can be dealt (the arena owns them all): the ban samples the hand to come from these
  const drafter = hasWeights
    ? createDrafter(createTeamScorer({ heroes, roles, model: teamModel }),
      { allHeroes: heroes.filter(h => h && h.disabled !== true).map(h => h.name) })
    : null;
  const heroRates = (tables && tables.heroes) || {};
  const pairRates = (tables && tables.pairs) || {};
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

  // One try: play `row.move` on a fresh copy of `root` with dice seed `seed`, then playout. Returns false when
  // the engine refused the move (the candidate is dropped), true otherwise (row scored: a throw scores 0).
  // A line row (`row.line`) plays its moves in order and stops at the first one the engine refuses: only a
  // refused first move drops the line, a later refusal is the dice of this copy (a line is a plan).
  function tryOnce(root, side, row, seed, dial) {
    stats.tries++;
    const prev = setRandomSource(createRng(seed));
    try {
      const copy = loadInto(scratch, copyGame(root));
      if (row.line) {
        if (playLine(scratch, copy, side, row.line) === 0) return false;
      } else {
        const result = playMove(scratch, copy, side, row.move);
        if (!result || !result.success) return false;
      }
      autoEndIfIdle(scratch, copy);
      row.score += playout(scratch, copy, side, createRng((seed ^ 0xa5a5a5a5) >>> 0),
        { cutoff: dial.cutoff, play: dial.play });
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
    let candidates = listCandidates(scratch, root, side);
    if (candidates.length === 0) throw new Error(`brain: no candidates for seat ${side}`);
    if (candidates.length === 1) return candidates[0];
    const lines = dial.play && dial.play.lines === true;
    // Bind: narrowed before any try or rng draw; the routine's move (leanChoice) comes from the narrowed list.
    // Not combined with lines (an experiment that is off): there the rows come from turnLines as before
    if (!lines && dial.play && dial.play.bind === 'special') {
      candidates = bindSpecial(scratch, root, side, candidates);
      if (candidates.length === 1) return candidates[0];
    }

    // The budget: every try counts, the probes and refused attempts included. Without earlyStop, and with
    // dial.tries >= K (listed candidates), a decision spends more than dial.tries - S tries and at most
    // dial.tries (S = candidates left after the probe): each round's share is what is left over the rounds
    // still to come, and the last round spends all but fewer than its candidate count. Low dials still give
    // every candidate its probe try, so a dial under K spends exactly K (accepted overspend).
    // Lines: a row per line, `move` its first move; the budget counts tries the same way
    const rows = lines
      ? turnLines(scratch, root, side)
        .map((line, order) => ({ move: line[0], line, order, score: 0, tries: 0, refused: false }))
      : candidates.map((move, order) => ({ move, order, score: 0, tries: 0, refused: false }));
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

    let scored = rows.filter(row => !row.refused && row.tries > 0);
    if (alive.length === 0) {
      // Every candidate was refused on the copies: End turn is the move the game falls back to anyway
      return candidates.find(c => c.type === 'endTurn') || candidates[0];
    }
    const routineMove = quickRoutine(scratch, root, side, candidates, rng, {}, dial.play);
    const winner = byMean(alive)[0];
    // Lines: one row per first move, so leanChoice and the slip choose between first moves
    if (lines) scored = firstMoveRows(winner, scored);
    const best = leanChoice(winner, scored, routineMove);
    const others = scored.filter(row => row !== best);
    if (dial.slip > 0 && others.length > 0 && rng() < dial.slip) {
      // From the top mean, which is not best's when leanChoice switched, so no weight goes over 1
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

  // A hero's win rate; a hero the tables don't hold counts 0.5
  const winRate = name => (heroRates[name] ? heroRates[name].winRate : 0.5);

  // How much better a pair did than its two heroes' own rates suggest; 0 under PAIR_MIN_GAMES games
  function pairBonus(a, b) {
    const pair = pairRates[pairKey(a, b)];
    if (!pair || !(pair.games >= PAIR_MIN_GAMES)) return 0;
    return pair.winRate - (winRate(a) + winRate(b)) / 2;
  }

  // The best-scoring card. The candidates are shuffled first, so equal scores are a random choice (with empty
  // tables every ban and pick is random, as the spec wants before the first report). A slip takes the 2nd or
  // 3rd best, equal chance, if they exist.
  function draftChoice(candidates, score, dial, rng) {
    const ranked = shuffled(candidates, rng)
      .map(move => ({ move, score: score(move.card) }))
      .sort((a, b) => b.score - a.score);
    if (dial && dial.slip > 0 && ranked.length > 1 && rng() < dial.slip) {
      const others = ranked.slice(1, 3);
      return others[Math.floor(rng() * others.length)].move;
    }
    return ranked[0].move;
  }

  // The team drafter's choice among `candidates` (ban or pick moves). ranked: the drafter's card first, then the
  // rest by score, higher first (ties: name order). A slip takes the 2nd or 3rd, equal chance, as draftChoice.
  function teamChoice(candidates, chosen, scores, dial, rng) {
    const rest = candidates.filter(move => move.card !== chosen)
      .sort((a, b) => scores[b.card] - scores[a.card] || (a.card < b.card ? -1 : a.card > b.card ? 1 : 0));
    const first = candidates.find(move => move.card === chosen);
    const ranked = first ? [first, ...rest] : rest;
    if (dial && dial.slip > 0 && ranked.length > 1 && rng() < dial.slip) {
      const others = ranked.slice(1, 3);
      return others[Math.floor(rng() * others.length)];
    }
    return ranked[0];
  }

  // Team drafter ban: from my hand (the ban candidates' cards); a slip ranks by the mean over the samples
  function teamBan(candidates, dial, rng) {
    const out = drafter.ban({ hand: candidates.map(move => move.card) }, rng);
    return teamChoice(candidates, out.card, out.means, dial, rng);
  }

  // Team drafter pick: both teams as the board shows them, my hand and the opponent's hand as the round began;
  // a slip ranks by the average row value at the root
  function teamPick(board, side, candidates, dial, rng) {
    const state = {
      mine: board.players[side].team.map(h => h.name),
      theirs: board.players[1 - side].team.map(h => h.name),
      myHand: board.players[side].draftCards.map(h => h.name),
      theirHand: board.draftKnown.theirHand
    };
    const out = drafter.pick(state, rng);
    return teamChoice(candidates, out.card, out.rows, dial, rng);
  }

  // The team drafter runs when the dial asks for it and there is a model; a pick also needs the opponent's hand
  const teamDrafts = dial => !!(drafter && dial && dial.drafter === 'team');
  const knowsTheirHand = board => !!(board.draftKnown && Array.isArray(board.draftKnown.theirHand) &&
    board.draftKnown.theirHand.length > 0);

  // Pick score: win rate + the mean pair bonus with the heroes already on my team
  function pickScore(board, side) {
    const mine = board.players[side].team.map(h => h.name);
    return card => winRate(card) +
      (mine.length > 0 ? mine.reduce((sum, name) => sum + pairBonus(card, name), 0) / mine.length : 0);
  }

  // One quick game on a copy of `board` under dice seed `seed`: `prepare()` makes the pre-battle moves on the
  // copy loaded in the scratch manager (false if the engine refused one), then the fast policy plays both
  // sides out with the play options `play`. Returns `side`'s score; a refusal or a throw scores 0 and counts as a
  // try error.
  function quickGame(board, side, seed, prepare, play) {
    stats.tries++;
    const prev = setRandomSource(createRng(seed));
    try {
      const copy = loadInto(scratch, copyGame(board));
      if (!prepare()) {
        stats.tryErrors++;
        return 0;
      }
      return playout(scratch, copy, side, createRng((seed ^ 0xa5a5a5a5) >>> 0), { play });
    } catch (err) {
      stats.tryErrors++;
      return 0;
    } finally {
      setRandomSource(prev);
    }
  }

  // Best mean first (equal means: list order); a slip takes the 2nd best
  function bestOrSecond(rows, dial, rng) {
    const ranked = byMean(rows);
    if (dial && dial.slip > 0 && ranked.length > 1 && rng() < dial.slip) return ranked[1].move;
    return ranked[0].move;
  }

  // Attack order: each of my orders against each of the opponent's, ORDER_GAMES_PER_CELL quick games a cell,
  // every cell on one seed list. The opponent's order is set first, then mine (which rolls initiative from the
  // copy's seed); the initiative winner goes first.
  function decideOrder(board, side, candidates, dial, rng) {
    const myId = board.players[side].id;
    const opponent = board.players[1 - side];
    const theirs = permutations(opponent.team.map(h => h.name));
    const seeds = Array.from({ length: ORDER_GAMES_PER_CELL }, () => nextSeed(rng));
    const rows = candidates.map((move, order) => {
      const row = { move, order, score: 0, tries: 0 };
      for (const names of theirs) {
        for (const seed of seeds) {
          row.score += quickGame(board, side, seed, () => {
            if (!scratch.setAttackOrder(opponent.id, names).success) return false;
            const set = scratch.setAttackOrder(myId, move.names);
            if (!set.success || !set.initiative) return false;
            return scratch.chooseTurnOrder(set.initiative.winner, true).success;
          }, dial && dial.play);
          row.tries++;
        }
      }
      return row;
    });
    return bestOrSecond(rows, dial, rng);
  }

  // Go first or second: GO_FIRST_GAMES quick games each way from chooseTurnOrder, both ways on one seed list.
  // A slip flips the choice.
  function decideGoFirst(board, side, candidates, dial, rng) {
    const myId = board.players[side].id;
    const seeds = Array.from({ length: GO_FIRST_GAMES }, () => nextSeed(rng));
    const rows = candidates.map((move, order) => {
      const row = { move, order, score: 0, tries: 0 };
      for (const seed of seeds) {
        row.score += quickGame(board, side, seed, () => scratch.chooseTurnOrder(myId, move.value).success,
          dial && dial.play);
        row.tries++;
      }
      return row;
    });
    return bestOrSecond(rows, dial, rng);
  }

  // Draft, setup and initiative. Listing these moves only reads the board, so it lists on the board itself.
  function decideBeforeBattle(board, side, dial, rng) {
    const candidates = listCandidates(scratch, board, side);
    if (candidates.length === 0) throw new Error(`brain: no candidates for seat ${side} in phase ${board.phase}`);
    if (candidates.length === 1) return candidates[0];
    switch (candidates[0].type) {
      case 'ban':
        if (teamDrafts(dial)) return teamBan(candidates, dial, rng);
        return draftChoice(candidates, winRate, dial, rng);
      case 'pick':
        if (teamDrafts(dial) && knowsTheirHand(board)) return teamPick(board, side, candidates, dial, rng);
        return draftChoice(candidates, pickScore(board, side), dial, rng);
      case 'order': return decideOrder(board, side, candidates, dial, rng);
      case 'goFirst': return decideGoFirst(board, side, candidates, dial, rng);
      default: throw new Error(`brain: unexpected ${candidates[0].type} move in phase ${board.phase}`);
    }
  }

  // The judge brain, made on the first judge dial
  let judgeBrain = null;

  // A judge dial: the judge brain decides; its counts for this decision go into stats
  function decideByJudge(board, side, dial, rng) {
    if (!judgeOf(judges, dial.judge)) throw new Error(`brain: no judge model '${dial.judge}'`);
    if (!judgeBrain) judgeBrain = createJudgeBrain({ heroes, judges });
    const js = judgeBrain.stats;
    const before = { decisions: js.decisions, tries: js.tries, tryErrors: js.tryErrors, refused: js.refusedCandidates };
    try {
      return judgeBrain.decide(board, side, dial, rng);
    } finally {
      stats.decisions += js.decisions - before.decisions;
      stats.tries += js.tries - before.tries;
      stats.tryErrors += js.tryErrors - before.tryErrors;
      stats.refusedCandidates += js.refusedCandidates - before.refused;
      stats.lastExplored = js.lastExplored;
    }
  }

  // decide(board, side, dial, rng) -> Move. `board` is never changed; `rng` is the seat's bot stream.
  function decide(board, side, dial, rng) {
    if (dial && dial.judge !== undefined) return decideByJudge(board, side, dial, rng);
    stats.lastExplored = false;
    const { log, warn } = console;
    console.log = () => {};
    console.warn = () => {};
    // Listing on the copy runs under its own source, so the real game's dice stream is never drawn from
    const prev = setRandomSource(createRng(nextSeed(rng)));
    try {
      stats.decisions++;
      if (BEFORE_BATTLE.includes(board.phase)) return decideBeforeBattle(board, side, dial, rng);
      if (board.phase !== 'battle') throw new Error(`brain: nothing to decide in phase ${board.phase}`);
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

module.exports = {
  DIAL_LEVELS, FULL, V1_FULL, V2_PLAY, ORDER_GAMES_PER_CELL, GO_FIRST_GAMES, PAIR_MIN_GAMES, END_MARGIN, ROUTINE_MARGIN, createBrain,
  leanChoice
};
