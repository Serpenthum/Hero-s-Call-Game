// Arena games (brain module: no Node-only features). Battle setup and one whole game from a Job to a Record.
// This file holds the battle-only part; draft games come later. A brain seat decides on a copy of the game.
const { setRandomSource } = require('../utils');
const { createRng } = require('./rng');
const { copyGame } = require('./copyGame');
const { TURN_CAP, listCandidates, playMove, turnsOf, sideToAct, moveKey } = require('./moves');
const { randomPolicy, tutorialPolicy, fastPolicy, settleIdle } = require('./policies');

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

const POLICIES = { random: randomPolicy, tutorial: tutorialPolicy, fast: fastPolicy };

// Bot stream for seat s (shared.md "Seeds")
const seatRng = (seed, side) => createRng((seed ^ (0x9e3779b9 * (side + 1))) >>> 0);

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

function winnerOf(game) {
  if (game.phase !== 'ended') return null;
  if (game.winner === 'TIE') return 'tie';
  const side = game.players.findIndex(p => p.id === game.winner);
  return side === -1 ? null : side;
}

// playGame(gm, job, deps) -> Promise<Record>. Battle-only games with drawn orders; a seat is a quick policy or
// deps.brain (one brain may sit in both seats; record.brain counts both).
async function playGame(gm, job, deps = { brain: null }) {
  const brain = (deps && deps.brain) || null;
  const stats = { decisions: 0, tries: 0, tryErrors: 0, realRefusals: 0, ms: 0 };
  const record = {
    run: job.run, match: job.match, gameNo: job.gameNo, pairNo: job.pairNo, seed: job.seed, kind: job.kind,
    sides: job.sides, teams: [[], []], bans: [null, null], picks: [[], []],
    firstSide: job.firstSide === undefined ? null : job.firstSide, status: 'error', winner: null, turns: 0,
    error: null, moves: [{}, {}], brain: stats, log: null
  };
  if (brain) brain.resetStats();
  const previous = setRandomSource(createRng(job.seed >>> 0));
  let game = null;
  try {
    if (job.kind !== 'battle') throw new Error(`playGame: kind ${job.kind} is not supported yet`);
    if (job.orders !== 'draw') throw new Error(`playGame: orders ${job.orders} is not supported yet`);
    const choosers = job.sides.map((spec, side) => {
      const rng = seatRng(job.seed, side);
      if (spec.battle === 'brain') {
        if (!brain) throw new Error(`playGame: seat ${side} is a brain seat but no brain was given`);
        if (!spec.dial) throw new Error(`playGame: seat ${side} is a brain seat with no dial`);
        // Task 6 hands the brain buildBoard(game, side) instead of a plain copy
        return () => {
          const t0 = Date.now();
          try {
            return brain.decide(copyGame(game), side, spec.dial, rng);
          } finally {
            stats.ms += Date.now() - t0;
          }
        };
      }
      const policy = POLICIES[spec.battle];
      if (!policy) throw new Error(`playGame: seat ${side} battle '${spec.battle}' is not supported yet`);
      const memo = {};
      return (candidates) => policy(gm, game, side, candidates, rng, memo);
    });

    const teams = drawTeams(gm.heroes.map(h => h.name), createRng(job.dealSeed >>> 0));
    game = setupBattle(gm, { gameId: `arena-${job.run}-${job.gameNo}`, teams });
    beginBattle(gm, game, { orders: teams, firstSide: job.firstSide });
    record.teams = game.players.map(p => p.attackOrder.slice());
    record.firstSide = game.firstPlayerIndex;
    record.moves = emptyMoves(game);

    for (;;) {
      settleIdle(gm, game);
      if (game.phase !== 'battle') break;
      if (turnsOf(game) >= TURN_CAP) break;
      const side = sideToAct(gm, game);
      if (side === null) {
        if (game.phase !== 'battle') break;
        throw new Error('playGame: no side to act in the battle');
      }
      const candidates = listCandidates(gm, game, side);
      const move = choosers[side](candidates);
      const acting = gm.getActingHero(game);
      let played = move;
      const result = playMove(gm, game, side, move);
      if (!result || !result.success) {
        stats.realRefusals++;
        played = { type: 'endTurn' };
        const ended = playMove(gm, game, side, played);
        if (!ended || !ended.success) {
          throw new Error(`playGame: ${moveKey(move)} refused (${result && result.error}) and endTurn refused (${ended && ended.error})`);
        }
      }
      countMove(record.moves, side, acting, played);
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
  return record;
}

module.exports = { newPlayer, drawTeams, setupBattle, beginBattle, playGame };
