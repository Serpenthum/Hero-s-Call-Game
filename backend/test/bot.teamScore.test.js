// Team score (bot v2 plan, Task 9): the swap rule on random matchups, the empty model, a hero's own term, unknown
// names, order-sensitive next: features, partial teams, and the fast scorer matching the plain functions.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const heroes = require('../heros.json');
const roles = require('../bot/roles.json');
const { buildFacts } = require('../bot/facts');
const { sideFeatures, matchFeatures, winChance, bestOrders, createTeamScorer } = require('../bot/teamScore');

const { facts, cards } = buildFacts(heroes, roles);
const names = Object.keys(facts);

// Small seeded random numbers so a failure can be replayed
function seeded(seed) {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
}
function picker(rnd) {
  return n => {
    const pool = names.slice();
    const out = [];
    while (out.length < n) out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
    return out;
  };
}
// Random weights on keys real matchups produce, so most of the model is in play
function randomModel(rnd, pick, count) {
  const keys = new Set(['first']);
  for (let i = 0; i < 100; i++) for (const k of Object.keys(matchFeatures(pick(3), pick(3), 0, facts, cards))) keys.add(k);
  const all = [...keys];
  const weights = { first: 0.2 };
  for (let i = 0; i < count; i++) weights[all[Math.floor(rnd() * all.length)]] = (rnd() - 0.5) * 0.4;
  return { codeVersion: 'test', date: '2026-12-02', games: 0, weights };
}

test('swapping the teams negates every feature and the chances add to 1', () => {
  const rnd = seeded(11);
  const pick = picker(rnd);
  const model = randomModel(rnd, pick, 800);
  const scorer = createTeamScorer({ heroes, roles, model });
  for (let i = 0; i < 50; i++) {
    const a = pick(3);
    const b = pick(3);
    const ab = matchFeatures(a, b, 0, facts, cards);
    const ba = matchFeatures(b, a, 1, facts, cards);
    assert.deepEqual(Object.keys(ab).sort(), Object.keys(ba).sort());
    for (const k of Object.keys(ab)) assert.equal(ab[k], -ba[k], k);
    assert.equal(ab.first, 1);
    const sum = winChance(model, a, b, 0, facts, cards) + winChance(model, b, a, 1, facts, cards);
    assert.ok(Math.abs(sum - 1) < 1e-12, `${a} v ${b}: ${sum}`);
    assert.ok(Math.abs(scorer.winChance(a, b, 0) + scorer.winChance(b, a, 1) - 1) < 1e-12);
  }
});

test('a vs: key with the same fact on both sides always cancels, and zeros are dropped', () => {
  const m = matchFeatures(['Wizard', 'Hacker', 'Mech'], ['Warden', 'Piercer', 'Assassin'], null, facts, cards);
  for (const [k, v] of Object.entries(m)) {
    const r = /^vs:(.+)x(.+)$/.exec(k);
    if (r) assert.notEqual(r[1], r[2], k);
    assert.notEqual(v, 0, k);
  }
  assert.equal(m.first, undefined);
  assert.deepEqual(matchFeatures(['Wizard', 'Hacker', 'Mech'], ['Wizard', 'Hacker', 'Mech'], null, facts, cards), {});
});

test('an empty model gives 0.5', () => {
  const a = ['Wizard', 'Hacker', 'Mech'];
  const b = ['Warden', 'Piercer', 'Assassin'];
  assert.equal(winChance({ weights: {} }, a, b, 0, facts, cards), 0.5);
  assert.equal(winChance({}, a, b, 1, facts, cards), 0.5);
  const scorer = createTeamScorer({ heroes, roles, model: { weights: {} } });
  assert.equal(scorer.winChance(a, b, 0), 0.5);
  assert.equal(scorer.bestOrders(a, b).value, 0.5);
});

test("a hero's own term rates its team higher; an unknown name does not throw", () => {
  const model = { codeVersion: 'test', date: '2026-12-02', games: 0, weights: { 'hero:Wizard': 0.4 } };
  const a = ['Wizard', 'Hacker', 'Mech'];
  const b = ['Warden', 'Piercer', 'Assassin'];
  assert.ok(winChance(model, a, b, null, facts, cards) > 0.5);
  assert.ok(winChance(model, b, a, null, facts, cards) < 0.5);
  const scorer = createTeamScorer({ heroes, roles, model });
  assert.ok(scorer.winChance(a, b, null) > 0.5);
  const odd = ['Wizard', 'No Such Hero', 'Mech'];
  const v = winChance(model, odd, b, 0, facts, cards);
  assert.ok(v > 0.5 && v < 1);
  assert.ok(Math.abs(scorer.winChance(odd, b, 0) - v) < 1e-12);
  assert.equal(scorer.bestOrders(['No Such Hero'], b).order[0], 'No Such Hero');
  assert.ok(sideFeatures(odd, b, facts, cards)['hero:No Such Hero'] === 1);
});

