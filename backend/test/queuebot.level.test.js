// A player's bot level: up one after a win against a bot, down one after a loss, kept within 1-10.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { START_LEVEL, MIN_LEVEL, MAX_LEVEL, nextLevel } = require('../queueBot/level');

test('a player starts at bot level 6, within 1-10', () => {
  assert.equal(START_LEVEL, 6);
  assert.equal(MIN_LEVEL, 1);
  assert.equal(MAX_LEVEL, 10);
});

test('a win raises the level by one, a loss lowers it by one', () => {
  assert.equal(nextLevel(6, true), 7);
  assert.equal(nextLevel(6, false), 5);
});

test('the level never leaves 1-10', () => {
  assert.equal(nextLevel(10, true), 10);
  assert.equal(nextLevel(1, false), 1);
});
