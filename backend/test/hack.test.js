// Hacker's Hack, the control core (plan 2026-11-29-hacker.md, Task 5; spec 2026-11-29-hacker-design.md, rules
// 3-7, 11, 16, 20, 21, H1-H4, C1, C4, C6b, C13, C14). Hacker is still switched off in heros.json; startBattle builds
// teams from gm.allHeroes, which includes switched-off heroes.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, heroAt, setD20, setRandom, resetDice, select } = require('./support/battle');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const HACKERS = ['Hacker', 'Swordsman', 'Druid'];

// p0's Hacker (slot 0, acts first) focuses `targetName` on p1 and uses Hack
function hack(targetName) {
  select(gm, 'p0', targetName);
  return gm.useAbility('p0', 0, targetName);
}

const p0 = game => game.players[0];

describe('Hack starts control', () => {
  test('a Hack hit starts control; Hacker stays the turn hero', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    const paladin = hero(game, 1, 'Paladin');
    const result = hack('Paladin');
    assert.equal(result.success, true);
    assert.ok(game.control, 'control is on');
    assert.equal(game.control.heroId, paladin.id);
    assert.equal(game.control.heroSide, 1);
    assert.equal(game.control.heroSlot, 0);
    assert.equal(game.control.hackerSide, 0);
    assert.equal(game.control.hackerSlot, 0);
    assert.equal(gm.getActingHero(game, gm.getCurrentTurnInfo(game)), paladin);
    assert.equal(gm.getCurrentTurnInfo(game).hero.name, 'Hacker');
    assert.equal(gm.isControlled(game, paladin), true);
    assert.equal(gm.sideOf(game, paladin), 0);
    assert.equal(p0(game).hasUsedAbility, false);
    assert.equal(p0(game).hasUsedAttack, false);
    assert.equal(p0(game).selectedTarget, null);
    assert.equal(p0(game).focusLocked, false);
  });

  test('standingTeam: the stolen hero stands in Hacker\'s slot, its old slot is empty', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hack('Cleric');
    const cleric = hero(game, 1, 'Cleric');
    assert.deepEqual(gm.standingTeam(game, 1).map(h => h && h.name), ['Paladin', null, 'Warden']);
    assert.deepEqual(gm.standingTeam(game, 0).map(h => h && h.name), ['Cleric', 'Swordsman', 'Druid']);
    assert.equal(gm.standingTeam(game, 0)[0], cleric);
  });

  test('a Hack miss uses Hack and starts no control', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    setD20(1);
    const result = hack('Paladin');
    assert.equal(result.success, true);
    assert.ok(!game.control, 'no control');
    assert.equal(p0(game).hasUsedAbility, true);
    assert.equal(p0(game).selectedTarget, 'Paladin');
    assert.ok(result.results.some(r => r.type === 'hack' && r.hit === false));
  });

  test("Hack rolls Hacker's Accuracy (+3) against the focus's Defense (H1)", () => {
    // Warden has Defense 11: a d20 of 8 hits (8 + 3 = 11), 7 misses
    let game = startBattle(gm, HACKERS, ['Warden', 'Paladin', 'Swordsman']);
    setD20(7);
    hack('Warden');
    assert.ok(!game.control, '7 + 3 misses Defense 11');

    gm = makeManager();
    game = startBattle(gm, HACKERS, ['Warden', 'Paladin', 'Swordsman']);
    setD20(8);
    hack('Warden');
    assert.ok(game.control, '8 + 3 hits Defense 11');
  });

  test("Hack has disadvantage against Silencer's Anti-Magic Field (H1)", () => {
    startBattle(gm, HACKERS, ['Silencer', 'Paladin', 'Warden']);
    const result = hack('Silencer');
    const entry = result.results.find(r => r.type === 'ability_comprehensive');
    assert.equal(entry.abilityName, 'Hack');
    assert.equal(entry.advantageInfo && entry.advantageInfo.type, 'disadvantage');
  });

  test('a controlled Monk gets one attack (C1)', () => {
    const game = startBattle(gm, HACKERS, ['Monk', 'Paladin', 'Warden']);
    hack('Monk');
    assert.equal(p0(game).monkAttacksRemaining, 1);
    select(gm, 'p0', 'Paladin');
    assert.equal(gm.basicAttack('p0', 'Paladin').success, true);
    assert.equal(gm.basicAttack('p0', 'Paladin').success, false, 'only one attack');
  });

  test('a controlled hero never focuses itself', () => {
    startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hack('Paladin');
    assert.equal(gm.selectTarget('p0', 'Paladin').success, false);
    assert.equal(gm.selectTarget('p0', 'Cleric').success, true);
  });
});

