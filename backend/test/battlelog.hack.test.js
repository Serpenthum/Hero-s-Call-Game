// The battle log for Hacker: Hack, actions made under control, control returns and System Failure, built from
// scripted battles (plan 2026-11-29-hacker.md, Task 8; spec 2026-11-29-hacker-design.md, "Battle log lines").
// Hacker is still switched off in heros.json; startBattle builds teams from gm.allHeroes, which includes him.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice, select } = require('./support/battle');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const HACKERS = ['Hacker', 'Swordsman', 'Druid'];
const HACKER = { name: 'Hacker', side: 0, slot: 0 };
const hack = target => { select(gm, 'p0', target); return gm.useAbility('p0', 0, target); };
const place = (name, side, slot) => ({ name, side, slot });
// The entries an action added to the log
const added = (game, run) => { const n = (game.log || []).length; run(); return game.log.slice(n); };
const allReactions = game => (game.log || []).flatMap(e => e.reactions || []);

describe('Hack', () => {
  test('a Hack hit: actor Hacker, action Hack, a hit row with the roll and a Hacked chip', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    const entries = added(game, () => hack('Paladin'));
    const entry = entries.find(e => e.action === 'Hack' && e.kind === 'ability');
    assert.ok(entry);
    assert.deepEqual(entry.actor, HACKER);
    assert.equal(entry.controlledBy, undefined, 'Hack itself is Hacker\'s own action');
    assert.equal(entry.rows.length, 1);
    const row = entry.rows[0];
    assert.deepEqual(row.target, place('Paladin', 1, 0));
    assert.equal(row.outcome, 'hit');
    assert.equal(row.amount, null);
    assert.equal(row.roll.d20, 15);
    assert.equal(row.roll.total, 18);
    assert.ok(row.chips.some(c => c.text === 'Hacked' && c.tone === 'bad'));
  });

  test('a Hack miss: the same entry, a miss row, no chip', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    setD20(1);
    const entries = added(game, () => hack('Paladin'));
    const entry = entries.find(e => e.action === 'Hack' && e.kind === 'ability');
    assert.equal(entry.rows[0].outcome, 'miss');
    assert.ok(!entry.rows[0].chips.some(c => c.text === 'Hacked'));
    assert.ok(!entries.some(e => e.note === 'back with its team'), 'no control, nothing comes back');
  });
});

