// Engine switches for the bot arena: the seedable random source (utils.js) and the battle-log switch
// (gm.recordBattleLog). Both change nothing when unset / on.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, setRandom, resetDice } = require('./support/battle');
const { rollDice, shuffleArray, setRandomSource } = require('../utils');
const { createRng } = require('../bot/rng');

afterEach(() => { setRandomSource(null); resetDice(); });

test('with no source, rolls follow Math.random, even when a test swaps it', () => {
  setRandomSource(null); setRandom(0.5);
  assert.equal(rollDice(20), 11); resetDice();
});

test('the same seed gives the same rolls; null goes back to Math.random', () => {
  setRandomSource(createRng(7)); const a = Array.from({ length: 50 }, () => rollDice(6));
  setRandomSource(createRng(7)); const b = Array.from({ length: 50 }, () => rollDice(6));
  assert.deepEqual(a, b); setRandomSource(null); setRandom(0); assert.equal(rollDice(6), 1); resetDice();
});

test('setRandomSource returns the previous source', () => {
  const f = () => 0.25;
  const g = () => 0.75;
  setRandomSource(null);
  assert.equal(setRandomSource(f), null);
  assert.equal(setRandomSource(g), f);
  assert.equal(setRandomSource(null), g);
  assert.equal(setRandomSource(null), null);
});

test('shuffleArray uses the source', () => {
  const items = Array.from({ length: 20 }, (_, i) => i);
  setRandomSource(createRng(11)); const a = shuffleArray(items);
  setRandomSource(createRng(11)); const b = shuffleArray(items);
  assert.deepEqual(a, b);
  assert.deepEqual([...a].sort((x, y) => x - y), items, 'still the same 20 items');
  assert.deepEqual(items, Array.from({ length: 20 }, (_, i) => i), 'the input is not changed');
});

const TEAM_A = ['Fighter', 'Cleric', 'Reaper'];
const TEAM_B = ['Swordsman', 'Brawler', 'Fighter'];
const TURN_CAP = 200;

// One seeded random-policy game: each turn focus a random enemy that can be focused, attack it, end the turn.
// The engine's dice come from the seed; the policy's choices come from its own seeded stream.
function playSeeded(seed, recordBattleLog) {
  const gm = makeManager();
  gm.recordBattleLog = recordBattleLog;
  const previous = setRandomSource(createRng(seed));
  try {
    const pick = createRng(seed + 1000);
    const game = startBattle(gm, TEAM_A, TEAM_B);
    game.rewardsSettled = true;
    let actions = 0;
    while (game.phase === 'battle' && actions < TURN_CAP) {
      actions++;
      const turn = gm.getCurrentTurnInfo(game);
      if (!turn) break;
      const pid = turn.player.id;
      const foes = game.players[1 - turn.playerIndex].team.filter(h => h.currentHP > 0);
      // Try the alive enemies in a seeded random order until one can be focused
      const order = foes.map(h => ({ h, k: pick() })).sort((x, y) => x.k - y.k).map(x => x.h);
      const target = order.find(h => gm.selectTarget(pid, h.name).success);
      if (target && game.phase === 'battle') gm.basicAttack(pid, target.name);
      if (game.phase === 'battle' && gm.getCurrentTurnInfo(game)?.player.id === pid) gm.endTurn(pid);
    }
    return { game, actions };
  } finally {
    setRandomSource(previous);
  }
}

// The game as JSON without its log fields, its timers and what differs between any two games (id, clock)
function comparable(game) {
  const copy = { ...game };
  ['log', 'logSeq', 'logTurn', 'actionSeq', 'battleLog', 'disconnectionTimers', 'id', 'createdAt'].forEach(k => delete copy[k]);
  // timestamp keys (Date.now in result items kept on heroes and the game) are clock time, so drop them at any depth
  return JSON.parse(JSON.stringify(copy, (key, value) => (key === 'timestamp' ? undefined : value)));
}

test('battle-log switch off: same seed, same moves, same final state', () => {
  const on = playSeeded(42, true);
  const off = playSeeded(42, false);
  assert.ok(on.actions > 1, 'the game was played');
  assert.equal(off.actions, on.actions, 'same number of moves');
  assert.ok(Array.isArray(on.game.log) && on.game.log.length > 0, 'the on game has a log');
  assert.equal(off.game.log, undefined, 'the off game has none');
  assert.deepEqual(comparable(off.game), comparable(on.game), 'turning the log off changes nothing else');
  // And with the log off, the same seed plays the same game again
  const again = playSeeded(42, false);
  assert.deepEqual(comparable(again.game), comparable(off.game));
});

test('switch on writes game.log; switch off leaves it undefined', () => {
  for (const recordBattleLog of [true, false]) {
    const gm = makeManager();
    if (!recordBattleLog) gm.recordBattleLog = false;
    else assert.equal(gm.recordBattleLog, true, 'on by default');
    setRandom(0.5);
    const game = startBattle(gm, TEAM_A, TEAM_B);
    assert.ok(gm.selectTarget('p0', 'Swordsman').success);
    const result = gm.basicAttack('p0', 'Swordsman');
    assert.equal(result.success, true);
    if (recordBattleLog) {
      assert.ok(Array.isArray(game.log) && game.log.length > 0, 'the attack is in the log');
      assert.deepEqual(result.gameState.log, game.log.slice(-result.gameState.log.length));
    } else {
      assert.equal(game.log, undefined);
      assert.equal(game.logTurn, undefined);
      assert.equal(game.logRunning, false, 'logRunning is still set and cleared');
      assert.deepEqual(game.deathTriggerEffects, [], 'death triggers are still cleared');
    }
    resetDice();
  }
});
