// The judge (brain module: no Node-only features). Self-taught bot, Task 2; spec "The judge".
// A small learned net: a position in, the chance that a side wins out. Forward pass only; judgeTrain.js (Node)
// learns the weights, saves and loads them.
//
// Shape (all weights learned, none set by hand):
//   slot(s)   = relu(slotW . [hero description (embed numbers; zeros for no hero) ; s.x] + slotB)    one per spot
//   f(view)   = outW . relu(headW . [slot(mine 0..2) ; slot(theirs 0..2) ; global] + headB)          spot order kept
//   value     = sigmoid(f(side's view) - f(other side's view))
// The other side's view is the same six slots with mine and theirs swapped and the global inputs seen from the
// other side (flipGlobal). So value(game, 0) + value(game, 1) is 1: both come from one difference d, as sigmoid(d)
// and sigmoid(-d). The slots are worked out once and serve both views.
//
// Model JSON: { inputVersion, heroNames, embed, slot, hidden, slotSize, globalSize, heroesHash, generation,
//   weights: { heroes, slotW, slotB, headW, headB, outW } } (plain arrays; matrices row by row).
const { INPUT_VERSION, GLOBAL_NAMES, createEncoder } = require('./judgeInputs');

const DEFAULT_SLOT = 32; // width of the shared slot layer

// The parts of the weights, in the order they sit in one flat array
const PARTS = ['heroes', 'slotW', 'slotB', 'headW', 'headB', 'outW'];

// shapeOf(model) -> sizes and where each part of the weights starts in the flat array
function shapeOf(model) {
  const heroes = model.heroNames.length;
  const { embed, slot, hidden, slotSize, globalSize } = model;
  const slotIn = embed + slotSize;
  const headIn = 6 * slot + globalSize;
  const sizes = {
    heroes: heroes * embed,
    slotW: slot * slotIn,
    slotB: slot,
    headW: hidden * headIn,
    headB: hidden,
    outW: hidden
  };
  const offsets = {};
  let total = 0;
  for (const p of PARTS) { offsets[p] = total; total += sizes[p]; }
  return { heroes, embed, slot, hidden, slotSize, globalSize, slotIn, headIn, sizes, offsets, total };
}

// flatWeights(model) -> Float64Array holding every weight, in PARTS order
function flatWeights(model) {
  const shape = shapeOf(model);
  const flat = new Float64Array(shape.total);
  for (const p of PARTS) {
    const w = model.weights && model.weights[p];
    if (!w || w.length !== shape.sizes[p]) {
      throw new Error(`judge: model weights '${p}' have ${w ? w.length : 'no'} numbers, the shape says ${shape.sizes[p]}`);
    }
    flat.set(w, shape.offsets[p]);
  }
  return flat;
}

// newModel({ heroNames, slotSize, globalSize, rng, embed, hidden, slot, heroesHash }) -> Model with random small
// weights (generation 0). rng is a createRng stream, so the same seed gives the same model.
function newModel({ heroNames, slotSize, globalSize, rng, embed = 8, hidden = 64, slot = DEFAULT_SLOT, heroesHash = null }) {
  if (typeof rng !== 'function') throw new Error('judge.newModel: needs an rng');
  const model = { inputVersion: INPUT_VERSION, heroNames: heroNames.slice(), embed, slot, hidden, slotSize, globalSize,
    heroesHash, generation: 0, weights: {} };
  const shape = shapeOf(model);
  // Uniform in +-limit; the layer limits keep the starting outputs near 0.5 (Glorot-style)
  const draw = (n, limit) => Array.from({ length: n }, () => (2 * rng() - 1) * limit);
  model.weights.heroes = draw(shape.sizes.heroes, 0.1);
  model.weights.slotW = draw(shape.sizes.slotW, Math.sqrt(6 / (shape.slotIn + slot)));
  model.weights.slotB = new Array(slot).fill(0);
  model.weights.headW = draw(shape.sizes.headW, Math.sqrt(6 / (shape.headIn + hidden)));
  model.weights.headB = new Array(hidden).fill(0);
  model.weights.outW = draw(hidden, Math.sqrt(6 / (hidden + 1)));
  return model;
}

