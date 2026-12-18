// Hacker's System Failure: "When Hacker is defeated, the hero that defeated it loses its special." loseSpecial is the one place a special
// is turned off; it also takes back what the special is still giving (Table 1 and rule 13 of
// docs/superpowers/specs/2026-11-29-hacker-design.md). Hacker is still switched off in heros.json, so these tests
// build him straight from the full hero list (gm.allHeroes holds disabled heroes too).
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice, select } = require('./support/battle');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const attack = (pid, target) => { select(gm, pid, target); return gm.basicAttack(pid, target); };
const kill = (game, h, killer = null) => {
  h.currentHP = 0;
  gm.updatePassiveEffectsOnDeath(game, h, killer, 'damage');
};
const buffFrom = (h, source) => (h.passiveBuffs || []).some(b => b.sourceName === source);
const allHeroes = game => game.players.flatMap(p => p.team);
// Records the killer every Angel revive check is given
const spyAngel = () => {
  const calls = [];
  const original = gm.processAngelResurrection.bind(gm);
  gm.processAngelResurrection = (game, dying, killer) => { calls.push({ dying, killer }); return original(game, dying, killer); };
  return calls;
};

describe('System Failure fires', () => {
  test('System Failure takes the killer\'s special', () => {
    const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Hacker', 'Wizard', 'Warden']);
    const fighter = hero(game, 0, 'Fighter');
    const hacker = hero(game, 1, 'Hacker');
    hacker.currentHP = 1;
    const result = attack('p0', 'Hacker');
    assert.equal(result.success, true);
    assert.equal(hacker.currentHP, 0, 'precondition: Hacker fell');
    assert.deepEqual(fighter.specialLost, { by: hacker.id, special: 'Desperate Blows' });
    const failure = (result.deathTriggerEffects || []).find(e => e.type === 'system_failure');
    assert.ok(failure, 'the death trigger is reported');
    // The action's result names both heroes by their place (side and slot), not as hero objects
    assert.deepEqual(failure.hacker, { name: 'Hacker', side: 1, slot: 0 });
    assert.deepEqual(failure.killer, { name: 'Fighter', side: 0, slot: 0 });
    assert.equal(failure.special, 'Desperate Blows');
  });

  test('no System Failure on a Poison death', () => {
    const game = startBattle(gm, ['Hacker', 'Wizard', 'Warden'], ['Fighter', 'Cleric', 'Monk']);
    const hacker = hero(game, 0, 'Hacker');
    hacker.currentHP = 1;
    hacker.statusEffects.poison = 3;
    gm.endTurn('p0');
    assert.equal(hacker.currentHP, 0, 'precondition: the poison tick killed Hacker');
    assert.ok(allHeroes(game).every(h => !h.specialLost), 'no hero lost its special');
  });

  test('a Poison death with a named killer still takes nothing', () => {
    const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Hacker', 'Wizard', 'Warden']);
    const hacker = hero(game, 1, 'Hacker');
    hacker.currentHP = 0;
    gm.updatePassiveEffectsOnDeath(game, hacker, hero(game, 0, 'Fighter'), 'poison');
    assert.ok(allHeroes(game).every(h => !h.specialLost));
  });

  test('Explosion blames its Bomber (rule 17); Angel is still given no killer', () => {
    const game = startBattle(gm, ['Hacker', 'Fighter', 'Cleric'], ['Bomber', 'Wizard', 'Warden']);
    const hacker = hero(game, 0, 'Hacker');
    const bomber = hero(game, 1, 'Bomber');
    hacker.currentHP = 1;
    bomber.currentHP = 1;
    const angelCalls = spyAngel();
    attack('p0', 'Bomber');
    assert.equal(bomber.currentHP, 0, 'precondition: Hacker killed the Bomber');
    assert.equal(hacker.currentHP, 0, 'precondition: the Explosion killed Hacker');
    assert.deepEqual(bomber.specialLost, { by: hacker.id, special: 'Explosion' });
    const hackerCall = angelCalls.find(c => c.dying === hacker);
    assert.ok(hackerCall, 'the revive check ran for Hacker');
    assert.equal(hackerCall.killer, null, 'the Explosion still credits nobody');
  });

  test('Aura of Death blames its Plague Spreader (rule 17); Angel is still given no killer', () => {
    const game = startBattle(gm, ['Plague Spreader', 'Fighter', 'Cleric'], ['Hacker', 'Wizard', 'Warden']);
    const plague = hero(game, 0, 'Plague Spreader');
    const hacker = hero(game, 1, 'Hacker');
    hacker.currentHP = 1;
    const angelCalls = spyAngel();
    gm.processTurnStartEffects(game, plague, game.players[0]);
    assert.equal(hacker.currentHP, 0, 'precondition: the aura killed Hacker');
    assert.deepEqual(plague.specialLost, { by: hacker.id, special: 'Aura of Death' });
    const hackerCall = angelCalls.find(c => c.dying === hacker);
    assert.ok(hackerCall);
    assert.equal(hackerCall.killer, null);
  });

  test('a Bomber killed by an Explosion still does not chain (blame is only for System Failure)', () => {
    const game = startBattle(gm, ['Bomber', 'Fighter', 'Cleric'], ['Bomber', 'Wizard', 'Warden']);
    const mine = hero(game, 0, 'Bomber');
    const theirs = hero(game, 1, 'Bomber');
    mine.currentHP = 1;
    theirs.currentHP = 1;
    attack('p0', 'Bomber');
    assert.equal(theirs.currentHP, 0);
    assert.equal(mine.currentHP, 0, 'the Explosion killed the attacking Bomber');
    assert.ok(allHeroes(game).every(h => !h.specialLost));
    // Only the first Bomber exploded: nothing hit the second Bomber's team
    assert.equal(hero(game, 1, 'Wizard').currentHP, 15);
    assert.equal(hero(game, 0, 'Fighter').currentHP, 17);
  });

  test('Angel revives Hacker: nothing fires (rule 18)', () => {
    const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Hacker', 'Angel', 'Warden']);
    const hacker = hero(game, 1, 'Hacker');
    hacker.currentHP = 1;
    const result = attack('p0', 'Hacker');
    assert.ok(hacker.currentHP > 0, 'precondition: Angel revived Hacker');
    assert.ok(allHeroes(game).every(h => !h.specialLost));
    assert.ok(!(result.deathTriggerEffects || []).some(e => e.type === 'system_failure'));
  });

  test('the loss survives a revive of the killer (rule 22)', () => {
    const game = startBattle(gm, ['Fighter', 'Angel', 'Cleric'], ['Hacker', 'Wizard', 'Warden']);
    const fighter = hero(game, 0, 'Fighter');
    const hacker = hero(game, 1, 'Hacker');
    hacker.currentHP = 1;
    attack('p0', 'Hacker');
    assert.ok(fighter.specialLost, 'precondition');
    gm.dealDamage(game, fighter, 99, hero(game, 1, 'Warden'), { source: 'test', isAttack: true });
    assert.ok(fighter.currentHP > 0, 'precondition: Angel revived the Fighter');
    assert.deepEqual(fighter.specialLost, { by: hacker.id, special: 'Desperate Blows' });
  });

  test('the loss clears between battles (rule 22)', () => {
    const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Hacker', 'Wizard', 'Warden']);
    const fighter = hero(game, 0, 'Fighter');
    hero(game, 1, 'Hacker').currentHP = 1;
    attack('p0', 'Hacker');
    assert.ok(fighter.specialLost, 'precondition');
    assert.equal(gm.resetHeroToOriginalState(fighter).specialLost, undefined);
  });

  test('Hoarder that kills Hacker collects nothing', () => {
    const game = startBattle(gm, ['Hoarder', 'Fighter', 'Cleric'], ['Hacker', 'Wizard', 'Warden']);
    const hoarder = hero(game, 0, 'Hoarder');
    hero(game, 1, 'Hacker').currentHP = 1;
    attack('p0', 'Hacker');
    assert.ok(hoarder.specialLost, 'Collect Weapons is lost before the Hoarder loops run');
    assert.equal((hoarder.scalingBuffs?.collectedDice || []).length, 0, 'Hacker\'s 1D8 was not collected');
  });

  test('mirror match: only the Cleric that killed loses Bless (Review Focus 3)', () => {
    const game = startBattle(gm, ['Cleric', 'Hacker', 'Fighter'], ['Hacker', 'Cleric', 'Fighter']);
    const myCleric = game.players[0].team[0];
    const theirCleric = game.players[1].team[1];
    const theirHacker = game.players[1].team[0];
    theirHacker.currentHP = 1;
    attack('p0', 'Hacker');
    assert.equal(theirHacker.currentHP, 0, 'precondition');
    assert.equal(game.players[0].team[1].currentHP, 15, 'my own Hacker was not touched');
    assert.deepEqual(myCleric.specialLost, { by: theirHacker.id, special: 'Bless' });
    assert.equal(theirCleric.specialLost, undefined);
    assert.ok(buffFrom(game.players[1].team[2], 'Bless'), 'their Fighter keeps +1 Accuracy');
    assert.ok(!buffFrom(game.players[0].team[2], 'Bless'), 'my Fighter lost it');
  });
});