describe('actions under control', () => {
  test('an attack under control: actor the stolen hero at its own seat, note "hacked by Hacker", controlledBy', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hack('Paladin');
    select(gm, 'p0', 'Cleric');
    const entries = added(game, () => gm.basicAttack('p0', 'Cleric'));
    const entry = entries.find(e => e.action === 'Attack');
    assert.deepEqual(entry.actor, place('Paladin', 1, 0));
    assert.equal(entry.note, 'hacked by Hacker');
    assert.deepEqual(entry.controlledBy, HACKER);
    assert.deepEqual(entry.rows[0].target, place('Cleric', 1, 1), 'the row is on its old team');
    assert.ok(entry.rows[0].amount < 0);
  });

  test('auto-return: the ability under control, then "back with its team"', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hack('Paladin');
    select(gm, 'p0', 'Cleric');
    gm.basicAttack('p0', 'Cleric');
    const entries = added(game, () => gm.useAbility('p0', 0, 'Cleric'));
    const smite = entries.find(e => e.action === 'Divine Smite');
    assert.deepEqual(smite.controlledBy, HACKER);
    assert.equal(smite.note, 'hacked by Hacker');
    const back = entries[entries.length - 1];
    assert.deepEqual(back.actor, place('Paladin', 1, 0));
    assert.equal(back.action, 'Hack');
    assert.equal(back.kind, 'effect');
    assert.equal(back.note, 'back with its team');
    assert.equal(back.controlledBy, undefined);
    assert.ok(!entries.some(e => e.note === "hacked, but can't act"));
  });

  test('Return control writes the return line', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Mech', 'Warden']);
    hack('Mech');
    const entries = added(game, () => gm.returnControl('p0'));
    assert.equal(entries.length, 1);
    assert.deepEqual(entries[0].actor, place('Mech', 1, 1));
    assert.equal(entries[0].note, 'back with its team');
    assert.equal(entries[0].kind, 'effect');
  });

  test("hacked but can't act: the Hack, then \"hacked, but can't act\", then the return line", () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Cleric', 'Warden']);
    hero(game, 1, 'Cleric').currentHP = 0;
    hero(game, 1, 'Warden').currentHP = 0;
    const entries = added(game, () => hack('Paladin'));
    assert.deepEqual(entries.map(e => [e.action, e.kind, e.note]), [
      ['Hack', 'ability', null],
      ['Hack', 'effect', "hacked, but can't act"],
      ['Hack', 'effect', 'back with its team']
    ]);
    assert.deepEqual(entries[1].actor, place('Paladin', 1, 0));
  });

  test('End Turn during control: the return line in the turn change', () => {
    const game = startBattle(gm, HACKERS, ['Paladin', 'Mech', 'Warden']);
    hack('Mech');
    const entries = added(game, () => gm.endTurn('p0'));
    const back = entries.find(e => e.note === 'back with its team');
    assert.ok(back);
    assert.deepEqual(back.actor, place('Mech', 1, 1));
  });

  test('the stolen hero falls: its fall shows, no return line', () => {
    const game = startBattle(gm, HACKERS, ['Barbarian', 'Paladin', 'Warden']);
    hero(game, 1, 'Barbarian').currentHP = 1;
    hack('Barbarian');
    select(gm, 'p0', 'Warden');
    const entries = added(game, () => gm.useAbility('p0', 0, 'Warden'));
    assert.ok(!entries.some(e => e.note === 'back with its team'));
    assert.ok(entries.some(e => (e.falls || []).some(f => f.side === 1 && f.slot === 0)), 'the Barbarian fell');
  });

  test("mirror: the old team's Retaliation hits the stolen hero at its own seat", () => {
    const game = startBattle(gm, ['Hacker', 'Fighter', 'Druid'], ['Fighter', 'Warden', 'Cleric']);
    hack('Fighter');
    assert.ok(game.control, 'precondition');
    select(gm, 'p0', 'Warden');
    setD20(2); // misses Warden's Defense 11
    const entries = added(game, () => gm.basicAttack('p0', 'Warden'));
    const retaliation = entries.flatMap(e => e.reactions).find(r => r.action === 'Retaliation');
    assert.ok(retaliation, 'precondition: Warden retaliated');
    assert.deepEqual(retaliation.actor, place('Warden', 1, 1));
    assert.deepEqual(retaliation.rows[0].target, place('Fighter', 1, 0), 'not the Fighter on Hacker\'s team');
  });
});

describe('System Failure', () => {
  test('a reaction on the killing entry: actor Hacker, "<killer> lost <special>", Special lost on the killer', () => {
    const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Hacker', 'Wizard', 'Warden']);
    hero(game, 1, 'Hacker').currentHP = 1;
    select(gm, 'p0', 'Hacker');
    let result;
    const entries = added(game, () => { result = gm.basicAttack('p0', 'Hacker'); });
    const attack = entries.find(e => e.action === 'Attack');
    const failure = attack.reactions.find(r => r.action === 'System Failure');
    assert.ok(failure);
    assert.deepEqual(failure.actor, place('Hacker', 1, 0));
    assert.equal(failure.text, 'Fighter lost Desperate Blows');
    assert.equal(failure.rows.length, 1);
    assert.deepEqual(failure.rows[0].target, place('Fighter', 0, 0));
    assert.deepEqual(failure.rows[0].chips, [{ text: 'Special lost', tone: 'bad' }]);
    // What is sent on names places, not hero objects
    const item = result.deathTriggerEffects.find(e => e.type === 'system_failure');
    assert.deepEqual(item, { type: 'system_failure', hacker: place('Hacker', 1, 0), killer: place('Fighter', 0, 0), special: 'Desperate Blows' });
  });

  test('Hacker falls to Poison: nothing extra', () => {
    const game = startBattle(gm, ['Hacker', 'Wizard', 'Warden'], ['Fighter', 'Cleric', 'Monk']);
    const hacker = hero(game, 0, 'Hacker');
    hacker.currentHP = 1;
    hacker.statusEffects.poison = 3;
    gm.endTurn('p0');
    assert.equal(hacker.currentHP, 0, 'precondition');
    assert.ok(!allReactions(game).some(r => r.action === 'System Failure'));
    assert.ok(!game.log.some(e => e.action === 'System Failure'));
  });

  test('a death trigger is reported once: a kill by an ability is not shown again on the next action', () => {
    const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Hacker', 'Wizard', 'Warden']);
    hero(game, 1, 'Hacker').currentHP = 1;
    select(gm, 'p0', 'Hacker');
    const cleave = gm.useAbility('p0', 0, 'Hacker');
    assert.equal(cleave.success, true);
    assert.equal(hero(game, 1, 'Hacker').currentHP, 0, 'precondition');
    assert.equal(allReactions(game).filter(r => r.action === 'System Failure').length, 1);
    gm.endTurn('p0');
    // p1's Wizard acts next (the Hacker is down)
    const info = gm.getCurrentTurnInfo(game);
    assert.equal(info.player.id, 'p1');
    select(gm, 'p1', 'Fighter');
    const next = gm.basicAttack('p1', 'Fighter');
    assert.equal(next.success, true);
    assert.ok(!(next.deathTriggerEffects || []).some(e => e.type === 'system_failure'), 'not reported again');
    assert.equal(allReactions(game).filter(r => r.action === 'System Failure').length, 1);
    assert.deepEqual(game.deathTriggerEffects, []);
  });
});

