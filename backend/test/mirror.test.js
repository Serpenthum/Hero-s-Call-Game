// Both players can field the same hero (Random mode mirrors, Survival, Gauntlet).
// Effects must stay on the correct side of the board instead of matching on hero name.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  makeManager, startBattle, hero, setD20, setRandom, resetDice, select
} = require('./support/battle');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const kill = (game, h, killer = null) => {
  h.currentHP = 0;
  gm.updatePassiveEffectsOnDeath(game, h, killer, 'damage');
};

describe('Silencer Anti-Magic Field', () => {
  test('applies when a Silencer targets the enemy Silencer', () => {
    const game = startBattle(gm, ['Silencer', 'Fighter', 'Cleric'], ['Silencer', 'Wizard', 'Warden']);
    const result = gm.hasAdvantageDisadvantage(hero(game, 0, 'Silencer'), hero(game, 1, 'Silencer'), true, game);
    assert.equal(result.disadvantage, true);
  });
});

describe('Monk Deflect', () => {
  test('the enemy Monk can deflect an attack made by a Monk', () => {
    const game = startBattle(gm, ['Monk', 'Fighter', 'Cleric'], ['Monk', 'Wizard', 'Warden']);
    setD20(4); // 4 + 2 = 6: hits Wizard (AC 5) but is below Defense 9
    select(gm, 'p0', 'Wizard');
    gm.basicAttack('p0', 'Wizard');
    assert.equal(hero(game, 1, 'Wizard').currentHP, 15);
    assert.equal(game.players[1].monkDeflectUsed, true);
    assert.equal(game.players[0].monkDeflectUsed, false);
  });
});

describe('aura removal on death', () => {
  test("killing one Reaper only removes that Reaper's aura", () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Cleric'], ['Reaper', 'Wizard', 'Warden']);
    assert.equal(hero(game, 0, 'Fighter').modifiedDefense, 7, 'precondition: enemy Reaper aura');
    kill(game, hero(game, 0, 'Reaper'));
    assert.equal(hero(game, 0, 'Fighter').modifiedDefense, 7, 'the surviving enemy Reaper still debuffs');
    assert.equal(hero(game, 1, 'Wizard').modifiedDefense, 5, 'the dead Reaper no longer debuffs');
  });

  test("a Dual Defender's death only ends its own team's Defense sharing", () => {
    const game = startBattle(gm, ['Dual Defender', 'Fighter', 'Cleric'], ['Dual Defender', 'Wizard', 'Warden']);
    assert.ok(hero(game, 1, 'Wizard').sharedDefense, 'precondition');
    kill(game, hero(game, 0, 'Dual Defender'));
    assert.ok(hero(game, 1, 'Wizard').sharedDefense, 'enemy sharing is untouched');
    assert.equal(hero(game, 0, 'Fighter').sharedDefense, undefined);
  });
});

describe('taunt', () => {
  test('forces targeting of the enemy taunter even when the same-named ally is dead', () => {
    const game = startBattle(gm, ['Fighter', 'Warden', 'Cleric'], ['Warden', 'Wizard', 'Silencer']);
    hero(game, 0, 'Warden').currentHP = 0;
    hero(game, 0, 'Fighter').statusEffects.taunt = { target: 'Warden', duration: 1, appliedBy: 'Warden', source: 'Warden' };
    const result = gm.selectTarget('p0', 'Wizard');
    assert.equal(result.forced, true);
    assert.equal(result.selectedTarget, 'Warden');
  });

  test("an ally's death does not clear a taunt applied by the same-named enemy", () => {
    const game = startBattle(gm, ['Fighter', 'Warden', 'Cleric'], ['Warden', 'Wizard', 'Silencer']);
    hero(game, 0, 'Fighter').statusEffects.taunt = { target: 'Warden', duration: 1, appliedBy: 'Warden', source: 'Warden' };
    kill(game, hero(game, 0, 'Warden'));
    assert.ok(hero(game, 0, 'Fighter').statusEffects.taunt);
    kill(game, hero(game, 1, 'Warden'));
    assert.ok(!hero(game, 0, 'Fighter').statusEffects.taunt, "the taunter's own death clears it");
  });

  test('Paladin Shield of Faith finds the right attacker when both sides have the same heroes', () => {
    const game = startBattle(gm, ['Fighter', 'Paladin', 'Cleric'], ['Fighter', 'Paladin', 'Cleric']);
    gm.checkPaladinShieldOfFaith(game, hero(game, 0, 'Fighter'), hero(game, 1, 'Fighter'), 3);
    assert.equal(game.pendingTaunts.length, 1);
    assert.equal(game.pendingTaunts[0].targetPlayerIndex, 0);
    assert.equal(game.pendingTaunts[0].tauntTarget, 'Paladin');
  });
});

