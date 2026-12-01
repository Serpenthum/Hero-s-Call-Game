// Bot base modules: the seeded random stream (bot/rng.js) and the game copy (bot/copyGame.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRng, nextSeed } = require('../bot/rng');
const { copyGame, loadInto } = require('../bot/copyGame');
const { makeManager, startBattle, hero } = require('./support/battle');

const draws = (rng, n) => Array.from({ length: n }, () => rng());

test('the same seed gives the same 1,000 numbers, all in [0,1)', () => {
  const a = draws(createRng(1), 1000);
  const b = draws(createRng(1), 1000);
  assert.deepEqual(a, b);
  a.forEach(x => assert.ok(x >= 0 && x < 1, `${x} is in [0,1)`));
});

test('different seeds differ in the first 10 numbers', () => {
  assert.notDeepEqual(draws(createRng(1), 10), draws(createRng(2), 10));
});

test('the mean of 100,000 draws is 0.5 within 0.01', () => {
  const rng = createRng(1);
  let sum = 0;
  for (let i = 0; i < 100000; i++) sum += rng();
  const mean = sum / 100000;
  assert.ok(Math.abs(mean - 0.5) <= 0.01, `mean ${mean}`);
});

test('nextSeed gives a uint32 and follows the stream', () => {
  const s1 = nextSeed(createRng(5));
  const s2 = nextSeed(createRng(5));
  assert.equal(s1, s2);
  assert.ok(Number.isInteger(s1) && s1 >= 0 && s1 < 2 ** 32);
});

function battle() {
  const gm = makeManager();
  const game = startBattle(gm, ['Barbarian', 'Ranger', 'Assassin'], ['Barbarian', 'Ranger', 'Assassin']);
  return { gm, game };
}

test('copyGame empties the five presentation and connection fields', () => {
  const { game } = battle();
  const timeout = setTimeout(() => {}, 60000);
  try {
    game.disconnectionTimers.set('p0', { startTime: 1, timeoutId: timeout, surrendered: false });
    game.spectators = ['s1'];
    game.log = [{ kind: 'x' }];
    game.battleLog = [{ type: 'x' }];
    game.soundNotes = [{ type: 'trigger' }];
    const copy = copyGame(game);
    assert.ok(copy.disconnectionTimers instanceof Map);
    assert.equal(copy.disconnectionTimers.size, 0);
    assert.equal(copy.spectators.length, 0);
    assert.equal(copy.log.length, 0);
    assert.equal(copy.battleLog.length, 0);
    assert.equal(copy.soundNotes.length, 0);
    assert.equal(game.disconnectionTimers.size, 1, 'the original keeps its timer');
    assert.equal(game.log.length, 1, 'the original keeps its log');
  } finally {
    clearTimeout(timeout);
  }
});

test('changing a hero on the copy leaves the original unchanged', () => {
  const { game } = battle();
  const before = hero(game, 0, 'Barbarian').currentHP;
  const copy = copyGame(game);
  hero(copy, 0, 'Barbarian').currentHP = before - 5;
  assert.equal(hero(game, 0, 'Barbarian').currentHP, before);
  assert.equal(hero(copy, 0, 'Barbarian').currentHP, before - 5);
});

test('two references to one hero stay one object in the copy', () => {
  const { game } = battle();
  game.sharedRef = game.players[1].team[2];
  const copy = copyGame(game);
  assert.equal(copy.sharedRef, copy.players[1].team[2]);
  assert.notEqual(copy.sharedRef, game.players[1].team[2]);
});

test('loadInto leaves the copy as the only game, under its id and both player ids', () => {
  const { gm, game } = battle();
  const copy = copyGame(game);
  const scratch = makeManager();
  startBattle(scratch, ['Barbarian', 'Ranger', 'Assassin'], ['Barbarian', 'Ranger', 'Assassin']);
  assert.equal(loadInto(scratch, copy), copy);
  assert.equal(scratch.games.size, 1);
  assert.equal(scratch.games.get(copy.id), copy);
  copy.players.forEach(p => assert.equal(scratch.playerGameMap.get(p.id), copy.id));
  assert.equal(gm.games.get(game.id), game, 'the original manager is untouched');
});
