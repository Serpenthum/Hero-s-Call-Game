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
// Draft, setup and initiative (Task 6): every choice comes from startValue(teamA, teamB, firstSide), the judge's
// number for team A in the position at the start of a battle between the two ordered teams (built on the scratch
// manager as play.js setupBattle + beginBattle do, under a fixed dice seed). Attack order: my order with the best
// worst case over the opponent's six orders, averaged over who goes first. Go first: the better of the two starts.
// Ban and picks: the team drafter (drafter.js) with a scorer built on startValue; for speed the drafter samples
// BAN_SAMPLES hands in a ban and its scorer searches orders coarsely (see scorer). Start values are cached for the
// life of the brain, per judge. A slip works as in brain.js.
const GameManager = require('../gameManager');
const { setRandomSource } = require('../utils');
const { createRng, nextSeed } = require('./rng');
const { copyGame, loadInto } = require('./copyGame');
const { TURN_CAP, permutations, listCandidates, playMove, autoEndIfIdle, turnsOf, sideToAct } = require('./moves');
const { createDrafter } = require('./drafter');

// Same settings as brain.js: a slip leans toward candidates that scored almost as well as the best; earlyStop
// keeps the leader when its mean beats the second's by EARLY_MARGIN, both with EARLY_MIN_TRIES tries
const SLIP_SCALE = 0.05;
const EARLY_MARGIN = 0.25;
const EARLY_MIN_TRIES = 16;
// Turns played on a copy after the move: 'move' none, 'turn' to the end of this turn, 'reply' through the next
const DEPTH_TURNS = { move: 0, turn: 1, reply: 2 };
const BEFORE_BATTLE = ['draft', 'setup', 'initiative'];
// The dice seed every start position is built under, so startValue never depends on the seat's stream
const START_SEED = 0x5eed;
const START_GAME_ID = 'judge-start';
// Hands sampled for the opponent's next hand in a ban (drafter.js; the team drafter's default is 24). Speed round
// 2026-12-03: a ban must take at most 1.5 s with the random model.
const BAN_SAMPLES = 1;
// The equal-time budget against FULL on David's PC (Task 4, speed run 2026-12-03): tries per battle decision at
// each depth that take no longer than FULL (256 playout tries, earlyStop). Measured per decision on one thread,
// 'random' model, earlyStop on: FULL 253 ms; the judge at 256 tries move 69 ms, turn 76 ms, reply 86 ms (equal time
// 943 / 858 / 750 tries, rounded down to a power of two times 1 or 1.5). Checked: move 204 ms at 768, turn 225 ms
// at 768, reply 170 ms at 512, FULL 252 ms. Two runs before it gave the same three numbers.
const JUDGE_TRIES = Object.freeze({ move: 768, turn: 768, reply: 512 });
// Entries a cache of startValue or best orders may hold before it is emptied (about 200 bytes each)
const CACHE_CAP = 100000;

const meanOf = row => (row.tries > 0 ? row.score / row.tries : 0);
const pickOne = (items, rng) => items[Math.floor(rng() * items.length)];
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// map.set(key, value), emptying the map first when it holds CACHE_CAP entries
function remember(map, key, value) {
  if (map.size >= CACHE_CAP) map.clear();
  map.set(key, value);
}

