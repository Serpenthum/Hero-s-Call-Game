// The judge brain (bot/judgeBrain.js, self-taught bot Task 3): legal moves, the same move for the same seed, a
// sure kill under a judge that likes fallen enemies, explore, no typed-in strategy in its source, and the
// dispatch in createBrain (a judge dial goes to it, FULL still goes to the old brain).
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const heroList = require('../heros.json');
const { makeManager, startBattle, hero, setD20, resetDice, select } = require('./support/battle');
const { randomStates } = require('./support/bot');
const { setRandomSource } = require('../utils');
const { createRng } = require('../bot/rng');
const { copyGame, loadInto } = require('../bot/copyGame');
const { moveKey, listCandidates, playMove, sideToAct } = require('../bot/moves');
const { createEncoder } = require('../bot/judgeInputs');
const { newModel, createJudge } = require('../bot/judge');
const { createJudgeBrain } = require('../bot/judgeBrain');
const { createBrain, FULL } = require('../bot/brain');

afterEach(() => { setRandomSource(null); resetDice(); });

// A random-weights judge, the arena's 'random' model (round 0)
function randomJudge() {
  const encoder = createEncoder(heroList);
  return createJudge(newModel({
    heroNames: encoder.heroNames, slotSize: encoder.slotSize, globalSize: encoder.globalSize, rng: createRng(0)
  }), heroList);
}

const DIAL = { judge: 'random', tries: 64, depth: 'move', slip: 0 };

// Seat 0's turn, Swordsman acting, focus on Warden; built under a fixed random source so it is the same every run
function fixedBoard(gm) {
  const prev = setRandomSource(createRng(77));
  try {
    const game = startBattle(gm, ['Swordsman', 'Fighter', 'Cleric'], ['Ranger', 'Warden', 'Brawler']);
    select(gm, 'p0', 'Warden');
    return game;
  } finally {
    setRandomSource(prev);
  }
}

test('decide returns one of listCandidates for 50 positions of random games', () => {
  const gm = makeManager();
  const brain = createJudgeBrain({ heroes: heroList, judges: { random: randomJudge() } });
  const lister = makeManager();
  let n = 0;
  for (const game of randomStates(gm, 50, 4242)) {
    const side = sideToAct(gm, game);
    const board = copyGame(game);
    const listed = listCandidates(lister, loadInto(lister, copyGame(board)), side).map(moveKey);
    const depth = ['move', 'turn', 'reply'][n % 3];
    const move = brain.decide(board, side, { ...DIAL, depth, slip: n % 2 ? 0.3 : 0 }, createRng(n + 1));
    assert.ok(listed.includes(moveKey(move)), `position ${n} (${depth}): ${moveKey(move)} not in ${listed}`);
    n++;
  }
  assert.equal(n, 50);
  assert.equal(brain.stats.decisions, 50);
});

test('same board, same rng seed: same move, 20 times', () => {
  const gm = makeManager();
  const game = fixedBoard(gm);
  const brain = createJudgeBrain({ heroes: heroList, judges: { random: randomJudge() } });
  for (const depth of ['move', 'turn', 'reply']) {
    const dial = { ...DIAL, depth, slip: 0.3 };
    const first = moveKey(brain.decide(game, 0, dial, createRng(9)));
    for (let i = 0; i < 20; i++) assert.equal(moveKey(brain.decide(game, 0, dial, createRng(9))), first, `${depth}, time ${i}`);
  }
});

test('a judge that returns 1 for positions where an enemy has fallen makes the brain take a sure kill', () => {
  const gm = makeManager();
  setD20(20); // every attack roll hits
  const game = startBattle(gm, ['Swordsman', 'Fighter', 'Cleric'], ['Ranger', 'Warden', 'Brawler']);
  hero(game, 1, 'Ranger').currentHP = 1;
  select(gm, 'p0', 'Ranger');
  // Not a learned judge: only the brain's search is under test here
  const stub = { value: (g, side) => (g.players[1 - side].team.some(h => h.currentHP <= 0) ? 1 : 0) };
  const brain = createJudgeBrain({ heroes: heroList, judges: { stub } });
  for (let seed = 1; seed <= 5; seed++) {
    const move = brain.decide(game, 0, { judge: 'stub', tries: 64, depth: 'move', slip: 0 }, createRng(seed));
    const check = makeManager();
    const copy = loadInto(check, copyGame(game));
    assert.ok(playMove(check, copy, 0, move).success, `seed ${seed}: ${moveKey(move)} taken`);
    assert.ok(hero(copy, 1, 'Ranger').currentHP <= 0, `seed ${seed}: ${moveKey(move)} does not kill the Ranger`);
  }
  assert.equal(hero(game, 1, 'Ranger').currentHP, 1, 'the board is never changed');
});

