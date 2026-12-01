// Copying a game for look-ahead (spec "Copying a game, and what makes it safe"): a copy plays exactly like the
// original, playing a copy never touches the original, and a move the engine refuses changes nothing.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, resetDice } = require('./support/battle');
const { stateOf, stepRandom, seededBattle, randomStates } = require('./support/bot');
const { setRandomSource } = require('../utils');
const { createRng } = require('../bot/rng');
const { copyGame, loadInto } = require('../bot/copyGame');
const { listCandidates, playMove, turnsOf, sideToAct, moveKey, TURN_CAP } = require('../bot/moves');

afterEach(() => { setRandomSource(null); resetDice(); });

function arenaManager() {
  const gm = makeManager();
  gm.recordBattleLog = false;
  return gm;
}

// Plays `steps` random-policy actions (or to the end / the cap when steps is Infinity) with the given dice
// source and policy stream
function playOn(gm, game, source, rng, steps = Infinity) {
  const previous = setRandomSource(source);
  try {
    for (let i = 0; i < steps && game.phase === 'battle' && turnsOf(game) < TURN_CAP; i++) {
      if (!stepRandom(gm, game, rng)) break;
    }
  } finally {
    setRandomSource(previous);
  }
}

// The same seeded game, rebuilt from scratch in gm and played to `steps` actions
function replay(gm, seed, steps) {
  gm.games.clear();
  gm.playerGameMap.clear();
  const source = createRng(seed);
  const rng = createRng((seed ^ 0x2545f491) >>> 0);
  const previous = setRandomSource(source);
  let game;
  try {
    game = seededBattle(gm, rng, { gameId: `copy-${seed}` });
  } finally {
    setRandomSource(previous);
  }
  playOn(gm, game, source, rng, steps);
  return game;
}

test('same seed, same game', () => {
  const gm = arenaManager();
  const scratch = arenaManager();
  const pick = createRng(31337);
  let compared = 0;
  for (let g = 0; g < 40; g++) {
    const seed = 9000 + g;
    for (let moment = 0; moment < 3; moment++) {
      const steps = Math.floor(pick() * 60);
      const original = replay(gm, seed, steps);
      if (original.phase !== 'battle') continue;
      const copy = loadInto(scratch, copyGame(original));
      assert.equal(stateOf(copy), stateOf(original), 'the copy starts equal');
      // Continue both with the same dice seed and the same policy seed
      const continueSeed = (seed * 7 + moment) >>> 0;
      playOn(gm, original, createRng(continueSeed), createRng(continueSeed + 1));
      playOn(scratch, copy, createRng(continueSeed), createRng(continueSeed + 1));
      assert.ok(original.phase === 'ended' || turnsOf(original) >= TURN_CAP, 'the original was played out');
      assert.equal(stateOf(copy), stateOf(original), `game ${g}, moment ${moment} (${steps} steps in): same end`);
      compared++;
    }
  }
  assert.ok(compared >= 60, `${compared} copies compared`);
});

test('no leaks', () => {
  const gm = arenaManager();
  const scratch = arenaManager();
  let n = 0;
  for (const original of randomStates(gm, 30, 2718)) {
    n++;
    const before = stateOf(original);
    const copy = loadInto(scratch, copyGame(original));
    playOn(scratch, copy, createRng(n), createRng(n + 100));
    assert.ok(copy.phase === 'ended' || turnsOf(copy) >= TURN_CAP, 'the copy was played out');
    assert.notEqual(stateOf(copy), before, 'the copy moved on');
    assert.equal(stateOf(original), before, `state ${n}: the original is unchanged`);
  }
  assert.equal(n, 30);
});

test('refusals change nothing', () => {
  const gm = arenaManager();
  const scratch = arenaManager();
  let states = 0;
  let refused = 0;
  for (const game of randomStates(gm, 300, 1618)) {
    states++;
    const side = sideToAct(gm, game);
    for (const move of listCandidates(gm, game, side)) {
      const copy = loadInto(scratch, copyGame(game));
      const before = stateOf(copy);
      const previous = setRandomSource(createRng(states));
      let result;
      try {
        result = playMove(scratch, copy, side, move);
      } finally {
        setRandomSource(previous);
      }
      if (result.success) continue;
      refused++;
      assert.equal(stateOf(copy), before, `state ${states}: refused ${moveKey(move)} (${result.error}) changed the game`);
    }
  }
  assert.equal(states, 300);
  assert.ok(refused > 0, `${refused} refusals checked`);
});