describe('control returns', () => {
  test('auto-return waits for an unused activated special (rule 11)', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Mech', 'Warden']);
    const mech = hero(game, 1, 'Mech');
    hack('Mech');
    select(gm, 'p0', 'Paladin');
    assert.equal(gm.basicAttack('p0', 'Paladin').success, true);
    assert.equal(gm.useAbility('p0', 0, 'Paladin').success, true);
    assert.ok(game.control, 'Self Destruct is still unused');
    assert.equal(gm.getActingHero(game, gm.getCurrentTurnInfo(game)), mech);

    const back = gm.returnControl('p0');
    assert.equal(back.success, true);
    assert.ok(!game.control);
    assert.equal(back.controlEffects[0].type, 'control_return');
    assert.equal(back.controlEffects[0].reason, 'button');
    assert.equal(back.controlEffects[0].acted, true);
  });

  test('auto-return when nothing is usable; Hacker can then attack the hero he controlled', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hack('Paladin');
    select(gm, 'p0', 'Cleric');
    assert.equal(gm.basicAttack('p0', 'Cleric').success, true);
    assert.ok(game.control, 'Divine Smite is still unused');
    const smite = gm.useAbility('p0', 0, 'Cleric');
    assert.equal(smite.success, true);
    assert.ok(!game.control, 'control returned by itself');
    assert.equal(smite.controlEffects[0].reason, 'done');
    assert.equal(smite.gameState.control, null);
    assert.equal(smite.gameState.activeHero.name, 'Hacker');

    assert.equal(p0(game).hasUsedAbility, true);
    assert.ok(p0(game).usedAbilities.includes('Hack'));
    assert.equal(p0(game).selectedTarget, 'Paladin', "Hacker's own focus is back");
    assert.equal(gm.basicAttack('p0', 'Paladin').success, true);
  });

  test("Return control restores Hacker's saved state; an earlier attack stays used (H3)", () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    select(gm, 'p0', 'Paladin');
    assert.equal(gm.basicAttack('p0', 'Paladin').success, true);
    assert.equal(gm.useAbility('p0', 0, 'Paladin').success, true);
    assert.ok(game.control);
    assert.equal(p0(game).hasUsedAttack, false, 'fresh attack for the stolen hero');

    assert.equal(gm.returnControl('p0').success, true);
    assert.ok(!game.control);
    assert.equal(p0(game).hasUsedAttack, true);
    assert.equal(p0(game).hasUsedAbility, true);
    assert.equal(p0(game).selectedTarget, 'Paladin');
    assert.equal(p0(game).focusLocked, true);
    assert.equal(gm.basicAttack('p0', 'Paladin').success, false);
  });

  test('Return control is refused with no control, and for the other player', () => {
    startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    assert.equal(gm.returnControl('p0').success, false);
    hack('Paladin');
    assert.equal(gm.returnControl('p1').success, false);
  });

  test('End Turn during control ends control first; the next turn starts clean (Review Focus 2)', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hack('Paladin');
    select(gm, 'p0', 'Cleric');
    const ended = gm.endTurn('p0');
    assert.equal(ended.success, true);
    assert.ok(!game.control);
    assert.equal(ended.controlEffects[0].reason, 'turn_end');
    assert.equal(game.currentPlayerTurn, 1);
    const next = gm.getCurrentTurnInfo(game);
    assert.equal(next.player.id, 'p1');
    assert.equal(next.player.hasUsedAttack, false);
    assert.equal(next.player.hasUsedAbility, false);
    assert.equal(next.player.selectedTarget, null);
    assert.equal(gm.getActingHero(game, next), next.hero);
    assert.equal(ended.gameState.control, null);
    assert.ok(!ended.gameState.activeHero.controlled);
  });

  test('surrender during control ends control', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hack('Paladin');
    const result = gm.surrenderGame('p1');
    assert.equal(result.success, true);
    assert.ok(!game.control);
    assert.equal(result.gameState.control, null);
  });

  test('a disconnect forfeit during control ends control', async () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hack('Paladin');
    game.players[1].connected = false;
    await gm.finishDisconnectedGame(game, 'p1');
    assert.ok(!game.control);
    assert.equal(game.phase, 'ended');
  });

  test('the stolen hero falls to its own recoil: control ends, it is still Hacker\'s turn', () => {
    const game = startBattle(gm, HACKERS, ['Barbarian', 'Paladin', 'Warden']);
    const barbarian = hero(game, 1, 'Barbarian');
    barbarian.currentHP = 1;
    hack('Barbarian');
    select(gm, 'p0', 'Warden');
    const swing = gm.useAbility('p0', 0, 'Warden');
    assert.equal(swing.success, true);
    assert.ok(barbarian.currentHP <= 0, 'Reckless Swing recoil killed it');
    assert.ok(!game.control);
    assert.equal(swing.controlEffects[0].reason, 'hero_fell');
    assert.equal(swing.autoAdvanced, false);
    assert.equal(game.currentPlayerTurn, 0);
    assert.equal(gm.getCurrentTurnInfo(game).hero.name, 'Hacker');
    assert.equal(game.phase, 'battle');
  });

  test("rule 7: the stolen hero kills its owner's last other hero; the game goes on, control returns", () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hero(game, 1, 'Warden').currentHP = 0;
    hero(game, 1, 'Cleric').currentHP = 1;
    hack('Paladin');
    select(gm, 'p0', 'Cleric');
    const hit = gm.basicAttack('p0', 'Cleric');
    assert.equal(hit.success, true);
    assert.ok(hero(game, 1, 'Cleric').currentHP <= 0);
    assert.equal(game.phase, 'battle');
    assert.ok(!game.winner);
    assert.ok(!game.control, 'nothing left to Focus');
    assert.equal(hit.controlEffects[0].reason, 'done');
  });

  test('rule 21 and C6b: a lone stolen Mech Self Destructs with no Focus and loses its owner the game', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Mech', 'Warden']);
    hero(game, 1, 'Paladin').currentHP = 0;
    hero(game, 1, 'Warden').currentHP = 0;
    hack('Mech');
    assert.ok(game.control, 'Self Destruct needs no enemy');
    assert.equal(p0(game).selectedTarget, null);
    const boom = gm.activateSpecial('p0');
    assert.equal(boom.success, true);
    assert.equal(game.phase, 'ended');
    assert.equal(game.winner, 'p0');
    assert.ok(!game.control);
  });

  test('Mech Self Destruct under control ends control and does not advance the turn', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Mech', 'Warden']);
    const mech = hero(game, 1, 'Mech');
    hack('Mech');
    select(gm, 'p0', 'Paladin');
    const boom = gm.activateSpecial('p0');
    assert.equal(boom.success, true);
    assert.equal(mech.currentHP, 0);
    assert.equal(mech.permanentDisables.special, true, 'used up for its owner (rule 6)');
    assert.ok(!game.control);
    assert.equal(boom.controlEffects[0].reason, 'hero_fell');
    assert.equal(game.currentPlayerTurn, 0);
    assert.equal(gm.getCurrentTurnInfo(game).hero.name, 'Hacker');
    assert.equal(hero(game, 0, 'Hacker').currentHP > 0, true);
  });
});