test('next: features follow the order', () => {
  const nextOf = team => Object.entries(sideFeatures(team, ['Warden'], facts, cards))
    .filter(([k]) => k.startsWith('next:'))
    .sort(([x], [y]) => (x < y ? -1 : 1));
  const one = nextOf(['Dual Defender', 'Hacker', 'Wizard']);
  const two = nextOf(['Hacker', 'Dual Defender', 'Wizard']);
  assert.ok(one.length > 0);
  assert.notDeepEqual(one, two);
  // Dual Defender (neighbour) left of Hacker (low Defense)
  const left = sideFeatures(['Dual Defender', 'Hacker', 'Wizard'], [], facts, cards);
  assert.equal(left['next:neighbour>defenseLow'], 1);
  assert.equal(sideFeatures(['Hacker', 'Wizard', 'Dual Defender'], [], facts, cards)['next:neighbour>defenseLow'], undefined);
  assert.equal(left['spot:neighbour@left'], 1);
});

test('vs: counts and team levels', () => {
  const side = sideFeatures(['Wizard', 'Hacker', 'Mech'], ['Warden', 'Piercer', 'Dual Defender'], facts, cards);
  const levels = Object.keys(side).filter(k => /^vs:teamHealth(Low|Mid|High)xteamHealth(Low|Mid|High)$/.test(k));
  assert.equal(levels.length, 1);
  assert.equal(side[levels[0]], 1);
  // my count of a fact times their count of another
  const count = (team, f) => team.filter(n => facts[n].includes(f)).length;
  const mine = count(['Wizard', 'Hacker', 'Mech'], 'defenseLow');
  const theirs = count(['Warden', 'Piercer', 'Dual Defender'], 'roleTank');
  assert.equal(side['vs:defenseLowxroleTank'] || 0, mine * theirs);
});

test('partial teams: any order scores the same, team levels do not throw', () => {
  const rnd = seeded(5);
  const pick = picker(rnd);
  const model = randomModel(rnd, pick, 600);
  const scorer = createTeamScorer({ heroes, roles, model });
  const two = ['Wizard', 'Hacker'];
  assert.doesNotThrow(() => sideFeatures(two, ['Mech'], facts, cards));
  assert.doesNotThrow(() => sideFeatures(['Mech'], [], facts, cards));
  const x = winChance(model, two, ['Mech'], null, facts, cards);
  const y = winChance(model, ['Hacker', 'Wizard'], ['Mech'], null, facts, cards);
  assert.ok(Math.abs(x - y) < 1e-12);
  assert.ok(Math.abs(scorer.winChance(two, ['Mech'], null) - x) < 1e-12);
  const side = sideFeatures(['Mech'], ['Wizard'], facts, cards);
  const spots = Object.keys(side).filter(k => k.startsWith('spot:'));
  for (const k of spots) assert.ok(Math.abs(side[k] - 1 / 3) < 1e-12, k);
});

const perms = t => [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]].map(p => p.map(i => t[i]));

test('bestOrders: a single hero returns that hero; the scorer matches the plain function', () => {
  const rnd = seeded(23);
  const pick = picker(rnd);
  const model = randomModel(rnd, pick, 1000);
  const scorer = createTeamScorer({ heroes, roles, model });
  assert.deepEqual(bestOrders(model, ['Mech'], ['Wizard', 'Hacker', 'Warden'], facts, cards).order, ['Mech']);
  assert.deepEqual(scorer.bestOrders(['Mech'], ['Wizard']).order, ['Mech']);
  for (let i = 0; i < 10; i++) {
    const mine = pick(1 + (i % 3));
    const theirs = pick(3 - (i % 3));
    const plain = bestOrders(model, mine, theirs, facts, cards);
    const fast = scorer.bestOrders(mine, theirs);
    assert.deepEqual([...fast.order].sort(), [...mine].sort());
    assert.ok(Math.abs(fast.value - plain.value) < 1e-12);
    // the fast order really earns that value (two orders can tie, so the order itself is not compared)
    const theirOrders = theirs.length === 3 ? perms(theirs) : [theirs];
    const earned = Math.min(...theirOrders.map(p => winChance(model, fast.order, p, null, facts, cards)));
    assert.ok(Math.abs(earned - plain.value) < 1e-12);
    assert.ok(Math.abs(scorer.winChance(mine, theirs, 0) - winChance(model, mine, theirs, 0, facts, cards)) < 1e-12);
  }
  // value is the max over my orders of the min over theirs
  const mine = ['Wizard', 'Hacker', 'Mech'];
  const theirs = ['Warden', 'Piercer', 'Assassin'];
  const best = scorer.bestOrders(mine, theirs);
  let expect = -Infinity;
  for (const o of perms(mine)) expect = Math.max(expect, Math.min(...perms(theirs).map(p => winChance(model, o, p, null, facts, cards))));
  assert.ok(Math.abs(best.value - expect) < 1e-12);
});
