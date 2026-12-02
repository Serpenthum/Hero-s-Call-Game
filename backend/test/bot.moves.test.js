// Bot legal-move list (bot/moves.js) and quick policies (bot/policies.js): the list covers every move the engine
// accepts, every hero gets to use each kind of move, and the unusual turns (Hacker control, Timekeeper's pick).
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice, select } = require('./support/battle');
const { stateOf, stepRandom, seededBattle, randomStates, bruteMoves } = require('./support/bot');
const { setRandomSource, specialsOf, hasSpecialEffect } = require('../utils');
const { createRng } = require('../bot/rng');
const { copyGame, loadInto } = require('../bot/copyGame');
const { needsAlly, listCandidates, playMove, autoEndIfIdle, turnsOf, sideToAct, moveKey, TURN_CAP } = require('../bot/moves');
const { randomPolicy, tutorialPolicy, fastPolicy, quickRoutine } = require('../bot/policies');

afterEach(() => { setRandomSource(null); resetDice(); });

function arenaManager() {
  const gm = makeManager();
  gm.recordBattleLog = false;
  return gm;
}

// The kinds of move a hero should get to make: attack, each ability index, its activated special
function expectedKinds(h) {
  const kinds = [];
  if (h.BasicAttack !== '—' && !hasSpecialEffect(h, 'disable_basic_attack')) kinds.push('attack');
  (h.Ability || []).forEach((_, i) => kinds.push(`ability:${i}`));
  if (specialsOf(h).some(s => s.category === 'activated_aoe' || s.category === 'activated_aoe_heal')) kinds.push('special');
  return kinds;
}

const kindOf = move => (move.type === 'ability' ? `ability:${move.index}` : move.type);

test('every enabled hero uses each of its kinds of move in 50 games', () => {
  const gm = arenaManager();
  const enabled = gm.heroes.map(h => h.name);
  const missing = [];
  enabled.forEach((name, heroNo) => {
    const want = expectedKinds(gm.heroes.find(h => h.name === name));
    const seen = new Set();
    const others = enabled.filter(n => n !== name);
    for (let g = 0; g < 50 && want.some(k => !seen.has(k)); g++) {
      const seed = 50000 + heroNo * 100 + g;
      const rng = createRng(seed);
      // Two partners and three enemies, all different and none of them the hero (no mirrors)
      const pool = others.slice();
      const drawn = [];
      for (let i = 0; i < 5; i++) drawn.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
      const mine = drawn.slice(0, 2);
      mine.splice(g % 3, 0, name);
      const previous = setRandomSource(createRng((seed ^ 0x5bd1e995) >>> 0));
      try {
        const game = seededBattle(gm, rng, { gameId: `cover-${name}-${g}`, teams: [mine, drawn.slice(2)], firstSide: g % 2 });
        const subject = game.players[0].team.find(h => h.name === name);
        while (game.phase === 'battle' && turnsOf(game) < TURN_CAP) {
          const step = stepRandom(gm, game, rng);
          if (!step) break;
          if (step.hero === subject) seen.add(kindOf(step.move));
        }
      } finally {
        setRandomSource(previous);
      }
      gm.games.clear();
      gm.playerGameMap.clear();
    }
    const notSeen = want.filter(k => !seen.has(k));
    if (notSeen.length > 0) missing.push(`${name}: ${notSeen.join(', ')}`);
  });
  assert.deepEqual(missing, [], 'heroes that never got to make a kind of move');
});

test('the list holds every move the engine accepts', () => {
  const gm = arenaManager();
  const scratch = arenaManager();
  let states = 0;
  let accepted = 0;
  for (const game of randomStates(gm, 300, 4242)) {
    states++;
    const side = sideToAct(gm, game);
    const listed = new Set(listCandidates(gm, game, side).map(moveKey));
    for (const move of bruteMoves(gm, game, side)) {
      const copy = loadInto(scratch, copyGame(game));
      const previous = setRandomSource(createRng(states));
      let result;
      try {
        result = playMove(scratch, copy, side, move);
      } finally {
        setRandomSource(previous);
      }
      if (!result.success) continue;
      // Engine finding 1: Chrono Shift accepts a fallen ally; the list (like the site) offers living allies only
      if (move.type === 'ability' && move.ally) {
        const acting = gm.getActingHero(game);
        const chronoShift = acting && acting.name === 'Timekeeper' && acting.Ability[move.index] &&
          acting.Ability[move.index].name === 'Chrono Shift';
        const ally = game.players[side].team.find(h => h.name === move.ally);
        if (chronoShift && ally && ally.currentHP <= 0) continue;
      }
      accepted++;
      // A taunt turns any focus into a focus on the taunter: the list must hold the focus that really happened
      const key = move.type === 'focus' ? moveKey({ type: 'focus', target: result.selectedTarget }) : moveKey(move);
      assert.ok(listed.has(key), `state ${states}: ${moveKey(move)} was accepted (as ${key}) but not listed: ${[...listed].join(' ')}`);
    }
  }
  assert.equal(states, 300);
  assert.ok(accepted > 300, `${accepted} accepted moves checked`);
});