describe('Hack on the last enemy (rule 16, C6b)', () => {
  test('a controlled lone Diplomat can use Peace Treaty with no Focus', () => {
    const game = startBattle(gm, HACKERS, ['Diplomat', 'Paladin', 'Warden']);
    hero(game, 1, 'Paladin').currentHP = 0;
    hero(game, 1, 'Warden').currentHP = 0;
    hero(game, 0, 'Swordsman').currentHP = 5;
    hack('Diplomat');
    assert.ok(game.control, 'Peace Treaty is usable');
    assert.equal(gm.hasNoActionsLeft(game), false);
    assert.equal(gm.canActWithoutFocus(p0(game), hero(game, 1, 'Diplomat')), true);
    assert.equal(gm.basicAttack('p0', 'Diplomat').success, false, 'no one to Focus');
    const treaty = gm.activateSpecial('p0');
    assert.equal(treaty.success, true);
    assert.ok(hero(game, 0, 'Swordsman').currentHP > 5, "Hacker's team is healed");
    assert.ok(!game.control, 'nothing left after Peace Treaty');
  });

  test('a lone Paladin returns control at once', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hero(game, 1, 'Cleric').currentHP = 0;
    hero(game, 1, 'Warden').currentHP = 0;
    const result = hack('Paladin');
    assert.equal(result.success, true);
    assert.ok(!game.control);
    assert.equal(result.controlEffects[0].reason, 'done');
    assert.equal(result.controlEffects[0].acted, false, "hacked, but can't act");
    assert.equal(p0(game).hasUsedAbility, true);
  });
});