// flipPlan(globalNames) -> how to read the global inputs from the other side: [kind, i, j] steps.
// 'swap' trades two inputs (mine / theirs), 'not' turns a yes into a no when the fact is known (input j), 'turn'
// is whose turn (only in battle, never before it).
function flipPlan(globalNames) {
  const at = name => {
    const i = globalNames.indexOf(name);
    if (i < 0) throw new Error(`judge: global input '${name}' is missing`);
    return i;
  };
  return [
    ['turn', at('myTurn'), at('inBattle'), at('beforeBattle')],
    ['not', at('iGoFirst'), at('firstKnown')],
    ['not', at('iWonInitiative'), at('initiativeKnown')],
    ['not', at('iControl'), at('controlOn')],
    ['swap', at('myOrderSet'), at('theirOrderSet')],
    ['swap', at('myDeflectUsed'), at('theirDeflectUsed')]
  ];
}
const FLIP = flipPlan(GLOBAL_NAMES);

// flipGlobal(global, out) -> out: the global inputs as the other side sees them (everything else reads the same
// from both sides). A tied initiative roll or a game that has ended reads slightly off; no decision is made there.
function flipGlobal(global, out) {
  out.set(global);
  for (const [kind, i, j, k] of FLIP) {
    if (kind === 'swap') { out[i] = global[j]; out[j] = global[i]; }
    else if (kind === 'not') out[i] = global[j] > 0.5 ? 1 - global[i] : 0;
    else out[i] = global[j] > 0.5 && !(global[k] > 0.5) ? 1 - global[i] : 0;
  }
  return out;
}

// createNet(model, flat) -> the forward pass on the weights in `flat` (a Float64Array in PARTS order; the trainer
// changes it in place). net.diff(rows, xs, global) -> f(side's view) - f(other side's view), where rows[k] is the
// model's hero row of spot k (0..2 mine, 3..5 theirs; -1 = no description) and xs[k] its slot inputs. Every buffer
// is made once here, so a call allocates nothing; net.act holds the last call's numbers for the backward pass.
function createNet(model, flat = flatWeights(model)) {
  const sh = shapeOf(model);
  const { embed: E, slot: S, hidden: H, slotSize: X, globalSize: G, slotIn: I, headIn: J } = sh;
  const o = sh.offsets;
  const act = {
    slotIn: new Float64Array(6 * I), // each spot's [description ; x]
    slotPre: new Float64Array(6 * S), // before relu
    inA: new Float64Array(J), // head input, side's view
    inB: new Float64Array(J), // head input, other side's view
    zA: new Float64Array(H), zB: new Float64Array(H), // head before relu
    gB: new Float64Array(G), // global, other side's view
    fA: 0, fB: 0
  };
  // Places of the inputs that are not 0 (most slot inputs are yes/no flags at 0): the sums skip the rest
  const nz = new Int32Array(I), nzA = new Int32Array(J), nzB = new Int32Array(J);

  function diff(rows, xs, global) {
    const w = flat;
    const { slotIn, slotPre, inA, inB, zA, zB, gB } = act;
    // The six slots: into inA in spot order (mine then theirs), and into inB swapped (theirs then mine)
    for (let k = 0; k < 6; k++) {
      const base = k * I;
      const row = rows[k];
      if (row >= 0) for (let e = 0; e < E; e++) slotIn[base + e] = w[o.heroes + row * E + e];
      else for (let e = 0; e < E; e++) slotIn[base + e] = 0;
      const x = xs[k];
      for (let i = 0; i < X; i++) slotIn[base + E + i] = x[i];
      let n = 0;
      for (let i = 0; i < I; i++) if (slotIn[base + i] !== 0) nz[n++] = i;
      const a = k * S;
      const b = (k < 3 ? k + 3 : k - 3) * S;
      for (let j = 0; j < S; j++) {
        let s = w[o.slotB + j];
        const wr = o.slotW + j * I;
        for (let q = 0; q < n; q++) { const i = nz[q]; s += w[wr + i] * slotIn[base + i]; }
        slotPre[a + j] = s;
        const u = s > 0 ? s : 0;
        inA[a + j] = u;
        inB[b + j] = u;
      }
    }
    const g0 = 6 * S;
    flipGlobal(global, gB);
    for (let i = 0; i < G; i++) { inA[g0 + i] = global[i]; inB[g0 + i] = gB[i]; }
    let nA = 0, nB = 0;
    for (let i = 0; i < J; i++) {
      if (inA[i] !== 0) nzA[nA++] = i;
      if (inB[i] !== 0) nzB[nB++] = i;
    }
    // The head on both views
    let fA = 0, fB = 0;
    for (let h = 0; h < H; h++) {
      let a = w[o.headB + h], b = a;
      const wr = o.headW + h * J;
      for (let q = 0; q < nA; q++) { const i = nzA[q]; a += w[wr + i] * inA[i]; }
      for (let q = 0; q < nB; q++) { const i = nzB[q]; b += w[wr + i] * inB[i]; }
      zA[h] = a; zB[h] = b;
      const v = w[o.outW + h];
      if (a > 0) fA += v * a;
      if (b > 0) fB += v * b;
    }
    act.fA = fA; act.fB = fB;
    return fA - fB;
  }

  return { shape: sh, weights: flat, act, diff };
}