describe('timed effects keep their owner', () => {
  test("another Ranger's turn does not expire the first Ranger's Defense debuff", () => {
    const game = startBattle(gm, ['Ranger', 'Fighter', 'Cleric'], ['Ranger', 'Wizard', 'Warden']);
    select(gm, 'p0', 'Wizard');
    gm.useAbility('p0', 0, 'Wizard');
    const wizard = hero(game, 1, 'Wizard');
    assert.equal(wizard.statusEffects.statModifiers.Defense, -1, 'precondition');
    gm.processCasterDurationEffects(game, hero(game, 1, 'Ranger'));
    assert.equal(wizard.statusEffects.statModifiers.Defense, -1);
    gm.processCasterDurationEffects(game, hero(game, 0, 'Ranger'));
    assert.equal(wizard.statusEffects.statModifiers.Defense, undefined);
  });

  test("an enemy Hoarder's turn does not end the Bribe cast by the other Hoarder", () => {
    const game = startBattle(gm, ['Hoarder', 'Fighter', 'Cleric'], ['Hoarder', 'Wizard', 'Warden']);
    select(gm, 'p0', 'Wizard');
    gm.useAbility('p0', 0, 'Wizard');
    const wizard = hero(game, 1, 'Wizard');
    assert.ok(wizard.statusEffects.cannotTargetWithAbility, 'precondition');
    gm.processTurnStartEffects(game, hero(game, 1, 'Hoarder'), game.players[1]);
    assert.ok(wizard.statusEffects.cannotTargetWithAbility);
    gm.processTurnStartEffects(game, hero(game, 0, 'Hoarder'), game.players[0]);
    assert.ok(!wizard.statusEffects.cannotTargetWithAbility);
  });

  test("Cavalier's Ride Down outlives an enemy Cavalier but not its own", () => {
    const game = startBattle(gm, ['Cavalier', 'Fighter', 'Cleric'], ['Cavalier', 'Wizard', 'Warden']);
    select(gm, 'p0', 'Wizard');
    gm.basicAttack('p0', 'Wizard');
    const wizard = hero(game, 1, 'Wizard');
    assert.ok(wizard.statusEffects.rideDownDebuff, 'precondition');
    kill(game, hero(game, 1, 'Cavalier'));
    assert.ok(wizard.statusEffects.rideDownDebuff);
    kill(game, hero(game, 0, 'Cavalier'));
    assert.ok(!wizard.statusEffects.rideDownDebuff);
  });
});

describe('Timekeeper', () => {
  test('commands its own Fighter, not the enemy Fighter', () => {
    const game = startBattle(gm, ['Fighter', 'Wizard', 'Cleric'], ['Timekeeper', 'Fighter', 'Cleric'], { firstPlayer: 1 });
    hero(game, 0, 'Fighter').modifiedAccuracy = '-20'; // the wrong Fighter could never hit
    select(gm, 'p1', 'Wizard');
    gm.useAbility('p1', 0, 'Wizard', 'Fighter');
    assert.ok(hero(game, 0, 'Wizard').currentHP < 15, 'the commanded Fighter (accuracy +2) hit the Wizard');
  });
});

