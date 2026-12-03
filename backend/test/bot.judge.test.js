// The judge (bot/judge.js) and its trainer (bot/judgeTrain.js).
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const heroList = require('../heros.json');
const { makeManager } = require('./support/battle');
const { randomStates } = require('./support/bot');
const { setRandomSource } = require('../utils');
const { createRng } = require('../bot/rng');
const { buildBoard } = require('../bot/board');
const { setupBattle, beginBattle } = require('../bot/play');
const { createEncoder, SLOT_NAMES } = require('../bot/judgeInputs');
const { newModel, createJudge, createNet, flatWeights, heroesHash, PARTS } = require('../bot/judge');
const { train, saveModel, loadModel, createTrainer } = require('../bot/judgeTrain');

afterEach(() => { setRandomSource(null); });

const enc = createEncoder(heroList);
const freshModel = (seed = 3) => ({
  ...newModel({ heroNames: enc.heroNames, slotSize: enc.slotSize, globalSize: enc.globalSize, rng: createRng(seed) }),
  heroesHash: heroesHash(heroList)
});

// A made-up sample: random slot inputs, random heroes (some spots empty), yes/no global inputs
function fakeSample(rng, result = 0) {
  const slot = () => ({
    hero: rng() < 0.15 ? -1 : Math.floor(rng() * enc.heroNames.length),
    x: Float32Array.from({ length: enc.slotSize }, () => rng())
  });
  const global = Float32Array.from({ length: enc.globalSize }, () => (rng() < 0.5 ? 1 : 0));
  return { mine: [slot(), slot(), slot()], theirs: [slot(), slot(), slot()], global, result };
}

// Boards of random games at random battle moments
function boards(count, seed) {
  const gm = makeManager();
  gm.recordBattleLog = false;
  return [...randomStates(gm, count, seed)].map(game => buildBoard(game, 0));
}

test('value(game, 0) + value(game, 1) === 1 within 1e-9', () => {
  const judge = createJudge(freshModel(), heroList);
  for (const board of boards(60, 23)) {
    const v0 = judge.value(board, 0), v1 = judge.value(board, 1);
    assert.ok(v0 > 0 && v0 < 1 && v1 > 0 && v1 < 1);
    assert.ok(Math.abs(v0 + v1 - 1) < 1e-9, `${v0} + ${v1}`);
    // The flipped global inputs are the other side's own: judging side 1's encoding gives the same number
    assert.ok(Math.abs(judge.valueOf(judge.encoder.encode(board, 1)) - v1) < 1e-12);
  }
});

test('a hero missing from model.heroNames plays with a zero description and one warning', () => {
  const full = freshModel();
  const gone = 'Ninja';
  const r = full.heroNames.indexOf(gone);
  const E = full.embed;
  // The same model without the hero, and the full model with the hero's description zeroed
  const cut = { ...full, heroNames: full.heroNames.filter(n => n !== gone),
    weights: { ...full.weights, heroes: full.weights.heroes.filter((_, i) => Math.floor(i / E) !== r) } };
  const zeroed = { ...full, weights: { ...full.weights, heroes: full.weights.heroes.map((v, i) => (Math.floor(i / E) === r ? 0 : v)) } };
  const judge = createJudge(cut, heroList);
  assert.equal(judge.warnings.length, 1);
  assert.match(judge.warnings[0], /Ninja/);
  const reference = createJudge(zeroed, heroList);
  assert.deepEqual(reference.warnings, []);
  const gm = makeManager();
  gm.recordBattleLog = false;
  setRandomSource(createRng(5));
  const teams = [['Ninja', 'Paladin', 'Angel'], ['Hacker', 'Timekeeper', 'Mech']];
  const game = setupBattle(gm, { gameId: 'judge-missing', teams });
  beginBattle(gm, game, { orders: teams, firstSide: 0 });
  const board = buildBoard(game, 0);
  assert.equal(judge.value(board, 0), reference.value(board, 0));
  // A heroes hash other than today's is a warning too, never a throw
  const old = createJudge({ ...full, heroesHash: '00000000' }, heroList);
  assert.equal(old.warnings.length, 1);
  assert.match(old.warnings[0], /00000000/);
});