describe('loseSpecial takes back what the special still gives', () => {
  // Hacker stands on the other team so specialLost.by points at a real hero
  const setup = (team) => {
    const game = startBattle(gm, team, ['Hacker', 'Warden', 'Swordsman']);
    return { game, hacker: hero(game, 1, 'Hacker') };
  };

  test('loseSpecial reports the loss once', () => {
    const { game, hacker } = setup(['Cleric', 'Fighter', 'Monk']);
    const cleric = hero(game, 0, 'Cleric');
    assert.deepEqual(gm.loseSpecial(game, cleric, hacker), { lost: true, special: 'Bless' });
    assert.deepEqual(gm.loseSpecial(game, cleric, hacker), { lost: false, special: null }, 'nothing left to lose');
  });

  test('Bless: allies lose +1 Accuracy at once', () => {
    const { game, hacker } = setup(['Cleric', 'Fighter', 'Monk']);
    const fighter = hero(game, 0, 'Fighter');
    assert.ok(buffFrom(fighter, 'Bless'), 'precondition');
    gm.loseSpecial(game, hero(game, 0, 'Cleric'), hacker);
    assert.ok(!buffFrom(fighter, 'Bless'));
    assert.ok(!buffFrom(hero(game, 0, 'Monk'), 'Bless'));
  });

  test('Totemic Bond: allies lose +1 Defense at once', () => {
    const { game, hacker } = setup(['Shaman', 'Fighter', 'Monk']);
    const fighter = hero(game, 0, 'Fighter');
    assert.ok(buffFrom(fighter, 'Totemic Bond'), 'precondition');
    gm.loseSpecial(game, hero(game, 0, 'Shaman'), hacker);
    assert.ok(!buffFrom(fighter, 'Totemic Bond'));
    assert.equal(fighter.modifiedDefense, 8);
  });

  test('Aura of Dread: enemies lose -1 Defense at once', () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Monk'], ['Hacker', 'Warden', 'Swordsman']);
    const warden = hero(game, 1, 'Warden');
    assert.ok(buffFrom(warden, 'Aura of Dread'), 'precondition');
    gm.loseSpecial(game, hero(game, 0, 'Reaper'), hero(game, 1, 'Hacker'));
    assert.ok(!buffFrom(warden, 'Aura of Dread'));
    assert.equal(warden.modifiedDefense, 11);
  });

  test('Defend: the right ally goes back to its own Defense', () => {
    const { game, hacker } = setup(['Dual Defender', 'Wizard', 'Cleric']);
    const wizard = hero(game, 0, 'Wizard');
    assert.ok(wizard.sharedDefense, 'precondition');
    gm.loseSpecial(game, hero(game, 0, 'Dual Defender'), hacker);
    assert.equal(wizard.sharedDefense, undefined);
    assert.equal(wizard.Defense, 5);
    assert.equal(wizard.modifiedDefense, 5);
  });

  test('Defend: a mirror Dual Defender\'s ally keeps its shared Defense', () => {
    const game = startBattle(gm, ['Dual Defender', 'Wizard', 'Hacker'], ['Dual Defender', 'Wizard', 'Hacker']);
    const myWizard = game.players[0].team[1];
    const theirWizard = game.players[1].team[1];
    assert.ok(myWizard.sharedDefense && theirWizard.sharedDefense, 'precondition');
    gm.loseSpecial(game, game.players[0].team[0], game.players[1].team[2]);
    assert.equal(myWizard.sharedDefense, undefined);
    assert.ok(theirWizard.sharedDefense, 'the other team\'s Dual Defender still shares');
    assert.equal(theirWizard.modifiedDefense, 10);
  });

  test('Dual Defender\'s death still restores its ally (restoreSharedDefense by id)', () => {
    const { game } = setup(['Dual Defender', 'Wizard', 'Cleric']);
    const wizard = hero(game, 0, 'Wizard');
    kill(game, hero(game, 0, 'Dual Defender'), hero(game, 1, 'Warden'));
    assert.equal(wizard.sharedDefense, undefined);
    assert.equal(wizard.Defense, 5);
  });

  test('Dark Pact: allies lose the +1 damage, also from battleStartBuffs (rule 13)', () => {
    const { game, hacker } = setup(['Fighter', 'Warlock', 'Cleric']);
    const fighter = hero(game, 0, 'Fighter');
    assert.ok(buffFrom(fighter, 'Dark Pact'), 'precondition');
    gm.loseSpecial(game, hero(game, 0, 'Warlock'), hacker);
    assert.ok(!buffFrom(fighter, 'Dark Pact'));
    assert.ok(!buffFrom(hero(game, 0, 'Cleric'), 'Dark Pact'));
    assert.ok(!game.battleStartBuffs.some(({ buff }) => buff.sourceName === 'Dark Pact'));
    gm.applyPassiveEffects(game);
    assert.ok(!buffFrom(fighter, 'Dark Pact'), 'a later recount does not bring it back');
  });

  test('Last Stand: Champion loses its Defense and damage (rule 13)', () => {
    const { game, hacker } = setup(['Champion', 'Fighter', 'Cleric']);
    const champion = hero(game, 0, 'Champion');
    kill(game, hero(game, 0, 'Fighter'), hero(game, 1, 'Warden'));
    assert.ok(champion.scalingBuffs?.defense > 0, 'precondition');
    gm.loseSpecial(game, champion, hacker);
    assert.equal(champion.scalingBuffs.defense, 0);
    assert.equal(champion.scalingBuffs.damage, 0);
    assert.equal(champion.modifiedDefense, 8);
  });

  test('Collect Weapons: Hoarder loses the dice it collected (rule 13)', () => {
    const { game, hacker } = setup(['Hoarder', 'Fighter', 'Cleric']);
    const hoarder = hero(game, 0, 'Hoarder');
    kill(game, hero(game, 1, 'Swordsman'), hero(game, 0, 'Fighter'));
    assert.equal(hoarder.scalingBuffs?.collectedDice?.length, 1, 'precondition');
    gm.loseSpecial(game, hoarder, hacker);
    assert.deepEqual(hoarder.scalingBuffs.collectedDice, []);
  });

  test('Wind Wall: the Defense bonus goes', () => {
    const { game, hacker } = setup(['Elementalist', 'Fighter', 'Cleric']);
    const elementalist = hero(game, 0, 'Elementalist');
    elementalist.statusEffects.windWallAC = { bonus: 2, duration: 1, durationUnit: 'caster_turn', source: 'Elementalist' };
    gm.updateHeroDisplayStats(elementalist);
    assert.equal(elementalist.modifiedDefense, 9, 'precondition');
    gm.loseSpecial(game, elementalist, hacker);
    assert.equal(elementalist.statusEffects.windWallAC, undefined);
    assert.equal(elementalist.modifiedDefense, 7);
  });

  test('Vanish: an active Vanish ends', () => {
    const { game, hacker } = setup(['Ninja', 'Fighter', 'Cleric']);
    const ninja = hero(game, 0, 'Ninja');
    Object.assign(ninja.statusEffects, { untargetable: true, untargetableAttackerId: hacker.id, untargetableAttacker: 'Hacker', untargetableUntil: 'Ninja' });
    gm.loseSpecial(game, ninja, hacker);
    assert.ok(!ninja.statusEffects.untargetable);
    assert.equal(ninja.statusEffects.untargetableAttackerId, undefined);
  });

  test('Arcane Arrows: marks are kept and still give the bonus (David)', () => {
    const { game, hacker } = setup(['Arcane Archer', 'Fighter', 'Cleric']);
    const archer = hero(game, 0, 'Arcane Archer');
    const marked = hero(game, 1, 'Warden');
    archer.damagedEnemies = ['Warden'];
    gm.loseSpecial(game, archer, hacker);
    assert.deepEqual(archer.damagedEnemies, ['Warden'], 'loseSpecial has no Arcane Arrows case');
    assert.ok(gm.rollArcaneArrowsBonus(archer, marked) > 0);
  });

  test('Arcane Shield: the unused shield goes, and a recount does not re-arm it', () => {
    const { game, hacker } = setup(['Wizard', 'Fighter', 'Cleric']);
    const wizard = hero(game, 0, 'Wizard');
    assert.equal(wizard.statusEffects.arcaneShieldAvailable, true, 'precondition');
    gm.loseSpecial(game, wizard, hacker);
    assert.equal(wizard.statusEffects.arcaneShieldAvailable, false);
    gm.applyPassiveEffects(game);
    assert.equal(wizard.statusEffects.arcaneShieldAvailable, false);
  });

  test('Frenzy: its conditional effect goes', () => {
    const { game, hacker } = setup(['Berserker', 'Fighter', 'Cleric']);
    const berserker = hero(game, 0, 'Berserker');
    berserker.currentHP = 5;
    gm.checkHPConditions(game, berserker);
    assert.equal(berserker.conditionalEffects?.Frenzy, true, 'precondition');
    gm.loseSpecial(game, berserker, hacker);
    assert.equal(berserker.conditionalEffects.Frenzy, undefined);
  });

  test('Desperate Blows: its conditional effect goes', () => {
    const { game, hacker } = setup(['Fighter', 'Cleric', 'Monk']);
    const fighter = hero(game, 0, 'Fighter');
    fighter.currentHP = 5;
    gm.checkHPConditions(game, fighter);
    assert.equal(fighter.conditionalEffects?.['Desperate Blows'], true, 'precondition');
    gm.loseSpecial(game, fighter, hacker);
    assert.equal(fighter.conditionalEffects['Desperate Blows'], undefined);
  });

  test('Twin Spell: an active Twin Spell on the player goes', () => {
    const { game, hacker } = setup(['Sorcerer', 'Fighter', 'Cleric']);
    game.players[0].twinSpellActive = true;
    gm.loseSpecial(game, hero(game, 0, 'Sorcerer'), hacker);
    assert.equal(game.players[0].twinSpellActive, false);
  });

  test('Shield of Faith: taunts still queued are dropped', () => {
    const game = startBattle(gm, ['Hacker', 'Warden', 'Swordsman'], ['Sorcerer', 'Paladin', 'Cleric']);
    const paladin = hero(game, 1, 'Paladin');
    const other = { target: 'Warden', targetId: '0-1', targetPlayerIndex: 0, tauntTarget: 'Someone', duration: 1, appliedBy: 'Someone', appliedById: '9-9', source: 'Shield of Faith' };
    game.pendingTaunts = [
      { target: 'Hacker', targetId: '0-0', targetPlayerIndex: 0, tauntTarget: 'Paladin', duration: 1, appliedBy: 'Paladin', appliedById: paladin.id, source: 'Shield of Faith' },
      other
    ];
    gm.loseSpecial(game, paladin, hero(game, 0, 'Hacker'));
    assert.deepEqual(game.pendingTaunts, [other]);
  });

  test('Assassin after one Poison Strike: the strike made is the turn\'s one (rule 14)', () => {
    const game = startBattle(gm, ['Assassin', 'Fighter', 'Cleric'], ['Hacker', 'Warden', 'Swordsman']);
    const player = game.players[0];
    hero(game, 1, 'Warden').currentHP = 99;
    select(gm, 'p0', 'Warden');
    assert.equal(gm.useAbility('p0', 0, 'Warden').success, true);
    assert.equal(player.hasUsedAbility, false, 'precondition: a second strike was allowed');
    gm.loseSpecial(game, hero(game, 0, 'Assassin'), hero(game, 1, 'Hacker'));
    assert.equal(player.hasUsedAbility, true);
    assert.equal(gm.useAbility('p0', 0, 'Warden').success, false, 'the second strike is refused');
  });

  test('Assassin that has not struck yet keeps its one strike', () => {
    const game = startBattle(gm, ['Assassin', 'Fighter', 'Cleric'], ['Hacker', 'Warden', 'Swordsman']);
    gm.loseSpecial(game, hero(game, 0, 'Assassin'), hero(game, 1, 'Hacker'));
    assert.equal(game.players[0].hasUsedAbility, false);
    hero(game, 1, 'Warden').currentHP = 99;
    select(gm, 'p0', 'Warden');
    assert.equal(gm.useAbility('p0', 0, 'Warden').success, true);
  });

  test('Cavalier\'s marks stay and keep their advantage (rule 13)', () => {
    const { game, hacker } = setup(['Cavalier', 'Fighter', 'Cleric']);
    const cavalier = hero(game, 0, 'Cavalier');
    const warden = hero(game, 1, 'Warden');
    warden.statusEffects.rideDownDebuff = { source: 'Cavalier', maxHP: warden.HP };
    gm.loseSpecial(game, cavalier, hacker);
    assert.ok(warden.statusEffects.rideDownDebuff, 'the mark stays');
    assert.equal(gm.hasAdvantageDisadvantage(hero(game, 0, 'Fighter'), warden, false, game).advantage, true);
  });

  test('Dragon Rider stays dismounted (rule 12)', () => {
    const game = startBattle(gm, ['Dragon Rider', 'Fighter', 'Cleric'], ['Hacker', 'Warden', 'Swordsman']);
    const rider = hero(game, 0, 'Dragon Rider');
    gm.dealDamage(game, rider, rider.HP - 8, hero(game, 1, 'Warden'), { source: 'test', isAttack: true });
    assert.equal(rider.currentHP, 8);
    assert.ok(rider.permanentBuffs?.Dismount, 'precondition: dismounted');
    gm.loseSpecial(game, rider, hero(game, 1, 'Hacker'));
    assert.ok(rider.permanentBuffs.Dismount);
    assert.equal(rider.permanentDisables.abilities, true);
    assert.equal(rider.conditionalEffects.Dismount, true);
  });

  test('a hero without System Failure in the match is untouched by any of this', () => {
    const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Warden', 'Wizard', 'Champion']);
    const warden = hero(game, 1, 'Warden');
    warden.currentHP = 1;
    const result = attack('p0', 'Warden');
    assert.equal(warden.currentHP, 0);
    assert.ok(allHeroes(game).every(h => !h.specialLost));
    assert.ok(!(result.deathTriggerEffects || []).some(e => e.type === 'system_failure'));
  });
});
