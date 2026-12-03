// The equal-time budget (self-taught bot Task 4): JUDGE_TRIES in judgeBrain.js and the tries sizes the speed run
// rounds to (arena.js roundTries).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JUDGE_TRIES } = require('../bot/judgeBrain');
const { roundTries, TRIES_SIZES } = require('../bot/arena');

test('JUDGE_TRIES: the three depths, each a whole number of tries from 1 to 4096, frozen', () => {
  assert.deepEqual(Object.keys(JUDGE_TRIES).sort(), ['move', 'reply', 'turn']);
  for (const tries of Object.values(JUDGE_TRIES)) {
    assert.ok(Number.isInteger(tries) && tries >= 1 && tries <= 4096, `bad tries ${tries}`);
    assert.ok(TRIES_SIZES.includes(tries), `${tries} is not a power of two times 1 or 1.5`);
  }
  assert.ok(Object.isFrozen(JUDGE_TRIES));
});

test('roundTries: down to a power of two times 1 or 1.5, capped at 4096', () => {
  assert.equal(roundTries(980), 768);
  assert.equal(roundTries(768), 768);
  assert.equal(roundTries(767), 512);
  assert.equal(roundTries(1100), 1024);
  assert.equal(roundTries(1600), 1536);
  assert.equal(roundTries(100000), 4096);
  assert.equal(roundTries(0.5), 1);
});