test('with explore 1 the move is uniformly random; with explore 0 it never is', () => {
  const gm = makeManager();
  const game = fixedBoard(gm);
  const brain = createJudgeBrain({ heroes: heroList, judges: { random: randomJudge() } });
  // The moves the engine takes here (explore draws among those)
  const taken = listCandidates(gm, copyGame(game), 0).filter(move => {
    const check = makeManager();
    return playMove(check, loadInto(check, copyGame(game)), 0, move).success;
  }).map(moveKey);
  assert.ok(taken.length >= 2, `several moves to draw from: ${taken}`);
  const counts = Object.fromEntries(taken.map(key => [key, 0]));
  const N = 600;
  for (let i = 0; i < N; i++) {
    const move = brain.decide(game, 0, { ...DIAL, tries: 8, explore: 1 }, createRng(1000 + i));
    assert.equal(brain.stats.lastExplored, true, `decision ${i} is marked explored`);
    assert.ok(moveKey(move) in counts, `decision ${i}: ${moveKey(move)} is a move the engine takes`);
    counts[moveKey(move)]++;
  }
  // Each share within 5 standard deviations of 1 / k
  const p = 1 / taken.length;
  const sd = Math.sqrt(N * p * (1 - p));
  for (const [key, count] of Object.entries(counts)) {
    assert.ok(Math.abs(count - N * p) < 5 * sd, `${key}: ${count} of ${N}, expected about ${Math.round(N * p)}`);
  }
  for (let i = 0; i < 30; i++) {
    brain.decide(game, 0, { ...DIAL, tries: 8, explore: 0 }, createRng(2000 + i));
    assert.equal(brain.stats.lastExplored, false, `explore 0, decision ${i}`);
  }
});

test('judgeBrain.js requires nothing from danger.js, teamScore.js, and uses no fastPolicy/quickRoutine/playout', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'bot', 'judgeBrain.js'), 'utf8');
  // Comments may name what the brain does not use; the code may not
  const code = source.replace(/\/\/.*$/gm, '');
  const required = [...code.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1]);
  const names = required.map(r => path.basename(r).replace(/\.js$/, ''));
  for (const banned of ['danger', 'teamScore', 'drafter', 'brain', 'tables.json', 'teamModel.json']) {
    assert.ok(!names.includes(banned), `judgeBrain.js requires ${banned}`);
  }
  for (const word of ['fastPolicy', 'quickRoutine', 'tutorialPolicy', 'playout', 'leanChoice', 'tables.json',
    'teamModel.json']) {
    assert.ok(!code.includes(word), `judgeBrain.js code mentions ${word}`);
  }
  for (const word of ["require('fs')", "require('path')", 'worker_threads', 'Buffer', 'process.']) {
    assert.ok(!code.includes(word), `judgeBrain.js uses ${word} (brain modules stay plain JS)`);
  }
});

test('createBrain with a judge dial and no such model throws by name', () => {
  const gm = makeManager();
  const game = fixedBoard(gm);
  const brain = createBrain({ heroes: heroList, tables: { heroes: {}, pairs: {} }, judges: { random: randomJudge() } });
  assert.throws(() => brain.decide(game, 0, { ...DIAL, judge: 'gen7' }, createRng(1)), /brain: no judge model 'gen7'/);
  const none = createBrain({ heroes: heroList, tables: { heroes: {}, pairs: {} } });
  assert.throws(() => none.decide(game, 0, DIAL, createRng(1)), /brain: no judge model 'random'/);
  // A judge dial that names a loaded model goes to the judge brain, and its counts show in the brain's stats
  const move = brain.decide(game, 0, { ...DIAL, explore: 1 }, createRng(1));
  assert.ok(move && typeof move.type === 'string');
  assert.equal(brain.stats.decisions, 1);
  assert.equal(brain.stats.lastExplored, true);
});

test('a FULL dial still goes to the old brain: same five moves as before on a fixed board', () => {
  // Recorded 2026-12-03 with brain.js before the judge dispatch (seeds 1..5, FULL, fixedBoard)
  const before = [
    { type: 'ability', index: 0, ally: null }, { type: 'attack' }, { type: 'attack' },
    { type: 'ability', index: 0, ally: null }, { type: 'attack' }
  ];
  const gm = makeManager();
  const game = fixedBoard(gm);
  const brain = createBrain({ heroes: heroList, tables: { heroes: {}, pairs: {} }, judges: { random: randomJudge() } });
  for (let seed = 1; seed <= 5; seed++) {
    assert.deepEqual(brain.decide(game, 0, FULL, createRng(seed)), before[seed - 1], `seed ${seed}`);
    assert.equal(brain.stats.lastExplored, false);
  }
});
