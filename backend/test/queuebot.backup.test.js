// The queue bot's backup move (queueBot/backupMove.js): in every phase it is a move listCandidates offers, and in
// battle it never focuses a Vanished enemy the acting hero can't focus.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice, select } = require('./support/battle');
const { randomStates, stepRandom } = require('./support/bot');
const { setRandomSource } = require('../utils');
const { createRng } = require('../bot/rng');
const { copyGame, loadInto } = require('../bot/copyGame');
const { listCandidates, moveKey, sideToAct } = require('../bot/moves');
const { drawTeams, setupBattle, setupDraft } = require('../bot/play');
const { backupMove } = require('../queueBot/backupMove');

afterEach(() => { setRandomSource(null); resetDice(); });

function manager() {
  const gm = makeManager();
  gm.recordBattleLog = false;
  gm.getOwnedHeroes = async () => gm.heroes;
  return gm;
}

// The move is one of the side's candidates
function assertListed(gm, game, side, move, where) {
  const keys = listCandidates(gm, game, side).map(moveKey);
  assert.ok(move, `${where}: a move`);
  assert.ok(keys.includes(moveKey(move)), `${where}: ${moveKey(move)} is listed`);
}

// A focus never names an enemy the acting hero may not focus
function assertFocusable(gm, game, move, where) {
  if (move.type !== 'focus') return;
  const target = game.players.flatMap(p => p.team).find(h => h.name === move.target);
  const acting = gm.getActingHero(game);
  const status = target && target.statusEffects;
  assert.ok(!(status && status.untargetable && status.untargetableAttackerId !== acting.id),
    `${where}: never focuses a Vanished ${move.target}`);
}

test('draft, setup and initiative: the backup move is always listed', async () => {
  const gm = manager();
  const rng = createRng(77);
  let checked = 0;
  for (let n = 0; n < 12; n++) {
    setRandomSource(createRng(1000 + n));
    const game = await setupDraft(gm, { gameId: `draft-${n}` });
    // Through the ban round and the three pick rounds, checking each seat's choice before a random one is made
    for (let step = 0; step < 8 && game.phase === 'draft'; step++) {
      for (const side of [0, 1]) {
        if (listCandidates(gm, game, side).length === 0) continue;
        assertListed(gm, game, side, backupMove(gm, game, side), `draft ${n} step ${step} side ${side}`);
        checked++;
      }
      const side = sideToAct(gm, game);
      if (side === null) break;
      stepRandom(gm, game, rng);
    }
  }
  for (let n = 0; n < 12; n++) {
    const teams = drawTeams(gm.heroes.map(h => h.name), rng);
    const game = setupBattle(gm, { gameId: `setup-${n}`, teams });
    for (const side of [0, 1]) {
      const move = backupMove(gm, game, side);
      assertListed(gm, game, side, move, `setup ${n} side ${side}`);
      assert.deepEqual(move.names, teams[side], 'the order as the team stands');
      checked++;
    }
    // Both orders set: the initiative winner chooses
    for (const side of [0, 1]) gm.setAttackOrder(game.players[side].id, teams[side]);
    assert.equal(game.phase, 'initiative');
    const winner = sideToAct(gm, game);
    assertListed(gm, game, winner, backupMove(gm, game, winner), `initiative ${n}`);
    assert.equal(backupMove(gm, game, 1 - winner), null, 'the loser has nothing to choose');
    checked++;
  }
  assert.ok(checked >= 60, `checked ${checked}`);
});

