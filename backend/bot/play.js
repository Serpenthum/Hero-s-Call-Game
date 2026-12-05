// Arena games (brain module: no Node-only features). Battle and Draft setup, and one whole game from a Job to a
// Record. The brain only ever sees buildBoard(game, side), never the game itself.
const rollTap = require('./rollTap'); // first: it must wrap utils before anything loads gameManager.js
const { setRandomSource } = require('../utils');
const { createRng } = require('./rng');
const { buildBoard } = require('./board');
const { FULL } = require('./brain');
const { TURN_CAP, listCandidates, playMove, autoEndIfIdle, turnsOf, sideToAct, moveKey } = require('./moves');
const { randomPolicy, tutorialPolicy, fastPolicy, randomDraftMove, settleIdle } = require('./policies');
const { dangerOf } = require('./danger');

// Same fields as newPlayer in test/support/battle.js (bot code must not require test files)
function newPlayer(id, name) {
  return {
    id, name, userId: null, connected: true, team: [], draftCards: [], bannedCard: null,
    attackOrder: [], currentHeroIndex: 0, hasUsedAttack: false, hasUsedAbility: false,
    usedAbilities: [], selectedTarget: null, twinSpellUsed: false, oneTwoPunchUsed: false,
    monkAttacksRemaining: 1, oneTwoPunchAttacksRemaining: 0, profile_icon: 'Sorcerer',
    monkDeflectUsed: false
  };
}

