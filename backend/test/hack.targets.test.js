// Hack, targeting and reactions under control (plan 2026-11-29-hacker.md, Task 6; spec 2026-11-29-hacker-design.md,
// rules 5, 15, 25, C7, C8, C12, C13, Table 2, Review Focus 3 and 4). The stolen hero fights for Hacker's side: it
// never hits itself, its "allies" are Hacker's team, it stands in Hacker's slot, and its old team reacts to it.
// Hacker is still switched off; startBattle builds teams from gm.allHeroes, which includes him.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, heroAt, setD20, setRandom, resetDice, select } = require('./support/battle');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const HACKERS = ['Hacker', 'Swordsman', 'Druid'];

// p0's Hacker (slot 0, acts first) Hacks `targetName` on p1; the stolen hero then focuses `focusName`
function hackThenFocus(targetName, focusName) {
  select(gm, 'p0', targetName);
  const hack = gm.useAbility('p0', 0, targetName);
  assert.equal(hack.success, true, 'Hack used');
  if (focusName) select(gm, 'p0', focusName);
  return hack;
}

const comprehensive = result => (result.results || []).find(r => r.type === 'ability_comprehensive');

describe('never hits itself (anti-goal)', () => {
  const cases = [
    ['Bomber', 'Bomb Toss', ['Paladin', 'Bomber', 'Warden'], 'Paladin'],
    ['Wizard', 'Fireball', ['Paladin', 'Wizard', 'Warden'], 'Paladin'],
    ['Fighter', 'Cleave', ['Paladin', 'Fighter', 'Warden'], 'Warden'],
    ['Elementalist', 'Thunderclap', ['Paladin', 'Elementalist', 'Warden'], 'Paladin'],
    ['Mech', 'Charged Fist', ['Paladin', 'Mech', 'Warden'], 'Warden']
  ];
  for (const [name, ability, team, focus] of cases) {
    test(`a controlled ${name}'s ${ability} never lands on it`, () => {
      const game = startBattle(gm, HACKERS, team);
      const stolen = hero(game, 1, name);
      const hpBefore = stolen.currentHP;
      hackThenFocus(name, focus);
      const result = gm.useAbility('p0', 0, focus);
      assert.equal(result.success, true);
      assert.equal(stolen.currentHP, hpBefore, `${name} is unhurt`);
      assert.ok(!(result.results || []).some(r => r.type === 'damage' && r.target === name), 'no damage row on it');
      // Its teammates on both sides of it are hit instead (its old slot counts as empty)
      assert.ok(hero(game, 1, 'Paladin').currentHP < 19 || hero(game, 1, 'Warden').currentHP < 21);
    });
  }

  test("a controlled Pyromancer's Incinerate splash skips it", () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Pyromancer', 'Warden']);
    const pyro = hero(game, 1, 'Pyromancer');
    hero(game, 1, 'Paladin').currentHP = 1;
    hackThenFocus('Pyromancer', 'Paladin');
    assert.equal(gm.useAbility('p0', 0, 'Paladin').success, true);
    assert.ok(hero(game, 1, 'Paladin').currentHP <= 0, 'the focus fell');
    assert.equal(pyro.currentHP, pyro.HP, 'the splash skipped the Pyromancer');
    assert.equal(hero(game, 1, 'Warden').currentHP, 21, 'the splash does not jump its empty slot');
  });

  test('area targets for a controlled caster leave it out (abilityEnemyTargets, Bribe)', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Wizard', 'Warden']);
    const wizard = hero(game, 1, 'Wizard');
    hackThenFocus('Wizard', 'Paladin');
    const targets = gm.abilityEnemyTargets(game, wizard, wizard.Ability[0], hero(game, 1, 'Paladin'));
    assert.deepEqual(targets.map(h => h.name).sort(), ['Paladin', 'Warden']);
    assert.deepEqual(gm.enemiesOf(game, wizard).map(h => h.name).sort(), ['Paladin', 'Warden']);
    assert.ok(gm.alliesOf(game, wizard).includes(wizard));
    assert.ok(!gm.alliesOf(game, wizard).some(h => h.name === 'Hacker'), 'it stands over Hacker');
  });
});

