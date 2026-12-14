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
const { newModel, createJudge, createNet, flatWeights, flipGlobal, heroesHash, PARTS } = require('../bot/judge');
const { train, saveModel, loadModel, createTrainer, splitHoldout, splitByGameHash } = require('../bot/judgeTrain');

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
    // Where the flipped global inputs are the other side's own, judging side 1's encoding gives the same number
    // (flipGlobal is not exact on a tied initiative roll, an ended game or no side to act: those are skipped)
    const e0 = judge.encoder.encode(board, 0), e1 = judge.encoder.encode(board, 1);
    const flipped = flipGlobal(e0.global, new Float32Array(e0.global.length));
    if (flipped.every((v, i) => v === e1.global[i])) assert.ok(Math.abs(judge.valueOf(e1) - v1) < 1e-12);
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
  // Seed 12 since Crusher and Planar (2026-12-14): with 43 heroes seed 11 put one check on a relu corner, where a
  // step of 1e-5 crosses the kink (19 of 240 off at 1e-5, none at 1e-6); seeds 12-13 and models 8-12 are all clean
  const rng = createRng(12);
  const samples = [1, 0, 0.5, 1, 0].map(result => fakeSample(rng, result));
  const grad = new Float64Array(flat.length);
  for (const s of samples) trainer.lossAndGradient(s, grad);
  const scratch = new Float64Array(flat.length);
  const lossAll = () => samples.reduce((sum, s) => sum + trainer.lossAndGradient(s, scratch), 0);
  const { offsets, sizes, embed } = net.shape;
  for (const part of PARTS) {
    for (let n = 0; n < 40; n++) {
      let i = offsets[part] + Math.floor(rng() * sizes[part]);
      // Half the hero checks land on a hero the samples use (the first spot that has one)
      const used = [...samples[0].mine, ...samples[0].theirs].find(slot => slot.hero >= 0).hero;
      if (part === 'heroes' && n % 2 === 0) i = offsets.heroes + used * embed + (n % embed);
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
  assert.doesNotMatch(text, /require\(\s*['"`](node:)?(fs|path|os|crypto|worker_threads)['"`]\s*\)/);
  for (const word of ['worker_threads', 'Buffer', 'process.']) {
    assert.ok(!text.includes(word), `judge.js uses ${word}`);
  }
});

test('going on from an older model: hero rows follow today\'s heros.json, carried over by name', () => {
  // An old model whose heroes are in another order and lack today's last hero
  const today = enc.heroNames;
  const oldNames = today.slice(0, -1).reverse();
  const old = newModel({ heroNames: oldNames, slotSize: enc.slotSize, globalSize: enc.globalSize, rng: createRng(4) });
  const E = old.embed;
  const rowOf = (model, name) => {
    const r = model.heroNames.indexOf(name);
    return model.weights.heroes.slice(r * E, r * E + E);
  };
  const newcomer = today[today.length - 1];
  const rng = createRng(6);
  // Samples as today's encoder writes them: hero numbers are places in today's heroNames
  const samples = Array.from({ length: 50 }, () => {
    const s = fakeSample(rng, rng() < 0.5 ? 1 : 0);
    s.mine[0].hero = today.length - 1;
    return s;
  });
  const start = train(samples, { from: old, epochs: 0, rng: createRng(8) }).model;
  assert.deepEqual(start.heroNames, today);
  for (const name of oldNames) assert.deepEqual(rowOf(start, name), rowOf(old, name), name);
  assert.equal(start.generation, old.generation + 1);
  // The new hero has a description of its own, and training on its games changes it
  const after = train(samples, { from: old, epochs: 1, rng: createRng(8) }).model;
  assert.notDeepEqual(rowOf(after, newcomer), rowOf(start, newcomer));
  assert.deepEqual(after.heroNames, today);
});

test('the holdout keeps whole games together when samples name their game', () => {
  const rng = createRng(9);
  const samples = [];
  for (let game = 0; game < 40; game++) {
    for (let n = 0; n < 10; n++) samples.push({ ...fakeSample(rng, game % 2), game: `g${game}` });
  }
  const { trainIdx, holdIdx } = splitHoldout(samples, 0.1, createRng(3));
  assert.equal(trainIdx.length + holdIdx.length, samples.length);
  assert.ok(holdIdx.length > 0 && trainIdx.length > 0);
  const trainGames = new Set(trainIdx.map(i => samples[i].game));
  for (const i of holdIdx) assert.ok(!trainGames.has(samples[i].game), `game ${samples[i].game} on both sides`);
  // No game ids: split by sample, as before
  const loose = samples.map(({ game, ...rest }) => rest);
  const split = splitHoldout(loose, 0.1, createRng(3));
  assert.equal(split.holdIdx.length, 40);
  assert.equal(new Set([...split.trainIdx, ...split.holdIdx]).size, loose.length);
});

test('loading a file that is not JSON names the file', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'judge-')), 'broken.json');
  fs.writeFileSync(file, '{ not json');
  assert.throws(() => loadModel(file), err => err.message.includes(file));
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

// Made-up samples with no rule at all (random results): more epochs only memorise, so the check loss soon rises
function noiseSamples(count, seed) {
  const rng = createRng(seed);
  return Array.from({ length: count }, () => fakeSample(rng, rng() < 0.5 ? 1 : 0));
}

test('train with a check set keeps the epoch with the lowest check loss and stops after `patience` epochs without one', () => {
  const samples = noiseSamples(300, 21);
  const check = noiseSamples(200, 22);
  const out = train(samples, { epochs: 40, rng: createRng(4), heroNames: enc.heroNames, holdout: 0, check, patience: 2 });
  assert.ok(out.bestEpoch >= 1 && out.bestEpoch <= out.epochsRun);
  assert.ok(out.epochsRun < 40, `stopped early (${out.epochsRun} epochs run)`);
  assert.equal(out.epochsRun - out.bestEpoch, 2, 'patience 2: two epochs past the best');
  // The kept weights are the best epoch's: the check loss of the returned model is checkLoss
  const trainer = createTrainer(createNet(out.model));
  const loss = check.reduce((sum, s) => sum + trainer.evaluate(s).loss, 0) / check.length;
  assert.ok(Math.abs(loss - out.checkLoss) < 1e-9, `${loss} v ${out.checkLoss}`);
  // Without a check set every epoch runs, as before
  const plain = train(samples, { epochs: 3, rng: createRng(4), heroNames: enc.heroNames, holdout: 0 });
  assert.deepEqual([plain.epochsRun, plain.bestEpoch, plain.checkLoss], [3, 3, null]);
});

test('weightDecay 0 is the old training; weightDecay > 0 gives smaller weights', () => {
  const samples = noiseSamples(300, 31);
  const opts = { epochs: 5, heroNames: enc.heroNames, holdout: 0 };
  const plain = train(samples, { ...opts, rng: createRng(6) }).model;
  const zero = train(samples, { ...opts, rng: createRng(6), weightDecay: 0 }).model;
  assert.deepEqual(zero, plain);
  const decayed = train(samples, { ...opts, rng: createRng(6), weightDecay: 0.05 }).model;
  const norm = m => flatWeights(m).reduce((sum, w) => sum + w * w, 0);
  assert.ok(norm(decayed) < norm(plain), `${norm(decayed)} v ${norm(plain)}`);
});

test('going on from a model with a check set: the start weights are epoch 0 and are kept when no epoch beats them', () => {
  const samples = noiseSamples(300, 41);
  const check = noiseSamples(200, 42);
  const base = freshModel(5);
  // rate 0: no epoch changes the weights, so none has a lower check loss than the start
  const out = train(samples, { from: base, epochs: 10, rng: createRng(7), heroNames: enc.heroNames, holdout: 0, check, patience: 2, rate: 0 });
  assert.equal(out.bestEpoch, 0);
  assert.equal(out.epochsRun, 2, 'patience 2 counts from epoch 0');
  assert.deepEqual(flatWeights(out.model), flatWeights(base));
  const trainer = createTrainer(createNet(base));
  const baseLoss = check.reduce((sum, s) => sum + trainer.evaluate(s).loss, 0) / check.length;
  assert.ok(Math.abs(out.checkLoss - baseLoss) < 1e-9);
  // without `from` the first epoch is still the first candidate (bestEpoch >= 1), as before
  const fresh = train(samples, { epochs: 3, rng: createRng(7), heroNames: enc.heroNames, holdout: 0, check, patience: 2 });
  assert.ok(fresh.bestEpoch >= 1);
});

test('splitByGameHash holds out the same games whatever comes with them, about the share asked', () => {
  const sample = holdKey => ({ holdKey });
  const all = Array.from({ length: 20000 }, (_, i) => sample(1000 + i));
  const { holdIdx } = splitByGameHash(all, 0.1);
  assert.ok(holdIdx.length > 1700 && holdIdx.length < 2300, `${holdIdx.length} held out of 20000`);
  const held = new Set(holdIdx.map(i => all[i].holdKey));
  // a later window: half the old games plus new ones; the old games are held out exactly as before
  const window = [...all.slice(10000), ...Array.from({ length: 10000 }, (_, i) => sample(50000 + i))];
  const split = splitByGameHash(window, 0.1);
  const heldNow = new Set(split.holdIdx.map(i => window[i].holdKey));
  for (const s of all.slice(10000)) assert.equal(heldNow.has(s.holdKey), held.has(s.holdKey));
  // all positions of one game go the same way
  // (keys 7 and 9 fall on different sides at share 0.5)
  const twice = [sample(7), sample(9), sample(7), sample(9)];
  assert.deepEqual(splitByGameHash(twice, 0.5), { trainIdx: [1, 3], holdIdx: [0, 2] });
  assert.throws(() => splitByGameHash([{}], 0.1), /holdKey/);
  assert.throws(() => splitByGameHash([sample(7)], 0.5), /nothing to train on/);
});
