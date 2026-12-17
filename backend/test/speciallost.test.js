// A special lost to Hacker's System Failure does nothing, for every hero in play: each test sets
// hero.specialLost, then triggers the special the normal way and checks its effect is absent.
// Spec: docs/superpowers/specs/2026-11-29-hacker-design.md, Table 1. Removal of effects a special already
// gave (auras, stacks, Defend, Dark Pact...) when loseSpecial runs is tested with System Failure (Task 3).
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, heroAt, setD20, setRandom, resetDice, select } = require('./support/battle');
const { calculateAttackRoll, specialsOf } = require('../utils');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

// What System Failure leaves on the killer (by = Hacker's id)
const lose = h => {
  const name = [].concat(h.Special || [])[0]?.name || null;
  h.specialLost = { by: '9-9', special: name };
  return h;
};
const attack = (pid, target) => { gm.selectTarget(pid, target); return gm.basicAttack(pid, target); };
const kill = (game, h, killer = null) => {
  h.currentHP = 0;
  gm.updatePassiveEffectsOnDeath(game, h, killer, 'damage');
};
const buffFrom = (h, source) => (h.passiveBuffs || []).some(b => b.sourceName === source);
const allHeroes = game => game.players.flatMap(p => p.team);

describe('every hero in play: a lost special does nothing', () => {
  test('the list below covers every enabled hero', () => {
    const enabled = gm.allHeroes.filter(h => !h.disabled && specialsOf(h).length > 0).map(h => h.name).sort();
    const covered = [
      'Barbarian', 'Engineer', 'Assassin', 'Paladin', 'Sorcerer', 'Druid', 'Cleric', 'Monk', 'Cavalier', 'Piercer',
      'Silencer', 'Berserker', 'Wizard', 'Fighter', 'Warlock', 'Warden', 'Champion', 'Ranger', 'Blood Hunter',
      'Shaman', 'Timekeeper', 'Ninja', 'Dragon Rider', 'Bomber', 'Beast Tamer', 'Brawler', 'Reaper',
      'Plague Spreader', 'Dual Defender', 'Swordsman', 'Ace', 'Elementalist', 'Mech', 'Diplomat', 'Arcane Archer',
      'Shroomguard', 'Angel', 'Pyromancer', 'Medic', 'Hoarder',
      // Hacker's own System Failure is never "lost" by Hacker; it is listed so enabling Hacker keeps this green
      'Hacker', 'Crusher', 'Planar'
    ];
    const missing = enabled.filter(n => !covered.includes(n));
    assert.deepEqual(missing, [], `add a "lost special does nothing" test for: ${missing.join(', ')}`);
  });

  test('Barbarian: lost Break the Line does nothing (Monk deflects it again)', () => {
    const game = startBattle(gm, ['Barbarian', 'Fighter', 'Cleric'], ['Monk', 'Wizard', 'Warden']);
    lose(hero(game, 0, 'Barbarian'));
    setD20(4); // 4 + 1 (+1 Bless) hits Wizard (Defense 5) but is below the Monk's Defense 9
    attack('p0', 'Wizard');
    assert.equal(game.players[1].monkDeflectUsed, true, 'deflected');
    assert.equal(hero(game, 1, 'Wizard').currentHP, 15);
  });

  test('Engineer: lost Protective Gear does nothing', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Engineer', 'Silencer', 'Warden']);
    const engineer = lose(hero(game, 1, 'Engineer'));
    engineer.statusEffects.turret_count = 1;
    gm.dealDamage(game, engineer, 3, hero(game, 0, 'Fighter'), { source: 'test', isAttack: true });
    assert.equal(engineer.currentHP, 13, 'the damage is not blocked');
    assert.equal(engineer.statusEffects.turret_count, 1, 'no Turret is given up');
  });

  test('Assassin: lost Twin Daggers does nothing (a second Poison Strike is refused)', () => {
    const game = startBattle(gm, ['Assassin', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    lose(hero(game, 0, 'Assassin'));
    hero(game, 1, 'Warden').currentHP = 99;
    select(gm, 'p0', 'Warden');
    assert.equal(gm.useAbility('p0', 0, 'Warden').success, true);
    assert.equal(gm.useAbility('p0', 0, 'Warden').success, false, 'one Poison Strike per turn (rule 14)');
    assert.equal(game.players[0].hasUsedAbility, true);
  });

  test('Paladin: lost Shield of Faith does nothing', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Sorcerer', 'Paladin', 'Cleric']);
    lose(hero(game, 1, 'Paladin'));
    assert.equal(attack('p0', 'Sorcerer').success, true);
    assert.equal((game.pendingTaunts || []).length, 0, 'no taunt queued');
    gm.endTurn('p0');
    assert.ok(!hero(game, 0, 'Fighter').statusEffects?.taunt, 'no taunt');
  });

  test('Sorcerer: lost Twin Spell does nothing (no second cast)', () => {
    const game = startBattle(gm, ['Sorcerer', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    lose(hero(game, 0, 'Sorcerer'));
    hero(game, 1, 'Warden').currentHP = 99;
    select(gm, 'p0', 'Warden');
    assert.equal(gm.useAbility('p0', 0, 'Warden').success, true);
    assert.ok(!game.players[0].twinSpellActive, 'Twin Spell not armed');
    assert.equal(gm.useAbility('p0', 0, 'Warden').success, false);
  });

  test('Druid: lost Healing Word does nothing', () => {
    const game = startBattle(gm, ['Druid', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    lose(hero(game, 0, 'Druid'));
    hero(game, 0, 'Fighter').currentHP = 5;
    gm.endTurn('p0');
    assert.equal(hero(game, 0, 'Fighter').currentHP, 5);
  });

  test('Cleric: lost Bless does nothing', () => {
    const game = startBattle(gm, ['Cleric', 'Fighter', 'Swordsman'], ['Warden', 'Fighter', 'Cleric']);
    const fighter = hero(game, 0, 'Fighter');
    assert.ok(buffFrom(fighter, 'Bless'), 'precondition: Bless at battle start');
    lose(hero(game, 0, 'Cleric'));
    gm.applyPassiveEffects(game);
    assert.ok(!buffFrom(fighter, 'Bless'));
    assert.ok(buffFrom(hero(game, 1, 'Fighter'), 'Bless'), "the other side's Cleric still blesses");
  });

  test('Monk: lost Deflect does nothing', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Monk', 'Wizard', 'Warden']);
    lose(hero(game, 1, 'Monk'));
    setD20(4); // hits Wizard (Defense 5), below the Monk's Defense 9
    attack('p0', 'Wizard');
    assert.equal(game.players[1].monkDeflectUsed, false);
    assert.ok(hero(game, 1, 'Wizard').currentHP < 15, 'the attack lands');
  });

  test('Monk: with two Monks, the one whose special is on deflects', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Monk', 'Wizard', 'Monk']);
    lose(heroAt(game, 1, 0));
    setD20(4);
    attack('p0', 'Wizard');
    assert.equal(game.players[1].monkDeflectUsed, true);
    assert.equal(hero(game, 1, 'Wizard').currentHP, 15);
  });

  test('Cavalier: lost Ride Down does nothing (no new mark)', () => {
    const game = startBattle(gm, ['Cavalier', 'Fighter', 'Cleric'], ['Fighter', 'Swordsman', 'Cleric']);
    lose(hero(game, 0, 'Cavalier'));
    assert.equal(attack('p0', 'Fighter').success, true);
    assert.ok(hero(game, 1, 'Fighter').currentHP < 17, 'hit');
    assert.ok(!hero(game, 1, 'Fighter').statusEffects?.rideDownDebuff);
  });

  test('Piercer: lost Armor Breaker does nothing', () => {
    const game = startBattle(gm, ['Piercer', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    const piercer = hero(game, 0, 'Piercer');
    const warden = hero(game, 1, 'Warden');
    assert.equal(gm.hasAdvantageDisadvantage(piercer, warden, false, game).advantage, true, 'precondition');
    lose(piercer);
    assert.equal(gm.hasAdvantageDisadvantage(piercer, warden, false, game).advantage, false);
  });

  test('Crusher: lost Crush the Weak does nothing', () => {
    const game = startBattle(gm, ['Crusher', 'Fighter', 'Cleric'], ['Silencer', 'Fighter', 'Cleric']);
    const crusher = hero(game, 0, 'Crusher');
    const silencer = hero(game, 1, 'Silencer');
    assert.equal(gm.hasAdvantageDisadvantage(crusher, silencer, false, game).advantage, true, 'precondition');
    lose(crusher);
    assert.equal(gm.hasAdvantageDisadvantage(crusher, silencer, false, game).advantage, false);
  });

  test('Planar: a lost Plane Walker takes back the Accuracy it gave and gives no more', () => {
    const game = startBattle(gm, ['Planar', 'Fighter', 'Druid'], ['Paladin', 'Mech', 'Bomber']);
    const planar = hero(game, 0, 'Planar');
    gm.processMissTriggers(planar);
    assert.equal(planar.modifiedAccuracy, '+2', 'precondition');
    gm.loseSpecial(game, planar, null); // the real loss: it takes the gained Accuracy back
    gm.applyPassiveEffects(game);
    assert.equal(planar.modifiedAccuracy, '+1');
    gm.processMissTriggers(planar);
    assert.equal(planar.modifiedAccuracy, '+1');
    assert.equal(gm.basicAttack('p0', 'Paladin').success, false, 'still no basic attack');
  });

  test('Silencer: lost Anti-Magic Field does nothing', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Silencer', 'Wizard', 'Warden']);
    const fighter = hero(game, 0, 'Fighter');
    const silencer = hero(game, 1, 'Silencer');
    assert.equal(gm.hasAdvantageDisadvantage(fighter, silencer, true, game).disadvantage, true, 'precondition');
    lose(silencer);
    assert.equal(gm.hasAdvantageDisadvantage(fighter, silencer, true, game).disadvantage, false);
  });

  test('Berserker: lost Frenzy does nothing (one attack below 10 HP)', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Berserker', 'Fighter', 'Cleric']);
    const berserker = lose(hero(game, 1, 'Berserker'));
    berserker.currentHP = 12;
    hero(game, 0, 'Fighter').currentHP = 99;
    assert.equal(attack('p0', 'Berserker').success, true);
    assert.ok(berserker.currentHP < 10);
    gm.endTurn('p0');
    assert.equal(attack('p1', 'Fighter').success, true);
    assert.equal(attack('p1', 'Fighter').success, false, 'no Frenzy attack');
  });

  test('Wizard: lost Arcane Shield does nothing', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Wizard', 'Ninja', 'Angel']);
    const wizard = lose(hero(game, 1, 'Wizard'));
    const out = gm.dealDamage(game, wizard, 9, hero(game, 0, 'Fighter'), { source: 'test', isAttack: true });
    assert.equal(out.dealt, 9, 'not blocked');
    assert.equal(wizard.currentHP, 6);
  });

  test('Fighter: lost Desperate Blows does nothing (mirror: only the lost one)', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Fighter', 'Swordsman', 'Cleric']);
    const mine = heroAt(game, 0, 0);
    const theirs = heroAt(game, 1, 0);
    lose(mine);
    for (const f of [mine, theirs]) { f.currentHP = 9; gm.checkHPConditions(game, f); }
    assert.equal(gm.hasAdvantageDisadvantage(mine, hero(game, 1, 'Swordsman'), false, game).advantage, false);
    assert.equal(gm.hasAdvantageDisadvantage(theirs, hero(game, 0, 'Swordsman'), false, game).advantage, true);
  });

  test('Warlock: lost Dark Pact does nothing (no new +1 at a battle start)', () => {
    const game = startBattle(gm, ['Fighter', 'Warlock', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    lose(hero(game, 0, 'Warlock'));
    // Work the battle-start buffs out again, as a new battle would
    delete game.battleStartBuffs;
    gm.applyPassiveEffects(game);
    assert.ok(!buffFrom(hero(game, 0, 'Fighter'), 'Dark Pact'));
    assert.ok(!buffFrom(hero(game, 0, 'Cleric'), 'Dark Pact'));
  });

  test('Warden: lost Retaliation does nothing', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Warden', 'Wizard', 'Cleric']);
    lose(hero(game, 1, 'Warden'));
    setD20(2); // a miss against Defense 11
    attack('p0', 'Warden');
    assert.equal(hero(game, 0, 'Fighter').currentHP, 17, 'no counter');
  });

  test('Champion: lost Last Stand does nothing', () => {
    const game = startBattle(gm, ['Champion', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    const champion = lose(hero(game, 0, 'Champion'));
    kill(game, hero(game, 0, 'Fighter'), hero(game, 1, 'Warden'));
    assert.equal(champion.scalingBuffs?.defense || 0, 0);
    assert.equal(champion.scalingBuffs?.damage || 0, 0);
  });

  test('Ranger: lost Eagle Eye does nothing', () => {
    const game = startBattle(gm, ['Ranger', 'Fighter', 'Cleric'], ['Swordsman', 'Fighter', 'Cleric']);
    const ranger = hero(game, 0, 'Ranger');
    const target = hero(game, 1, 'Swordsman');
    assert.equal(gm.hasAdvantageDisadvantage(ranger, target, false, game).advantage, true, 'precondition');
    lose(ranger);
    assert.equal(gm.hasAdvantageDisadvantage(ranger, target, false, game).advantage, false);
    assert.equal(gm.hasAdvantageDisadvantage(ranger, target, true, game).advantage, false);
  });

  test('Blood Hunter: lost Blood Price does nothing (Sanguine Renewal refused after Crimson Rite, rule 14)', () => {
    const game = startBattle(gm, ['Blood Hunter', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    lose(hero(game, 0, 'Blood Hunter'));
    hero(game, 1, 'Warden').currentHP = 99;
    select(gm, 'p0', 'Warden');
    assert.equal(gm.useAbility('p0', 0, 'Warden').success, true);
    assert.equal(gm.useAbility('p0', 1, 'Warden').success, false);
  });

  test('Shaman: lost Totemic Bond does nothing', () => {
    const game = startBattle(gm, ['Shaman', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    const fighter = hero(game, 0, 'Fighter');
    assert.ok(buffFrom(fighter, 'Totemic Bond'), 'precondition');
    lose(hero(game, 0, 'Shaman'));
    gm.applyPassiveEffects(game);
    assert.ok(!buffFrom(fighter, 'Totemic Bond'));
  });

  test('Timekeeper: lost Haste does nothing', () => {
    const game = startBattle(gm, ['Fighter', 'Timekeeper', 'Cleric'], ['Swordsman', 'Fighter', 'Cleric']);
    const fighter = hero(game, 0, 'Fighter');
    const target = hero(game, 1, 'Swordsman');
    assert.equal(gm.hasAdvantageDisadvantage(fighter, target, true, game).advantage, true, 'precondition');
    lose(hero(game, 0, 'Timekeeper'));
    assert.equal(gm.hasAdvantageDisadvantage(fighter, target, true, game).advantage, false);
  });

  test('Ninja: lost Vanish does nothing', () => {
    const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Ninja', 'Silencer', 'Warden']);
    const ninja = lose(hero(game, 1, 'Ninja'));
    gm.dealDamage(game, ninja, 2, hero(game, 0, 'Fighter'), { source: 'test', isAttack: true });
    assert.ok(!ninja.statusEffects.untargetable);
  });

  test('Dragon Rider: lost Dismount does nothing (it never dismounts, rule 12)', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Dragon Rider', 'Fighter', 'Cleric']);
    const rider = lose(hero(game, 1, 'Dragon Rider'));
    gm.dealDamage(game, rider, rider.HP - 8, hero(game, 0, 'Fighter'), { source: 'test', isAttack: true });
    assert.equal(rider.currentHP, 8);
    assert.ok(!rider.permanentBuffs?.Dismount);
    assert.ok(!rider.permanentDisables?.abilities);
  });

  test('Bomber: lost Explosion does nothing', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Bomber', 'Fighter', 'Cleric']);
    const bomber = lose(hero(game, 1, 'Bomber'));
    bomber.currentHP = 1;
    attack('p0', 'Bomber');
    assert.equal(bomber.currentHP, 0, 'precondition: Bomber fell');
    assert.equal(hero(game, 0, 'Fighter').currentHP, 17, 'no Explosion');
  });

  test('Beast Tamer: lost Pack Tactics does nothing', () => {
    const game = startBattle(gm, ['Beast Tamer', 'Fighter', 'Cleric'], ['Swordsman', 'Fighter', 'Cleric']);
    const tamer = hero(game, 0, 'Beast Tamer');
    tamer.statusEffects.beast_active = true;
    const target = hero(game, 1, 'Swordsman');
    assert.equal(gm.hasAdvantageDisadvantage(tamer, target, false, game).advantage, true, 'precondition');
    lose(tamer);
    assert.equal(gm.hasAdvantageDisadvantage(tamer, target, false, game).advantage, false);
  });

  test('Brawler: lost Iron Fists does nothing (the second attack is refused)', () => {
    const game = startBattle(gm, ['Brawler', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    lose(hero(game, 0, 'Brawler'));
    hero(game, 1, 'Warden').currentHP = 99;
    assert.equal(attack('p0', 'Warden').success, true);
    assert.equal(attack('p0', 'Warden').success, false);
  });

  test('Reaper: lost Aura of Dread does nothing', () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Cleric'], ['Fighter', 'Wizard', 'Warden']);
    const enemy = hero(game, 1, 'Fighter');
    assert.equal(enemy.modifiedDefense, 7, 'precondition: -1 Defense');
    lose(hero(game, 0, 'Reaper'));
    gm.applyPassiveEffects(game);
    assert.equal(enemy.modifiedDefense, 8);
  });

  test('Plague Spreader: lost Aura of Death does nothing', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Plague Spreader', 'Fighter', 'Cleric']);
    const plague = lose(hero(game, 1, 'Plague Spreader'));
    const before = allHeroes(game).map(h => h.currentHP);
    gm.processTurnStartEffects(game, plague, game.players[1]);
    assert.deepEqual(allHeroes(game).map(h => h.currentHP), before);
  });

  test('Dual Defender: lost Defend does nothing (no new Defense sharing)', () => {
    const game = startBattle(gm, ['Dual Defender', 'Wizard', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    const wizard = hero(game, 0, 'Wizard');
    assert.ok(wizard.sharedDefense, 'precondition');
    lose(hero(game, 0, 'Dual Defender'));
    // Undo what battle start gave (removal itself is loseSpecial's job), then recount
    delete wizard.sharedDefense;
    wizard.Defense = gm.allHeroes.find(h => h.name === 'Wizard').Defense;
    gm.applyPassiveEffects(game);
    assert.equal(wizard.sharedDefense, undefined);
    assert.equal(wizard.modifiedDefense, 5);
  });

  test('Swordsman: lost Critical Strikes does nothing (crits on 20 only)', () => {
    const game = startBattle(gm, ['Swordsman', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    const swordsman = lose(hero(game, 0, 'Swordsman'));
    setD20(17);
    assert.equal(calculateAttackRoll(swordsman.modifiedAccuracy, false, false, swordsman).isCritical, false);
    setD20(20);
    assert.equal(calculateAttackRoll(swordsman.modifiedAccuracy, false, false, swordsman).isCritical, true);
  });

  test('Ace: lost Ace Up The Sleeve does nothing (a roll of 1 misses)', () => {
    const game = startBattle(gm, ['Ace', 'Fighter', 'Cleric'], ['Fighter', 'Swordsman', 'Cleric']);
    lose(hero(game, 0, 'Ace'));
    setD20(1);
    attack('p0', 'Fighter');
    assert.equal(hero(game, 1, 'Fighter').currentHP, 17);
  });

  test('Elementalist: lost Wind Wall does nothing', () => {
    const game = startBattle(gm, ['Elementalist', 'Fighter', 'Cleric'], ['Fighter', 'Swordsman', 'Cleric']);
    const elementalist = lose(hero(game, 0, 'Elementalist'));
    assert.equal(attack('p0', 'Fighter').success, true);
    assert.ok(hero(game, 1, 'Fighter').currentHP < 17, 'hit');
    assert.ok(!elementalist.statusEffects?.windWallAC);
  });

  test('Mech: lost Self Destruct does nothing (activateSpecial refuses)', () => {
    const game = startBattle(gm, ['Mech', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    lose(hero(game, 0, 'Mech'));
    select(gm, 'p0', 'Warden');
    const before = allHeroes(game).map(h => h.currentHP);
    assert.equal(gm.activateSpecial('p0').success, false);
    assert.deepEqual(allHeroes(game).map(h => h.currentHP), before);
    assert.equal(gm.canHeroActivateSpecial(hero(game, 0, 'Mech')), false);
  });

  test('Diplomat: lost Peace Treaty does nothing (activateSpecial refuses)', () => {
    const game = startBattle(gm, ['Diplomat', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    lose(hero(game, 0, 'Diplomat'));
    hero(game, 0, 'Fighter').currentHP = 5;
    select(gm, 'p0', 'Warden');
    assert.equal(gm.activateSpecial('p0').success, false);
    assert.equal(hero(game, 0, 'Fighter').currentHP, 5);
  });

  test('Arcane Archer: lost Arcane Arrows makes no new mark; an old mark keeps its bonus (David)', () => {
    const game = startBattle(gm, ['Arcane Archer', 'Fighter', 'Cleric'], ['Fighter', 'Swordsman', 'Cleric']);
    const archer = hero(game, 0, 'Arcane Archer');
    const marked = hero(game, 1, 'Fighter');
    archer.damagedEnemies = ['Fighter'];
    lose(archer);
    assert.ok(gm.rollArcaneArrowsBonus(archer, marked) > 0, 'the old mark still gives the bonus');
    assert.equal(attack('p0', 'Swordsman').success, true);
    assert.ok(hero(game, 1, 'Swordsman').currentHP < 16, 'hit');
    assert.ok(!archer.damagedEnemies.includes('Swordsman'), 'no new mark');
    assert.equal(gm.rollArcaneArrowsBonus(archer, hero(game, 1, 'Swordsman')), 0);
  });

  test('Shroomguard: lost Poison Aura does nothing', () => {
    const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Shroomguard', 'Silencer', 'Warden']);
    lose(hero(game, 1, 'Shroomguard'));
    gm.dealDamage(game, hero(game, 1, 'Shroomguard'), 2, hero(game, 0, 'Fighter'), { source: 'test', isAttack: true });
    assert.ok(allHeroes(game).every(h => !(h.statusEffects?.poison > 0)), 'no Poison given');
  });

  test('Angel: lost Resurrect does nothing (an ally dies and stays at 0 HP)', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Cleric'], ['Angel', 'Ninja', 'Wizard']);
    const angel = lose(hero(game, 1, 'Angel'));
    const ninja = hero(game, 1, 'Ninja');
    const out = gm.dealDamage(game, ninja, 99, hero(game, 0, 'Fighter'), { source: 'test', isAttack: true });
    assert.equal(out.died, true);
    assert.equal(ninja.currentHP, 0);
    assert.ok(!angel.statusEffects?.resurrectUsed);
  });

  test('Pyromancer: lost Endless Burn does nothing', () => {
    const game = startBattle(gm, ['Pyromancer', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    lose(hero(game, 0, 'Pyromancer'));
    const before = allHeroes(game).map(h => h.currentHP);
    gm.endTurn('p0');
    assert.deepEqual(allHeroes(game).map(h => h.currentHP), before);
  });

  test('Medic: lost Last Rites does nothing; Triage still heals (it is the ability)', () => {
    const game = startBattle(gm, ['Medic', 'Fighter', 'Cleric'], ['Warden', 'Fighter', 'Cleric']);
    const medic = lose(hero(game, 0, 'Medic'));
    medic.currentHP = 5;
    hero(game, 0, 'Fighter').currentHP = 5;
    kill(game, hero(game, 0, 'Cleric'), hero(game, 1, 'Warden'));
    assert.equal(medic.currentHP, 5, 'no Last Rites heal on Medic');
    assert.equal(hero(game, 0, 'Fighter').currentHP, 5, 'no Last Rites heal on the ally');
    assert.ok(!(game.deathTriggerEffects || []).some(e => e.type === 'last_rites'));
    select(gm, 'p0', 'Warden');
    assert.equal(gm.useAbility('p0', 0, 'Warden', 'Fighter').success, true);
    assert.equal(hero(game, 0, 'Fighter').currentHP, 11, 'Triage 2D4 at 0.5 is 6');
  });

  test('Hoarder: lost Collect Weapons does nothing', () => {
    const game = startBattle(gm, ['Hoarder', 'Fighter', 'Cleric'], ['Warden', 'Swordsman', 'Cleric']);
    const hoarder = lose(hero(game, 0, 'Hoarder'));
    const before = (hoarder.scalingBuffs?.collectedDice || []).length;
    kill(game, hero(game, 1, 'Swordsman'), hero(game, 0, 'Fighter'));
    kill(game, hero(game, 0, 'Fighter'), hero(game, 1, 'Warden'));
    assert.equal((hoarder.scalingBuffs?.collectedDice || []).length, before);
  });
});
