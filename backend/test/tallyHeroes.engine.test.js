// Hero achievements counted from the log of a real battle: the real engine plays the turns, the real battle log
// records them, and the hero rules read that log. Side 1 often fields the same hero, which must get nothing.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { heroTally } = require('../tallyHeroes');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice } = require('./support/battle');

const FOES = ['Fighter', 'Swordsman', 'Brawler'];
let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const attack = (pid, target) => { gm.selectTarget(pid, target); return gm.basicAttack(pid, target); };
const ability = (pid, target, index = 0) => { gm.selectTarget(pid, target); return gm.useAbility(pid, index, target); };
const tally = game => {
  const teams = game.players.map(p => p.team.map(h => ({ name: h.name, hp: h.currentHP, maxHp: h.HP })));
  return [0, 1].map(side => heroTally({ log: game.log, teams, winnerSide: null, fullWin: false, turnsTaken: game.turnsTaken }, side));
};
const count = (out, name) => out.counters[`hero:${name}`] || 0;
const did = (out, name) => out.feats.includes(`h_${name.toLowerCase().replace(/ /g, '_')}`);

describe('hero achievements from a real battle', () => {
  // Poison Aura fires only while the hurt Shroomguard still stands, and Soul Harvest heals only when its one
  // target falls, so a Soul Harvest that defeats a Shroomguard has no aura in it
  test('real: Reaper heals to full by defeating a Shroomguard', () => {
    const game = startBattle(gm, ['Reaper', 'Fighter', 'Swordsman'], ['Shroomguard', 'Reaper', 'Brawler']);
    hero(game, 0, 'Reaper').currentHP = 5;
    hero(game, 1, 'Shroomguard').currentHP = 1;
    ability('p0', 'Shroomguard'); // 15 + 1 against Defense 5 (Aura of Dread): 5 damage
    assert.equal(hero(game, 1, 'Shroomguard').currentHP, 0, 'precondition: Soul Harvest defeated the Shroomguard');
    assert.equal(hero(game, 0, 'Reaper').currentHP, hero(game, 0, 'Reaper').HP, 'precondition: Reaper healed to full');
    const [mine, theirs] = tally(game);
    assert.equal(count(mine, 'Reaper'), 1);
    assert.equal(count(theirs, 'Reaper'), 0);
  });

  test("real: Warlock's Vitality Drain heal on a Shroomguard stays on the Warlock's entry", () => {
    const game = startBattle(gm, ['Warlock', 'Fighter', 'Swordsman'], ['Shroomguard', 'Warlock', 'Brawler']);
    hero(game, 0, 'Warlock').currentHP = 5;
    ability('p0', 'Shroomguard'); // 15 + 2 against Defense 6: 4 damage, the Shroomguard stands, its aura fires
    assert.equal(hero(game, 0, 'Warlock').currentHP, 9, 'precondition: the Warlock healed 4');
    const entry = game.log.find(e => e.action === 'Vitality Drain');
    assert.ok(entry.reactions.some(r => r.action === 'Poison Aura'), 'precondition: Poison Aura fired in the same action');
    const self = entry.rows.find(r => r.target.side === 0 && r.target.slot === 0);
    assert.equal(self.outcome, 'heal');
    assert.equal(self.amount, 4);
    const [mine, theirs] = tally(game);
    assert.equal(count(mine, 'Warlock'), 4);
    assert.equal(count(theirs, 'Warlock'), 0);
  });

  test("real: a Turret shot that Protective Gear stopped adds nothing to the Engineer's 10", () => {
    // Side 1's Engineer is the middle of three, so every shot (random 0.5) lands on it
    const game = startBattle(gm, ['Engineer', 'Fighter', 'Swordsman'], ['Fighter', 'Engineer', 'Brawler']);
    const mine = hero(game, 0, 'Engineer');
    const guard = hero(game, 1, 'Engineer');
    const volley = () => { mine.statusEffects.turret_count = 2; guard.statusEffects.turret_count = 2; };
    volley();
    gm.endTurn('p0'); // two shots of 3, both blocked
    gm.endTurn('p1');
    gm.endTurn('p0');
    gm.endTurn('p1'); // side 1's Engineer: its Turrets were all sacrificed, so it fires nothing
    gm.endTurn('p0');
    gm.endTurn('p1');
    volley();
    gm.endTurn('p0'); // two more blocked: 12 rolled in all
    assert.equal(guard.currentHP, guard.HP, 'precondition: no shot did any damage');
    const shots = game.log.filter(e => e.action === 'Turret');
    assert.equal(shots.length, 4);
    shots.forEach(shot => {
      assert.deepEqual(shot.actor, { name: 'Engineer', side: 0, slot: 0 });
      assert.deepEqual(shot.rows[0].target, { name: 'Engineer', side: 1, slot: 1 });
      assert.equal(shot.rows[0].outcome, 'blocked', 'a shot Protective Gear stopped reads as blocked');
      assert.equal(shot.rows[0].amount, 0);
      assert.equal(shot.rows[0].taken, 0);
    });
    const [side0, side1] = tally(game);
    assert.ok(!did(side0, 'Engineer'));
    assert.ok(!did(side1, 'Engineer'));
  });

  test('real: Dual Defender Disarms with Shield Bash', () => {
    const game = startBattle(gm, ['Dual Defender', 'Fighter', 'Swordsman'], ['Fighter', 'Dual Defender', 'Brawler']);
    ability('p0', 'Fighter'); // 15 + 1 against Defense 8
    assert.ok(hero(game, 1, 'Fighter').statusEffects.disableAttack.active, 'precondition: the Fighter is disarmed');
    const [mine, theirs] = tally(game);
    assert.equal(count(mine, 'Dual Defender'), 1);
    assert.equal(count(theirs, 'Dual Defender'), 0);
  });

  test('real: Silencer Silences with Silence', () => {
    const game = startBattle(gm, ['Silencer', 'Fighter', 'Swordsman'], ['Fighter', 'Silencer', 'Brawler']);
    ability('p0', 'Fighter'); // 15 + 2 against Defense 8
    assert.ok(hero(game, 1, 'Fighter').statusEffects.silenced.active, 'precondition: the Fighter is silenced');
    const [mine, theirs] = tally(game);
    assert.equal(count(mine, 'Silencer'), 1);
    assert.equal(count(theirs, 'Silencer'), 0);
  });

  test('real: Elementalist hits 2 enemies with one Thunderclap', () => {
    const game = startBattle(gm, ['Elementalist', 'Fighter', 'Swordsman'], ['Fighter', 'Elementalist', 'Brawler']);
    ability('p0', 'Fighter'); // the Fighter and the hero on its right, each its own roll: 17 against 8 and 6
    assert.ok(hero(game, 1, 'Fighter').currentHP < hero(game, 1, 'Fighter').HP, 'precondition: the target was hit');
    assert.ok(hero(game, 1, 'Elementalist').currentHP < hero(game, 1, 'Elementalist').HP, 'precondition: the hero on its right was hit');
    const [mine, theirs] = tally(game);
    assert.equal(count(mine, 'Elementalist'), 1);
    assert.equal(count(theirs, 'Elementalist'), 0);
  });

  test('real: Fighter defeats 2 enemies with one Cleave', () => {
    const game = startBattle(gm, ['Fighter', 'Swordsman', 'Brawler'], ['Fighter', 'Swordsman', 'Brawler']);
    hero(game, 1, 'Fighter').currentHP = 1;
    hero(game, 1, 'Swordsman').currentHP = 1;
    ability('p0', 'Swordsman'); // the Swordsman and the Fighter on its left
    assert.equal(hero(game, 1, 'Fighter').currentHP, 0, 'precondition');
    assert.equal(hero(game, 1, 'Swordsman').currentHP, 0, 'precondition');
    const [mine, theirs] = tally(game);
    assert.ok(did(mine, 'Fighter'));
    assert.ok(!did(theirs, 'Fighter'));
  });

  test('real: Wizard defeats 2 enemies with one Fireball', () => {
    const game = startBattle(gm, ['Wizard', 'Fighter', 'Swordsman'], ['Fighter', 'Wizard', 'Brawler']);
    hero(game, 1, 'Fighter').currentHP = 1;
    hero(game, 1, 'Brawler').currentHP = 1;
    ability('p0', 'Fighter'); // every enemy, each its own roll: 18 against 8, 5 and 8
    assert.equal(hero(game, 1, 'Fighter').currentHP, 0, 'precondition');
    assert.equal(hero(game, 1, 'Brawler').currentHP, 0, 'precondition');
    const [mine, theirs] = tally(game);
    assert.ok(did(mine, 'Wizard'));
    assert.ok(!did(theirs, 'Wizard'));
  });

  test('real: Brawler lands both attacks in one turn', () => {
    const game = startBattle(gm, ['Brawler', 'Fighter', 'Swordsman'], FOES);
    attack('p0', 'Swordsman'); // 15 + 2 against Defense 8, twice
    attack('p0', 'Swordsman');
    assert.equal(game.log.filter(e => e.action === 'Attack').length, 2, 'precondition: two attacks');
    const [mine, theirs] = tally(game);
    assert.equal(count(mine, 'Brawler'), 1);
    assert.equal(count(theirs, 'Brawler'), 0);
  });
});
