// Balance 4 (David, 2026-12-16): Arcane Archer's Volley, Medic's Triage (with Cleanse) and Last Rites.
// Spec: docs/superpowers/specs/2026-12-16-balance-4-design.md. Dice: d20 15, every other die at 0.5
// (1D4 = 3, 1D6 = 4, 2D4 = 6).
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice, select } = require('./support/battle');
const { classifyAbility } = require('../abilityTargeting');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const FOES = ['Warden', 'Swordsman', 'Brawler'];
const HACKERS = ['Hacker', 'Swordsman', 'Druid'];
const last = game => game.log[game.log.length - 1];
const mark = (archer, ...targets) => {
  archer.damagedEnemyIds = targets.map(t => t.id);
  archer.damagedEnemies = targets.map(t => t.name);
};
const volley = (pid, focus) => { select(gm, pid, focus); return gm.useAbility(pid, 0, focus); };
const triage = (pid, focus, ally) => { select(gm, pid, focus); return gm.useAbility(pid, 0, focus, ally); };

describe('Volley (Arcane Archer)', () => {
  test('nothing marked: 1D6 to the target only', () => {
    const game = startBattle(gm, ['Arcane Archer', 'Fighter', 'Cleric'], FOES);
    assert.equal(volley('p0', 'Swordsman').success, true);
    assert.equal(hero(game, 1, 'Swordsman').currentHP, 16 - 4);
    assert.equal(hero(game, 1, 'Warden').currentHP, hero(game, 1, 'Warden').HP);
    assert.equal(hero(game, 1, 'Brawler').currentHP, hero(game, 1, 'Brawler').HP);
    assert.deepEqual(last(game).rows.map(r => [r.target.name, r.sides]), [['Swordsman', [6]]]);
  });

  test('the target and every marked enemy, one roll each; marked ones also take Arcane Arrows', () => {
    const game = startBattle(gm, ['Arcane Archer', 'Fighter', 'Cleric'], FOES);
    mark(hero(game, 0, 'Arcane Archer'), hero(game, 1, 'Warden'), hero(game, 1, 'Brawler'));
    const result = volley('p0', 'Swordsman');
    assert.equal(result.success, true);
    assert.equal(result.results.filter(r => r.type === 'ability_comprehensive').length, 3, 'one roll per enemy');
    assert.equal(hero(game, 1, 'Swordsman').currentHP, 16 - 3, 'unmarked target: 1D4');
    assert.equal(hero(game, 1, 'Warden').currentHP, hero(game, 1, 'Warden').HP - 6, 'marked: 1D4 + 1D4');
    assert.equal(hero(game, 1, 'Brawler').currentHP, hero(game, 1, 'Brawler').HP - 6);
    assert.deepEqual(last(game).rows.map(r => r.target.name), ['Swordsman', 'Warden', 'Brawler']);
  });

  test('a marked target is hit once, with its Arcane Arrows die', () => {
    const game = startBattle(gm, ['Arcane Archer', 'Fighter', 'Cleric'], FOES);
    mark(hero(game, 0, 'Arcane Archer'), hero(game, 1, 'Swordsman'));
    volley('p0', 'Swordsman');
    assert.equal(hero(game, 1, 'Swordsman').currentHP, 16 - 6);
    assert.equal(last(game).rows.length, 1);
  });

  test('a miss on one enemy does not stop the others', () => {
    const game = startBattle(gm, ['Arcane Archer', 'Fighter', 'Cleric'], FOES);
    mark(hero(game, 0, 'Arcane Archer'), hero(game, 1, 'Warden'));
    // 9 + 3 + 1 (Bless) = 13: hits Swordsman (Defense 8) but not a Warden at Defense 14
    hero(game, 1, 'Warden').Defense = 14;
    hero(game, 1, 'Warden').modifiedDefense = 14;
    setD20(9);
    volley('p0', 'Swordsman');
    const rows = last(game).rows;
    assert.equal(rows.find(r => r.target.name === 'Warden').outcome, 'miss');
    assert.notEqual(rows.find(r => r.target.name === 'Swordsman').outcome, 'miss');
  });

  test('a fallen marked enemy is skipped; with only fallen marks the 1D6 applies', () => {
    const game = startBattle(gm, ['Arcane Archer', 'Fighter', 'Cleric'], FOES);
    const warden = hero(game, 1, 'Warden');
    mark(hero(game, 0, 'Arcane Archer'), warden);
    warden.currentHP = 0;
    volley('p0', 'Swordsman');
    assert.equal(hero(game, 1, 'Swordsman').currentHP, 16 - 4);
    assert.deepEqual(last(game).rows.map(r => r.target.name), ['Swordsman']);
  });

  test('mirror match: marks are by hero, so the Archer never hits its own same-named teammate', () => {
    const game = startBattle(gm, ['Arcane Archer', 'Warden', 'Cleric'], ['Arcane Archer', 'Warden', 'Cleric']);
    mark(hero(game, 0, 'Arcane Archer'), hero(game, 1, 'Warden'));
    volley('p0', 'Cleric');
    assert.equal(hero(game, 0, 'Warden').currentHP, hero(game, 0, 'Warden').HP, 'own Warden untouched');
    assert.ok(hero(game, 1, 'Warden').currentHP < hero(game, 1, 'Warden').HP, 'enemy Warden hit');
  });

  test('the targets the Bribe check sees are the ones Volley hits', () => {
    const game = startBattle(gm, ['Arcane Archer', 'Fighter', 'Cleric'], FOES);
    const archer = hero(game, 0, 'Arcane Archer');
    mark(archer, hero(game, 1, 'Brawler'));
    const targets = gm.abilityEnemyTargets(game, archer, archer.Ability[0], hero(game, 1, 'Swordsman'));
    assert.deepEqual(targets.map(t => t.name), ['Swordsman', 'Brawler']);
    assert.equal(classifyAbility(archer.Ability[0], archer).kind, 'enemy');
  });

  test('Chrono Shift can order Volley: the Archer hits the focus and its marks', () => {
    const game = startBattle(gm, ['Timekeeper', 'Arcane Archer', 'Cleric'], FOES);
    mark(hero(game, 0, 'Arcane Archer'), hero(game, 1, 'Brawler'));
    select(gm, 'p0', 'Swordsman');
    assert.equal(gm.useAbility('p0', 0, 'Swordsman', 'Arcane Archer').success, true);
    assert.equal(hero(game, 1, 'Swordsman').currentHP, 16 - 3);
    assert.equal(hero(game, 1, 'Brawler').currentHP, hero(game, 1, 'Brawler').HP - 6);
  });

  test('stolen by Hacker: Volley hits the focus and the marks on its own old team, never itself', () => {
    const game = startBattle(gm, HACKERS, ['Arcane Archer', 'Paladin', 'Warden']);
    const archer = hero(game, 1, 'Arcane Archer');
    mark(archer, hero(game, 0, 'Druid'), hero(game, 1, 'Warden'));
    select(gm, 'p0', 'Arcane Archer');
    assert.equal(gm.useAbility('p0', 0, 'Arcane Archer').success, true, 'Hack');
    select(gm, 'p0', 'Paladin');
    assert.equal(gm.useAbility('p0', 0, 'Paladin').success, true);
    assert.equal(archer.currentHP, archer.HP);
    assert.equal(hero(game, 0, 'Druid').currentHP, hero(game, 0, 'Druid').HP, "Hacker's team is not hit");
    assert.ok(hero(game, 1, 'Warden').currentHP < hero(game, 1, 'Warden').HP);
  });
});

