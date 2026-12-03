// The team drafter (bot/drafter.js, bot v2 plan Task 11): a made-up scorer for the search's choices, then whole
// seeded Draft games with the team drafter in both seats, and the time of one pick.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const heroList = require('../heros.json');
const roles = require('../bot/roles.json');
const { makeManager } = require('./support/battle');
const { setRandomSource } = require('../utils');
const { createRng } = require('../bot/rng');
const { createDrafter, solveMatrix } = require('../bot/drafter');
const { createTeamScorer } = require('../bot/teamScore');
const { createBrain, DIAL_LEVELS } = require('../bot/brain');
const { playGame } = require('../bot/play');

afterEach(() => { setRandomSource(null); });

const enabled = heroList.filter(h => h.disabled !== true).map(h => h.name);

// The fitted model when Task 10 has written it; before that a made-up one (a weight per hero and one vs: term),
// so these tests still drive the drafter through the real team score
function loadModel() {
  try {
    return require('../bot/teamModel.json');
  } catch (err) {
    if (err && err.code !== 'MODULE_NOT_FOUND') throw err;
    const weights = { 'vs:roleTankxroleBurst': 0.2 };
    enabled.forEach((name, i) => { weights['hero:' + name] = ((i * 37) % 11 - 5) / 20; });
    return { codeVersion: 'made-up', date: null, games: 0, weights };
  }
}
const MODEL = loadModel();

// Made-up scorer: every hero whose name starts with 'A' is worth 0.1 to its team
const countA = team => team.filter(n => n[0] === 'A').length;
const aScorer = { bestOrders: (mine, theirs) => ({ order: mine.slice(), value: 0.5 + 0.1 * countA(mine) - 0.1 * countA(theirs) }) };
const A_POOL = ['A1', 'A2', 'A3', 'X1', 'X2', 'X3', 'X4', 'Y1', 'Y2', 'Y3', 'Y4', 'Z1', 'Z2', 'Z3'];
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

test('solveMatrix: a saddle point is found exactly; matching pennies is near one half', () => {
  const saddle = solveMatrix([[0.3, 0.6], [0.5, 0.7]]);
  assert.ok(near(saddle.value, 0.5), String(saddle.value));
  assert.deepEqual(saddle.rowWeights, [0, 1]);
  const pennies = solveMatrix([[1, 0], [0, 1]]);
  assert.ok(Math.abs(pennies.value - 0.5) < 0.05, String(pennies.value));
  assert.deepEqual(solveMatrix([[1, 0], [0, 1]]), pennies, 'no randomness');
});

test('pick: takes the A card', () => {
  const drafter = createDrafter(aScorer, { allHeroes: A_POOL });
  const out = drafter.pick({ mine: [], theirs: [], myHand: ['X1', 'X2', 'A1', 'X3'], theirHand: ['Y1', 'Y2', 'Y3', 'Y4'] });
  assert.equal(out.card, 'A1');
  assert.ok(out.weights.A1 > 0.99);
  assert.ok(near(out.value, 0.6), String(out.value)); // A1 is mine and no A is left for anyone
});

test('pick: with one A card in each hand, it takes the one that leaves the opponent no A next round (deny)', () => {
  const drafter = createDrafter(aScorer, { allHeroes: A_POOL });
  // Round 1: they take A2 either way. Taking A1 also keeps it out of the hand they pick from next round; any
  // other card leaves A1 there for them, so the A1 row is worth a deny more than the gain alone
  const out = drafter.pick({ mine: [], theirs: [], myHand: ['X1', 'A1', 'X2', 'X3'], theirHand: ['Y1', 'A2', 'Y2', 'Y3'] });
  assert.equal(out.card, 'A1');
  assert.ok(near(out.value, 0.5), String(out.value));
  for (const other of ['X1', 'X2', 'X3']) assert.ok(near(out.rows.A1 - out.rows[other], 0.2), `${other}: ${out.rows[other]}`);

  // Round 2, no A in their hand: the A card is a gain and a deny, so the gap to any other card is 0.2, not 0.1
  const later = drafter.pick({ mine: ['X4'], theirs: ['Y4'], myHand: ['X1', 'A1', 'X2'], theirHand: ['Y1', 'Y2', 'Y3'] });
  assert.equal(later.card, 'A1');
  assert.ok(near(later.value, 0.6), String(later.value));
  assert.ok(near(later.rows.A1 - later.rows.X1, 0.2));
});

