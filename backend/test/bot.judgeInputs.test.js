// The judge's inputs (bot/judgeInputs.js): fixed-length, finite numbers for any board, seen from either side.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const heroList = require('../heros.json');
const { makeManager } = require('./support/battle');
const { randomStates, stepRandom, seededBattle } = require('./support/bot');
const { setRandomSource } = require('../utils');
const { createRng } = require('../bot/rng');
const { copyGame } = require('../bot/copyGame');
const { buildBoard } = require('../bot/board');
const { playMove, turnsOf, TURN_CAP } = require('../bot/moves');
const { setupBattle, beginBattle, setupDraft } = require('../bot/play');
const { createEncoder, INPUT_VERSION, diceTotal } = require('../bot/judgeInputs');

afterEach(() => { setRandomSource(null); });

const enc = createEncoder(heroList);

// Every input of an encoding is a finite number and every length is the encoder's
function assertWellFormed(e, encoder = enc) {
  assert.equal(e.mine.length, 3);
  assert.equal(e.theirs.length, 3);
  for (const slot of [...e.mine, ...e.theirs]) {
    assert.ok(Number.isInteger(slot.hero) && slot.hero >= -1 && slot.hero < encoder.heroNames.length);
    assert.ok(slot.x instanceof Float32Array);
    assert.equal(slot.x.length, encoder.slotSize);
    slot.x.forEach((v, i) => assert.ok(Number.isFinite(v), `slot input ${encoder.slotNames[i]} is ${v}`));
  }
  assert.ok(e.global instanceof Float32Array);
  assert.equal(e.global.length, encoder.globalSize);
  e.global.forEach((v, i) => assert.ok(Number.isFinite(v), `global input ${encoder.globalNames[i]} is ${v}`));
}

const input = (slot, name, encoder = enc) => slot.x[encoder.slotNames.indexOf(name)];

// A battle that has just begun, with these teams in spot order
function startedBattle(gm, teams, firstSide = 0, seed = 5) {
  setRandomSource(createRng(seed));
  const game = setupBattle(gm, { gameId: `judge-${seed}-${teams[0].join('')}`, teams });
  beginBattle(gm, game, { orders: teams, firstSide });
  return game;
}

test('INPUT_VERSION is a whole number and the layout names match the sizes', () => {
  assert.ok(Number.isInteger(INPUT_VERSION) && INPUT_VERSION >= 1);
  assert.equal(enc.slotNames.length, enc.slotSize);
  assert.equal(enc.globalNames.length, enc.globalSize);
  assert.equal(new Set(enc.slotNames).size, enc.slotSize, 'no input name twice');
  assert.deepEqual(enc.heroNames, [...new Set(heroList.map(h => h.name))]);
});

test('same position from both sides swaps mine and theirs', () => {
  const gm = makeManager();
  gm.recordBattleLog = false;
  for (const game of randomStates(gm, 30, 17)) {
    const a = enc.encode(buildBoard(game, 0), 0), b = enc.encode(buildBoard(game, 1), 1);
    assert.deepEqual(a.mine.map(s => s.hero), b.theirs.map(s => s.hero));
    assert.deepEqual(a.theirs.map(s => s.hero), b.mine.map(s => s.hero));
    for (let i = 0; i < 3; i++) {
      assert.deepEqual([...a.mine[i].x], [...b.theirs[i].x], 'a spot reads the same from either side');
      assert.deepEqual([...a.theirs[i].x], [...b.mine[i].x]);
    }
    // Whose turn flips with the side
    const myTurn = enc.globalNames.indexOf('myTurn');
    assert.equal(a.global[myTurn] + b.global[myTurn], 1);
  }
});

test('spots follow the team order and the hero index is its place in heroNames', () => {
  const gm = makeManager();
  gm.recordBattleLog = false;
  const teams = [['Hacker', 'Ninja', 'Angel'], ['Paladin', 'Timekeeper', 'Mech']];
  const game = startedBattle(gm, teams);
  const e = enc.encode(buildBoard(game, 1), 1);
  assert.deepEqual(e.mine.map(s => enc.heroNames[s.hero]), teams[1]);
  assert.deepEqual(e.theirs.map(s => enc.heroNames[s.hero]), teams[0]);
  ['spotLeft', 'spotMiddle', 'spotRight'].forEach((name, spot) =>
    e.mine.forEach((slot, i) => assert.equal(input(slot, name), i === spot ? 1 : 0)));
  // Side 0 goes first: its left hero acts, under First Pick Disadvantage
  assert.equal(input(e.theirs[0], 'actsNow'), 1);
  assert.equal(input(e.theirs[0], 'silenced'), 1);
  assert.equal([...e.mine, ...e.theirs].filter(s => input(s, 'actsNow') === 1).length, 1);
});

