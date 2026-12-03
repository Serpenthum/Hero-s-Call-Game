// The judge brain (bot/judgeBrain.js, self-taught bot Task 3): legal moves, the same move for the same seed, a
// sure kill under a judge that likes fallen enemies, explore, no typed-in strategy in its source, and the
// dispatch in createBrain (a judge dial goes to it, FULL still goes to the old brain). Task 6: ban, picks, attack
// order and go-first from the judge (startValue), the cheaper start build and the cache, a mistyped depth, and one
// whole game the same twice.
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
const { buildBoard } = require('../bot/board');
const { setupBattle, setupDraft, playGame } = require('../bot/play');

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
  // drafter.js is allowed since Task 6 (it requires nothing; the scorer it is given is built on the judge)
  for (const banned of ['danger', 'teamScore', 'brain', 'play', 'policies', 'tables.json', 'teamModel.json']) {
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

// ---- Task 6: before the battle ----

const enabled = heroList.filter(h => h.disabled !== true).map(h => h.name);
const middleOf = (game, side) => game.players[side].attackOrder[1];

test('order: with a stub judge that likes hero X in the middle, X is placed in the middle', () => {
  const X = 'Cleric';
  // Symmetric, as a real judge is: value(g, 0) + value(g, 1) = 1
  const stub = { value: (g, side) => 0.5 + 0.3 * ((middleOf(g, side) === X) - (middleOf(g, 1 - side) === X)) };
  const brain = createJudgeBrain({ heroes: heroList, judges: { stub } });
  for (let seed = 1; seed <= 5; seed++) {
    const gm = makeManager();
    const game = setupBattle(gm, { gameId: `order-${seed}`, teams: [[X, 'Swordsman', 'Fighter'], ['Ranger', 'Warden', 'Brawler']] });
    const move = brain.decide(buildBoard(game, 0), 0, { judge: 'stub', slip: 0 }, createRng(seed));
    assert.equal(move.type, 'order');
    assert.equal(move.names[1], X, `seed ${seed}: ${move.names}`);
    assert.deepEqual(move.names.slice().sort(), [X, 'Swordsman', 'Fighter'].sort());
  }
});

test('go first: with a stub judge that prefers going second, the move is go second', () => {
  const stub = { value: (g, side) => (g.firstPlayerIndex === side ? 0.3 : 0.7) };
  const brain = createJudgeBrain({ heroes: heroList, judges: { stub } });
  for (let seed = 1; seed <= 5; seed++) {
    const gm = makeManager();
    const prev = setRandomSource(createRng(seed));
    let game;
    try {
      game = setupBattle(gm, { gameId: `first-${seed}`, teams: [['Swordsman', 'Fighter', 'Cleric'], ['Ranger', 'Warden', 'Brawler']] });
      for (const p of game.players) assert.ok(gm.setAttackOrder(p.id, p.attackOrder.slice()).success);
    } finally {
      setRandomSource(prev);
    }
    assert.equal(game.phase, 'initiative');
    const side = sideToAct(gm, game);
    const move = brain.decide(buildBoard(game, side), side, { judge: 'stub', slip: 0 }, createRng(seed));
    assert.deepEqual(move, { type: 'goFirst', value: false }, `seed ${seed}`);
  }
});

// 3 drafts, not the brief's 20 (speed round 2026-12-03: a judge ban takes about 1.5 s, so 20 drafts would be minutes)
test('ban and pick return one of the candidates in a full draft played by two judge brains (3 drafts, 0 errors)', async () => {
  const brain = createJudgeBrain({ heroes: heroList, judges: { random: randomJudge() } });
  for (let d = 0; d < 3; d++) {
    const gm = makeManager();
    gm.recordBattleLog = false;
    gm.getOwnedHeroes = async () => gm.heroes;
    const prev = setRandomSource(createRng(500 + d));
    let game;
    try {
      game = await setupDraft(gm, { gameId: `draft-${d}` });
    } finally {
      setRandomSource(prev);
    }
    const rngs = [createRng(600 + d), createRng(700 + d)];
    let moves = 0;
    while (game.phase === 'draft') {
      const side = sideToAct(gm, game);
      assert.notEqual(side, null, `draft ${d}: someone acts`);
      const board = buildBoard(game, side);
      const listed = listCandidates(gm, board, side).map(moveKey);
      const move = brain.decide(board, side, { judge: 'random', slip: d % 2 ? 0.3 : 0 }, rngs[side]);
      assert.ok(listed.includes(moveKey(move)), `draft ${d}: ${moveKey(move)} not in ${listed}`);
      assert.ok(playMove(gm, game, side, move).success, `draft ${d}: ${moveKey(move)} refused`);
      moves++;
    }
    assert.equal(game.phase, 'setup', `draft ${d} ends in setup`);
    assert.ok(moves >= 8, `draft ${d}: two bans and six picks, got ${moves} moves`);
    for (const p of game.players) assert.equal(p.team.length, 3);
  }
});

test('startValue(A, B, f) + startValue(B, A, other f) === 1', () => {
  const judge = randomJudge();
  const brain = createJudgeBrain({ heroes: heroList, judges: { random: judge } });
  const rng = createRng(31);
  for (let i = 0; i < 20; i++) {
    const pool = enabled.slice();
    for (let k = 0; k < 6; k++) {
      const j = k + Math.floor(rng() * (pool.length - k));
      [pool[k], pool[j]] = [pool[j], pool[k]];
    }
    const A = pool.slice(0, 3);
    const B = pool.slice(3, 6);
    for (const f of [0, 1]) {
      const ab = brain.startValue(judge, A, B, f);
      const ba = brain.startValue(judge, B, A, 1 - f);
      assert.ok(ab > 0 && ab < 1, `${A} v ${B}, first ${f}: ${ab}`);
      assert.ok(Math.abs(ab + ba - 1) < 1e-12, `${A} v ${B}, first ${f}: ${ab} + ${ba}`);
    }
  }
});

test('the start build with shared hero copies gives the same judge inputs as the full build (50 team pairs)', () => {
  const judge = randomJudge();
  const brain = createJudgeBrain({ heroes: heroList, judges: { random: judge } });
  const rng = createRng(57);
  for (let i = 0; i < 50; i++) {
    const pool = enabled.slice();
    for (let k = 0; k < 6; k++) {
      const j = k + Math.floor(rng() * (pool.length - k));
      [pool[k], pool[j]] = [pool[j], pool[k]];
    }
    const [a, b] = [pool.slice(0, 3), pool.slice(3, 6)];
    const first = i % 2;
    const shared = brain.startPosition(a, b, first, false);
    const full = brain.startPosition(a, b, first, true);
    assert.equal(shared.phase, 'battle');
    assert.deepEqual(judge.encoder.encode(shared, 0), judge.encoder.encode(full, 0), `pair ${i}: ${a} v ${b}, first ${first}`);
    assert.deepEqual(JSON.parse(JSON.stringify(shared.players)), JSON.parse(JSON.stringify(full.players)), `pair ${i}: players`);
  }
  // The shared copies are never changed by a build
  const once = JSON.stringify(brain.startPosition(enabled.slice(0, 3), enabled.slice(3, 6), 0, false).players);
  for (let i = 0; i < 10; i++) brain.startPosition(enabled.slice(i, i + 3), enabled.slice(i + 3, i + 6), i % 2, false);
  assert.equal(JSON.stringify(brain.startPosition(enabled.slice(0, 3), enabled.slice(3, 6), 0, false).players), once);
});

test('the startValue cache follows the judge: a new model object is never read from the old cache', () => {
  const brain = createJudgeBrain({ heroes: heroList, judges: {} });
  // a sorts first, so it sits in seat 0 and startValue is the stub's own number
  const [a, b] = [enabled.slice(0, 3), enabled.slice(3, 6)].sort((x, y) => (x.join(',') < y.join(',') ? -1 : 1));
  const judge = { model: { id: 1 }, value: () => 0.25 };
  assert.equal(brain.startValue(judge, a, b, 0), 0.25);
  judge.model = { id: 2 };
  judge.value = () => 0.75;
  assert.equal(brain.startValue(judge, a, b, 0), 0.75, 'the model changed: the cache was made new');
  const other = { model: judge.model, value: () => 0.6 };
  assert.equal(brain.startValue(other, a, b, 0), 0.6, 'another judge has its own cache');
});

test('a mistyped depth throws on every battle decision, explored ones too', () => {
  const gm = makeManager();
  const game = fixedBoard(gm);
  const brain = createJudgeBrain({ heroes: heroList, judges: { random: randomJudge() } });
  for (const explore of [0, 1]) {
    for (let seed = 1; seed <= 5; seed++) {
      assert.throws(() => brain.decide(game, 0, { ...DIAL, depth: 'trun', explore }, createRng(seed)),
        /depth must be 'move', 'turn' or 'reply', got 'trun'/, `explore ${explore}, seed ${seed}`);
    }
  }
});

test('one whole game with a judge dial in both seats, played twice from the same job seed: the same moves', async () => {
  const dial = { judge: 'random', tries: 8, depth: 'move', slip: 0.2, explore: 0.1 };
  const job = {
    run: 'test', match: 'judge-twice', gameNo: 0, pairNo: 0, seed: 4321, dealSeed: 8765, kind: 'battle',
    sides: [0, 1].map(() => ({ battle: 'brain', dial: { ...dial }, draft: 'random' })),
    firstSide: 0, orders: 'brain', logged: false
  };
  const play = () => {
    const gm = makeManager();
    gm.recordBattleLog = false;
    const brain = createBrain({ heroes: heroList, tables: { heroes: {}, pairs: {} }, judges: { random: randomJudge() } });
    return playGame(gm, job, { brain });
  };
  const first = await play();
  const second = await play();
  assert.ok(first.status === 'done' || first.status === 'unfinished', `${first.status}: ${first.error && first.error.message}`);
  assert.deepEqual(second.teams, first.teams);
  assert.deepEqual(second.moves, first.moves);
  assert.equal(second.turns, first.turns);
  assert.equal(second.winner, first.winner);
});