describe('no Hacker in the match', () => {
  test('entries carry no controlledBy and no Hack lines', () => {
    const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Paladin', 'Wizard', 'Warden']);
    select(gm, 'p0', 'Paladin');
    gm.basicAttack('p0', 'Paladin');
    gm.endTurn('p0');
    assert.ok(game.log.length > 0);
    assert.ok(game.log.every(e => !('controlledBy' in e)));
    assert.ok(game.log.every(e => !/hacked|back with its team/.test(e.note || '')));
  });
});

// Spec 2026-12-02-chrono-shift-hack-design.md: a Hack ordered by Timekeeper's Chrono Shift logs like Hacker's own
describe('Hack ordered by Chrono Shift', () => {
  const KEEPERS = ['Timekeeper', 'Hacker', 'Druid'];
  const ordered = target => { select(gm, 'p0', target); return gm.useAbility('p0', 0, target, 'Hacker'); };

  test("a hit: Hacker's Hack entry, ordered by Timekeeper, a hit row with a Hacked chip; actions under control carry controlledBy", () => {
    const game = startBattle(gm, KEEPERS, ['Paladin', 'Cleric', 'Warden']);
    setD20(20);
    const entries = added(game, () => ordered('Paladin'));
    const entry = entries.find(e => e.action === 'Hack' && e.kind === 'ability');
    assert.ok(entry);
    assert.deepEqual(entry.actor, place('Hacker', 0, 1));
    assert.equal(entry.note, 'ordered by Timekeeper');
    const row = entry.rows.find(r => r.target.name === 'Paladin');
    assert.equal(row.outcome, 'hit');
    assert.ok(row.chips.some(c => c.text === 'Hacked' && c.tone === 'bad'));

    select(gm, 'p0', 'Cleric');
    const attack = added(game, () => gm.basicAttack('p0', 'Cleric')).find(e => e.kind === 'attack');
    assert.deepEqual(attack.actor, place('Paladin', 1, 0));
    assert.deepEqual(attack.controlledBy, place('Hacker', 0, 1), "credit goes to Hacker's side (rule 23)");
    const back = added(game, () => gm.returnControl('p0'));
    assert.ok(back.some(e => e.action === 'Hack' && e.note === 'back with its team'));
  });

  test('a miss: a miss row, no chip, nothing comes back', () => {
    const game = startBattle(gm, KEEPERS, ['Paladin', 'Cleric', 'Warden']);
    setD20(1);
    const entries = added(game, () => ordered('Paladin'));
    const entry = entries.find(e => e.action === 'Hack' && e.kind === 'ability');
    const row = entry.rows.find(r => r.target.name === 'Paladin');
    assert.equal(row.outcome, 'miss');
    assert.ok(!row.chips.some(c => c.text === 'Hacked'));
    assert.ok(!entries.some(e => e.note === 'back with its team'));
  });
});