describe("allies are Hacker's team (rule 5)", () => {
  test("Divine Smite heals the lowest-HP hero on Hacker's side", () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Wizard', 'Warden']);
    hero(game, 0, 'Druid').currentHP = 5;
    hero(game, 1, 'Wizard').currentHP = 6;
    hackThenFocus('Paladin', 'Warden');
    assert.equal(gm.useAbility('p0', 0, 'Warden').success, true);
    assert.ok(hero(game, 0, 'Druid').currentHP > 5, "Hacker's Druid healed");
    assert.equal(hero(game, 1, 'Wizard').currentHP, 6, 'its old teammate not healed');
  });

  test("Cleansing Spores cleans a poisoned Hacker teammate", () => {
    const game = startBattle(gm, HACKERS, ['Shroomguard', 'Paladin', 'Wizard']);
    hero(game, 0, 'Druid').statusEffects.poison = 3;
    hero(game, 1, 'Wizard').statusEffects.poison = 3;
    hackThenFocus('Shroomguard', 'Paladin');
    assert.equal(gm.useAbility('p0', 0, 'Paladin').success, true);
    assert.ok((hero(game, 0, 'Druid').statusEffects.poison || 0) < 3, "Hacker's Druid cleansed");
    assert.ok(hero(game, 1, 'Wizard').statusEffects.poison >= 3, 'its old teammate keeps its Poison');
  });

  test("Declare War makes Hacker's neighbours attack (C7, C12)", () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Diplomat', 'Warden']);
    hackThenFocus('Diplomat', 'Warden');
    const result = gm.useAbility('p0', 0, 'Warden');
    assert.equal(result.success, true);
    const attacks = result.results.filter(r => r.type === 'attack' && r.commandedBy === 'Diplomat');
    assert.deepEqual(attacks.map(a => a.attacker), ['Swordsman', 'Swordsman'], "Hacker's only neighbour attacks, twice");
    assert.ok(hero(game, 1, 'Warden').currentHP < 21);
    assert.equal(hero(game, 1, 'Paladin').currentHP, 19, "its old neighbour doesn't attack");
  });

  test('a stolen Timekeeper orders a Hacker teammate, and refuses Hacker and a Silenced teammate', () => {
    const game = startBattle(gm, HACKERS, ['Timekeeper', 'Paladin', 'Warden']);
    hackThenFocus('Timekeeper', 'Paladin');

    const refusedHacker = gm.useAbility('p0', 0, 'Paladin', 'Hacker');
    assert.equal(refusedHacker.success, false);
    assert.equal(refusedHacker.error, "Hacker can't be ordered to Hack");

    hero(game, 0, 'Druid').statusEffects.silenced = { active: true, duration: 1 };
    const refusedSilenced = gm.useAbility('p0', 0, 'Paladin', 'Druid');
    assert.equal(refusedSilenced.success, false);
    assert.match(refusedSilenced.error, /silenced/);

    const ordered = gm.useAbility('p0', 0, 'Paladin', 'Swordsman');
    assert.equal(ordered.success, true);
    assert.ok(hero(game, 1, 'Paladin').currentHP < 19, "Swordsman's Colossal Strike hit Paladin");

    const blocks = gm.chronoShiftBlocks(game, { ...gm.getCurrentTurnInfo(game), hero: hero(game, 1, 'Timekeeper') });
    assert.ok(blocks.some(b => b.name === 'Hacker' && b.label === "Can't be ordered"));
  });

  test('chronoShiftRefusal accepts Hacker outside control, refuses it inside control (C13 as changed 2026-12-02)', () => {
    const game = startBattle(gm, ['Timekeeper', 'Hacker', 'Druid'], ['Paladin', 'Wizard', 'Warden']);
    const refusal = gm.chronoShiftRefusal(hero(game, 0, 'Hacker'), hero(game, 1, 'Paladin'), null, game);
    assert.equal(refusal, null, 'Chrono Shift may order Hacker to Hack');
    game.control = { hackerSide: 0, hackerSlot: 1, heroSide: 1, heroSlot: 1, saved: {} };
    const nested = gm.chronoShiftRefusal(hero(game, 0, 'Hacker'), hero(game, 1, 'Paladin'), null, game);
    assert.deepEqual(nested, { error: "Hacker can't be ordered to Hack", label: "Can't be ordered" });
    game.control = null;
  });
});