describe('Barbarian Break the Line', () => {
  const taunted = hero_ => {
    hero_.statusEffects.taunt = { target: 'Warden', duration: 1, appliedBy: 'Warden', source: 'Compel Duel' };
  };

  test('can choose any target while taunted', () => {
    const game = startBattle(gm, ['Barbarian', 'Fighter', 'Cleric'], ['Warden', 'Wizard', 'Silencer']);
    taunted(hero(game, 0, 'Barbarian'));
    const result = gm.selectTarget('p0', 'Wizard');
    assert.equal(result.success, true);
    assert.equal(result.forced, false);
    assert.equal(result.selectedTarget, 'Wizard');
    assert.equal(gm.basicAttack('p0', 'Wizard').success, true);
    assert.ok(hero(game, 1, 'Wizard').currentHP < 15);
  });

  test('other heroes are still forced onto the taunter', () => {
    const game = startBattle(gm, ['Fighter', 'Barbarian', 'Cleric'], ['Warden', 'Wizard', 'Silencer']);
    taunted(hero(game, 0, 'Fighter'));
    const result = gm.selectTarget('p0', 'Wizard');
    assert.equal(result.forced, true);
    assert.equal(result.selectedTarget, 'Warden');
  });
});

describe('Diplomat Declare War', () => {
  const declareWar = () => {
    const game = startBattle(gm, ['Diplomat', 'Fighter', 'Cleric'], ['Warden', 'Wizard', 'Silencer']);
    return game;
  };
  const run = () => {
    select(gm, 'p0', 'Wizard');
    return gm.useAbility('p0', 0, 'Wizard');
  };

  test('an unaffected ally attacks', () => {
    const game = declareWar();
    run();
    assert.ok(hero(game, 1, 'Wizard').currentHP < 15);
  });

  test('a disarmed ally (Dual Defender Shield Bash) is not commanded to attack', () => {
    const game = declareWar();
    hero(game, 0, 'Fighter').statusEffects.disableAttack = { active: true, duration: 1 };
    const result = run();
    assert.equal(hero(game, 1, 'Wizard').currentHP, 15);
    assert.ok(result.results.some(r => r.type === 'attack_prevented' && r.message === 'Fighter is disarmed and cannot attack'));
  });

  test('an ally with the stun status is not commanded to attack', () => {
    const game = declareWar();
    hero(game, 0, 'Fighter').statusEffects.stun = { active: true, duration: 1 };
    const result = run();
    assert.equal(hero(game, 1, 'Wizard').currentHP, 15);
    assert.ok(result.results.some(r => r.type === 'attack_prevented' && r.message === 'Fighter is stunned and cannot attack'));
  });
});