test('no NaN with a fallen hero, a hero under Hack control and a Vanished hero', () => {
  const gm = makeManager();
  gm.recordBattleLog = false;
  const teams = [['Hacker', 'Ninja', 'Angel'], ['Paladin', 'Timekeeper', 'Mech']];
  const game = copyGame(startedBattle(gm, teams));
  const [hacker, ninja] = game.players[0].team;
  const [paladin, , mech] = game.players[1].team;

  // Mech has fallen
  mech.currentHP = 0;
  // Ninja has Vanished from Paladin (the fields Vanish sets in processAfterDamageEffects)
  Object.assign(ninja.statusEffects, {
    untargetable: true, vanishUsedThisRound: true, untargetableAttackerId: paladin.id,
    untargetableAttacker: paladin.name, untargetableUntil: ninja.name, untargetableDuration: 1
  });
  // Hacker controls Paladin (the shape of game.control in gameManager.js)
  game.control = {
    hackerId: hacker.id, hackerSide: 0, hackerSlot: 0, heroId: paladin.id, heroSide: 1, heroSlot: 0,
    saved: {}, acted: false, turnAbility: null
  };

  for (const side of [0, 1]) {
    const e = enc.encode(buildBoard(game, side), side);
    assertWellFormed(e);
    const [ours, enemy] = side === 0 ? [e.mine, e.theirs] : [e.theirs, e.mine];
    assert.equal(input(enemy[2], 'alive'), 0);
    assert.equal(input(enemy[2], 'healthShare'), 0);
    assert.equal(input(ours[1], 'untargetable'), 1);
    assert.equal(input(ours[1], 'vanishUsedThisRound'), 1);
    assert.equal(input(enemy[0], 'underControl'), 1);
    assert.equal(input(enemy[0], 'actsNow'), 1, 'the stolen hero acts');
    assert.equal(input(ours[0], 'controlling'), 1);
    assert.equal(input(ours[0], 'turnHero'), 1, 'it is still Hacker\'s turn');
    assert.equal(e.global[enc.globalNames.indexOf('iControl')], side === 0 ? 1 : 0);
  }
});

test('real random positions, Hack control among them, are finite and leave the game unchanged', () => {
  const gm = makeManager();
  gm.recordBattleLog = false;
  for (const game of randomStates(gm, 120, 11)) {
    const before = JSON.stringify(copyGame(game));
    for (const side of [0, 1]) assertWellFormed(enc.encode(buildBoard(game, side), side));
    assertWellFormed(enc.encode(game, 0)); // the game itself, not only a board
    assert.equal(JSON.stringify(copyGame(game)), before, 'encoding never changes the game');
  }
});

test('an unknown hero name gives hero -1 and finite inputs', () => {
  const gm = makeManager();
  gm.recordBattleLog = false;
  const game = copyGame(startedBattle(gm, [['Hacker', 'Ninja', 'Angel'], ['Paladin', 'Timekeeper', 'Mech']]));
  game.players[1].team[1].name = 'Nobody Yet';
  game.players[1].team[1].statusEffects.brandNewCurse = { duration: 2 }; // an effect the encoder never met
  const fresh = createEncoder(heroList);
  const e = fresh.encode(game, 0);
  assertWellFormed(e, fresh);
  assert.equal(e.theirs[1].hero, -1);
  assert.equal(input(e.theirs[1], 'present', fresh), 1);
  assert.equal(input(e.theirs[1], 'otherEffect', fresh) > 0, true);
  assert.equal(fresh.unknownEffects.brandNewCurse, 1);

  // A hero with a card facts.js can't read still encodes (its card inputs are 0)
  game.players[1].team[1].Ability = [{ name: 'Odd', primary_effects: [{ type: 'never_seen_type', target: 'enemy' }] }];
  game.players[1].team[1].name = 'Odd One';
  assertWellFormed(fresh.encode(game, 1), fresh);
});

