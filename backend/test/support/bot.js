// Helpers for the bot tests: comparable game state, random battle moments, and every move worth sending.
const { setRandomSource } = require('../../utils');
const { createRng } = require('../../bot/rng');
const { needsAlly, listCandidates, playMove, turnsOf, sideToAct, TURN_CAP } = require('../../bot/moves');
const { randomPolicy, settleIdle } = require('../../bot/policies');
const { drawTeams, setupBattle, beginBattle } = require('../../bot/play');

const DROPPED = ['log', 'logSeq', 'logTurn', 'battleLog', 'soundNotes', 'spectators', 'disconnectionTimers', 'actionSeq'];

// The game as a JSON string without its presentation and connection fields. `timestamp` keys (Date.now in
// result items kept on heroes and the game) are clock time, so they are dropped at any depth. The battle-action
// wrapper at the bottom of gameManager.js leaves `logRunning = false` and `deathTriggerEffects = []` after every
// action, refused or not; a game no action has run on yet has neither, so both count as unset when at rest.
function stateOf(game) {
  const rest = { ...game };
  DROPPED.forEach(key => delete rest[key]);
  if (!rest.logRunning) delete rest.logRunning;
  if (Array.isArray(rest.deathTriggerEffects) && rest.deathTriggerEffects.length === 0) delete rest.deathTriggerEffects;
  return JSON.stringify(rest, (key, value) => (key === 'timestamp' ? undefined : value));
}

// One random-policy action for whoever is to act: a refused candidate is dropped and another is drawn.
// Then every auto end-turn the server would run. Returns { side, move, hero } or null if nothing was accepted.
function stepRandom(gm, game, rng) {
  const side = sideToAct(gm, game);
  if (side === null) return null;
  let candidates = listCandidates(gm, game, side);
  while (candidates.length > 0) {
    const move = randomPolicy(gm, game, side, candidates, rng, {});
    const hero = gm.getActingHero(game);
    const result = playMove(gm, game, side, move);
    if (result && result.success) {
      settleIdle(gm, game);
      return { side, move, hero, result };
    }
    candidates = candidates.filter(c => c !== move);
  }
  return null;
}

// Builds a seeded battle-only game in gm: teams drawn from `heroNames` (or forced with `teams`), draw order,
// `firstSide` (default: from the seed). The caller sets the random source.
function seededBattle(gm, rng, { gameId, teams = null, firstSide = null } = {}) {
  const drawn = teams || drawTeams(gm.heroes.map(h => h.name), rng);
  const game = setupBattle(gm, { gameId, teams: drawn });
  beginBattle(gm, game, { orders: drawn, firstSide: firstSide === null ? (rng() < 0.5 ? 0 : 1) : firstSide });
  settleIdle(gm, game);
  return game;
}

// randomStates(gm, count, seed) -> Iterable<game>: random-policy games paused at random battle moments (up to
// three moments per game). Each yielded game is registered in gm and must not be changed: copy it.
function* randomStates(gm, count, seed) {
  const rng = createRng(seed);
  let made = 0;
  let gameNo = 0;
  while (made < count) {
    const source = createRng((seed + 7919 * ++gameNo) >>> 0);
    let previous = setRandomSource(source);
    let game;
    try {
      game = seededBattle(gm, rng, { gameId: `states-${seed}-${gameNo}` });
    } finally {
      setRandomSource(previous);
    }
    for (let moment = 0; moment < 3 && made < count; moment++) {
      const steps = Math.floor(rng() * 40);
      previous = setRandomSource(source);
      try {
        for (let i = 0; i < steps && game.phase === 'battle' && turnsOf(game) < TURN_CAP; i++) {
          if (!stepRandom(gm, game, rng)) break;
        }
      } finally {
        setRandomSource(previous);
      }
      if (game.phase !== 'battle' || turnsOf(game) >= TURN_CAP || sideToAct(gm, game) === null) break;
      made++;
      yield game;
    }
  }
}

// bruteMoves(gm, game, side) -> Move[]: every move worth sending, legal or not
function bruteMoves(gm, game, side) {
  const heroes = game.players.flatMap(p => p.team);
  const names = [...new Set(heroes.map(h => h.name))];
  const out = names.map(target => ({ type: 'focus', target }));
  out.push({ type: 'attack' });
  const acting = gm.getActingHero(game);
  ((acting && acting.Ability) || []).forEach((ability, index) => {
    if (!needsAlly(acting, ability)) out.push({ type: 'ability', index, ally: null });
    else names.forEach(ally => out.push({ type: 'ability', index, ally }));
  });
  heroes.forEach(h => (h.Ability || []).forEach((_, index) => out.push({ type: 'chronoPick', ally: h.name, index })));
  out.push({ type: 'special' }, { type: 'returnControl' }, { type: 'endTurn' });
  return out;
}

module.exports = { stateOf, stepRandom, seededBattle, randomStates, bruteMoves };