test('Chrono Shift refuses a fallen ally', { todo: 'engine finding 1' }, () => {
  const gm = makeManager();
  setD20(20);
  setRandom(0.5);
  const game = startBattle(gm, ['Timekeeper', 'Fighter', 'Cleric'], ['Warlock', 'Shroomguard', 'Plague Spreader']);
  hero(game, 0, 'Fighter').currentHP = 0;
  select(gm, 'p0', 'Warlock');
  assert.equal(gm.useAbility('p0', 0, 'Warlock', 'Fighter').success, false);
});

test('Hacker: returnControl only for the Hacker\'s side while it controls; the acting hero is the stolen one; autoEndIfIdle never ends the turn under control', () => {
  const gm = makeManager();
  setD20(20);
  setRandom(0.5);
  const game = startBattle(gm, ['Hacker', 'Swordsman', 'Druid'], ['Paladin', 'Mech', 'Warden']);
  const has = (side, type) => listCandidates(gm, game, side).some(c => c.type === type);
  assert.equal(has(0, 'returnControl'), false, 'no control yet');

  select(gm, 'p0', 'Mech');
  const hack = gm.useAbility('p0', 0, 'Mech');
  assert.equal(hack.success, true, hack.error);
  assert.ok(game.control, 'Hacker controls a hero');
  assert.equal(game.control.hackerSide, 0);

  const mech = hero(game, 1, 'Mech');
  assert.equal(gm.getActingHero(game), mech, 'the stolen Mech acts');
  const list = listCandidates(gm, game, 0);
  assert.ok(list.some(c => c.type === 'returnControl'), 'Return control is listed for the Hacker\'s side');
  assert.equal(list.filter(c => c.type === 'returnControl').length, 1);
  assert.deepEqual(listCandidates(gm, game, 1), [], 'the other side is not to act');
  // The abilities and special listed are the stolen hero's, not the Hacker's
  const acting = gm.getActingHero(game);
  const abilityNames = [...new Set(list.filter(c => c.type === 'ability').map(c => acting.Ability[c.index].name))];
  assert.equal(acting.Ability[0].name, 'Charged Fist');
  assert.deepEqual(abilityNames, ['Charged Fist'], 'the listed ability is the Mech\'s Charged Fist, not Hack');
  assert.equal(list.some(c => c.type === 'special'), gm.canHeroActivateSpecial(mech));
  assert.equal(list.some(c => c.type === 'attack'), gm.canHeroAttack(game.players[0], mech));
  // The stolen Mech never focuses itself
  assert.equal(list.some(c => c.type === 'focus' && c.target === 'Mech'), false);

  // Even with nothing left to do, the turn is not ended under control
  const turnBefore = game.currentPlayerTurn;
  const turnsBefore = turnsOf(game);
  gm.hasNoActionsLeft = () => true;
  assert.equal(autoEndIfIdle(gm, game), false);
  assert.equal(game.currentPlayerTurn, turnBefore);
  assert.equal(turnsOf(game), turnsBefore);
  assert.ok(game.control, 'still in control');
  delete gm.hasNoActionsLeft;

  const back = playMove(gm, game, 0, { type: 'returnControl' });
  assert.equal(back.success, true, back.error);
  assert.equal(game.control || null, null);
  assert.equal(has(0, 'returnControl'), false, 'nothing to return once control is back');
  assert.equal(gm.getActingHero(game).name, 'Hacker');
});

