// Turn traces and the human-play checks (bot v2 plan, Task 7): habitsSummary on hand-written records, a traced
// game (one Turn per turn, tracing changes nothing), and the habits run's jobs and gate.
const { test } = require('node:test');
const assert = require('node:assert/strict');
// arenaWorker first: it loads rollTap.js before gameManager.js, as the real workers do
const { arenaManager } = require('../bot/arenaWorker');
const { playGame } = require('../bot/play');
const { jobsFor, checkGates, defaultSeed, replayCommand } = require('../bot/arena');
const { habitsSummary, habitCards } = require('../bot/habits');
const heroes = require('../heros.json');

function quiet() {
  const { log, warn } = console;
  console.log = () => {};
  console.warn = () => {};
  return () => { console.log = log; console.warn = warn; };
}

// Hand-written cards: only the fields the checks read
const special = (kind, selfDestruct) => ({ kind, all: true, selfDestruct, mean: 7 });
const card = (defense, extra = {}) => ({
  defense, neighbour: false, commandsNeighbours: false, lendsRight: false, activatedSpecial: null, ...extra
});
const CARDS = {
  Diplomat: card(7, { neighbour: true, commandsNeighbours: true, activatedSpecial: special('heal', false) }),
  'Dual Defender': card(10, { neighbour: true, lendsRight: true }),
  Mech: card(5, { activatedSpecial: special('damage', true) }),
  'Dragon Rider': card(8),
  Monk: card(9),
  Ninja: card(6),
  Elementalist: card(4),
  Bomber: card(6)
};

const e = (name, health, canAbility, danger) => ({ name, health, canAbility, danger });
const turn = (side, hero, health, steps, enemies) => ({ side, hero, health, steps, enemies });
const record = (pairNo, teams, trace, status = 'done') => ({
  run: 'habits', match: 'full', gameNo: pairNo * 2, pairNo, seed: pairNo, kind: 'battle', teams,
  status, winner: status === 'done' ? 0 : null, turns: trace.length, trace
});

const R1_ENEMIES = [e('Dual Defender', 20, true, 5), e('Elementalist', 18, true, 6), e('Bomber', 14, true, 9)];
const R2_ENEMIES0 = [e('Bomber', 14, true, 9), e('Dual Defender', 20, true, 5), e('Elementalist', 18, true, 6)];
const R2_ENEMIES1 = [e('Diplomat', 20, true, 7), e('Monk', 16, true, 7), e('Ninja', 15, true, 3)];
const R3_ENEMIES = [e('Elementalist', 18, true, 6), e('Bomber', 14, true, 9), e('Dual Defender', 20, true, 5)];
const DR_FRESH = [e('Dragon Rider', 22, true, 9), e('Elementalist', 18, true, 6), e('Mech', 16, true, 5)];
const DR_SPENT = [e('Dragon Rider', 8, false, 3), e('Elementalist', 18, true, 6), e('Mech', 16, true, 5)];
// Elementalist silenced for one turn (canAbility false, its danger down), then back: no case
const TEMP_FRESH = [e('Dragon Rider', 22, true, 5), e('Elementalist', 18, true, 9), e('Mech', 16, true, 4)];
const TEMP_SILENCED = [e('Dragon Rider', 22, true, 5), e('Elementalist', 18, false, 2), e('Mech', 16, true, 4)];
// Side 0 of the mirror record as side 1 sees it: its own Dragon Rider standing with its ability
const MIRROR_SIDE0 = [e('Dragon Rider', 22, true, 9), e('Ninja', 15, true, 6), e('Bomber', 14, true, 8)];
const SIDE0 = [e('Monk', 16, true, 7), e('Ninja', 15, true, 6), e('Bomber', 14, true, 8)];