test('battle: 140 random moments, the backup move is listed and never focuses a Vanished enemy', () => {
  const gm = manager();
  const scratch = manager();
  let n = 0;
  let vanishedTried = 0;
  for (const game of randomStates(gm, 140, 9001)) {
    const side = sideToAct(gm, game);
    assertListed(gm, game, side, backupMove(gm, game, side), `moment ${n}`);
    assertFocusable(gm, game, backupMove(gm, game, side), `moment ${n}`);

    // The same moment with the weakest enemy Vanished: the backup move passes it over
    const copy = loadInto(scratch, copyGame(game));
    const player = copy.players[side];
    if (!player.selectedTarget && !player.focusLocked) {
      const enemies = scratch.standingTeam(copy, 1 - side).filter(h => h && h.currentHP > 0);
      const weakest = enemies.reduce((low, h) => (!low || h.currentHP < low.currentHP ? h : low), null);
      const acting = scratch.getActingHero(copy);
      if (weakest && weakest !== acting) {
        weakest.statusEffects = { ...(weakest.statusEffects || {}), untargetable: true, untargetableAttackerId: 'someone-else' };
        const move = backupMove(scratch, copy, side);
        assertListed(scratch, copy, side, move, `vanished ${n}`);
        assertFocusable(scratch, copy, move, `vanished ${n}`);
        assert.notEqual(move.type === 'focus' && move.target, weakest.name);
        vanishedTried++;
      }
    }
    n++;
  }
  assert.equal(n, 140);
  assert.ok(vanishedTried > 20, `vanished moments tried: ${vanishedTried}`);
});

test('Chrono Shift pick waiting: the backup move is the first pick', () => {
  const gm = makeManager();
  setRandom(0.5);
  const game = startBattle(gm, ['Timekeeper', 'Blood Hunter', 'Cleric'], ['Warlock', 'Shroomguard', 'Plague Spreader']);
  const warlock = hero(game, 1, 'Warlock');
  warlock.HP = 200;
  warlock.currentHP = 200;
  select(gm, 'p0', 'Warlock');
  setD20(20);
  assert.equal(gm.basicAttack('p0', 'Warlock').success, true);
  assert.equal(gm.useAbility('p0', 0, 'Warlock', 'Blood Hunter').success, true);
  assert.ok(game.players[0].pendingChronoPick);
  const move = backupMove(gm, game, 0);
  assertListed(gm, game, 0, move, 'chrono pick');
  assert.deepEqual(move, listCandidates(gm, game, 0).find(c => c.type === 'chronoPick'));
});

test('Hack control: the stolen hero focuses and attacks, then control is returned, never a Vanished focus', () => {
  const gm = makeManager();
  setD20(20);
  setRandom(0.5);
  const game = startBattle(gm, ['Hacker', 'Swordsman', 'Druid'], ['Paladin', 'Mech', 'Warden']);
  select(gm, 'p0', 'Mech');
  assert.equal(gm.useAbility('p0', 0, 'Mech').success, true);
  assert.ok(game.control);
  // The Hacker's focus carries over: with a focus set, attack if offered, then Return control
  let guard = 0;
  const played = [];
  while (game.control && guard++ < 10) {
    const move = backupMove(gm, game, 0);
    assertListed(gm, game, 0, move, `control step ${guard}`);
    assertFocusable(gm, game, move, `control step ${guard}`);
    assert.notEqual(move.type, 'endTurn', 'control is returned before the turn ends');
    played.push(move.type);
    const { playMove } = require('../bot/moves');
    const result = playMove(gm, game, 0, move);
    if (!result.success) break;
  }
  assert.equal(played[played.length - 1], 'returnControl');
  assert.equal(game.control || null, null);
});

test('Hack control with no focus yet: never the Vanished enemy, never the stolen hero itself', () => {
  const gm = makeManager();
  setD20(20);
  setRandom(0.5);
  const game = startBattle(gm, ['Hacker', 'Swordsman', 'Druid'], ['Paladin', 'Mech', 'Warden']);
  select(gm, 'p0', 'Mech');
  assert.equal(gm.useAbility('p0', 0, 'Mech').success, true);
  const player = game.players[0];
  player.selectedTarget = null;
  player.focusLocked = false;
  const paladin = hero(game, 1, 'Paladin');
  const warden = hero(game, 1, 'Warden');
  paladin.currentHP = 1;
  warden.currentHP = 2;
  paladin.statusEffects = { ...(paladin.statusEffects || {}), untargetable: true, untargetableAttackerId: 'nobody' };
  const move = backupMove(gm, game, 0);
  assertListed(gm, game, 0, move, 'control focus');
  assert.deepEqual(move, { type: 'focus', target: 'Warden' });
});
