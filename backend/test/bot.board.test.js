// Boards (bot/board.js) hide what a side can't see (spec "Hidden information in a match"); the brain's choices
// before the battle (spec "Draft, order and go-first"); and whole seeded Draft games in playGame.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const heroList = require('../heros.json');
const { makeManager } = require('./support/battle');
const { stateOf, randomStates } = require('./support/bot');
const { setRandomSource } = require('../utils');
const { createRng } = require('../bot/rng');
const { copyGame } = require('../bot/copyGame');
const { buildBoard } = require('../bot/board');
const { createBrain } = require('../bot/brain');
const { listCandidates, playMove, sideToAct, moveKey } = require('../bot/moves');
const { setupBattle, setupDraft, playGame } = require('../bot/play');

afterEach(() => { setRandomSource(null); });

const DIAL = { tries: 8, slip: 0 };
const newBrain = (tables = { heroes: {}, pairs: {} }) => createBrain({ heroes: heroList, tables });

// A manager where both seats own every enabled hero (as the arena worker sets it), and a dealt draft
async function draftGame(seed = 3) {
  const gm = makeManager();
  gm.recordBattleLog = false;
  gm.getOwnedHeroes = async () => gm.heroes;
  setRandomSource(createRng(seed));
  const game = await setupDraft(gm, { gameId: `draft-${seed}` });
  return { gm, game };
}

const hand = (game, side) => game.players[side].draftCards.map(h => h.name);
const play = (gm, game, side, move) => assert.ok(playMove(gm, game, side, move).success, moveKey(move));

// Bans by both seats, then picks rounds 1..rounds by both (first card of each hand)
function draftTo(gm, game, rounds) {
  play(gm, game, 0, { type: 'ban', card: hand(game, 0)[0] });
  play(gm, game, 1, { type: 'ban', card: hand(game, 1)[0] });
  for (let r = 0; r < rounds; r++) {
    play(gm, game, 0, { type: 'pick', card: hand(game, 0)[0] });
    play(gm, game, 1, { type: 'pick', card: hand(game, 1)[0] });
  }
}

test('board: the opponent\'s ban and hand stay hidden until this seat has banned', async () => {
  const { gm, game } = await draftGame();
  const banned = hand(game, 0)[1];
  play(gm, game, 0, { type: 'ban', card: banned });
  const before = stateOf(game);

  const board = buildBoard(game, 1);
  assert.equal(board.players[0].bannedCard, null);
  assert.equal(board.players[0].draftCards.length, 0);
  assert.equal(board.draftCards, null);
  assert.equal(board.players[1].draftCards.length, 5, 'its own hand is whole');
  assert.equal(game.players[0].bannedCard, banned, 'the game itself keeps the ban');
  assert.equal(stateOf(game), before, 'building a board never changes the game');

  // Seat 0 has banned, so its board shows its own ban
  assert.equal(buildBoard(game, 0).players[0].bannedCard, banned);

  play(gm, game, 1, { type: 'ban', card: hand(game, 1)[0] });
  assert.equal(buildBoard(game, 1).players[0].bannedCard, banned, 'after both ban, seat 0\'s ban shows');
});

test('board: no draftHandBefore in the ban round, and draftKnown.theirHand is null', async () => {
  const { gm, game } = await draftGame(17);
  play(gm, game, 0, { type: 'ban', card: hand(game, 0)[2] });
  assert.ok(game.players[0].draftHandBefore, 'the engine keeps the hand from before the ban');
  const board = buildBoard(game, 1);
  assert.ok(!JSON.stringify(board).includes('draftHandBefore'), 'no draftHandBefore anywhere on the board');
  board.players.forEach(p => assert.equal(p.draftHandBefore, undefined));
  assert.deepEqual(board.draftKnown, { theirHand: null });
  assert.deepEqual(buildBoard(game, 0).draftKnown, { theirHand: null });
  assert.ok(game.players[0].draftHandBefore, 'building a board never changes the game');
});

