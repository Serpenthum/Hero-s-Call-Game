// Two taunts at once (2026-12-17): a hero taunted by two enemies may Focus either of them. Each taunt ends by
// itself; a second taunt no longer replaces the first.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice } = require('./support/battle');
const { applyStatusEffect } = require('../utils');
const { tauntsOf, tauntNames } = require('../taunts');
const { snapshotBattle, buildBattleEvent } = require('../battleEvents');
const { listCandidates } = require('../bot/moves');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(resetDice);

const taunt = (target, by, duration = 1) => applyStatusEffect(target, 'taunt', by, duration, null, by);

describe('two taunts at once', () => {
  test('a taunt from another enemy is added; one from the same enemy renews', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Cleric']);
    const fighter = hero(game, 0, 'Fighter');
    taunt(fighter, 'Warden');
    assert.deepEqual(tauntNames(fighter), ['Warden']);
    assert.equal(fighter.statusEffects.taunt.also, undefined, 'one taunt keeps the old shape');
    taunt(fighter, 'Mech');
    assert.deepEqual(tauntNames(fighter), ['Warden', 'Mech']);
    assert.equal(fighter.statusEffects.taunt.target, 'Warden', 'the first taunt stays where older readers look');
    taunt(fighter, 'Warden', 2);
    assert.deepEqual(tauntNames(fighter), ['Warden', 'Mech'], 'no second entry for the same taunter');
    assert.equal(tauntsOf(fighter)[0].duration, 2, 'renewed');
  });

  test('taunted by two: either taunter can be focused, no one else', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Cleric']);
    const fighter = hero(game, 0, 'Fighter');
    taunt(fighter, 'Warden');
    taunt(fighter, 'Mech');
    const refused = gm.selectTarget('p0', 'Cleric');
    assert.equal(refused.success, false);
    assert.match(refused.error, /Warden or Mech/);
    assert.equal(game.players[0].selectedTarget ?? null, null, 'a refused focus chooses nothing');
    const picked = gm.selectTarget('p0', 'Mech');
    assert.equal(picked.success, true);
    assert.equal(picked.selectedTarget, 'Mech');
    assert.equal(gm.basicAttack('p0', 'Mech').success, true);
  });

  test('taunted by two: the other taunter can be the focus too', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Cleric']);
    const fighter = hero(game, 0, 'Fighter');
    taunt(fighter, 'Warden');
    taunt(fighter, 'Mech');
    assert.equal(gm.selectTarget('p0', 'Warden').selectedTarget, 'Warden');
    assert.equal(gm.basicAttack('p0', 'Warden').success, true);
  });

  test('taunted by one: any focus still goes to the taunter', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Cleric']);
    taunt(hero(game, 0, 'Fighter'), 'Warden');
    const result = gm.selectTarget('p0', 'Cleric');
    assert.equal(result.success, true);
    assert.equal(result.selectedTarget, 'Warden');
    assert.equal(result.forced, true);
  });

  test('a fallen taunter stops binding: the other one is then the only choice', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Cleric']);
    const fighter = hero(game, 0, 'Fighter');
    taunt(fighter, 'Warden');
    taunt(fighter, 'Mech');
    hero(game, 1, 'Mech').currentHP = 0;
    const result = gm.selectTarget('p0', 'Cleric');
    assert.equal(result.success, true);
    assert.equal(result.selectedTarget, 'Warden');
  });

  test('Barbarian ignores two taunts as it ignores one', () => {
    const game = startBattle(gm, ['Barbarian', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Cleric']);
    const barbarian = hero(game, 0, 'Barbarian');
    taunt(barbarian, 'Warden');
    taunt(barbarian, 'Mech');
    const result = gm.selectTarget('p0', 'Cleric');
    assert.equal(result.success, true);
    assert.equal(result.selectedTarget, 'Cleric');
  });

  test('each taunt counts down by itself at the end of the taunted turn', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Cleric']);
    const fighter = hero(game, 0, 'Fighter');
    taunt(fighter, 'Warden', 1);
    taunt(fighter, 'Mech', 2);
    gm.endTurn('p0');
    assert.deepEqual(tauntNames(fighter), ['Mech'], "Warden's taunt is over, Mech's has a turn left");
    assert.equal(fighter.statusEffects.taunt.target, 'Mech');
  });

  test("Paladin's Shield of Faith lands beside a taunt the attacker already has", () => {
    // Warden stands next to Paladin: hitting Warden queues Paladin's taunt
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Sorcerer', 'Paladin', 'Warden']);
    const fighter = hero(game, 0, 'Fighter');
    taunt(fighter, 'Warden', 2);
    assert.equal(gm.selectTarget('p0', 'Warden').success, true);
    assert.equal(gm.basicAttack('p0', 'Warden').success, true);
    assert.equal(game.pendingTaunts.length, 1, 'Shield of Faith is queued');
    gm.endTurn('p0');
    assert.deepEqual(tauntNames(fighter).sort(), ['Paladin', 'Warden']);
  });

  test("a taunter's death removes its own taunt and leaves the other", () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Cleric']);
    const fighter = hero(game, 0, 'Fighter');
    const warden = hero(game, 1, 'Warden');
    taunt(fighter, 'Warden', 3);
    taunt(fighter, 'Mech', 3);
    warden.currentHP = 1;
    assert.equal(gm.selectTarget('p0', 'Warden').success, true);
    assert.equal(gm.basicAttack('p0', 'Warden').success, true);
    assert.ok(warden.currentHP <= 0, 'Warden fell');
    assert.deepEqual(tauntNames(fighter), ['Mech']);
  });

  test('the battle event names each new taunt: taunted card and taunter card', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Cleric']);
    const fighter = hero(game, 0, 'Fighter');
    taunt(fighter, 'Warden');
    const before = snapshotBattle(game);
    taunt(fighter, 'Mech');
    taunt(fighter, 'Warden'); // renewed: not new
    const event = buildBattleEvent(before, game, { kind: 'ability' });
    assert.deepEqual(event.taunts, [{ key: 'p0:0', byKey: 'p1:1' }]);
    const quiet = buildBattleEvent(snapshotBattle(game), game, { kind: 'tick' });
    assert.equal(quiet.taunts, undefined, 'no field when nothing landed');
  });

  test('the battle event marks a taunt on a hero that ignores Taunt', () => {
    const game = startBattle(gm, ['Barbarian', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Cleric']);
    const before = snapshotBattle(game);
    taunt(hero(game, 0, 'Barbarian'), 'Warden');
    taunt(hero(game, 0, 'Swordsman'), 'Warden');
    const event = buildBattleEvent(before, game, { kind: 'ability' });
    assert.deepEqual(event.taunts, [{ key: 'p0:0', byKey: 'p1:0', ignored: true }, { key: 'p0:1', byKey: 'p1:0' }]);
  });

  test('the battle event names a hero whose last taunt ended, not one that still has a taunter', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Cleric']);
    const fighter = hero(game, 0, 'Fighter');
    const swordsman = hero(game, 0, 'Swordsman');
    taunt(fighter, 'Warden', 1);
    taunt(swordsman, 'Warden', 1);
    taunt(swordsman, 'Mech', 2);
    const before = snapshotBattle(game);
    assert.equal(gm.selectTarget('p0', 'Warden').success, true);
    gm.endTurn('p0'); // Fighter's turn ends: its only taunt runs out
    const event = buildBattleEvent(before, game, { kind: 'tick' });
    assert.deepEqual(tauntNames(fighter), []);
    assert.deepEqual(event.tauntsEnded, ['p0:0']);
    const quiet = buildBattleEvent(snapshotBattle(game), game, { kind: 'tick' });
    assert.equal(quiet.tauntsEnded, undefined, 'no field when none ended');
  });

  test('Barbarian breaks every taunt, however many heroes taunt it', () => {
    const game = startBattle(gm, ['Barbarian', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Paladin']);
    const barbarian = hero(game, 0, 'Barbarian');
    const before = snapshotBattle(game);
    taunt(barbarian, 'Warden', 3);
    taunt(barbarian, 'Mech', 3);
    taunt(barbarian, 'Paladin', 3);
    const event = buildBattleEvent(before, game, { kind: 'ability' });
    assert.deepEqual(event.taunts, [
      { key: 'p0:0', byKey: 'p1:0', ignored: true },
      { key: 'p0:0', byKey: 'p1:1', ignored: true },
      { key: 'p0:0', byKey: 'p1:2', ignored: true },
    ], 'each taunt is marked as broken');
    const offered = listCandidates(gm, game, 0).filter(m => m.type === 'focus').map(m => m.target).sort();
    assert.deepEqual(offered, ['Mech', 'Paladin', 'Warden'], 'the bot may focus any enemy');
    // Focus and hit a hero... every enemy here taunts it, so prove the choice is free with a fourth: swap one out
    const game2 = startBattle(gm, ['Barbarian', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Cleric']);
    const barb2 = hero(game2, 0, 'Barbarian');
    taunt(barb2, 'Warden', 3);
    taunt(barb2, 'Mech', 3);
    const picked = gm.selectTarget('p0', 'Cleric');
    assert.equal(picked.success, true, 'taunted by two, it still focuses the third enemy');
    assert.equal(game2.players[0].selectedTarget, 'Cleric');
    assert.equal(gm.basicAttack('p0', 'Cleric').success, true, 'and attacks it');
    const free = listCandidates(gm, game2, 0);
    assert.ok(free, 'the bot still has moves');
  });

  test('the bot is offered only the taunters when there are two', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Warden', 'Mech', 'Cleric']);
    const fighter = hero(game, 0, 'Fighter');
    taunt(fighter, 'Warden');
    taunt(fighter, 'Mech');
    const focus = listCandidates(gm, game, 0).filter(m => m.type === 'focus').map(m => m.target);
    assert.deepEqual(focus.sort(), ['Mech', 'Warden']);
  });
});