test('gradients match numeric gradients within 1e-4 on 5 random samples', () => {
  const model = freshModel(7);
  const flat = flatWeights(model);
  const net = createNet(model, flat);
  const trainer = createTrainer(net);
  const rng = createRng(11);
  const samples = [1, 0, 0.5, 1, 0].map(result => fakeSample(rng, result));
  const grad = new Float64Array(flat.length);
  for (const s of samples) trainer.lossAndGradient(s, grad);
  const scratch = new Float64Array(flat.length);
  const lossAll = () => samples.reduce((sum, s) => sum + trainer.lossAndGradient(s, scratch), 0);
  const { offsets, sizes, embed } = net.shape;
  for (const part of PARTS) {
    for (let n = 0; n < 40; n++) {
      let i = offsets[part] + Math.floor(rng() * sizes[part]);
      // Half the hero checks land on a hero the samples use
      const used = samples[0].mine[0].hero;
      if (part === 'heroes' && used >= 0 && n % 2 === 0) i = offsets.heroes + used * embed + (n % embed);
      const keep = flat[i], eps = 1e-5;
      flat[i] = keep + eps;
      const up = lossAll();
      flat[i] = keep - eps;
      const down = lossAll();
      flat[i] = keep;
      const numeric = (up - down) / (2 * eps);
      const err = Math.abs(numeric - grad[i]) / Math.max(1, Math.abs(numeric), Math.abs(grad[i]));
      assert.ok(err < 1e-4, `${part}[${i - offsets[part]}]: backward ${grad[i]}, numeric ${numeric}`);
    }
  }
});

test('training learns a planted rule: result = 1 when my total health share > theirs (holdoutAccuracy > 0.9 on 4,000 made-up samples)', () => {
  const share = SLOT_NAMES.indexOf('healthShare');
  const rng = createRng(11);
  const total = team => team.reduce((sum, slot) => sum + slot.x[share], 0);
  const samples = Array.from({ length: 4000 }, () => {
    const s = fakeSample(rng);
    s.result = total(s.mine) > total(s.theirs) ? 1 : 0;
    return s;
  });
  const out = train(samples, { epochs: 20, rng: createRng(5), heroNames: enc.heroNames });
  assert.ok(out.holdoutAccuracy > 0.9, `holdoutAccuracy ${out.holdoutAccuracy}`);
  assert.ok(out.trainLoss < Math.log(2) && out.holdoutLoss < Math.log(2));
  assert.equal(out.model.generation, 1);
  // Same samples, same seed: the same model
  const again = train(samples, { epochs: 20, rng: createRng(5), heroNames: enc.heroNames });
  assert.deepEqual(again.model, out.model);
});

test('save then load gives the same value on 20 positions', () => {
  const rng = createRng(2);
  const samples = Array.from({ length: 300 }, () => fakeSample(rng, rng() < 0.5 ? 1 : 0));
  const { model } = train(samples, { epochs: 2, rng: createRng(3), heroNames: enc.heroNames });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'judge-')), 'model.json');
  saveModel(file, model);
  const back = loadModel(file);
  const a = createJudge(model, heroList), b = createJudge(back, heroList);
  for (const board of boards(20, 31)) {
    for (const side of [0, 1]) assert.equal(b.value(board, side), a.value(board, side));
  }
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test('a saved model of the default size is under 2 MB', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'judge-')), 'model.json');
  saveModel(file, freshModel());
  assert.ok(fs.statSync(file).size < 2 * 1024 * 1024, `${fs.statSync(file).size} bytes`);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test('judge.js is a brain module: no Node-only features', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'bot', 'judge.js'), 'utf8');
  for (const word of ["require('fs')", "require('path')", 'worker_threads', 'Buffer', 'process.']) {
    assert.ok(!text.includes(word), `judge.js uses ${word}`);
  }
});