describe('Triage (Medic) and Cleanse', () => {
  test('heals the picked ally 2D4, capped at max HP', () => {
    const game = startBattle(gm, ['Medic', 'Fighter', 'Cleric'], FOES);
    const fighter = hero(game, 0, 'Fighter');
    fighter.currentHP = fighter.HP - 2;
    assert.equal(triage('p0', 'Warden', 'Fighter').success, true);
    assert.equal(fighter.currentHP, fighter.HP);
    assert.equal(last(game).action, 'Triage');
    assert.equal(last(game).rows[0].target.name, 'Fighter');
  });

  test('Medic can heal itself', () => {
    const game = startBattle(gm, ['Medic', 'Fighter', 'Cleric'], FOES);
    const medic = hero(game, 0, 'Medic');
    medic.currentHP = 10;
    triage('p0', 'Warden', 'Medic');
    assert.equal(medic.currentHP, 16);
  });

  test('a fallen ally or a hero of the other side is refused before anything is spent', () => {
    const game = startBattle(gm, ['Medic', 'Fighter', 'Cleric'], FOES);
    hero(game, 0, 'Fighter').currentHP = 0;
    assert.equal(triage('p0', 'Warden', 'Fighter').success, false);
    // The Focus is locked after the first pick, so the second try only names another ally
    assert.equal(gm.useAbility('p0', 0, 'Warden', 'Brawler').success, false);
    assert.equal(game.players[0].hasUsedAbility, false);
  });

  test('below half HP (before the heal): every debuff is cleansed', () => {
    const game = startBattle(gm, ['Medic', 'Fighter', 'Cleric'], ['Arcane Archer', 'Swordsman', 'Brawler']);
    const fighter = hero(game, 0, 'Fighter');
    const archer = hero(game, 1, 'Arcane Archer');
    mark(archer, fighter);
    fighter.currentHP = 4;
    Object.assign(fighter.statusEffects, {
      poison: 3,
      taunt: { target: 'Warden', duration: 1 },
      silenced: { active: true, duration: 1 },
      stun: { active: true, duration: 1 },
      disableAttack: { active: true, duration: 1 },
      grantAdvantage: { duration: 1, duration_unit: 'any_roll', source: 'Cleric' },
      rideDownDebuff: { source: 'Cavalier', maxHP: fighter.HP },
      health_link: { source: 'Angel', duration: 999 },
      cannotTargetWithAbility: { owner: 'Hoarder', duration: 1 },
      statModifiers: { Defense: -1 },
      statModifierCasters: { Defense_Ranger: 'Ranger' },
      statModifierUnits: { Defense_Ranger: 'caster_turn' },
      statModifierDurations: { Defense_Ranger: 1 }
    });
    const result = triage('p0', 'Swordsman', 'Fighter');
    const se = fighter.statusEffects;
    assert.equal(se.poison, 0);
    assert.ok(!se.taunt && !se.silenced && !se.stun && !se.disableAttack && !se.grantAdvantage);
    assert.ok(!se.rideDownDebuff && !se.health_link && !se.cannotTargetWithAbility);
    assert.deepEqual(se.statModifiers, {});
    assert.equal(gm.hasArcaneMark(archer, fighter), false, 'the Arcane mark is gone');
    assert.equal(fighter.currentHP, 10);
    const cleanse = result.results.find(r => r.type === 'cleanse');
    assert.ok(cleanse && cleanse.removed.includes('taunt') && cleanse.removed.includes('arcane_mark'));
    assert.ok(last(game).rows[0].chips.some(c => c.text === 'Cleansed'));
  });

  test('at half HP or more: healed, nothing cleansed', () => {
    const game = startBattle(gm, ['Medic', 'Fighter', 'Cleric'], FOES);
    const fighter = hero(game, 0, 'Fighter');
    fighter.currentHP = Math.ceil(fighter.HP / 2);
    fighter.statusEffects.poison = 2;
    const result = triage('p0', 'Warden', 'Fighter');
    assert.equal(fighter.statusEffects.poison, 2);
    assert.ok(!result.results.some(r => r.type === 'cleanse'));
  });

  test('Triage is a self-kind ability: no roll, works on a Focus Taunt does not allow', () => {
    const game = startBattle(gm, ['Medic', 'Fighter', 'Cleric'], FOES);
    const medic = hero(game, 0, 'Medic');
    assert.equal(classifyAbility(medic.Ability[0], medic).kind, 'self');
    hero(game, 0, 'Fighter').currentHP = 3;
    setD20(1);
    assert.equal(triage('p0', 'Warden', 'Fighter').success, true);
    assert.equal(hero(game, 0, 'Fighter').currentHP, 9, 'no roll can miss it');
  });

  test('Chrono Shift orders Triage: Medic heals the hurt ally with the fewest HP (no second pick)', () => {
    const game = startBattle(gm, ['Timekeeper', 'Medic', 'Cleric'], FOES);
    hero(game, 0, 'Cleric').currentHP = 5;
    hero(game, 0, 'Timekeeper').currentHP = hero(game, 0, 'Timekeeper').HP - 2;
    select(gm, 'p0', 'Swordsman');
    assert.equal(gm.useAbility('p0', 0, 'Swordsman', 'Medic').success, true);
    assert.equal(hero(game, 0, 'Cleric').currentHP, 11);
  });

  test("stolen by Hacker: Triage heals Hacker's team (its allies there), never its old team", () => {
    const game = startBattle(gm, HACKERS, ['Medic', 'Fighter', 'Warden']);
    const swordsman = hero(game, 0, 'Swordsman');
    swordsman.currentHP = 5;
    swordsman.statusEffects.poison = 2;
    select(gm, 'p0', 'Medic');
    assert.equal(gm.useAbility('p0', 0, 'Medic').success, true, 'Hack');
    hero(game, 1, 'Fighter').currentHP = 4;
    select(gm, 'p0', 'Fighter');
    assert.equal(gm.useAbility('p0', 0, 'Fighter', 'Swordsman').success, true);
    assert.equal(swordsman.currentHP, 11);
    assert.equal(swordsman.statusEffects.poison, 0);
    assert.equal(hero(game, 1, 'Fighter').currentHP, 4);
    const entry = game.log.filter(e => e.action === 'Triage').pop();
    assert.equal(entry.controlledBy.name, 'Hacker');
  });
});