describe('statuses still bind the stolen hero (C4)', () => {
  test('a Stunned stolen hero returns control at once', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hero(game, 1, 'Paladin').statusEffects.stun = { active: true, duration: 1 };
    hack('Paladin');
    assert.ok(!game.control);
  });

  test('a Disarmed stolen hero can use its ability but not attack', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hero(game, 1, 'Paladin').statusEffects.disableAttack = { active: true, duration: 1 };
    hack('Paladin');
    assert.ok(game.control);
    select(gm, 'p0', 'Cleric');
    assert.equal(gm.basicAttack('p0', 'Cleric').success, false);
    assert.equal(gm.useAbility('p0', 0, 'Cleric').success, true);
    assert.ok(!game.control);
  });
});

describe('game state during control', () => {
  test('getFullGameState sends control and the stolen hero as activeHero', () => {
    const game = startBattle(gm, HACKERS, ['Warden', 'Paladin', 'Cleric']);
    hack('Paladin');
    const state = gm.getFullGameState(game);
    assert.deepEqual(state.control, {
      by: { side: 0, slot: 0, name: 'Hacker' },
      hero: { side: 1, slot: 1, name: 'Paladin' }
    });
    assert.equal(state.activeHero.name, 'Paladin');
    assert.equal(state.activeHero.controlled, true);
    assert.equal(state.activeHero.playerIndex, 1);
    assert.equal(state.activeHero.heroIndex, 1);
    assert.equal(state.currentTurn, 0, "it is still Hacker's player's turn");
    assert.deepEqual(state.activeHero.abilityTargeting, [{ kind: 'enemy', damaging: true }]);
  });

  test('with no control, activeHero has no controlled flag and control is null', () => {
    const game = startBattle(gm, HACKERS, ['Warden', 'Paladin', 'Cleric']);
    const state = gm.getFullGameState(game);
    assert.equal(state.control, null);
    assert.equal(state.activeHero.name, 'Hacker');
    assert.equal('controlled' in state.activeHero, false);
  });
});

