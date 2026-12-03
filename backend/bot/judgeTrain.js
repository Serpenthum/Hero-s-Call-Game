// Teaches the judge (Node). Self-taught bot, Task 2; the forward pass is judge.js.
// train(samples, options) fits the judge's weights to saved positions by plain mini-batch gradient descent with
// Adam steps, written out by hand. A sample is { mine, theirs, global, result }: one encode() result (judgeInputs.js,
// typed or plain arrays) and how the game ended for the encoded side (1 won, 0.5 tie, 0 lost). Its hero numbers
// are places in the model's heroNames. Loss: cross-entropy of the judge's value against result.
// saveModel / loadModel write and read the model as one JSON file.
const fs = require('fs');
const path = require('path');
const { createRng } = require('./rng');
const { createEncoder } = require('./judgeInputs');
const { newModel, createNet, flatWeights, shapeOf, heroesHash, checkModel, sigmoid, PARTS, DEFAULT_SLOT } = require('./judge');

const HEROES_FILE = path.join(__dirname, '..', 'heros.json');

// heroesFileHash() -> heroesHash of heros.json as it is now on disk
const heroesFileHash = () => heroesHash(fs.readFileSync(HEROES_FILE, 'utf8'));

// Adam's settings (the usual ones) and the training defaults
const BETA1 = 0.9, BETA2 = 0.999, ADAM_EPS = 1e-8;
const DEFAULTS = { epochs: 20, batch: 32, rate: 0.002, holdout: 0.1, patience: 3 };

// Cross-entropy of sigmoid(d) against y, written so a large |d| never overflows
const lossAt = (d, y) => Math.max(d, 0) + Math.log1p(Math.exp(-Math.abs(d))) - y * d;

// A sample's rows and slot inputs, in the order net.diff reads them
function readSample(sample, rows, xs, heroCount) {
  for (let k = 0; k < 3; k++) {
    const m = sample.mine[k], t = sample.theirs[k];
    rows[k] = m.hero >= 0 && m.hero < heroCount ? m.hero : -1;
    rows[k + 3] = t.hero >= 0 && t.hero < heroCount ? t.hero : -1;
    xs[k] = m.x;
    xs[k + 3] = t.x;
  }
}

// createTrainer(net) -> { lossAndGradient(sample, grad, scale) }: one sample's loss, its gradient (times scale)
// added into grad (a Float64Array the size of the weights). Buffers made once.
function createTrainer(net) {
  const sh = net.shape;
  const { embed: E, slot: S, hidden: H, globalSize: G, slotIn: I, headIn: J } = sh;
  const o = sh.offsets;
  const rows = new Int32Array(6);
  const xs = new Array(6);
  const dInA = new Float64Array(6 * S), dInB = new Float64Array(6 * S);

  function lossAndGradient(sample, grad, scale = 1) {
    readSample(sample, rows, xs, sh.heroes);
    const d = net.diff(rows, xs, sample.global);
    const y = sample.result;
    const loss = lossAt(d, y);
    const dd = (sigmoid(d) - y) * scale;
    const w = net.weights;
    const { slotIn, slotPre, inA, inB, zA, zB } = net.act;
    dInA.fill(0); dInB.fill(0);
    // The head: f(A) - f(B), so B's part carries a minus sign
    for (let h = 0; h < H; h++) {
      const v = w[o.outW + h];
      const a = zA[h] > 0 ? zA[h] : 0, b = zB[h] > 0 ? zB[h] : 0;
      grad[o.outW + h] += dd * (a - b);
      const gA = zA[h] > 0 ? dd * v : 0;
      const gB = zB[h] > 0 ? -dd * v : 0;
      if (gA === 0 && gB === 0) continue;
      grad[o.headB + h] += gA + gB;
      const wr = o.headW + h * J;
      for (let i = 0; i < J; i++) grad[wr + i] += gA * inA[i] + gB * inB[i];
      for (let i = 0; i < 6 * S; i++) { dInA[i] += w[wr + i] * gA; dInB[i] += w[wr + i] * gB; }
    }
    // The slots: spot k sits at k in view A and at its swapped place in view B
    for (let k = 0; k < 6; k++) {
      const a = k * S, b = (k < 3 ? k + 3 : k - 3) * S, base = k * I, row = rows[k];
      for (let j = 0; j < S; j++) {
        if (!(slotPre[a + j] > 0)) continue;
        const g = dInA[a + j] + dInB[b + j];
        if (g === 0) continue;
        grad[o.slotB + j] += g;
        const wr = o.slotW + j * I;
        for (let i = 0; i < I; i++) grad[wr + i] += g * slotIn[base + i];
        if (row >= 0) for (let e = 0; e < E; e++) grad[o.heroes + row * E + e] += g * w[wr + e];
      }
    }
    return loss;
  }

  // Loss and the judged chance of one sample, no gradient
  function evaluate(sample) {
    readSample(sample, rows, xs, sh.heroes);
    const d = net.diff(rows, xs, sample.global);
    return { loss: lossAt(d, sample.result), p: sigmoid(d) };
  }

  return { lossAndGradient, evaluate };
}