describe('the old team reacts to it (C8)', () => {
  test('Monk Deflects it', () => {
    const game = startBattle(gm, HACKERS, ['Monk', 'Paladin', 'Wizard']);
    const paladin = hero(game, 1, 'Paladin');
    hackThenFocus('Paladin', 'Wizard');
    setD20(6); // 6 + 1 hits Wizard (Defense 5) but is under Monk's Defense 9
    const result = gm.basicAttack('p0', 'Wizard');
    assert.equal(result.success, true);
    assert.equal(result.monkDeflected, true);
    assert.ok(paladin.currentHP < 19, 'the counter hit the stolen Paladin');
  });

  test('a stolen Monk does not Deflect for its old team', () => {
    const game = startBattle(gm, HACKERS, ['Monk', 'Paladin', 'Wizard']);
    hackThenFocus('Monk', 'Wizard');
    setD20(4);
    const result = gm.basicAttack('p0', 'Wizard');
    assert.equal(result.success, true);
    assert.equal(result.monkDeflected, false);
    assert.equal(game.players[1].monkDeflectUsed, false);
  });

  test("Warden's Retaliation hits it after a miss", () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Warden', 'Wizard']);
    const paladin = hero(game, 1, 'Paladin');
    hackThenFocus('Paladin', 'Warden');
    setD20(2);
    assert.equal(gm.basicAttack('p0', 'Warden').hit, false);
    assert.ok(paladin.currentHP < 19, 'Retaliation hit the stolen Paladin');
  });

  test("Anti-Magic Field gives its ability disadvantage against Silencer", () => {
    startBattle(gm, HACKERS, ['Paladin', 'Silencer', 'Wizard']);
    hackThenFocus('Paladin', 'Silencer');
    const result = gm.useAbility('p0', 0, 'Silencer');
    assert.equal(result.success, true);
    assert.equal(comprehensive(result).advantageInfo?.type, 'disadvantage');
  });

  test('Ninja Vanishes after it damages Ninja', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Ninja', 'Wizard']);
    hackThenFocus('Paladin', 'Ninja');
    assert.equal(gm.basicAttack('p0', 'Ninja').hit, true);
    assert.ok(hero(game, 1, 'Ninja').statusEffects.untargetable, 'Vanished');
  });
});

describe('taunts under control', () => {
  test('a taunt on the stolen hero is ignored, and still there afterwards (rule 15)', () => {
    const game = startBattle(gm, ['Hacker', 'Warden', 'Druid'], ['Paladin', 'Wizard', 'Cleric']);
    const paladin = hero(game, 1, 'Paladin');
    paladin.statusEffects.taunt = { target: 'Warden', duration: 1, appliedBy: 'Warden', source: 'Compel Duel' };
    hackThenFocus('Paladin', 'Wizard');
    assert.equal(game.players[0].selectedTarget, 'Wizard');
    assert.equal(gm.basicAttack('p0', 'Wizard').success, true);
    assert.equal(gm.useAbility('p0', 0, 'Wizard').success, true);
    assert.equal(paladin.statusEffects.taunt?.target, 'Warden', 'the taunt stays for its own next turn');
  });

  test("a controlled Warden's Compel Duel deals damage but sets no Taunt (rule 25)", () => {
    const game = startBattle(gm, HACKERS, ['Warden', 'Paladin', 'Druid']);
    const paladin = hero(game, 1, 'Paladin');
    hackThenFocus('Warden', 'Paladin');
    assert.equal(gm.useAbility('p0', 0, 'Paladin').success, true);
    assert.ok(paladin.currentHP < 19);
    assert.ok(!paladin.statusEffects.taunt, 'no taunt');
  });

  test("a controlled Mech's Charged Fist sets no Taunt on either target (rule 25)", () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Mech', 'Warden']);
    hackThenFocus('Mech', 'Warden');
    assert.equal(gm.useAbility('p0', 0, 'Warden').success, true);
    assert.ok(!hero(game, 1, 'Warden').statusEffects.taunt);
    assert.ok(!hero(game, 1, 'Paladin').statusEffects.taunt);
  });

  test("Paladin's Shield of Faith queues nothing on a controlled attacker (rule 25)", () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Druid', 'Warden']);
    hackThenFocus('Warden', 'Druid');
    const hit = gm.basicAttack('p0', 'Druid');
    assert.equal(hit.hit, true);
    assert.ok(hit.damage > 0);
    assert.equal((game.pendingTaunts || []).length, 0);
  });
});