// drawTeams(heroNames, rng) -> [string[3], string[3]]: 6 different names, in draw order
function drawTeams(heroNames, rng) {
  const pool = [...new Set(heroNames)];
  if (pool.length < 6) throw new Error(`drawTeams needs 6 different heroes, got ${pool.length}`);
  for (let i = 0; i < 6; i++) {
    const j = i + Math.floor(rng() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return [pool.slice(0, 3), pool.slice(3, 6)];
}

// setupBattle(gm, { gameId, teams, mode }) -> game in the 'setup' phase, registered in gm under p0 / p1
function setupBattle(gm, { gameId, teams, mode = 'random' }) {
  const game = gm.createNewGame(gameId, mode);
  const players = [newPlayer('p0', 'Seat 0'), newPlayer('p1', 'Seat 1')];
  teams.forEach((names, side) => {
    players[side].team = names.map(name => {
      const hero = gm.heroes.find(h => h.name === name);
      if (!hero) throw new Error(`No enabled hero named ${name}`);
      return gm.resetHeroToOriginalState(hero);
    });
    players[side].attackOrder = names.slice();
    players[side].isReady = false;
  });
  game.players = players;
  game.phase = 'setup';
  game.rewardsSettled = true; // arena games never pay coins, XP or quests
  gm.games.set(gameId, game);
  players.forEach(p => gm.playerGameMap.set(p.id, gameId));
  return game;
}

// beginBattle(gm, game, { orders, firstSide }): both attack orders (this rolls initiative), then `firstSide`
// wins initiative and goes first. First Pick Disadvantage stays. firstSide null: the rolled initiative decides
// and the winner goes first.
function beginBattle(gm, game, { orders, firstSide }) {
  game.players.forEach((player, side) => {
    const result = gm.setAttackOrder(player.id, orders[side]);
    if (!result.success) throw new Error(`setAttackOrder for seat ${side}: ${result.error}`);
  });
  let first = firstSide;
  if (first === 0 || first === 1) {
    game.players[first].initiativeRoll = 20;
    game.players[1 - first].initiativeRoll = 1;
  } else {
    first = game.players[0].initiativeRoll > game.players[1].initiativeRoll ? 0 : 1;
  }
  const result = gm.chooseTurnOrder(game.players[first].id, true);
  if (!result.success) throw new Error(`chooseTurnOrder: ${result.error}`);
  return result;
}

// setupDraft(gm, { gameId }) -> Promise<game> in the 'draft' phase (ban round), registered in gm under p0 / p1.
// The caller sets gm.getOwnedHeroes = async () => gm.heroes once (every enabled hero is owned) and the random
// source the hands are dealt from.
async function setupDraft(gm, { gameId }) {
  const game = gm.createNewGame(gameId, 'draft');
  game.players = [newPlayer('p0', 'Seat 0'), newPlayer('p1', 'Seat 1')];
  game.rewardsSettled = true; // arena games never pay coins, XP or quests
  gm.games.set(gameId, game);
  game.players.forEach(p => gm.playerGameMap.set(p.id, gameId));
  const result = await gm.startDraftPhase(game);
  if (!result || !result.success) throw new Error(`startDraftPhase: ${result && result.error}`);
  return game;
}

// 'fast' is the frozen v1 routine: makeSeat calls it with no play options, so the sanity match's yardstick never
// moves when the dial's play options (brain seats only) change
const POLICIES = { random: randomPolicy, tutorial: tutorialPolicy, fast: fastPolicy };

// Bot stream for seat s (shared.md "Seeds")
const seatRng = (seed, side) => createRng((seed ^ (0x9e3779b9 * (side + 1))) >>> 0);

// makeSeat(...) -> { think(type), battle(candidates), draft(), order(), goFirst() }: who makes each choice for
// one seat. `getGame()` returns the game being played. The brain is handed buildBoard(game, side) only.
// - battle: the brain for a brain seat, else the seat's quick policy.
// - draft: the brain from the tables ('tables'), the brain's team drafter ('team': it thinks with
//   { ...dial, drafter: 'team' }, and falls back to the tables when the brain has no team model), else a uniform
//   ban or pick ('random'). spec.draftDial (optional): the dial the ban and picks think with in place of the seat's
//   own (the judge's draftcheck: the rival drafts from the strength list with FULL but plays with the judge); order,
//   go-first and battle keep spec.dial. A seat without draftDial drafts as before.
// - attack order and go-first: the brain for a brain seat or when job.orders is 'brain' (a seat without a dial
//   then uses FULL, which never slips); otherwise the pick order, and going first.
function makeSeat(gm, getGame, job, spec, side, brain, stats) {
  const rng = seatRng(job.seed, side);
  const isBrain = spec.battle === 'brain';
  const brainPlans = isBrain || job.orders === 'brain';
  if (isBrain && !spec.dial) throw new Error(`playGame: seat ${side} is a brain seat with no dial`);
  const brainDrafts = spec.draft === 'tables' || spec.draft === 'team';
  const needsBrain = isBrain || job.orders === 'brain' || (job.kind === 'draft' && brainDrafts);
  if (needsBrain && !brain) throw new Error(`playGame: seat ${side} needs a brain but no brain was given`);
  if (job.kind === 'draft' && !brainDrafts && spec.draft !== 'random') {
    throw new Error(`playGame: seat ${side} draft '${spec.draft}' is not supported`);
  }
  const dial = spec.dial || FULL;
  const draftDial = spec.draftDial || (spec.draft === 'team' ? { ...dial, drafter: 'team' } : dial);

  const think = (type, thinkDial = dial) => {
    const t0 = Date.now();
    let move;
    try {
      move = brain.decide(buildBoard(getGame(), side), side, thinkDial, rng);
    } finally {
      stats.ms += Date.now() - t0;
    }
    if (type && (!move || move.type !== type)) throw new Error(`playGame: seat ${side} wanted ${type}, got ${move && move.type}`);
    return move;
  };

  let battle;
  if (isBrain) {
    battle = () => think(null);
  } else {
    const policy = POLICIES[spec.battle];
    if (!policy) throw new Error(`playGame: seat ${side} battle '${spec.battle}' is not supported`);
    const memo = {};
    battle = (candidates) => policy(gm, getGame(), side, candidates, rng, memo);
  }

  return {
    think,
    battle,
    // 'tables' / 'team' only say the brain drafts: brain.decide sends a judge dial to the judge brain (judgeBrain.js),
    // which never reads tables.json or the team model
    draft: () => (brainDrafts ? think(null, draftDial) : randomDraftMove(getGame(), side, rng)),
    order: () => (brainPlans ? think('order')
      : { type: 'order', names: getGame().players[side].team.map(h => h.name) }),
    goFirst: () => (brainPlans ? think('goFirst') : { type: 'goFirst', value: true })
  };
}

function emptyMoves(game) {
  return game.players.map(player => {
    const out = {};
    player.team.forEach(h => { out[h.name] = { attack: 0, special: 0, chronoPick: 0, abilities: {} }; });
    return out;
  });
}

// Counts an accepted move for the hero that made it, on the side that made it
function countMove(moves, side, hero, move) {
  if (!hero) return;
  if (!['attack', 'special', 'chronoPick', 'ability'].includes(move.type)) return;
  const row = moves[side][hero.name] || (moves[side][hero.name] = { attack: 0, special: 0, chronoPick: 0, abilities: {} });
  if (move.type === 'ability') {
    const ability = hero.Ability && hero.Ability[move.index];
    const name = ability ? ability.name : `#${move.index}`;
    row.abilities[name] = (row.abilities[name] || 0) + 1;
  } else {
    row[move.type]++;
  }
}

// logStats(log) -> Record['log']: counts from a game's battle log (entry shapes: top of backend/battleLog.js).
// specials: entries of kind 'special', by actor and action. reactions: every reaction on any entry, by its actor
// and action. abilityRows: the rows of kind 'ability' entries, 'hit' for hit / crit and 'miss' for miss / blocked /
// deflected (heal and effect rows, and recoil rows, are not counted), by actor and action.
const HIT_OUTCOMES = ['hit', 'crit'];
const MISS_OUTCOMES = ['miss', 'blocked', 'deflected'];
function logStats(log) {
  const out = { specials: {}, reactions: {}, abilityRows: {} };
  const keyOf = item => (item && item.actor && item.actor.name ? `${item.actor.name}|${item.action}` : null);
  for (const entry of log || []) {
    if (!entry) continue;
    const key = keyOf(entry);
    if (key && entry.kind === 'special') out.specials[key] = (out.specials[key] || 0) + 1;
    if (key && entry.kind === 'ability') {
      for (const row of entry.rows || []) {
        if (row && row.recoil) continue; // the damage an ability did to its own user (Crimson Rite) is no hit
        const hit = HIT_OUTCOMES.includes(row && row.outcome);
        if (!hit && !MISS_OUTCOMES.includes(row && row.outcome)) continue;
        const cell = out.abilityRows[key] || (out.abilityRows[key] = { hit: 0, miss: 0 });
        cell[hit ? 'hit' : 'miss']++;
      }
    }
    for (const reaction of entry.reactions || []) {
      const rkey = keyOf(reaction);
      if (rkey) out.reactions[rkey] = (out.reactions[rkey] || 0) + 1;
    }
  }
  return out;
}

// ---- Turn traces (job.trace, the habits run) ----
// A trace only reads the game (dangerOf and the engine's can-do checks change nothing and roll no dice), so a traced
// game plays the same moves as an untraced one. Untraced games never reach this code.

// A player at the start of its turn, as danger.js's TURN_START: whether a hero could use its ability on its next turn
const TURN_START = Object.freeze({
  hasUsedAttack: false, hasUsedAbility: false, usedAbilities: Object.freeze([]), usedAttacks: 0,
  monkAttacksRemaining: 1, twinSpellActive: false
});

// A new Turn when a turn has started since the last one traced: { side, hero, health, steps, enemies } with the
// enemies (the heroes in the other side's slots, fallen ones at health 0) as they stand now
function noteTurn(gm, game, trace) {
  if (game.phase !== 'battle') return;
  const turn = turnsOf(game);
  if (turn === trace.lastTurn) return;
  const info = gm.getCurrentTurnInfo(game);
  if (!info || !info.hero) return;
  trace.lastTurn = turn;
  const side = info.playerIndex;
  trace.turns.push({
    side,
    hero: info.hero.name,
    health: Math.max(0, info.hero.currentHP || 0),
    steps: [],
    enemies: gm.standingTeam(game, 1 - side).filter(Boolean).map(h => ({
      name: h.name,
      health: Math.max(0, h.currentHP || 0),
      canAbility: h.currentHP > 0 && gm.canHeroUseAbility(TURN_START, h),
      danger: dangerOf(gm, game, h)
    }))
  });
}

// settleIdle with a Turn noted for every turn that starts, the ones the auto end-turn skips included (same engine
// calls in the same order as settleIdle)
function settleTraced(gm, game, trace) {
  noteTurn(gm, game, trace);
  while (game.phase === 'battle' && turnsOf(game) < TURN_CAP && autoEndIfIdle(gm, game)) noteTurn(gm, game, trace);
}

// The step a played move adds to its turn: 'focus:<name>' or the move type
const stepOf = move => (move.type === 'focus' ? `focus:${move.target}` : move.type);

// ---- Saved positions (job.positions, self-play) ----
// A position is encoded on the real game (judgeInputs.js), so the brain never knows it is being recorded. Numbers
// are rounded to 4 decimals and typed arrays written as plain arrays, to keep the saved lines short.
const round4 = v => Math.round(v * 1e4) / 1e4;
const plainSlot = slot => ({ hero: slot.hero, x: Array.from(slot.x, round4) });
function positionOf(encoded, side, explored) {
  return {
    mine: encoded.mine.map(plainSlot), theirs: encoded.theirs.map(plainSlot), global: Array.from(encoded.global, round4),
    side, explored
  };
}

function winnerOf(game) {
  if (game.phase !== 'ended') return null;
  if (game.winner === 'TIE') return 'tie';
  const side = game.players.findIndex(p => p.id === game.winner);
  return side === -1 ? null : side;
}

// playGame(gm, job, deps) -> Promise<Record>. A seat is a quick policy or deps.brain (one brain may sit in both
// seats; record.brain counts both).
// - kind 'battle': teams drawn from the deal seed. orders 'draw' keeps draw order; 'brain' has the brain decide
//   both seats' orders on setup boards. Then job.firstSide goes first (null: the initiative winner).
// - kind 'draft': hands dealt from the deal seed (gm.getOwnedHeroes must return gm.heroes), then ban, three
//   picks, attack orders and go-first as makeSeat says; job.firstSide is not used. The record holds the bans,
//   the picks in pick order and the first player the initiative winner chose, and record.goFirst = { side, value }:
//   the initiative winner's go-first choice (value false = it went second). A battle game makes no go-first choice
//   (job.firstSide or the initiative decides), so its record has no goFirst. A draft move the engine refuses
//   ends the game as an error.
// - job.rolls (the luck run): record.rolls holds the battle's to-hit rolls and damage dice per seat (rollTap.js
//   createRecorder), taken during the real moves only (never the brain's look-ahead tries); null if the game broke
//   before the battle. Without job.rolls the record has no `rolls` field. Recording never changes the game.
// - job.trace (the habits run): record.trace holds one Turn per battle turn started, in order: { side, hero (the
//   turn's own hero), health (its health then), steps (the moves played that turn: 'focus:<name>', 'ability',
//   'attack', 'special', 'chronoPick', 'returnControl', 'endTurn'; a turn the engine ends by itself has no
//   'endTurn'), enemies: [{ name, health, canAbility, danger }] as they stood when the turn began }. Without
//   job.trace the record has no `trace` field and no trace code runs. Tracing never changes the game.
// - job.positions (self-play): record.positions holds { mine, theirs, global, side, explored } (judgeInputs.js
//   encode on the real game, from `side`; deps.encoder, made from the whole heros.json so hero numbers match the
//   trainer's): one per side when the battle starts (explored false), then one before each battle decision of a
//   brain seat with more than one candidate, from that seat's side; explored is true when the brain's move was an
//   explore pick. Without
//   job.positions the record has no `positions` field. Encoding reads the game only, so the game is the same.
async function playGame(gm, job, deps = { brain: null }) {
  const brain = (deps && deps.brain) || null;
  const stats = { decisions: 0, tries: 0, tryErrors: 0, realRefusals: 0, ms: 0 };
  const record = {
    run: job.run, match: job.match, gameNo: job.gameNo, pairNo: job.pairNo, seed: job.seed, kind: job.kind,
    sides: job.sides, teams: [[], []], bans: [null, null], picks: [[], []],
    firstSide: job.firstSide === undefined ? null : job.firstSide, status: 'error', winner: null, turns: 0,
    error: null, moves: [{}, {}], brain: stats, log: null
  };
  if (job.rolls) record.rolls = null;
  const trace = job.trace ? { lastTurn: 0, turns: [] } : null;
  if (trace) record.trace = trace.turns;
  const positions = job.positions ? [] : null;
  if (positions) record.positions = positions;
  const encoder = (deps && deps.encoder) || null;
  let recorder = null;
  const real = fn => rollTap.recording(recorder, fn); // a real move, recorded when this is a luck game
  if (brain) brain.resetStats();
  const previous = setRandomSource(createRng(job.seed >>> 0));
  let game = null;
  try {
    if (job.kind !== 'battle' && job.kind !== 'draft') throw new Error(`playGame: unknown kind ${job.kind}`);
    if (job.orders !== 'draw' && job.orders !== 'brain') throw new Error(`playGame: unknown orders ${job.orders}`);
    if (positions && !encoder) throw new Error('playGame: job.positions needs deps.encoder');
    const seats = job.sides.map((spec, side) => makeSeat(gm, () => game, job, spec, side, brain, stats));
    const gameId = `arena-${job.run}-${job.gameNo}`;

    if (job.kind === 'draft') {
      // The hands are dealt from the deal seed (same hands for both games of a pair), the rest from the game seed
      setRandomSource(createRng(job.dealSeed >>> 0));
      game = await setupDraft(gm, { gameId });
      setRandomSource(createRng(job.seed >>> 0));
      for (;;) {
        const phase = game.phase;
        if (phase !== 'draft' && phase !== 'setup' && phase !== 'initiative') break;
        const side = sideToAct(gm, game);
        if (side === null) throw new Error(`playGame: no side to act in phase ${phase}`);
        const move = phase === 'draft' ? seats[side].draft() : phase === 'setup' ? seats[side].order() : seats[side].goFirst();
        if (!move) throw new Error(`playGame: seat ${side} made no move in phase ${phase}`);
        const result = playMove(gm, game, side, move);
        if (!result || !result.success) {
          throw new Error(`playGame: ${moveKey(move)} refused in phase ${phase} (${result && result.error})`);
        }
        if (move.type === 'ban') record.bans[side] = move.card;
        if (move.type === 'pick') record.picks[side].push(move.card);
        if (move.type === 'goFirst') record.goFirst = { side, value: move.value };
      }
      if (game.phase !== 'battle') throw new Error(`playGame: the draft ended in phase ${game.phase}`);
    } else {
      const teams = drawTeams(gm.heroes.map(h => h.name), createRng(job.dealSeed >>> 0));
      game = setupBattle(gm, { gameId, teams });
      // 'brain': both seats' orders are decided on setup boards before either is set
      const orders = job.orders === 'brain' ? seats.map(seat => seat.think('order').names) : teams;
      beginBattle(gm, game, { orders, firstSide: job.firstSide });
    }
    if (job.rolls) {
      if (!rollTap.state.effective) throw new Error('playGame: roll recording needs bot/rollTap.js required before gameManager.js');
      recorder = rollTap.createRecorder(game);
    }
    const choosers = seats.map(seat => seat.battle);
    record.teams = game.players.map(p => p.attackOrder.slice());
    record.firstSide = game.firstPlayerIndex;
    record.moves = emptyMoves(game);
    if (positions) [0, 1].forEach(side => positions.push(positionOf(encoder.encode(game, side), side, false)));

    for (;;) {
      if (trace) real(() => settleTraced(gm, game, trace));
      else real(() => settleIdle(gm, game));
      if (game.phase !== 'battle') break;
      if (turnsOf(game) >= TURN_CAP) break;
      const side = sideToAct(gm, game);
      if (side === null) {
        if (game.phase !== 'battle') break;
        throw new Error('playGame: no side to act in the battle');
      }
      const candidates = listCandidates(gm, game, side);
      // A forced move (one candidate) teaches nothing about choosing, so it is not saved
      const seen = positions && job.sides[side].battle === 'brain' && candidates.length > 1 ? encoder.encode(game, side) : null;
      const move = choosers[side](candidates);
      if (seen) positions.push(positionOf(seen, side, !!(brain && brain.stats.lastExplored)));
      const acting = gm.getActingHero(game);
      let played = move;
      const result = real(() => playMove(gm, game, side, move));
      if (!result || !result.success) {
        stats.realRefusals++;
        played = { type: 'endTurn' };
        const ended = real(() => playMove(gm, game, side, played));
        if (!ended || !ended.success) {
          throw new Error(`playGame: ${moveKey(move)} refused (${result && result.error}) and endTurn refused (${ended && ended.error})`);
        }
      }
      countMove(record.moves, side, acting, played);
      if (trace && trace.turns.length > 0) trace.turns[trace.turns.length - 1].steps.push(stepOf(played));
    }

    record.status = game.phase === 'ended' ? 'done' : 'unfinished';
    record.winner = winnerOf(game);
  } catch (err) {
    record.status = 'error';
    record.winner = null;
    record.error = { message: String(err && err.message ? err.message : err), stack: (err && err.stack) || null };
  } finally {
    setRandomSource(previous);
    if (brain) {
      stats.decisions = brain.stats.decisions;
      stats.tries = brain.stats.tries;
      stats.tryErrors = brain.stats.tryErrors;
    }
  }
  if (game) record.turns = turnsOf(game);
  if (game && job.logged) record.log = logStats(game.log);
  if (recorder) record.rolls = recorder.summary();
  return record;
}

module.exports = { newPlayer, drawTeams, setupBattle, beginBattle, setupDraft, playGame, logStats };