test('ban: bans the A card from the hand the opponent will pick from; the same seed gives the same ban', () => {
  const drafter = createDrafter(aScorer, { allHeroes: A_POOL });
  const hand = ['X1', 'X2', 'A1', 'X3', 'X4'];
  const out = drafter.ban({ hand }, createRng(5));
  assert.equal(out.card, 'A1');
  for (const other of ['X1', 'X2', 'X3', 'X4']) assert.ok(out.means.A1 > out.means[other]);
  assert.deepEqual(drafter.ban({ hand }, createRng(5)), out);
  // The real scorer too: the same seed, the same ban
  const real = createDrafter(createTeamScorer({ heroes: heroList, roles, model: MODEL }), { allHeroes: enabled });
  const five = enabled.slice(0, 5);
  assert.deepEqual(real.ban({ hand: five }, createRng(9)), real.ban({ hand: five }, createRng(9)));
});

// A Draft job with both seats drafting with the team drafter
function teamJob(seed) {
  const seat = { battle: 'fast', dial: null, draft: 'team' };
  return {
    run: 'test', match: 'team-draft', gameNo: 0, pairNo: 0, seed, dealSeed: seed, kind: 'draft',
    sides: [seat, { ...seat, dial: DIAL_LEVELS[1] }], firstSide: null, orders: 'draw', logged: false
  };
}

async function playTeamDraft(teamModel, seed) {
  const gm = makeManager();
  gm.recordBattleLog = false;
  gm.getOwnedHeroes = async () => gm.heroes;
  const brain = createBrain({ heroes: heroList, tables: { heroes: {}, pairs: {} }, teamModel, roles });
  return playGame(gm, teamJob(seed), { brain });
}

// The brain only drafts here (a refused ban or pick ends the game as an error, caught by the status check); both
// battle seats are 'fast', whose random action (fastPolicy, 1 move in 10) may name a Vanished enemy or attack a
// fallen focus. playGame counts those in brain.realRefusals and ends that turn, so that count says nothing about the
// drafter and is not checked (seed 41 with no model: a Diplomat's random focus on a Vanished Ninja at turn 20).
// What is checked of the brain: it made the draft's choices and none of its tries broke.
function assertDrafted(record) {
  assert.ok(record.status === 'done' || record.status === 'unfinished', `${record.status}: ${record.error && record.error.message}`);
  assert.equal(record.teams[0].length, 3);
  assert.equal(record.teams[1].length, 3);
  assert.equal(new Set(record.teams.flat()).size, 6);
  assert.ok(record.bans.every(ban => typeof ban === 'string'));
  assert.ok(record.brain.decisions >= 8, `${record.brain.decisions} brain decisions`);
  assert.equal(record.brain.tryErrors, 0);
}

test('playGame: a seeded Draft game with the team drafter in both seats drafts 3 + 3 and plays', async () => {
  const record = await playTeamDraft(MODEL, 41);
  assertDrafted(record);
  assert.deepEqual((await playTeamDraft(MODEL, 41)).picks, record.picks, 'the same job drafts the same teams');
});

test('playGame: with no team model the team seats fall back to the tables drafter and still finish', async () => {
  const record = await playTeamDraft(null, 41);
  assertDrafted(record);
  // A model with no weights counts as no model too
  assertDrafted(await playTeamDraft({ codeVersion: 'x', date: null, games: 0, weights: {} }, 43));
});

test('pick: one call from pick round 1 with the model takes under 2 seconds', () => {
  const drafter = createDrafter(createTeamScorer({ heroes: heroList, roles, model: MODEL }), { allHeroes: enabled });
  const t0 = Date.now();
  const out = drafter.pick({ mine: [], theirs: [], myHand: enabled.slice(0, 4), theirHand: enabled.slice(4, 8) }, createRng(1));
  const ms = Date.now() - t0;
  assert.ok(enabled.slice(0, 4).includes(out.card));
  assert.ok(ms < 2000, `${ms} ms`);
});