const RECORDS = [
  // Diplomat in the middle; Dual Defender at the left with Elementalist (lowest Defense) on its right; Diplomat
  // heals before its ability and attack; side 0's first focus is the top danger (Bomber 9)
  record(0, [['Monk', 'Diplomat', 'Ninja'], ['Dual Defender', 'Elementalist', 'Bomber']], [
    turn(0, 'Diplomat', 20, ['focus:Bomber', 'special', 'ability', 'attack', 'endTurn'], R1_ENEMIES)
  ]),
  // Diplomat at the left; Dual Defender in the middle with Elementalist on its right; Diplomat's special after its
  // ability (then a turn with no special, not counted); side 0's first focus is not the top danger, side 1's ties it
  record(1, [['Diplomat', 'Monk', 'Ninja'], ['Bomber', 'Dual Defender', 'Elementalist']], [
    turn(0, 'Diplomat', 20, ['focus:Elementalist', 'ability', 'special', 'endTurn'], R2_ENEMIES0),
    turn(1, 'Bomber', 14, ['focus:Monk', 'attack', 'endTurn'], R2_ENEMIES1),
    turn(0, 'Diplomat', 20, ['focus:Bomber', 'ability', 'attack'], R2_ENEMIES0)
  ]),
  // Dual Defender at the right end (off); Mech blows up after its attack and ability at 4 health, then (again, a
  // hand-written case) at once at 10 health; side 0's first focus is the top danger
  record(2, [['Mech', 'Dragon Rider', 'Monk'], ['Elementalist', 'Bomber', 'Dual Defender']], [
    turn(0, 'Mech', 4, ['focus:Bomber', 'attack', 'ability', 'special'], R3_ENEMIES),
    turn(0, 'Mech', 10, ['focus:Bomber', 'special'], R3_ENEMIES)
  ]),
  // Side 0 focuses Dragon Rider, which loses its ability while Elementalist is more dangerous: the focus moves on
  // within two turns (a hit). Side 1's first focus is Monk, not the top danger (Bomber 8).
  record(3, [['Monk', 'Ninja', 'Bomber'], ['Dragon Rider', 'Elementalist', 'Mech']], [
    turn(0, 'Monk', 16, ['focus:Dragon Rider', 'attack', 'endTurn'], DR_FRESH),
    turn(1, 'Dragon Rider', 22, ['focus:Monk', 'attack', 'endTurn'], SIDE0),
    turn(0, 'Ninja', 15, ['focus:Dragon Rider', 'attack', 'endTurn'], DR_SPENT), // the case starts here
    turn(1, 'Elementalist', 18, ['focus:Monk', 'endTurn'], SIDE0),
    turn(0, 'Bomber', 14, ['focus:Elementalist', 'attack', 'endTurn'], DR_SPENT) // second turn: moved
  ]),
  // The same, but the focus stays two turns and moves only on the third: a miss
  record(4, [['Monk', 'Ninja', 'Bomber'], ['Dragon Rider', 'Elementalist', 'Mech']], [
    turn(0, 'Monk', 16, ['focus:Dragon Rider', 'attack', 'endTurn'], DR_FRESH),
    turn(0, 'Ninja', 15, ['focus:Dragon Rider', 'attack', 'endTurn'], DR_SPENT), // the case starts here
    turn(0, 'Bomber', 14, ['focus:Dragon Rider', 'attack', 'endTurn'], DR_SPENT),
    turn(0, 'Monk', 16, ['focus:Elementalist', 'endTurn'], DR_SPENT)
  ]),
  // A one-turn loss (a Silence): the focus stays on Elementalist, rightly; it gets its ability back, so no case
  record(6, [['Monk', 'Ninja', 'Bomber'], ['Dragon Rider', 'Elementalist', 'Mech']], [
    turn(0, 'Monk', 16, ['focus:Elementalist', 'attack', 'endTurn'], TEMP_FRESH),
    turn(0, 'Ninja', 15, ['focus:Elementalist', 'attack', 'endTurn'], TEMP_SILENCED),
    turn(0, 'Bomber', 14, ['focus:Elementalist', 'attack', 'endTurn'], TEMP_FRESH)
  ]),
  // Dragon Rider loses its ability for good at side 0's last turn of the game: no later turn to switch in, no case
  record(7, [['Monk', 'Ninja', 'Bomber'], ['Dragon Rider', 'Elementalist', 'Mech']], [
    turn(0, 'Monk', 16, ['focus:Dragon Rider', 'attack', 'endTurn'], DR_FRESH),
    turn(0, 'Ninja', 15, ['focus:Dragon Rider', 'attack'], DR_SPENT)
  ]),
  // A mirror: both teams field Dragon Rider. Side 1's turns list side 0's own Dragon Rider (ability kept); side 0's
  // focus, the enemy Dragon Rider, lost its for good: a case, and the focus moves on (a hit)
  record(8, [['Dragon Rider', 'Ninja', 'Bomber'], ['Dragon Rider', 'Elementalist', 'Mech']], [
    turn(0, 'Ninja', 15, ['focus:Dragon Rider', 'attack', 'endTurn'], DR_FRESH),
    turn(0, 'Bomber', 14, ['focus:Dragon Rider', 'attack', 'endTurn'], DR_SPENT), // the case starts here
    turn(1, 'Elementalist', 18, ['focus:Ninja', 'attack', 'endTurn'], MIRROR_SIDE0),
    turn(0, 'Ninja', 15, ['focus:Elementalist', 'attack', 'endTurn'], DR_SPENT) // moved
  ]),
  // A broken game counts nowhere, though it has Diplomat in the middle healing first
  record(5, [['Monk', 'Diplomat', 'Ninja'], ['Dual Defender', 'Elementalist', 'Bomber']], [
    turn(0, 'Diplomat', 20, ['focus:Elementalist', 'special', 'endTurn'], R1_ENEMIES)
  ], 'error')
];