describe('no nesting (C13)', () => {
  test("a stolen Hacker can't Hack, and control returns once it has attacked", () => {
    const game = startBattle(gm, HACKERS, ['Hacker', 'Paladin', 'Warden']);
    const theirHacker = heroAt(game, 1, 0);
    hack('Hacker');
    assert.equal(gm.getActingHero(game, gm.getCurrentTurnInfo(game)), theirHacker);
    select(gm, 'p0', 'Paladin');
    const refused = gm.useAbility('p0', 0, 'Paladin');
    assert.equal(refused.success, false);
    assert.equal(refused.error, "Can't Hack while hacked");
    assert.ok(game.control);
    assert.equal(gm.basicAttack('p0', 'Paladin').success, true);
    assert.ok(!game.control, 'nothing usable is left');
  });
});

// Spec 2026-12-02-chrono-shift-hack-design.md (changes C13): Timekeeper's Chrono Shift may order Hacker to Hack
// the focus. Control then works as for Hacker's own Hack, and when it ends Timekeeper's turn carries on.
describe('Chrono Shift orders Hack (2026-12-02)', () => {
  const KEEPERS = ['Timekeeper', 'Hacker', 'Druid'];
  const ordered = target => { select(gm, 'p0', target); return gm.useAbility('p0', 0, target, 'Hacker'); };
  const timekeeper = game => hero(game, 0, 'Timekeeper');

  test('accepted outside control; a hit steals the focus and the stolen hero acts', () => {
    const game = startBattle(gm, KEEPERS, ['Paladin', 'Cleric', 'Warden']);
    const paladin = hero(game, 1, 'Paladin');
    select(gm, 'p0', 'Paladin');
    const blocks = gm.getFullGameState(game).activeHero.chronoShiftBlocks || [];
    assert.ok(!blocks.some(b => b.name === 'Hacker'), 'the picker offers Hacker');
    setD20(20);
    const result = gm.useAbility('p0', 0, 'Paladin', 'Hacker');
    assert.equal(result.success, true, result.error);
    assert.ok(game.control, 'control is on');
    assert.equal(game.control.heroId, paladin.id);
    assert.equal(game.control.hackerSide, 0);
    assert.equal(game.control.hackerSlot, 1, "position rules use Hacker's slot");
    const info = gm.getCurrentTurnInfo(game);
    assert.equal(info.hero.name, 'Timekeeper', "it is still Timekeeper's turn");
    assert.equal(gm.getActingHero(game, info), paladin);
    assert.ok(result.results.some(r => r.type === 'hack' && r.hit === true));
    assert.equal(p0(game).hasUsedAttack, false, 'a fresh set of actions (C1)');
    assert.equal(p0(game).selectedTarget, null, 'it picks its own focus (C2)');
    const state = gm.getFullGameState(game);
    assert.equal(state.activeHero.name, 'Paladin');
    assert.equal(state.activeHero.controlled, true);
    assert.deepEqual(state.control, { by: { side: 0, slot: 1, name: 'Hacker' }, hero: { side: 1, slot: 0, name: 'Paladin' } });
  });

  test("Return control: Timekeeper's turn carries on with its attack; End Turn then moves on", () => {
    const game = startBattle(gm, KEEPERS, ['Paladin', 'Cleric', 'Warden']);
    setD20(20);
    assert.equal(ordered('Paladin').success, true);
    select(gm, 'p0', 'Cleric');
    const back = gm.returnControl('p0');
    assert.equal(back.success, true);
    assert.ok(!game.control);
    assert.equal(back.controlEffects[0].reason, 'button');
    const info = gm.getCurrentTurnInfo(game);
    assert.equal(info.hero.name, 'Timekeeper');
    assert.equal(gm.canHeroAttack(p0(game), timekeeper(game)), true, 'Timekeeper can still attack');
    assert.equal(p0(game).hasUsedAbility, true, 'Chrono Shift is used');
    assert.equal(p0(game).selectedTarget, 'Paladin', "Timekeeper's focus is back");
    assert.equal(gm.hasNoActionsLeft(game), false, 'the turn does not end by itself');
    assert.equal(back.gameState.activeHero.name, 'Timekeeper');
    assert.ok(!back.gameState.activeHero.controlled);
    assert.equal(gm.basicAttack('p0', 'Paladin').success, true);
    assert.equal(gm.endTurn('p0').success, true);
    const next = gm.getCurrentTurnInfo(game);
    assert.equal(next.player.id, 'p1');
    assert.equal(next.hero.name, 'Paladin');
  });

  test("auto-return (nothing usable left) also hands the turn back to Timekeeper", () => {
    const game = startBattle(gm, KEEPERS, ['Paladin', 'Cleric', 'Warden']);
    setD20(20);
    ordered('Paladin');
    select(gm, 'p0', 'Cleric');
    assert.equal(gm.basicAttack('p0', 'Cleric').success, true);
    const smite = gm.useAbility('p0', 0, 'Cleric');
    assert.equal(smite.success, true);
    assert.ok(!game.control);
    assert.equal(smite.controlEffects[0].reason, 'done');
    assert.equal(smite.autoAdvanced, false);
    assert.equal(gm.getCurrentTurnInfo(game).hero.name, 'Timekeeper');
    assert.equal(gm.canHeroAttack(p0(game), timekeeper(game)), true);
  });

  test('Timekeeper that attacked first has nothing left once control ends', () => {
    const game = startBattle(gm, KEEPERS, ['Paladin', 'Cleric', 'Warden']);
    setD20(20);
    select(gm, 'p0', 'Paladin');
    assert.equal(gm.basicAttack('p0', 'Paladin').success, true);
    assert.equal(gm.useAbility('p0', 0, 'Paladin', 'Hacker').success, true);
    assert.ok(game.control);
    assert.equal(gm.returnControl('p0').success, true);
    assert.equal(p0(game).hasUsedAttack, true, 'the earlier attack stays used');
    assert.equal(gm.hasNoActionsLeft(game), true);
  });

  test("a miss steals nothing, spends Chrono Shift, and Timekeeper's turn carries on", () => {
    const game = startBattle(gm, KEEPERS, ['Paladin', 'Cleric', 'Warden']);
    setD20(1);
    const result = ordered('Paladin');
    assert.equal(result.success, true, result.error);
    assert.ok(!game.control);
    assert.ok(result.results.some(r => r.type === 'hack' && r.hit === false));
    assert.equal(p0(game).hasUsedAbility, true);
    assert.equal(gm.getCurrentTurnInfo(game).hero.name, 'Timekeeper');
    assert.equal(gm.canHeroAttack(p0(game), timekeeper(game)), true);
  });

  test("Chrono Shift does not use up Hacker's own Hack later in the round", () => {
    const game = startBattle(gm, KEEPERS, ['Paladin', 'Cleric', 'Warden']);
    setD20(20);
    ordered('Paladin');
    gm.returnControl('p0');
    assert.equal(gm.endTurn('p0').success, true);
    select(gm, 'p1', 'Druid');
    assert.equal(gm.endTurn('p1').success, true);
    assert.equal(gm.getCurrentTurnInfo(game).hero.name, 'Hacker');
    select(gm, 'p0', 'Warden');
    const own = gm.useAbility('p0', 0, 'Warden');
    assert.equal(own.success, true, own.error);
    assert.ok(game.control);
    assert.equal(game.control.heroId, hero(game, 1, 'Warden').id);
  });

  test("a stolen Timekeeper still can't order Hacker; a stolen Hacker still can't Hack", () => {
    let game = startBattle(gm, HACKERS, ['Timekeeper', 'Paladin', 'Warden']);
    hack('Timekeeper');
    assert.ok(game.control);
    select(gm, 'p0', 'Paladin');
    const refused = gm.useAbility('p0', 0, 'Paladin', 'Hacker');
    assert.equal(refused.success, false);
    assert.equal(refused.error, "Hacker can't be ordered to Hack");
    const blocks = gm.getFullGameState(game).activeHero.chronoShiftBlocks;
    assert.ok(blocks.some(b => b.name === 'Hacker' && b.label === "Can't be ordered"));

    gm = makeManager();
    game = startBattle(gm, HACKERS, ['Hacker', 'Paladin', 'Warden']);
    hack('Hacker');
    select(gm, 'p0', 'Paladin');
    assert.equal(gm.useAbility('p0', 0, 'Paladin').error, "Can't Hack while hacked");
  });

  test("the stolen hero falls to its own recoil: control ends, Timekeeper's turn is intact", () => {
    const game = startBattle(gm, KEEPERS, ['Barbarian', 'Paladin', 'Warden']);
    const barbarian = hero(game, 1, 'Barbarian');
    barbarian.currentHP = 1;
    setD20(20);
    ordered('Barbarian');
    assert.ok(game.control);
    select(gm, 'p0', 'Warden');
    const swing = gm.useAbility('p0', 0, 'Warden');
    assert.equal(swing.success, true);
    assert.ok(barbarian.currentHP <= 0, 'Reckless Swing recoil killed it');
    assert.ok(!game.control);
    assert.equal(swing.controlEffects[0].reason, 'hero_fell');
    assert.equal(swing.autoAdvanced, false);
    assert.equal(gm.getCurrentTurnInfo(game).hero.name, 'Timekeeper');
    assert.equal(gm.canHeroAttack(p0(game), timekeeper(game)), true);
  });

  test("Hacker falls to a stolen Mech's Self Destruct: control ends, Timekeeper's turn does not end", () => {
    const game = startBattle(gm, KEEPERS, ['Paladin', 'Mech', 'Warden']);
    const hacker = hero(game, 0, 'Hacker');
    hacker.currentHP = 1;
    setD20(20);
    ordered('Mech');
    assert.ok(game.control);
    select(gm, 'p0', 'Paladin');
    const boom = gm.activateSpecial('p0');
    assert.equal(boom.success, true, boom.error);
    assert.ok(hacker.currentHP <= 0, 'Self Destruct killed Hacker');
    assert.ok(timekeeper(game).currentHP > 0);
    assert.ok(!game.control);
    assert.equal(boom.controlEffects.length, 1);
    assert.equal(boom.controlEffects[0].reason, 'hacker_fell');
    assert.equal(game.currentPlayerTurn, 0, "Timekeeper's turn goes on");
    assert.equal(gm.getCurrentTurnInfo(game).hero.name, 'Timekeeper');
    assert.equal(p0(game).hasUsedAbility, true);
    assert.equal(p0(game).hasUsedAttack, false);
  });

  test('a fallen Hacker ordered by Chrono Shift never takes control (review 2026-12-02)', () => {
    const game = startBattle(gm, KEEPERS, ['Paladin', 'Cleric', 'Warden']);
    hero(game, 0, 'Hacker').currentHP = 0;
    setD20(20);
    const result = ordered('Paladin');
    assert.ok(!game.control, 'no control');
    assert.equal(result.controlEffects, undefined, 'no control effect');
    assert.ok(!(result.results || []).some(r => r.type === 'hack'), 'no Hack roll');
  });

  test('End Turn (the clock, auto end-turn) during ordered control ends control; end-of-turn work is for Timekeeper (C5)', () => {
    const game = startBattle(gm, KEEPERS, ['Paladin', 'Cleric', 'Warden']);
    const paladin = hero(game, 1, 'Paladin');
    timekeeper(game).statusEffects.poison = 2;
    paladin.statusEffects.poison = 2;
    const keeperHp = timekeeper(game).currentHP;
    const paladinHp = paladin.currentHP;
    setD20(20);
    ordered('Paladin');
    const ended = gm.endTurn('p0');
    assert.equal(ended.success, true);
    assert.ok(!game.control);
    assert.equal(ended.controlEffects[0].reason, 'turn_end');
    assert.ok(timekeeper(game).currentHP < keeperHp, "Timekeeper's Poison ticks");
    assert.equal(paladin.currentHP, paladinHp, "the stolen hero's Poison does not tick");
    assert.equal(gm.getCurrentTurnInfo(game).player.id, 'p1');
  });
});