test('board: in pick round 1, after seat 0 has picked, seat 1 knows seat 0\'s whole start-of-round hand', async () => {
  const { gm, game } = await draftGame(19);
  play(gm, game, 0, { type: 'ban', card: hand(game, 0)[0] });
  play(gm, game, 1, { type: 'ban', card: hand(game, 1)[0] });
  const start = hand(game, 0);
  assert.equal(start.length, 4);
  // Before seat 0 picks, its hand is the one it holds
  assert.deepEqual(buildBoard(game, 1).draftKnown.theirHand, start);
  play(gm, game, 0, { type: 'pick', card: start[1] });

  const board = buildBoard(game, 1);
  assert.deepEqual(board.draftKnown.theirHand.slice().sort(), start.slice().sort(), 'all four cards, the pick included');
  assert.equal(board.players[0].team.length, 0, 'seat 0\'s pick stays hidden');
  assert.equal(board.players[0].draftCards.length, 0);
  assert.ok(!JSON.stringify(board).includes('draftHandBefore'));
  // Seat 0 sees seat 1's start-of-round hand too
  assert.deepEqual(buildBoard(game, 0).draftKnown.theirHand, hand(game, 1));
});

test('board: the opponent\'s pick in the round this seat hasn\'t picked in is dropped', async () => {
  const { gm, game } = await draftGame(5);
  draftTo(gm, game, 1); // round 1 done: one hero each
  const picked = hand(game, 0)[0];
  play(gm, game, 0, { type: 'pick', card: picked });
  assert.equal(game.players[0].team.length, 2);

  const board = buildBoard(game, 1);
  assert.equal(board.players[0].team.length, game.players[0].team.length - 1, 'seat 0\'s team one shorter');
  assert.ok(!board.players[0].team.some(h => h.name === picked));
  assert.equal(board.players[0].draftCards.length, 0);
  assert.equal(buildBoard(game, 0).players[0].team.length, 2, 'seat 0 sees its own pick');

  play(gm, game, 1, { type: 'pick', card: hand(game, 1)[0] });
  assert.equal(buildBoard(game, 1).players[0].team.length, 2, 'both picked: shown');
});

test('board: in setup, a ready opponent\'s team and order show in name order', async () => {
  const { gm, game } = await draftGame(7);
  draftTo(gm, game, 3);
  assert.equal(game.phase, 'setup');
  const names = game.players[0].team.map(h => h.name);
  const sorted = names.slice().sort();
  const chosen = sorted.slice().reverse(); // not name order
  play(gm, game, 0, { type: 'order', names: chosen });
  assert.deepEqual(game.players[0].team.map(h => h.name), chosen);

  const board = buildBoard(game, 1);
  assert.deepEqual(board.players[0].team.map(h => h.name), sorted);
  assert.deepEqual(board.players[0].attackOrder, sorted);
  assert.deepEqual(buildBoard(game, 0).players[0].attackOrder, chosen, 'seat 0 sees its own order');
  assert.deepEqual(game.players[0].attackOrder, chosen, 'the game keeps the real order');
});

test('board: in a battle it is the whole game', () => {
  const gm = makeManager();
  gm.recordBattleLog = false;
  let n = 0;
  for (const game of randomStates(gm, 6, 41)) {
    for (const side of [0, 1]) assert.equal(stateOf(buildBoard(game, side)), stateOf(copyGame(game)));
    n++;
  }
  assert.equal(n, 6);
});

test('decide: bans the hand\'s hero with the highest win rate', async () => {
  const { game } = await draftGame(9);
  const target = hand(game, 0)[2];
  const brain = newBrain({ heroes: { [target]: { winRate: 0.9, games: 500 } }, pairs: {} });
  const board = buildBoard(game, 0);
  for (let seed = 1; seed <= 5; seed++) {
    assert.deepEqual(brain.decide(board, 0, DIAL, createRng(seed)), { type: 'ban', card: target });
  }
});