describe('where it stands (C7)', () => {
  test("Haste comes from Hacker's neighbours", () => {
    startBattle(gm, ['Hacker', 'Timekeeper', 'Druid'], ['Paladin', 'Wizard', 'Warden']);
    hackThenFocus('Paladin', 'Wizard');
    const result = gm.useAbility('p0', 0, 'Wizard');
    assert.equal(result.success, true);
    assert.equal(comprehensive(result).advantageInfo?.type, 'advantage');
  });

  test("its old neighbour's Haste no longer reaches it", () => {
    startBattle(gm, HACKERS, ['Paladin', 'Timekeeper', 'Wizard']);
    hackThenFocus('Paladin', 'Wizard');
    const result = gm.useAbility('p0', 0, 'Wizard');
    assert.equal(result.success, true);
    assert.ok(!comprehensive(result).advantageInfo);
  });
});

describe('marks', () => {
  test('a stolen Arcane Archer marks what it hits, its next hit gets the bonus, then the mark goes', () => {
    const game = startBattle(gm, HACKERS, ['Arcane Archer', 'Paladin', 'Warden']);
    const archer = hero(game, 1, 'Arcane Archer');
    const paladin = hero(game, 1, 'Paladin');
    archer.currentHP -= 1; // (once kept Far Shot's full-HP bonus out; harmless for Volley)
    archer.damagedEnemies = ['Druid'];
    archer.damagedEnemyIds = [hero(game, 0, 'Druid').id]; // its own mark, from its own turn
    hackThenFocus('Arcane Archer', 'Paladin');
    const hit = gm.basicAttack('p0', 'Paladin');
    assert.equal(hit.hit, true);
    assert.equal(hit.damageRoll.length, 1, 'no bonus on the first hit');
    assert.equal(gm.hasArcaneMark(archer, paladin), true, 'marked');
    const shot = gm.useAbility('p0', 0, 'Paladin');
    assert.equal(shot.results.find(r => r.type === 'damage').damageRoll.length, 2, '1D4 and the Arcane Arrows 1D4');
    assert.ok(!game.control, 'control ended');
    assert.equal(gm.hasArcaneMark(archer, paladin), false, 'the mark is gone');
    assert.deepEqual(archer.damagedEnemies, ['Druid'], 'its own marks stay');
    assert.deepEqual(archer.damagedEnemyIds, [hero(game, 0, 'Druid').id]);
  });

  test('a stolen Arcane Archer sent back early leaves no mark', () => {
    const game = startBattle(gm, HACKERS, ['Arcane Archer', 'Paladin', 'Warden']);
    hackThenFocus('Arcane Archer', 'Paladin');
    assert.equal(gm.basicAttack('p0', 'Paladin').hit, true);
    assert.equal(gm.returnControl('p0').success, true);
    assert.equal(gm.hasArcaneMark(hero(game, 1, 'Arcane Archer'), hero(game, 1, 'Paladin')), false);
  });

  test('Arcane marks are kept by id: a mirror hero of the same name gets no bonus', () => {
    const game = startBattle(gm, ['Arcane Archer', 'Druid', 'Swordsman'], ['Paladin', 'Druid', 'Warden']);
    const archer = hero(game, 0, 'Arcane Archer');
    select(gm, 'p0', 'Druid');
    assert.equal(gm.basicAttack('p0', 'Druid').hit, true);
    assert.deepEqual(archer.damagedEnemyIds, [heroAt(game, 1, 1).id]);
    assert.equal(gm.hasArcaneMark(archer, heroAt(game, 1, 1)), true);
    assert.equal(gm.hasArcaneMark(archer, heroAt(game, 0, 1)), false, 'its own Druid is not marked');
  });

  test('Cavalier marks on its own teammates are cleared when it dies', () => {
    const game = startBattle(gm, HACKERS, ['Cavalier', 'Paladin', 'Warden']);
    const cavalier = hero(game, 1, 'Cavalier');
    const paladin = hero(game, 1, 'Paladin');
    hackThenFocus('Cavalier', 'Paladin');
    assert.equal(gm.basicAttack('p0', 'Paladin').hit, true);
    assert.equal(paladin.statusEffects.rideDownDebuff?.sourceId, cavalier.id);
    cavalier.currentHP = 0;
    gm.updatePassiveEffectsOnDeath(game, cavalier, null, 'damage');
    assert.ok(!paladin.statusEffects.rideDownDebuff, 'mark cleared');
  });
});