describe('Last Rites (Medic)', () => {
  const kill = (game, h, killer) => gm.dealDamage(game, h, 999, killer, { source: 'test', isAttack: true });

  test('an ally dies: Medic and every other living ally heal 1D6, a roll each', () => {
    const game = startBattle(gm, ['Warden', 'Medic', 'Cleric'], ['Fighter', 'Swordsman', 'Brawler']);
    hero(game, 0, 'Medic').currentHP = 10;
    hero(game, 0, 'Cleric').currentHP = 5;
    kill(game, hero(game, 0, 'Warden'), hero(game, 1, 'Fighter'));
    assert.equal(hero(game, 0, 'Medic').currentHP, 14);
    assert.equal(hero(game, 0, 'Cleric').currentHP, 9);
    const piece = game.deathTriggerEffects.find(e => e.type === 'last_rites');
    assert.equal(piece.heals.length, 2);
    assert.ok(piece.heals.every(h => h.healSides.length === 1 && h.healSides[0] === 6));
  });

  test('in the log: a Last Rites reaction on the blow, by Medic, rows on its side', () => {
    const game = startBattle(gm, ['Warden', 'Medic', 'Cleric'], ['Fighter', 'Swordsman', 'Brawler'], { firstPlayer: 1 });
    hero(game, 0, 'Warden').currentHP = 1;
    hero(game, 0, 'Cleric').currentHP = 5;
    select(gm, 'p1', 'Warden');
    assert.equal(gm.basicAttack('p1', 'Warden').success, true);
    const rites = last(game).reactions.find(r => r.action === 'Last Rites');
    assert.ok(rites);
    assert.equal(rites.actor.name, 'Medic');
    assert.deepEqual(rites.rows.map(r => [r.target.name, r.outcome]), [['Medic', 'heal'], ['Cleric', 'heal']]);
  });

  test('Medic itself dying, an enemy dying, or a dead Medic: no Last Rites', () => {
    const game = startBattle(gm, ['Warden', 'Medic', 'Cleric'], ['Fighter', 'Swordsman', 'Brawler']);
    hero(game, 0, 'Cleric').currentHP = 5;
    kill(game, hero(game, 1, 'Brawler'), hero(game, 0, 'Warden'));
    assert.equal(hero(game, 0, 'Cleric').currentHP, 5, 'an enemy fell');
    kill(game, hero(game, 0, 'Medic'), hero(game, 1, 'Fighter'));
    assert.equal(hero(game, 0, 'Cleric').currentHP, 5, 'Medic itself fell');
    kill(game, hero(game, 0, 'Warden'), hero(game, 1, 'Fighter'));
    assert.equal(hero(game, 0, 'Cleric').currentHP, 5, 'Medic is dead');
  });

  test('two Medics on one team: each heals once', () => {
    const game = startBattle(gm, ['Warden', 'Medic', 'Medic'], ['Fighter', 'Swordsman', 'Brawler']);
    const [m1, m2] = game.players[0].team.filter(h => h.name === 'Medic');
    m1.currentHP = 5;
    m2.currentHP = 5;
    kill(game, hero(game, 0, 'Warden'), hero(game, 1, 'Fighter'));
    assert.equal(m1.currentHP, 13);
    assert.equal(m2.currentHP, 13);
  });

  test("while Hacker controls Medic, Last Rites doesn't fire", () => {
    const game = startBattle(gm, HACKERS, ['Medic', 'Fighter', 'Warden']);
    select(gm, 'p0', 'Medic');
    assert.equal(gm.useAbility('p0', 0, 'Medic').success, true, 'Hack');
    hero(game, 1, 'Fighter').currentHP = 5;
    hero(game, 1, 'Medic').currentHP = 5;
    kill(game, hero(game, 1, 'Warden'), hero(game, 0, 'Swordsman'));
    assert.equal(hero(game, 1, 'Fighter').currentHP, 5);
    assert.equal(hero(game, 1, 'Medic').currentHP, 5);
  });

  test('an Angel revive means no one died: no Last Rites', () => {
    const game = startBattle(gm, ['Warden', 'Medic', 'Angel'], ['Fighter', 'Swordsman', 'Brawler']);
    hero(game, 0, 'Medic').currentHP = 5;
    kill(game, hero(game, 0, 'Warden'), hero(game, 1, 'Fighter'));
    assert.ok(hero(game, 0, 'Warden').currentHP > 0, 'precondition: Angel raised the Warden');
    assert.equal(hero(game, 0, 'Medic').currentHP, 5);
  });

  test('Survival: nothing from Triage or Last Rites carries into the next battle', () => {
    const fresh = gm.resetHeroToOriginalState(gm.allHeroes.find(h => h.name === 'Medic'));
    assert.equal(fresh.statusEffects.med_bot_count, undefined);
    assert.equal(fresh.currentHP, fresh.HP);
  });
});