test('decide: a pick tie on win rate goes to the card with the pair bonus', async () => {
  const { gm, game } = await draftGame(11);
  draftTo(gm, game, 1);
  const mine = game.players[0].team[0].name;
  const [a, b] = hand(game, 0);
  const key = [a, mine].sort().join('|');
  const tables = {
    heroes: { [a]: { winRate: 0.6, games: 500 }, [b]: { winRate: 0.6, games: 500 }, [mine]: { winRate: 0.5, games: 500 } },
    pairs: { [key]: { winRate: 0.7, games: 200 } }
  };
  const board = buildBoard(game, 0);
  for (let seed = 1; seed <= 5; seed++) {
    assert.deepEqual(newBrain(tables).decide(board, 0, DIAL, createRng(seed)), { type: 'pick', card: a });
  }
  // Under 150 games the pair counts nothing: a and b tie, and either may be taken
  const thin = { ...tables, pairs: { [key]: { winRate: 0.7, games: 100 } } };
  const seen = new Set();
  for (let seed = 1; seed <= 20; seed++) seen.add(newBrain(thin).decide(board, 0, DIAL, createRng(seed)).card);
  assert.deepEqual([...seen].sort(), [a, b].sort());
});

test('decide: attack order and go-first return a listed candidate, the same for the same seed', () => {
  const gm = makeManager();
  gm.recordBattleLog = false;
  setRandomSource(createRng(13));
  const game = setupBattle(gm, { gameId: 'order', teams: [['Swordsman', 'Fighter', 'Cleric'], ['Ranger', 'Warden', 'Brawler']] });
  const brain = newBrain();

  const board = buildBoard(game, 0);
  const before = stateOf(board);
  const order = brain.decide(board, 0, DIAL, createRng(1));
  assert.equal(stateOf(board), before, 'the board is never changed');
  assert.ok(listCandidates(gm, game, 0).some(c => moveKey(c) === moveKey(order)), moveKey(order));
  assert.equal(moveKey(brain.decide(buildBoard(game, 0), 0, DIAL, createRng(1))), moveKey(order));
  assert.ok(brain.stats.tries > 0);

  play(gm, game, 0, order);
  play(gm, game, 1, { type: 'order', names: ['Ranger', 'Warden', 'Brawler'] });
  assert.equal(game.phase, 'initiative');
  const winner = sideToAct(gm, game);
  const goFirst = brain.decide(buildBoard(game, winner), winner, DIAL, createRng(2));
  assert.ok(listCandidates(gm, game, winner).some(c => moveKey(c) === moveKey(goFirst)), moveKey(goFirst));
  assert.equal(moveKey(brain.decide(buildBoard(game, winner), winner, DIAL, createRng(2))), moveKey(goFirst));
});

test('playGame: a seeded Draft game drafts 3 + 3 different heroes and plays the battle', async () => {
  const gm = makeManager();
  gm.recordBattleLog = false;
  gm.getOwnedHeroes = async () => gm.heroes;
  const side = { battle: 'fast', dial: null, draft: 'random' };
  const job = {
    run: 'test', match: 'draft', gameNo: 0, pairNo: 0, seed: 21, dealSeed: 21, kind: 'draft',
    sides: [side, { ...side }], firstSide: null, orders: 'draw', logged: false
  };
  const record = await playGame(gm, job);
  assert.ok(record.status === 'done' || record.status === 'unfinished', `${record.status}: ${record.error && record.error.message}`);
  assert.equal(record.teams[0].length, 3);
  assert.equal(record.teams[1].length, 3);
  assert.equal(new Set(record.teams.flat()).size, 6, 'no hero on both teams');
  record.picks.forEach((picks, s) => assert.deepEqual(picks.slice().sort(), record.teams[s].slice().sort()));
  assert.ok(record.bans.every(ban => typeof ban === 'string'));
  assert.ok(record.firstSide === 0 || record.firstSide === 1);

  gm.games.clear();
  gm.playerGameMap.clear();
  assert.deepEqual(await playGame(gm, job), record, 'the same job plays the same game');
});