test('habitsSummary: the seven figures on nine hand-written records', () => {
  const s = habitsSummary(RECORDS, CARDS);
  assert.deepEqual(s.diplomatMiddle, { share: 1 / 2, games: 2 });
  assert.deepEqual(s.defenderLowOnRight, { share: 2 / 3, games: 3 });
  assert.deepEqual(s.healAllSpecialFirst, { share: 1 / 2, games: 2 });
  assert.deepEqual(s.selfDestructLast, { share: 1 / 2, games: 2 });
  assert.deepEqual(s.selfDestructHealth, { mean: 7, games: 2 });
  // first focus top: r0 side 0 yes; r1 side 0 no, side 1 yes (tie); r2 side 0 yes; r3 side 0 yes, side 1 no; r4, r6,
  // r7 side 0 yes
  // r8 side 0 yes, side 1 no (Ninja 6, Dragon Rider 9 is top)
  assert.deepEqual(s.firstFocusIsTopDanger, { share: 8 / 11, games: 11 });
  // cases: r3 (a hit), r4 (a miss) and r8 (the mirror, a hit); r6's one-turn Silence and r7's loss at the last turn
  // are no cases
  assert.deepEqual(s.focusLeavesSpentHero, { share: 2 / 3, games: 3 });
});

test('habitsSummary: no games gives share (or mean) null and games 0', () => {
  const s = habitsSummary([], CARDS);
  for (const key of ['diplomatMiddle', 'defenderLowOnRight', 'healAllSpecialFirst', 'selfDestructLast',
    'firstFocusIsTopDanger', 'focusLeavesSpentHero']) {
    assert.deepEqual(s[key], { share: null, games: 0 }, key);
  }
  assert.deepEqual(s.selfDestructHealth, { mean: null, games: 0 });
});

test('habitCards: the heroes the checks find by their cards', () => {
  const cards = habitCards(heroes);
  const where = test => Object.keys(cards).filter(n => test(cards[n])).sort();
  assert.deepEqual(where(c => c.neighbour && c.commandsNeighbours), ['Diplomat']);
  assert.deepEqual(where(c => c.lendsRight), ['Dual Defender']);
  assert.deepEqual(where(c => c.activatedSpecial && c.activatedSpecial.kind === 'heal' && c.activatedSpecial.all), ['Diplomat']);
  assert.deepEqual(where(c => c.activatedSpecial && c.activatedSpecial.selfDestruct), ['Mech']);
});