// The model's weights back as plain arrays, from the flat array
function weightsOf(shape, flat) {
  const out = {};
  for (const p of PARTS) out[p] = Array.from(flat.subarray(shape.offsets[p], shape.offsets[p] + shape.sizes[p]));
  return out;
}

// startModel(from, heroNames, ...) -> a copy of `from` whose hero rows follow heroNames (rows carried over by name;
// a hero `from` never saw starts with a small random description), or a new random model
function startModel(samples, { from, heroNames, rng, embed, hidden, slot }) {
  if (!from) {
    const first = samples[0];
    return newModel({ heroNames, slotSize: first.mine[0].x.length, globalSize: first.global.length, rng, embed, hidden, slot });
  }
  checkModel(from);
  const model = JSON.parse(JSON.stringify(from));
  const E = from.embed;
  const rowOf = new Map(from.heroNames.map((name, i) => [name, i]));
  const heroes = [];
  for (const name of heroNames) {
    if (rowOf.has(name)) {
      const r = rowOf.get(name);
      heroes.push(...from.weights.heroes.slice(r * E, r * E + E));
    } else {
      for (let e = 0; e < E; e++) heroes.push((2 * rng() - 1) * 0.1);
    }
  }
  model.heroNames = heroNames.slice();
  model.weights.heroes = heroes;
  return model;
}

// train(samples, { from, epochs, rng, holdout, heroNames, heroesHash, embed, hidden, slot, batch, rate, check,
//   patience, weightDecay }) -> { model, trainLoss, holdoutLoss, holdoutAccuracy, epochsRun, bestEpoch, checkLoss }
// from: a model to go on from (null: new random weights). heroNames: what the samples' hero numbers mean (default:
// today's heros.json, also when `from` is given). A `holdout` share of the samples (picked by rng; whole games
// when samples carry a `game` id) is kept out of training to check the result: holdoutLoss is its mean loss, holdoutAccuracy the share of its won or lost games (ties left
// out) where the judge leans to the right side. Same samples, same options, same rng seed: same model.
// check (optional, samples kept apart by the caller): scored after each epoch; the weights of the epoch with the
// lowest check loss are kept (bestEpoch, 1-based; checkLoss its loss), and training stops after `patience` epochs
// (default 3) without a lower one. Without check every epoch runs and the last weights are kept (bestEpoch = epochs).
// With both from and check, the start weights are epoch 0 and are scored first: when no epoch beats them, they are
// kept and bestEpoch is 0 (training did not improve on `from` on the check set).
// weightDecay (default 0: none): adds weightDecay * w to each weight's gradient (L2), pulling weights toward 0.
function train(samples, options = {}) {
  const {
    from = null, epochs = DEFAULTS.epochs, rng = createRng(1), holdout = DEFAULTS.holdout,
    embed = 8, hidden = 64, slot = DEFAULT_SLOT, batch = DEFAULTS.batch, rate = DEFAULTS.rate,
    check = null, patience = DEFAULTS.patience, weightDecay = 0
  } = options;
  if (check !== null && (!Array.isArray(check) || check.length === 0)) throw new Error('judgeTrain.train: check must be a non-empty sample list');
  if (!Array.isArray(samples) || samples.length === 0) throw new Error('judgeTrain.train: no samples');
  // Samples are encoded with today's encoder, so their hero numbers follow today's heros.json even when going on
  // from an older model (startModel carries its descriptions over by name)
  const heroNames = options.heroNames || createEncoder(require(HEROES_FILE)).heroNames;
  const hash = options.heroesHash !== undefined ? options.heroesHash : heroesFileHash();

  const model = startModel(samples, { from, heroNames, rng, embed, hidden, slot });
  const shape = shapeOf(model);
  if (samples[0].mine[0].x.length !== shape.slotSize || samples[0].global.length !== shape.globalSize) {
    throw new Error(`judgeTrain.train: samples have ${samples[0].mine[0].x.length} slot / ${samples[0].global.length} global inputs, the model ${shape.slotSize} / ${shape.globalSize}`);
  }
  const flat = flatWeights(model);
  const net = createNet(model, flat);
  const trainer = createTrainer(net);

  const { trainIdx, holdIdx } = splitHoldout(samples, holdout, rng);

  const grad = new Float64Array(flat.length);
  const m = new Float64Array(flat.length), v = new Float64Array(flat.length);
  let step = 0;
  const checkLossNow = () => {
    let total = 0;
    for (const s of check) total += trainer.evaluate(s).loss;
    return total / check.length;
  };
  let best = null; // { epoch, loss, weights } when a check set is given
  if (check && from) best = { epoch: 0, loss: checkLossNow(), weights: flat.slice() };
  let epochsRun = 0;
  for (let epoch = 0; epoch < epochs; epoch++) {
    shuffle(trainIdx, rng);
    for (let start = 0; start < trainIdx.length; start += batch) {
      const end = Math.min(start + batch, trainIdx.length);
      grad.fill(0);
      const scale = 1 / (end - start);
      for (let n = start; n < end; n++) trainer.lossAndGradient(samples[trainIdx[n]], grad, scale);
      step++;
      const c1 = 1 - Math.pow(BETA1, step), c2 = 1 - Math.pow(BETA2, step);
      for (let i = 0; i < flat.length; i++) {
        const g = weightDecay > 0 ? grad[i] + weightDecay * flat[i] : grad[i];
        m[i] = BETA1 * m[i] + (1 - BETA1) * g;
        v[i] = BETA2 * v[i] + (1 - BETA2) * g * g;
        flat[i] -= rate * (m[i] / c1) / (Math.sqrt(v[i] / c2) + ADAM_EPS);
      }
    }
    epochsRun = epoch + 1;
    if (check) {
      const loss = checkLossNow();
      if (!best || loss < best.loss) best = { epoch: epoch + 1, loss, weights: flat.slice() };
      else if (epoch + 1 - best.epoch >= patience) break;
    }
  }
  if (best) flat.set(best.weights);

  const meanLoss = idx => {
    if (idx.length === 0) return null;
    let total = 0;
    for (const i of idx) total += trainer.evaluate(samples[i]).loss;
    return total / idx.length;
  };
  let right = 0, decided = 0;
  for (const i of holdIdx) {
    const y = samples[i].result;
    if (y === 0.5) continue;
    decided++;
    if ((trainer.evaluate(samples[i]).p > 0.5) === (y > 0.5)) right++;
  }

  model.weights = weightsOf(shape, flat);
  model.heroesHash = hash;
  model.generation = from ? (from.generation || 0) + 1 : 1;
  return { model, trainLoss: meanLoss(trainIdx), holdoutLoss: meanLoss(holdIdx),
    holdoutAccuracy: decided > 0 ? right / decided : null,
    epochsRun, bestEpoch: best ? best.epoch : epochsRun, checkLoss: best ? best.loss : null };
}