describe('the battle log credits the side that reacted', () => {
  const last = game => game.log[game.log.length - 1];
  const reaction = (entry, name) => entry.reactions.find(r => r.action === name);
  const lastOf = (game, action) => [...game.log].reverse().find(e => e.action === action);

  test('in a Monk mirror, Deflect belongs to the defending Monk', () => {
    const game = startBattle(gm, ['Monk', 'Fighter', 'Cleric'], ['Monk', 'Wizard', 'Warden']);
    setD20(4); // 4 + 2 + 1 (Bless) = 7: hits Wizard (Defense 5) but is below the Monk's Defense 9
    select(gm, 'p0', 'Wizard');
    gm.basicAttack('p0', 'Wizard');
    const deflect = reaction(last(game), 'Deflect');
    assert.ok(deflect, 'precondition: the enemy Monk deflected');
    assert.equal(deflect.actor.side, 1);
  });

  test('in a Warden mirror, Retaliation belongs to the defending Warden', () => {
    const game = startBattle(gm, ['Warden', 'Fighter', 'Cleric'], ['Warden', 'Wizard', 'Cleric']);
    setD20(2); // a miss against Defense 11
    select(gm, 'p0', 'Warden');
    gm.basicAttack('p0', 'Warden');
    const bash = reaction(last(game), 'Retaliation');
    assert.ok(bash, 'precondition: the enemy Warden bashed');
    assert.equal(bash.actor.side, 1);
  });

  test('in a Paladin mirror, Shield of Faith belongs to the defending Paladin', () => {
    const game = startBattle(gm, ['Fighter', 'Paladin', 'Cleric'], ['Fighter', 'Paladin', 'Cleric']);
    select(gm, 'p0', 'Fighter');
    gm.basicAttack('p0', 'Fighter'); // hits the enemy Fighter, next to the enemy Paladin
    gm.endTurn('p0'); // the taunt lands at the end of the attacker's turn
    const faith = lastOf(game, 'Shield of Faith');
    assert.ok(faith, 'precondition: Shield of Faith taunted the attacker');
    assert.equal(faith.actor.side, 1);
  });

  test('in a Bomber mirror, Explosion belongs to the Bomber that fell', () => {
    const game = startBattle(gm, ['Bomber', 'Fighter', 'Cleric'], ['Bomber', 'Fighter', 'Cleric']);
    hero(game, 1, 'Bomber').currentHP = 1;
    select(gm, 'p0', 'Bomber');
    gm.basicAttack('p0', 'Bomber');
    assert.equal(hero(game, 1, 'Bomber').currentHP, 0, 'precondition: side 1 Bomber defeated by side 0');
    const boom = reaction(last(game), 'Explosion');
    assert.ok(boom, 'precondition: the Bomber exploded');
    assert.equal(boom.actor.side, 1);
  });

  test("in an Engineer mirror, Turret damage at the end of side 0's turn belongs to side 0", () => {
    const game = startBattle(gm, ['Engineer', 'Fighter', 'Cleric'], ['Engineer', 'Fighter', 'Cleric']);
    hero(game, 0, 'Engineer').statusEffects.turret_count = 1;
    gm.endTurn('p0');
    assert.equal(lastOf(game, 'Turret').actor.side, 0);
    // and the other way round: the enemy Engineer's own turn
    hero(game, 1, 'Engineer').statusEffects.turret_count = 1;
    gm.endTurn('p1');
    assert.equal(lastOf(game, 'Turret').actor.side, 1);
  });

  test("in a Medic mirror, Last Rites belongs to the Medic whose ally fell, and heals only its side", () => {
    const game = startBattle(gm, ['Medic', 'Fighter', 'Cleric'], ['Medic', 'Fighter', 'Cleric']);
    [0, 1].forEach(side => { hero(game, side, 'Fighter').currentHP = 5; });
    hero(game, 1, 'Cleric').currentHP = 1;
    select(gm, 'p0', 'Cleric');
    gm.basicAttack('p0', 'Cleric');
    const rites = reaction(last(game), 'Last Rites');
    assert.ok(rites, 'precondition: the enemy Cleric fell');
    assert.equal(rites.actor.side, 1);
    assert.ok(rites.rows.every(r => r.target.side === 1), 'every heal row is on side 1');
    assert.equal(hero(game, 1, 'Fighter').currentHP, 9, '1D6 at 0.5 is 4');
    assert.equal(hero(game, 0, 'Fighter').currentHP, 5, 'the other side is not healed');
    gm.endTurn('p0');
    hero(game, 0, 'Cleric').currentHP = 1;
    select(gm, 'p1', 'Cleric');
    gm.basicAttack('p1', 'Cleric');
    const back = reaction(last(game), 'Last Rites');
    assert.ok(back, 'precondition: side 0 Cleric fell');
    assert.equal(back.actor.side, 0);
    assert.equal(hero(game, 0, 'Fighter').currentHP, 9);
  });

  test("in a Druid mirror, Healing Word at the end of side 0's turn belongs to side 0", () => {
    const game = startBattle(gm, ['Druid', 'Fighter', 'Cleric'], ['Druid', 'Fighter', 'Cleric']);
    hero(game, 0, 'Fighter').currentHP = 5;
    gm.endTurn('p0');
    assert.equal(lastOf(game, 'Healing Word').actor.side, 0);
    hero(game, 1, 'Fighter').currentHP = 5;
    gm.endTurn('p1');
    assert.equal(lastOf(game, 'Healing Word').actor.side, 1);
  });
});