// Same fields as play.js newPlayer (play.js is not required here: it brings in the quick policies)
function newPlayer(id, name) {
  return {
    id, name, userId: null, connected: true, team: [], draftCards: [], bannedCard: null,
    attackOrder: [], currentHeroIndex: 0, hasUsedAttack: false, hasUsedAbility: false,
    usedAbilities: [], selectedTarget: null, twinSpellUsed: false, oneTwoPunchUsed: false,
    monkAttacksRemaining: 1, oneTwoPunchAttacksRemaining: 0, profile_icon: 'Sorcerer',
    monkDeflectUsed: false
  };
}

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
    // A mistyped depth throws on every battle decision, the explored and single-candidate ones too
    const depth = dial.depth === undefined ? 'move' : dial.depth;
    if (!Object.prototype.hasOwnProperty.call(DEPTH_TURNS, depth)) {
      throw new Error(`judgeBrain: depth must be 'move', 'turn' or 'reply', got '${depth}'`);
    }
    const turns = DEPTH_TURNS[depth];
    // Candidates are listed on a copy: listing can move the turn past fallen heroes, and the board stays untouched
    const root = loadInto(scratch, copyGame(board));
    const candidates = listCandidates(scratch, root, side);
    if (candidates.length === 0) throw new Error(`judgeBrain: no candidates for seat ${side}`);
    if (candidates.length === 1) return candidates[0];
    if (dial.explore > 0 && rng() < dial.explore) {
      stats.lastExplored = true;
      return explorePick(root, side, candidates, rng);
    }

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

  // ---- Before the battle ----

  // The judge of the before-battle decision under way and its caches (startValue and the scorer read them;
  // decideBeforeBattle sets them). Every cached number is a fixed function of its key and the model, so the caches
  // live as long as the brain (all draft rounds of a game, and the games after it share most team pairs): one pair
  // of caches per judge, made new when the judge's model object changes, each emptied when it reaches CACHE_CAP.
  // start: start positions -> the judge's value for seat 0. best: two teams -> the drafter's best orders.
  const caches = new WeakMap();
  let startJudge = null;
  let cache = null;

  function cachesOf(judge) {
    let c = caches.get(judge);
    if (!c || c.model !== judge.model) {
      c = { model: judge.model, start: new Map(), best: new Map() };
      caches.set(judge, c);
    }
    return c;
  }

  // Each hero as resetHeroToOriginalState makes it, made once (speed round, step d). setupBattle gives each team a
  // fresh reset copy; nothing reads or changes those copies before chooseTurnOrder resets every hero again from
  // them, so the shared copies give the same game (a test compares the judge inputs of both builds).
  const resetHeroes = new Map();
  function resetHeroOf(name) {
    let hero = resetHeroes.get(name);
    if (!hero) {
      const card = scratch.heroes.find(h => h.name === name);
      if (!card) throw new Error(`judgeBrain: no hero named ${name}`);
      hero = scratch.resetHeroToOriginalState(card);
      resetHeroes.set(name, hero);
    }
    return hero;
  }

  // buildStart(seat0, seat1, firstSeat, full) -> the start of a battle on the scratch manager, as play.js
  // setupBattle + beginBattle: seat 0 holds `seat0`, seat 1 `seat1`, both in the given attack order, and seat
  // `firstSeat` won initiative and goes first. full: every hero a fresh reset copy, as setupBattle; else the shared
  // ones. The caller sets the random source and clears the scratch manager afterwards.
  function buildStart(seat0, seat1, firstSeat, full) {
    scratch.games.clear();
    scratch.playerGameMap.clear();
    const game = scratch.createNewGame(START_GAME_ID, 'random');
    const players = [newPlayer('p0', 'Seat 0'), newPlayer('p1', 'Seat 1')];
    [seat0, seat1].forEach((names, seat) => {
      players[seat].team = names.map(name => (full ? scratch.resetHeroToOriginalState(resetHeroOf(name)) : resetHeroOf(name)));
      players[seat].attackOrder = names.slice();
      players[seat].isReady = false;
    });
    game.players = players;
    game.phase = 'setup';
    game.rewardsSettled = true;
    loadInto(scratch, game);
    players.forEach((player, seat) => {
      const set = scratch.setAttackOrder(player.id, seat === 0 ? seat0 : seat1);
      if (!set.success) throw new Error(`judgeBrain: start position, attack order for seat ${seat}: ${set.error}`);
    });
    players[firstSeat].initiativeRoll = 20;
    players[1 - firstSeat].initiativeRoll = 1;
    const chosen = scratch.chooseTurnOrder(players[firstSeat].id, true);
    if (!chosen.success) throw new Error(`judgeBrain: start position, go-first: ${chosen.error}`);
    return game;
  }

  // The judge's value for seat 0 at a start built under START_SEED
  function startSeat0(seat0, seat1, firstSeat) {
    const prev = setRandomSource(createRng(START_SEED));
    try {
      return startJudge.value(buildStart(seat0, seat1, firstSeat, false), 0);
    } finally {
      setRandomSource(prev);
      scratch.games.clear();
      scratch.playerGameMap.clear();
    }
  }

  // startPosition(seat0, seat1, firstSeat, full) -> a copy of the start position built under START_SEED (tests:
  // the shared-copies build against the full one)
  function startPosition(seat0, seat1, firstSeat, full) {
    const { log, warn } = console;
    console.log = () => {};
    console.warn = () => {};
    const prev = setRandomSource(createRng(START_SEED));
    try {
      return copyGame(buildStart(seat0, seat1, firstSeat, full));
    } finally {
      setRandomSource(prev);
      scratch.games.clear();
      scratch.playerGameMap.clear();
      console.log = log;
      console.warn = warn;
    }
  }

  // startValue(teamA, teamB, firstSide) -> the judge's number for team A at the start of a battle between the
  // ordered teams; firstSide 0: team A goes first, 1: team B. The two teams sit in seats by name order of their
  // lists, so startValue(A, B, f) and startValue(B, A, 1 - f) read the one position (they add up to 1). Cached.
  function startValue(teamA, teamB, firstSide) {
    const a = teamA.join(',');
    const b = teamB.join(',');
    const f = firstSide === 0 ? 0 : 1;
    const aFirstSeat = byName(a, b) <= 0;
    const key = aFirstSeat ? `${a}|${b}|${f}` : `${b}|${a}|${1 - f}`;
    let v0 = cache.start.get(key);
    if (v0 === undefined) {
      v0 = aFirstSeat ? startSeat0(teamA, teamB, f) : startSeat0(teamB, teamA, 1 - f);
      remember(cache.start, key, v0);
    }
    return aFirstSeat ? v0 : 1 - v0;
  }

  // Team A's chance with nobody known to go first: the mean of the two starts
  const evenStart = (teamA, teamB) => (startValue(teamA, teamB, 0) + startValue(teamA, teamB, 1)) / 2;

  // worstCase(order, theirOrders) -> the lowest evenStart of my `order` over the opponent's orders
  function worstCase(order, theirOrders) {
    let worst = Infinity;
    for (const p of theirOrders) {
      const v = evenStart(order, p);
      if (v < worst) worst = v;
    }
    return worst;
  }

  // The scorer the drafter needs, the team scorer's shape: winChance(a, b, first) (first null: either may go
  // first) and bestOrders(mine, theirs) -> { order, value }. Inside the draft search the order search is coarse
  // (speed round): their team in a fixed order (name order), my best order against it, then their best order
  // against mine, each averaged over who goes first: 24 start positions a team pair, not 72. It works on the names
  // in name order, so the same two teams give the same answer however they are listed. The real attack order
  // after the draft (decideOrder) still searches all 6 x 6.
  const scorer = {
    winChance: (a, b, first) => (first === 0 || first === 1 ? startValue(a, b, first) : evenStart(a, b)),
    bestOrders(mine, theirs) {
      const m = mine.slice().sort(byName);
      const t = theirs.slice().sort(byName);
      const key = `${m.join(',')}|${t.join(',')}`;
      let best = cache.best.get(key);
      if (!best) {
        for (const order of permutations(m)) {
          const value = evenStart(order, t);
          if (!best || value > best.value) best = { order, value };
        }
        best = { order: best.order, value: worstCase(best.order, permutations(t)) };
        remember(cache.best, key, best);
      }
      return { order: best.order.slice(), value: best.value };
    }
  };
  const drafter = createDrafter(scorer, {
    banSamples: BAN_SAMPLES,
    allHeroes: (heroes || []).filter(h => h && h.disabled !== true).map(h => h.name)
  });

  // Best value first (equal values: list order); a slip takes the 2nd best (go-first: flips the choice)
  function bestOrSecond(rows, dial, rng) {
    const ranked = rows.slice().sort((a, b) => b.value - a.value || a.order - b.order);
    if (dial && dial.slip > 0 && ranked.length > 1 && rng() < dial.slip) return ranked[1].move;
    return ranked[0].move;
  }

  // The drafter's choice among ban or pick moves, as brain.js teamChoice: the drafter's card first, then the rest
  // by score, higher first (ties: name order); a slip takes the 2nd or 3rd, equal chance
  function draftChoice(candidates, chosen, scores, dial, rng) {
    const rest = candidates.filter(move => move.card !== chosen)
      .sort((a, b) => scores[b.card] - scores[a.card] || byName(a.card, b.card));
    const first = candidates.find(move => move.card === chosen);
    const ranked = first ? [first, ...rest] : rest;
    if (dial && dial.slip > 0 && ranked.length > 1 && rng() < dial.slip) {
      const others = ranked.slice(1, 3);
      return others[Math.floor(rng() * others.length)];
    }
    return ranked[0];
  }

  // Ban: from my hand (the ban candidates' cards); a slip ranks by the mean over the drafter's samples
  function decideBan(candidates, dial, rng) {
    const out = drafter.ban({ hand: candidates.map(move => move.card) }, rng);
    return draftChoice(candidates, out.card, out.means, dial, rng);
  }

  // Pick: both teams as the board shows them, my hand, and the opponent's hand as the round began; a slip ranks
  // by the average row value at the root
  function decidePick(board, side, candidates, dial, rng) {
    const theirHand = board.draftKnown && board.draftKnown.theirHand;
    if (!Array.isArray(theirHand) || theirHand.length === 0) {
      throw new Error(`judgeBrain: a pick for seat ${side} with the opponent's hand unknown`);
    }
    const out = drafter.pick({
      mine: board.players[side].team.map(h => h.name),
      theirs: board.players[1 - side].team.map(h => h.name),
      myHand: board.players[side].draftCards.map(h => h.name),
      theirHand
    }, rng);
    return draftChoice(candidates, out.card, out.rows, dial, rng);
  }

  // Attack order: each of my orders scored by its worst case over the opponent's orders (as the board shows its
  // team), averaged over who goes first
  function decideOrder(board, side, candidates, dial, rng) {
    const theirOrders = permutations(board.players[1 - side].team.map(h => h.name));
    const rows = candidates.map((move, order) => ({ move, order, value: worstCase(move.names, theirOrders) }));
    return bestOrSecond(rows, dial, rng);
  }

  // Go first or second: both attack orders are set; the better of the two starts. A slip flips the choice.
  function decideGoFirst(board, side, candidates, dial, rng) {
    const mine = board.players[side].attackOrder.slice();
    const theirs = board.players[1 - side].attackOrder.slice();
    const rows = candidates.map((move, order) => ({ move, order, value: startValue(mine, theirs, move.value ? 0 : 1) }));
    return bestOrSecond(rows, dial, rng);
  }

  // Draft, setup and initiative. Listing these moves only reads the board, so it lists on the board itself.
  function decideBeforeBattle(board, side, dial, rng, judge) {
    const candidates = listCandidates(scratch, board, side);
    if (candidates.length === 0) throw new Error(`judgeBrain: no candidates for seat ${side} in phase ${board.phase}`);
    if (candidates.length === 1) return candidates[0];
    startJudge = judge;
    cache = cachesOf(judge);
    try {
      switch (candidates[0].type) {
        case 'ban': return decideBan(candidates, dial, rng);
        case 'pick': return decidePick(board, side, candidates, dial, rng);
        case 'order': return decideOrder(board, side, candidates, dial, rng);
        case 'goFirst': return decideGoFirst(board, side, candidates, dial, rng);
        default: throw new Error(`judgeBrain: unexpected ${candidates[0].type} move in phase ${board.phase}`);
      }
    } finally {
      startJudge = null;
      cache = null;
    }
  }

  // startValue for tests and measurements, with that judge's cache
  function startValueWith(judge, teamA, teamB, firstSide) {
    const { log, warn } = console;
    console.log = () => {};
    console.warn = () => {};
    startJudge = judge;
    cache = cachesOf(judge);
    try {
      return startValue(teamA, teamB, firstSide);
    } finally {
      startJudge = null;
      cache = null;
      console.log = log;
      console.warn = warn;
    }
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
      if (BEFORE_BATTLE.includes(board.phase)) return decideBeforeBattle(board, side, dial, rng, judge);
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

  return { decide, startValue: startValueWith, startPosition, stats, resetStats };
}

module.exports = { createJudgeBrain, judgeOf, DEPTH_TURNS, JUDGE_TRIES };