// splitHoldout(samples, share, rng) -> { trainIdx, holdIdx }: about `share` of the samples kept aside, picked by rng.
// Samples with a `game` id are kept together (all of one game on the same side of the split), so the holdout
// checks games the judge has not seen; a sample with no `game` is its own group. At least one group trains.
function splitHoldout(samples, share, rng) {
  const groups = new Map();
  samples.forEach((s, i) => {
    const key = s.game !== undefined && s.game !== null ? 'g:' + String(s.game) : 'i:' + i;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  });
  const list = shuffle([...groups.values()], rng);
  const want = Math.round(samples.length * share);
  const holdIdx = [];
  let g = list.length - 1;
  while (g > 0 && holdIdx.length < want) holdIdx.push(...list[g--]);
  const trainIdx = list.slice(0, g + 1).flat();
  return { trainIdx, holdIdx };
}

// splitByGameHash(samples, share) -> { trainIdx, holdIdx }: a sample is held out when a fixed hash of its
// `holdKey` (a whole number naming its game, e.g. the game's seed) falls in the lowest `share` of the range. The
// same game is held out every time, whatever other samples come with it, so a model trained on one window of
// games is never checked on a game it trained on in another window (same share). Every sample needs a holdKey.
function splitByGameHash(samples, share) {
  const trainIdx = [], holdIdx = [];
  samples.forEach((s, i) => {
    if (!Number.isInteger(s.holdKey)) throw new Error('judgeTrain.splitByGameHash: a sample has no whole-number holdKey');
    (hashUnit(s.holdKey) < share ? holdIdx : trainIdx).push(i);
  });
  if (trainIdx.length === 0) throw new Error('judgeTrain.splitByGameHash: every sample is held out; nothing to train on');
  return { trainIdx, holdIdx };
}

// hashUnit(n) -> a number in [0, 1) fixed for n (a 32-bit mix)
function hashUnit(n) {
  let h = (n ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function shuffle(items, rng) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = items[i]; items[i] = items[j]; items[j] = t;
  }
  return items;
}

// saveModel(file, model): one JSON file (its folder made if needed)
function saveModel(file, model) {
  checkModel(model);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(model));
}

// loadModel(file) -> Model; throws when the file is not a judge model for today's inputs
function loadModel(file) {
  let model;
  try {
    model = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error(`judgeTrain.loadModel: ${file} is not valid JSON (${e.message})`);
    throw e;
  }
  checkModel(model);
  flatWeights(model); // the weights fit the shape
  return model;
}

module.exports = { train, saveModel, loadModel, heroesHash, heroesFileHash, createTrainer, lossAt, splitHoldout, splitByGameHash };