const sigmoid = d => 1 / (1 + Math.exp(-d));

// heroesHash(heroes) -> 8 hex digits naming the hero list (the parsed heros.json, or its text). Plain JS (two FNV-1a
// passes over the list written back as JSON), so a Worker can check a model too; spacing and line ends don't count.
function heroesHash(heroes) {
  const list = typeof heroes === 'string' ? JSON.parse(heroes) : heroes;
  const text = JSON.stringify(list);
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c ^ (i & 0xff), 0x01000193) >>> 0;
  }
  return ((a ^ (b >>> 16)) >>> 0).toString(16).padStart(8, '0');
}

// checkModel(model) -> throws when the model can't be read with today's inputs (other layout); never for heroes
function checkModel(model) {
  if (!model || typeof model !== 'object' || !Array.isArray(model.heroNames) || !model.weights) {
    throw new Error('judge: not a judge model');
  }
  if (model.inputVersion !== INPUT_VERSION) {
    throw new Error(`judge: model reads inputs version ${model.inputVersion}, the encoder writes version ${INPUT_VERSION}; train a new one`);
  }
}

// createJudge(model, heroes) -> { value(game, side), valueOf(inputs), encoder, warnings }
// value(game, side): the chance that `side` wins, in (0, 1). valueOf(inputs): the same from an encode() result
// (seen from its side). A hero the model doesn't know plays with a zero description; a hero list other than the
// one the model learned on is only a warning.
function createJudge(model, heroes) {
  checkModel(model);
  const encoder = createEncoder(heroes);
  if (encoder.slotSize !== model.slotSize || encoder.globalSize !== model.globalSize) {
    throw new Error(`judge: model has ${model.slotSize} slot / ${model.globalSize} global inputs, the encoder ${encoder.slotSize} / ${encoder.globalSize}`);
  }
  const warnings = [];
  const hash = heroesHash(heroes);
  if (model.heroesHash !== hash) {
    warnings.push(model.heroesHash
      ? `WARNING: the judge (generation ${model.generation}) learned on heros.json ${model.heroesHash}, but the heroes are now ${hash}: the hero numbers changed since. It is still used.`
      : `WARNING: the judge (generation ${model.generation}) does not say which heros.json it learned on. It is still used.`);
  }
  // Encoder hero index -> model row (-1: unknown to the model, zero description)
  const known = new Map(model.heroNames.map((name, i) => [name, i]));
  const rowOf = new Int32Array(encoder.heroNames.length);
  const missing = [];
  encoder.heroNames.forEach((name, i) => {
    rowOf[i] = known.has(name) ? known.get(name) : -1;
    if (rowOf[i] < 0) missing.push(name);
  });
  if (missing.length > 0) {
    warnings.push(`WARNING: the judge (generation ${model.generation}) has never seen ${missing.join(', ')}: ${missing.length === 1 ? 'it plays' : 'they play'} with no hero description, from the card numbers alone.`);
  }

  const net = createNet(model);
  const rows = new Int32Array(6);
  const xs = new Array(6);
  function diffOf(inputs) {
    for (let k = 0; k < 3; k++) {
      const m = inputs.mine[k], t = inputs.theirs[k];
      rows[k] = m.hero >= 0 && m.hero < rowOf.length ? rowOf[m.hero] : -1;
      rows[k + 3] = t.hero >= 0 && t.hero < rowOf.length ? rowOf[t.hero] : -1;
      xs[k] = m.x;
      xs[k + 3] = t.x;
    }
    return net.diff(rows, xs, inputs.global);
  }

  // Always judged from side 0's encoding, so the two sides come from the same difference and sum to 1
  function value(game, side) {
    if (side !== 0 && side !== 1) throw new Error(`judge.value: side must be 0 or 1, got ${side}`);
    const d = diffOf(encoder.encode(game, 0));
    return side === 0 ? sigmoid(d) : sigmoid(-d);
  }

  const valueOf = inputs => sigmoid(diffOf(inputs));

  return { value, valueOf, encoder, warnings, model };
}

module.exports = { newModel, createJudge, createNet, flatWeights, shapeOf, flipGlobal, heroesHash, checkModel, sigmoid,
  PARTS, DEFAULT_SLOT };