const STEP = /^(focus:.+|ability|attack|special|chronoPick|returnControl|endTurn)$/;

test('a traced game: one Turn per turn, End turn only last, and the game is the same as untraced', async () => {
  const back = quiet();
  const gm = arenaManager();
  try {
    // A habits job with the quick routine in both seats (no brain: fast) and the draw order
    const base = jobsFor('habits', { games: 2 })[0];
    const job = { ...base, sides: base.sides.map(s => ({ ...s, battle: 'fast', dial: null })), orders: 'draw' };
    assert.equal(job.trace, true);
    const traced = await playGame(gm, job, { brain: null });
    const plain = await playGame(gm, { ...job, trace: false }, { brain: null });

    assert.equal(traced.status, 'done', traced.error && traced.error.message);
    assert.ok(Array.isArray(traced.trace));
    assert.equal(traced.trace.length, traced.turns, 'one Turn per turn started');
    traced.trace.forEach((t, i) => {
      assert.ok(t.side === 0 || t.side === 1);
      assert.ok(traced.teams[t.side].includes(t.hero), `turn ${i}: ${t.hero} is on side ${t.side}`);
      assert.ok(typeof t.health === 'number' && t.health > 0, `turn ${i}: the turn hero stands`);
      t.steps.forEach(step => assert.match(step, STEP));
      // End turn is the last step when it is there; a turn without it ended by itself (the auto end-turn, or the
      // game was won: then it is the last Turn)
      const end = t.steps.indexOf('endTurn');
      assert.ok(end === -1 || end === t.steps.length - 1, `turn ${i}: End turn is last`);
      assert.ok(end !== -1 || i < traced.trace.length - 1 || traced.status === 'done', `turn ${i}: followed by an auto end`);
      assert.equal(t.enemies.length, 3);
      for (const foe of t.enemies) {
        assert.ok(traced.teams[1 - t.side].includes(foe.name));
        assert.equal(typeof foe.canAbility, 'boolean');
        assert.ok(foe.danger >= 0);
        if (foe.health === 0) assert.equal(foe.danger, 0);
      }
    });

    // No trace field and the same game without job.trace
    assert.equal('trace' in plain, false);
    const strip = r => {
      const copy = JSON.parse(JSON.stringify(r));
      delete copy.trace;
      delete copy.brain.ms;
      return copy;
    };
    assert.deepEqual(strip(traced), strip(plain));
  } finally {
    back();
  }
});

test('habits run: 1,000 traced report-like games from seed 200001, refused on dirty code', () => {
  assert.equal(defaultSeed('habits'), 200001);
  const jobs = jobsFor('habits', {});
  assert.equal(jobs.length, 1000);
  assert.equal(jobs[0].seed, 200001);
  const j = jobsFor('habits', { games: 4 })[3];
  assert.equal(j.trace, true);
  assert.equal(j.kind, 'battle');
  assert.equal(j.orders, 'brain');
  assert.equal(j.firstSide, 1);
  j.sides.forEach(s => assert.equal(s.battle, 'brain'));
  assert.throws(() => jobsFor('habits', { games: 3 }), /even number/);
  // The other runs' jobs carry no trace
  assert.equal('trace' in jobsFor('report', { games: 2 })[0], false);
  assert.equal('trace' in jobsFor('luck', { games: 2 })[0], false);
  assert.throws(() => checkGates('habits', { version: 'abc1234-dirty' }), /uncommitted/);
  assert.doesNotThrow(() => checkGates('habits', { version: 'abc1234' })); // no sanity stamp needed
  assert.match(replayCommand('habits', { seed: 200001, games: 1000 }, 7), /habits --seed 200001 --games 1000 --only 7/);
});