test('Timekeeper: while pendingChronoPick is set, one chronoPick per ability of the commanded ally, and autoEndIfIdle returns false', () => {
  const gm = makeManager();
  setRandom(0.5);
  const game = startBattle(gm, ['Timekeeper', 'Blood Hunter', 'Cleric'], ['Warlock', 'Shroomguard', 'Plague Spreader']);
  const warlock = hero(game, 1, 'Warlock');
  warlock.HP = 200;
  warlock.currentHP = 200;
  select(gm, 'p0', 'Warlock');
  setD20(20);
  assert.equal(gm.basicAttack('p0', 'Warlock').success, true);
  const shift = gm.useAbility('p0', 0, 'Warlock', 'Blood Hunter');
  assert.equal(shift.success, true, shift.error);
  assert.deepEqual(game.players[0].pendingChronoPick, { ally: 'Blood Hunter' });

  const picks = listCandidates(gm, game, 0).filter(c => c.type === 'chronoPick');
  assert.equal(hero(game, 0, 'Blood Hunter').Ability.length, 2);
  assert.deepEqual(picks, [
    { type: 'chronoPick', ally: 'Blood Hunter', index: 0 },
    { type: 'chronoPick', ally: 'Blood Hunter', index: 1 }
  ]);
  assert.equal(autoEndIfIdle(gm, game), false, 'the pick is still open');
  assert.equal(gm.getCurrentTurnInfo(game).hero.name, 'Timekeeper', 'still Timekeeper\'s turn');

  const picked = playMove(gm, game, 0, picks[1]);
  assert.equal(picked.success, true, picked.error);
  assert.equal(game.players[0].pendingChronoPick || null, null);
  assert.equal(listCandidates(gm, game, 0).some(c => c.type === 'chronoPick'), false);
  assert.equal(autoEndIfIdle(gm, game), true, 'nothing left once the pick is made: the turn ends');
  assert.equal(sideToAct(gm, game), 1);
});

test('fastPolicy, quickRoutine, tutorialPolicy and randomPolicy only return listed candidates', () => {
  const gm = arenaManager();
  const rng = createRng(77);
  let states = 0;
  for (const game of randomStates(gm, 200, 777)) {
    states++;
    const side = sideToAct(gm, game);
    const candidates = listCandidates(gm, game, side);
    assert.ok(candidates.length > 0);
    const before = stateOf(game);
    for (const policy of [fastPolicy, quickRoutine, tutorialPolicy, randomPolicy]) {
      const memo = {};
      for (let i = 0; i < 5; i++) {
        const move = policy(gm, game, side, candidates, rng, memo);
        assert.ok(candidates.includes(move), `${policy.name} returned ${move && moveKey(move)}, not a listed candidate`);
      }
    }
    assert.equal(stateOf(game), before, 'choosing changes nothing');
  }
  assert.equal(states, 200);
});

test('fastPolicy: its random action never ends the turn or returns control while another move is listed', () => {
  const gm = arenaManager();
  const game = { players: [] }; // the random action reads nothing from the game
  // First draw 0: the random action is taken; the second draw picks among the moves it may take
  const draws = (...values) => { let i = 0; return () => values[Math.min(i++, values.length - 1)]; };
  const listed = [{ type: 'attack' }, { type: 'returnControl' }, { type: 'endTurn' }];
  for (const pick of [0, 0.5, 0.999]) {
    assert.deepEqual(fastPolicy(gm, game, 0, listed, draws(0, pick), {}), { type: 'attack' });
  }
  // Nothing else listed: Return control and End turn are fair game
  const onlyEnds = [{ type: 'returnControl' }, { type: 'endTurn' }];
  assert.deepEqual(fastPolicy(gm, game, 0, onlyEnds, draws(0, 0.999), {}), { type: 'endTurn' });
});

test('needsAlly matches the site: Chrono Shift, requires_ally_target, a selected_ally secondary effect', () => {
  assert.equal(needsAlly({ name: 'Timekeeper' }, { name: 'Chrono Shift' }), true);
  assert.equal(needsAlly({ name: 'Paladin' }, { name: 'X', requires_ally_target: true }), true);
  assert.equal(needsAlly({ name: 'Paladin' }, { name: 'X', secondary_effects: [{ target: 'selected_ally' }] }), true);
  assert.equal(needsAlly({ name: 'Fighter' }, { name: 'Cleave' }), false);
});