test('a start-of-battle board and a draft-finished setup board both encode', async () => {
  const gm = makeManager();
  gm.recordBattleLog = false;

  // Battle-only setup, then the start of the battle
  const teams = [['Hacker', 'Ninja', 'Angel'], ['Paladin', 'Timekeeper', 'Mech']];
  setRandomSource(createRng(9));
  const game = setupBattle(gm, { gameId: 'judge-setup', teams });
  for (const side of [0, 1]) {
    const e = enc.encode(buildBoard(game, side), side);
    assertWellFormed(e);
    assert.equal(e.global[enc.globalNames.indexOf('beforeBattle')], 1);
    assert.equal(e.global[enc.globalNames.indexOf('firstKnown')], 0);
  }
  beginBattle(gm, game, { orders: teams, firstSide: 1 });
  for (const side of [0, 1]) {
    const e = enc.encode(buildBoard(game, side), side);
    assertWellFormed(e);
    assert.equal(e.global[enc.globalNames.indexOf('inBattle')], 1);
    assert.equal(e.global[enc.globalNames.indexOf('firstKnown')], 1);
    assert.equal(e.global[enc.globalNames.indexOf('iGoFirst')], side === 1 ? 1 : 0);
  }

  // A whole draft (ban, then three picks each), which ends in the setup phase
  gm.getOwnedHeroes = async () => gm.heroes;
  setRandomSource(createRng(4));
  const draft = await setupDraft(gm, { gameId: 'judge-draft' });
  const hand = side => draft.players[side].draftCards.map(h => h.name);
  const play = (side, move) => assert.ok(playMove(gm, draft, side, move).success);
  // Mid-draft boards (empty spots) encode too
  assertWellFormed(enc.encode(buildBoard(draft, 0), 0));
  play(0, { type: 'ban', card: hand(0)[0] });
  play(1, { type: 'ban', card: hand(1)[0] });
  for (let round = 0; round < 3; round++) {
    play(0, { type: 'pick', card: hand(0)[0] });
    const mid = enc.encode(buildBoard(draft, 1), 1);
    assertWellFormed(mid);
    assert.equal(mid.mine.filter(s => s.hero === -1 && input(s, 'present') === 0).length, 3 - round,
      'a spot with no hero yet is empty');
    play(1, { type: 'pick', card: hand(1)[0] });
  }
  assert.equal(draft.phase, 'setup');
  for (const side of [0, 1]) {
    const e = enc.encode(buildBoard(draft, side), side);
    assertWellFormed(e);
    assert.ok([...e.mine, ...e.theirs].every(s => s.hero >= 0));
  }
});

test('a buffed basic attack counts every dice group and flat bonus', () => {
  const gm = makeManager();
  gm.recordBattleLog = false;
  const game = copyGame(startedBattle(gm, [['Hacker', 'Ninja', 'Angel'], ['Paladin', 'Timekeeper', 'Mech']]));
  const hero = game.players[0].team[1];
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
  hero.modifiedBasicAttack = '1D6 +1D8 +2'; // collected dice and a damage aura, as updateHeroDisplayStats writes it
  close(input(enc.encode(game, 0).mine[1], 'basicNow'), (3.5 + 4.5 + 2) / 15);
  hero.modifiedBasicAttack = '2D6 +2';
  close(input(enc.encode(game, 0).mine[1], 'basicNow'), (7 + 2) / 15);
  hero.modifiedBasicAttack = '—';
  assert.equal(input(enc.encode(game, 0).mine[1], 'basicNow'), 0);
  close(diceTotal('1D6 +1D8'), 8);
  close(diceTotal('3D4 -1'), 6.5);
  close(diceTotal('1D6+2'), 5.5);
  assert.equal(diceTotal(''), 0);
});

test('Defense and Accuracy changes are separate inputs', () => {
  const gm = makeManager();
  gm.recordBattleLog = false;
  const game = copyGame(startedBattle(gm, [['Hacker', 'Ninja', 'Angel'], ['Paladin', 'Timekeeper', 'Mech']]));
  game.players[1].team[2].statusEffects.statModifiers = { Defense: 2, accuracy: -2 };
  const slot = enc.encode(game, 1).mine[2];
  assert.equal(input(slot, 'statDefense'), 1);
  assert.ok(Math.abs(input(slot, 'statDefenseAmount') - 0.4) < 1e-6);
  assert.equal(input(slot, 'statAccuracy'), 1);
  assert.ok(Math.abs(input(slot, 'statAccuracyAmount') + 0.4) < 1e-6);
  assert.equal(input(slot, 'statOther'), 0);
});

test('encode refuses a missing game or a bad side with a clear message', () => {
  assert.throws(() => enc.encode(null, 0), /judgeInputs\.encode: no game/);
  assert.throws(() => enc.encode({}, 0), /judgeInputs\.encode: no game/);
  const gm = makeManager();
  gm.recordBattleLog = false;
  const game = startedBattle(gm, [['Hacker', 'Ninja', 'Angel'], ['Paladin', 'Timekeeper', 'Mech']]);
  assert.throws(() => enc.encode(game, 2), /side must be 0 or 1/);
});

// What really protects the layout is the length check inside encodeSlot (it throws if any path pushes a different
// number of inputs) plus the layout-names test above; this test only walks many real positions through it.
test('slotSize and globalSize are fixed across 200 positions of 20 random games', () => {
  const gm = makeManager();
  gm.recordBattleLog = false;
  const { slotSize, globalSize } = enc;
  let positions = 0;
  for (let g = 0; g < 20; g++) {
    const rng = createRng(1000 + g);
    setRandomSource(createRng(2000 + g));
    const game = seededBattle(gm, rng, { gameId: `judge-sizes-${g}` });
    for (let p = 0; p < 10; p++) {
      for (let s = 0; s < 3 && game.phase === 'battle' && turnsOf(game) < TURN_CAP; s++) stepRandom(gm, game, rng);
      const side = p % 2;
      const e = enc.encode(buildBoard(game, side), side);
      assertWellFormed(e);
      assert.equal(enc.slotSize, slotSize);
      assert.equal(enc.globalSize, globalSize);
      positions++;
    }
  }
  assert.equal(positions, 200);
});