describe('mid-action death (Review Focus 4)', () => {
  test("a controlled Wizard's Fireball kills Bomber, the Explosion kills the Wizard, the rest still resolves", () => {
    const game = startBattle(gm, HACKERS, ['Bomber', 'Wizard', 'Paladin']);
    const wizard = hero(game, 1, 'Wizard');
    hero(game, 1, 'Bomber').currentHP = 1;
    wizard.currentHP = 1;
    wizard.specialLost = { by: 'test', special: 'Arcane Shield' }; // no Arcane Shield to block the Explosion
    hackThenFocus('Wizard', 'Paladin');
    const result = gm.useAbility('p0', 0, 'Paladin');
    assert.equal(result.success, true);
    assert.ok(hero(game, 1, 'Bomber').currentHP <= 0);
    assert.ok(wizard.currentHP <= 0, 'the Explosion hit the stolen Wizard');
    assert.ok(hero(game, 1, 'Paladin').currentHP < 19, 'Paladin still took its hit');
    assert.ok(!game.control);
    assert.equal(result.controlEffects.length, 1, 'control ended once');
    assert.equal(result.controlEffects[0].reason, 'hero_fell');
    assert.equal(game.currentPlayerTurn, 0, "still Hacker's turn");
    assert.equal(gm.getCurrentTurnInfo(game).hero.name, 'Hacker');
  });
});

describe('mirror (Review Focus 3)', () => {
  test('a stolen Diplomat in a Diplomat-Paladin-Hacker mirror orders the right side', () => {
    const team = ['Hacker', 'Diplomat', 'Paladin'];
    const game = startBattle(gm, team, team);
    const theirDiplomat = heroAt(game, 1, 1);
    const theirPaladin = heroAt(game, 1, 2);
    const myPaladin = heroAt(game, 0, 2);
    hackThenFocus('Diplomat', 'Paladin');
    assert.equal(gm.getActingHero(game, gm.getCurrentTurnInfo(game)), theirDiplomat);
    const result = gm.useAbility('p0', 0, 'Paladin');
    assert.equal(result.success, true);
    // Hacker's slot 0 has one neighbour: p0's own Diplomat attacks p1's Paladin, twice (balance round 3: a lone adjacent ally attacks twice)
    const attacks = result.results.filter(r => r.type === 'attack');
    assert.equal(attacks.length, 2);
    assert.ok(theirPaladin.currentHP < 19);
    assert.equal(myPaladin.currentHP, 19);
    assert.equal(heroAt(game, 1, 0).currentHP, 14, "p1's Hacker untouched");
    assert.equal(gm.sideOf(game, theirDiplomat), 0);
    assert.equal(gm.sideOf(game, heroAt(game, 0, 1)), 0);
    assert.equal(gm.getOwnerForRules(game, theirPaladin), game.players[1]);
  });
});
