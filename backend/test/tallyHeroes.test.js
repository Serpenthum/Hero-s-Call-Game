// Each hero's own achievement, read from a battle's log. Side 1 fields the same hero in the same slot, so every
// test also shows that the credit goes by side and slot, never by hero name.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { heroTally, HERO_RULES } = require('../tallyHeroes');
const { ACHIEVEMENTS } = require('../progressData');
const { hero, row, entry, reaction } = require('./support/logFixtures');

const killed = { killed: true };
const roll = (extra = {}) => ({
  d20: 10, mod: 2, total: 12, vs: 10, adv: null, rolls: null, why: null, auto: null, reasons: [], accBonuses: [], ...extra
});
const team = (names, hps = []) => names.map((name, i) => ({ name, hp: hps[i] === undefined ? 10 : hps[i], maxHp: 20 }));

// The hero under test at slot 0 on both sides; slots 1 and 2 hold heroes with no rule of their own
function cast(name) {
  const M = hero(0, 0, name);
  const A1 = hero(0, 1, 'Ally');
  const A2 = hero(0, 2, 'Ally 2');
  const E = hero(1, 0, name);
  const F1 = hero(1, 1, 'Foe');
  const F2 = hero(1, 2, 'Foe 2');
  const run = (log, extra = {}) => [0, 1].map(side => heroTally({
    log, teams: [team([name, 'Ally', 'Ally 2']), team([name, 'Foe', 'Foe 2'])],
    winnerSide: null, fullWin: false, turnsTaken: [5, 5], ...extra
  }, side));
  const count = out => out.counters[`hero:${name}`] || 0;
  const id = `h_${name.toLowerCase().replace(/ /g, '_')}`;
  const did = out => out.feats.includes(id);
  return { M, A1, A2, E, F1, F2, run, count, did };
}
const attack = (actor, rows, extra = {}) => entry({ actor, action: 'Attack', kind: 'attack', rows, ...extra });
const ability = (actor, action, rows, extra = {}) => entry({ actor, action, kind: 'ability', rows, ...extra });
const poisonChip = (gained, by) => ({ text: `Poison ${gained}`, tone: 'poison', gained, by });

describe('hero achievements', () => {
  test('Ace: Turn a roll of 1 into a crit with Ace Up The Sleeve', () => {
    const { M, F1, run, count } = cast('Ace');
    const ace = roll({ d20: 1, total: null, auto: 'Ace Up The Sleeve' });
    const [mine, theirs] = run([attack(M, [row(F1, 'crit', -4, { roll: ace })], { actionId: 1 })]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
  });

  test('Angel: Resurrect an ally that then defeats an enemy', () => {
    const { M, A1, F1, run, did } = cast('Angel');
    const raise = attack(F1, [row(A1, 'hit', -5, killed)], { actionId: 1, reactions: [reaction(M, 'Resurrect', [row(A1, 'heal', 4)])] });
    const blow = attack(A1, [row(F1, 'hit', -5, killed)], { actionId: 2 });
    const [mine, theirs] = run([raise, blow]);
    assert.ok(did(mine));
    assert.ok(!did(theirs));
    // A defeat before the ally was raised is not one
    assert.ok(!did(run([blow, raise])[0]));
  });

  test('Arcane Archer: Hit enemies with Volley', () => {
    const { M, F1, F2, E, run, count } = cast('Arcane Archer');
    // Three enemies aimed at, two hit (one a crit), one missed
    const volley = ability(M, 'Volley', [row(F1, 'hit', -4), row(F2, 'crit', -7), row(E, 'miss', null)], { actionId: 1 });
    const [mine, theirs] = run([volley]);
    assert.equal(count(mine), 2);
    assert.equal(count(theirs), 0);
    // A basic attack counts nothing
    assert.equal(count(run([attack(M, [row(F1, 'hit', -2)], { actionId: 2 })])[0]), 0);
  });

  test('Assassin: Give Poison with Poison Strike', () => {
    const { M, F1, run, count } = cast('Assassin');
    const strike = ability(M, 'Poison Strike', [row(F1, 'hit', -2, { chips: [poisonChip(2, { side: 0, slot: 0 })] })], { actionId: 1 });
    const [mine, theirs] = run([strike]);
    assert.equal(count(mine), 2);
    assert.equal(count(theirs), 0);
  });

  test('Barbarian: Defeat heroes with Reckless Swing', () => {
    const { M, F1, F2, run, count } = cast('Barbarian');
    const swing = ability(M, 'Reckless Swing', [row(F1, 'hit', -5, killed), row(F2, 'hit', -5, killed)], { actionId: 1 });
    const [mine, theirs] = run([swing]);
    assert.equal(count(mine), 2);
    assert.equal(count(theirs), 0);
  });

  test('Beast Tamer: Deal damage with Command Attack', () => {
    const { M, F1, F2, run, count } = cast('Beast Tamer');
    const log = [
      ability(M, 'Command Attack', [row(F1, 'hit', -3)], { actionId: 1 }),
      ability(M, 'Command Attack', [row(F2, 'hit', -4)], { actionId: 2 })
    ];
    const [mine, theirs] = run(log);
    assert.equal(count(mine), 7);
    assert.equal(count(theirs), 0);
  });

  test('Berserker: Deal 10 damage in one hit', () => {
    const { M, F1, run, did } = cast('Berserker');
    const [mine, theirs] = run([attack(M, [row(F1, 'hit', -10)], { actionId: 1 })]);
    assert.ok(did(mine));
    assert.ok(!did(theirs));
    assert.ok(!did(run([attack(M, [row(F1, 'hit', -9)], { actionId: 1 })])[0]));
  });

  test('Blood Hunter: Deal damage with Crimson Rite', () => {
    const { M, F1, run, count } = cast('Blood Hunter');
    const rite = ability(M, 'Crimson Rite', [row(F1, 'hit', -5), row(M, 'hit', -2, { chips: [{ text: 'recoil', tone: 'bad' }] })], { actionId: 1 });
    const [mine, theirs] = run([rite]);
    assert.equal(count(mine), 5, 'its own HP cost is not counted');
    assert.equal(count(theirs), 0);
  });

  test('Bomber: Defeat the hero that defeated Bomber, with Explosion', () => {
    const { M, F1, run, did } = cast('Bomber');
    const blow = attack(F1, [row(M, 'hit', -5, killed)], {
      actionId: 1, reactions: [reaction(M, 'Explosion', [row(F1, 'hit', -4, killed)])]
    });
    const [mine, theirs] = run([blow]);
    assert.ok(did(mine));
    assert.ok(!did(theirs));
  });

  test('Bomber: both Bombers falling in one action credit only the side whose Explosion struck an enemy', () => {
    const { M, E, run, did } = cast('Bomber');
    const mech = hero(0, 1, 'Mech');
    // Side 0's Mech blows itself up and takes both Bombers. Side 0's Bomber explodes on its own Mech (nothing);
    // side 1's explodes on an enemy. The log can name the same Bomber on both Explosions: either way it is side 1's.
    const blast = actor => entry({
      actor: mech, action: 'Self Destruct', kind: 'special', actionId: 3,
      rows: [row(mech, 'hit', -9, killed), row(M, 'hit', -9, killed), row(E, 'hit', -9, killed)],
      reactions: [reaction(actor, 'Explosion', [row(mech, 'hit', -3, killed)]), reaction(actor, 'Explosion', [row(mech, 'hit', -3, killed)])]
    });
    [E, M].forEach(named => {
      const [mine, theirs] = run([blast(named)]);
      assert.ok(!did(mine), `named ${named.side}`);
      assert.ok(did(theirs), `named ${named.side}`);
    });
  });

  test('Brawler: Hit with both attacks in one turn', () => {
    const { M, F1, run, count } = cast('Brawler');
    const turn = { n: 3, side: 0, hero: 'Brawler' };
    const swing = (outcome, id) => attack(M, [row(F1, outcome, outcome === 'miss' ? null : -3)], { actionId: id, turn });
    const [mine, theirs] = run([swing('hit', 1), swing('crit', 2)]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
    assert.equal(count(run([swing('hit', 1), swing('miss', 2)])[0]), 0);
  });

  test('Cavalier: Allies hit Ridden Down enemies', () => {
    const { M, A1, F1, run, count } = cast('Cavalier');
    const ridden = roll({ reasons: ['Ride Down'] });
    const [mine, theirs] = run([attack(A1, [row(F1, 'hit', -3, { roll: ridden })], { actionId: 1 })]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
    assert.equal(count(run([attack(M, [row(F1, 'hit', -3, { roll: ridden })], { actionId: 1 })])[0]), 0, "Cavalier's own hit");
  });

  test('Champion: Win with Champion as your last hero standing', () => {
    const { run, did } = cast('Champion');
    const teams = [team(['Champion', 'Ally', 'Ally 2'], [4, 0, 0]), team(['Champion', 'Foe', 'Foe 2'], [0, 0, 0])];
    const [mine, theirs] = run([], { teams, winnerSide: 0, fullWin: true });
    assert.ok(did(mine));
    assert.ok(!did(theirs));
    assert.ok(!did(run([], { teams, winnerSide: 0, fullWin: false })[0]), 'a win by surrender');
  });

  test('Cleric: Allies hit thanks to Bless', () => {
    const { M, A1, F1, run, count } = cast('Cleric');
    const blessed = roll({ total: 12, vs: 12, accBonuses: [{ source: 'Bless', value: 1 }] });
    const [mine, theirs] = run([attack(A1, [row(F1, 'hit', -3, { roll: blessed })], { actionId: 1 })]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
    assert.equal(count(run([attack(M, [row(F1, 'hit', -3, { roll: blessed })], { actionId: 1 })])[0]), 0, "Cleric's own hit");
    const easy = roll({ total: 13, vs: 12, accBonuses: [{ source: 'Bless', value: 1 }] });
    assert.equal(count(run([attack(A1, [row(F1, 'hit', -3, { roll: easy })], { actionId: 1 })])[0]), 0, 'it hit without Bless');
  });

  test('Diplomat: Allies deal damage with Declare War', () => {
    const { M, A1, A2, F1, F2, run, count } = cast('Diplomat');
    const order = { side: 0, slot: 0 };
    const log = [
      ability(M, 'Declare War', [], { actionId: 1 }),
      attack(A1, [row(F1, 'hit', -3)], { actionId: 1, orderedBy: order }),
      attack(A2, [row(F2, 'hit', -2)], { actionId: 1, orderedBy: order })
    ];
    const [mine, theirs] = run(log);
    assert.equal(count(mine), 5);
    assert.equal(count(theirs), 0);
  });

  test('Dragon Rider: Defeat heroes with Fire Breath', () => {
    const { M, F1, F2, run, count } = cast('Dragon Rider');
    const [mine, theirs] = run([ability(M, 'Fire Breath', [row(F1, 'hit', -5, killed), row(F2, 'hit', -2)], { actionId: 1 })]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
  });

  test('Druid: Heal HP', () => {
    const { M, A1, run, count } = cast('Druid');
    const log = [
      ability(M, 'Wildshape', [row(M, 'heal', 3)], { actionId: 1 }),
      entry({ actor: M, action: 'Healing Word', kind: 'special', when: 'end', rows: [row(A1, 'heal', 2)] })
    ];
    const [mine, theirs] = run(log);
    assert.equal(count(mine), 5);
    assert.equal(count(theirs), 0);
  });

  test('Dual Defender: Disarm enemies', () => {
    const { M, F1, run, count } = cast('Dual Defender');
    const [mine, theirs] = run([ability(M, 'Shield Bash', [row(F1, 'hit', -2, { chips: [{ text: 'Disarmed', tone: 'bad' }] })], { actionId: 1 })]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
  });

  test('Dual Defender: a Retaliation under its old name Shield Bash is not counted', () => {
    const { M, F1, run, count } = cast('Dual Defender');
    const [mine] = run([attack(F1, [row(M, 'miss', null)], { actionId: 1,
      reactions: [reaction(M, 'Shield Bash', [row(F1, 'hit', -4, { chips: [{ text: 'Disarmed', tone: 'bad' }] })])] })]);
    assert.equal(count(mine), 0);
  });

  test('Dual Defender: a game started before the rename still names the ability Stun', () => {
    const { M, F1, run, count } = cast('Dual Defender');
    const [mine] = run([ability(M, 'Stun', [row(F1, 'hit', -2, { chips: [{ text: 'Disarmed', tone: 'bad' }] })], { actionId: 1 })]);
    assert.equal(count(mine), 1);
  });

  test('Elementalist: Hit 2 enemies with one Thunderclap', () => {
    const { M, F1, F2, run, count } = cast('Elementalist');
    const [mine, theirs] = run([ability(M, 'Thunderclap', [row(F1, 'hit', -2), row(F2, 'hit', -2)], { actionId: 1 })]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
    assert.equal(count(run([ability(M, 'Thunderclap', [row(F1, 'hit', -2), row(F2, 'miss', null)], { actionId: 1 })])[0]), 0);
  });

  test('Engineer: Turrets deal 10 damage in one battle', () => {
    const { M, F1, F2, run, did } = cast('Engineer');
    const turret = amount => entry({ actor: M, action: 'Turret', kind: 'special', when: 'end', rows: [row(F2, 'hit', amount)] });
    const onAttack = amount => attack(M, [row(F1, 'hit', -2)], { actionId: 1, reactions: [reaction(M, 'Turret', [row(F1, 'hit', amount)])] });
    const [mine, theirs] = run([turret(-4), onAttack(-6)]);
    assert.ok(did(mine));
    assert.ok(!did(theirs));
    assert.ok(!did(run([turret(-4), onAttack(-5)])[0]), '9 is not enough; its own attack is not a Turret');
  });

  test('Fighter: Defeat 2 heroes with one Cleave', () => {
    const { M, F1, F2, run, did } = cast('Fighter');
    const [mine, theirs] = run([ability(M, 'Cleave', [row(F1, 'hit', -5, killed), row(F2, 'hit', -5, killed)], { actionId: 1 })]);
    assert.ok(did(mine));
    assert.ok(!did(theirs));
    assert.ok(!did(run([ability(M, 'Cleave', [row(F1, 'hit', -5, killed), row(F2, 'hit', -5)], { actionId: 1 })])[0]));
  });

  test('Hoarder: Collect Weapons', () => {
    const { M, F1, F2, run, count } = cast('Hoarder');
    const log = [
      attack(F1, [row(hero(0, 1, 'Ally'), 'hit', -5, killed)], { actionId: 1, reactions: [reaction(M, 'Collect Weapons', [], { text: '+1D6 from Ally', sets: 1 })] }),
      attack(M, [row(F2, 'hit', -5, killed)], { actionId: 2, reactions: [reaction(M, 'Collect Weapons', [], { text: '+1D4 from Foe 2, +1D6 from Foe 2', sets: 2 })] })
    ];
    const [mine, theirs] = run(log);
    assert.equal(count(mine), 3);
    assert.equal(count(theirs), 0);
  });

  test('Hoarder: a Collect Weapons logged as its own entry, without `sets`, counts the sets its note lists', () => {
    const { M, run, count } = cast('Hoarder');
    const own = entry({ actor: M, action: 'Collect Weapons', kind: 'special' });
    own.note = '+1D6 from Foe, +1D4 from Foe 2';
    const [mine, theirs] = run([own]);
    assert.equal(count(mine), 2);
    assert.equal(count(theirs), 0);
  });

  test('Mech: Defeat 2 enemies with Self Destruct', () => {
    const { M, F1, F2, run, did } = cast('Mech');
    const blast = rows => entry({ actor: M, action: 'Self Destruct', kind: 'special', actionId: 1, rows });
    const [mine, theirs] = run([blast([row(M, 'hit', -9, killed), row(F1, 'hit', -9, killed), row(F2, 'hit', -9, killed)])]);
    assert.ok(did(mine));
    assert.ok(!did(theirs));
    assert.ok(!did(run([blast([row(M, 'hit', -9, killed), row(F1, 'hit', -9, killed), row(F2, 'hit', -9)])])[0]), 'its own fall is not an enemy');
  });

  test('Medic: Heal HP with Triage', () => {
    const { M, A1, A2, run, count } = cast('Medic');
    const triage = (target, amount, hpBefore, id) => ability(M, 'Triage', [row(target, 'heal', amount, { hpBefore, maxHpBefore: 20 })], { actionId: id });
    // 6 on a hero at 10/20 counts 6; 6 on a hero at 18/20 counts only the 2 it could take
    const [mine, theirs] = run([triage(A1, 6, 10, 1), triage(A2, 6, 18, 2)]);
    assert.equal(count(mine), 8);
    assert.equal(count(theirs), 0);
    // Last Rites heals are not Triage
    const rites = attack(hero(1, 1, 'Foe'), [row(A1, 'hit', -5, killed)], { actionId: 3, reactions: [reaction(M, 'Last Rites', [row(A2, 'heal', 4)])] });
    assert.equal(count(run([rites])[0]), 0);
  });

  test('Monk: Deflect 2 attacks in one battle', () => {
    const { M, A1, F1, run, did } = cast('Monk');
    const deflected = id => attack(F1, [row(A1, 'deflected', 0)], { actionId: id, reactions: [reaction(M, 'Deflect', [row(F1, 'hit', -2)])] });
    const [mine, theirs] = run([deflected(1), deflected(2)]);
    assert.ok(did(mine));
    assert.ok(!did(theirs));
    assert.ok(!did(run([deflected(1)])[0]));
  });

  test('Ninja: Vanish', () => {
    const { M, F1, run, count } = cast('Ninja');
    const [mine, theirs] = run([attack(F1, [row(M, 'hit', -3)], { actionId: 1, reactions: [reaction(M, 'Vanish', [], { text: "can't be Focused until its next turn" })] })]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
  });

  test('Paladin: Taunt enemies with Shield of Faith', () => {
    const { M, F1, run, count } = cast('Paladin');
    const faith = entry({ actor: M, action: 'Shield of Faith', kind: 'special', when: 'end', rows: [row(F1, 'effect', null, { chips: [{ text: 'Taunted by Paladin', tone: 'bad' }] })] });
    const [mine, theirs] = run([faith]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
  });

  test("Piercer: Deal Piercing Strike's extra 1D6", () => {
    // The engine adds the 1D6 when calculateEffectiveDefense(target) > 8; the row's roll.vs is that Defense
    const { M, F1, run, count } = cast('Piercer');
    const strike = vs => ability(M, 'Piercing Strike', [row(F1, 'hit', -6, { roll: roll({ total: 14, vs }) })], { actionId: 1 });
    const [mine, theirs] = run([strike(9)]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
    assert.equal(count(run([strike(8)])[0]), 0);
  });

  test("Crusher: Land Pummel's extra 1D6", () => {
    const { M, F1, run, count } = cast('Crusher');
    const pummel = total => ability(M, 'Pummel', [row(F1, 'hit', -6, { roll: roll({ total, vs: 7 }) })], { actionId: 1 });
    const [mine, theirs] = run([pummel(14)]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
    assert.equal(count(run([pummel(13)])[0]), 0);
  });

  test('Planar: Silence enemies with Plane of Silence', () => {
    const { M, F1, F2, run, count } = cast('Planar');
    const silenced = { chips: [{ text: 'Silenced', tone: 'bad' }] };
    const [mine, theirs] = run([ability(M, 'Plane of Silence', [row(F1, 'hit', -2, silenced), row(F2, 'hit', -2, silenced)], { actionId: 1 })]);
    assert.equal(count(mine), 2);
    assert.equal(count(theirs), 0);
  });

  test('Plague Spreader: Give 8 Poison in one battle', () => {
    const { M, F1, F2, run, did } = cast('Plague Spreader');
    const me = { side: 0, slot: 0 };
    const touch = (target, gained, id) => ability(M, 'Poison Touch', [row(target, 'hit', -3, { chips: [poisonChip(gained, me)] })], { actionId: id });
    const [mine, theirs] = run([touch(F1, 3, 1), touch(F2, 5, 2)]);
    assert.ok(did(mine));
    assert.ok(!did(theirs));
    // Poison Aura's stacks (a Shroomguard's) and an Assassin's do not count toward it
    const shroom = hero(0, 1, 'Shroomguard');
    const aura = attack(F1, [row(shroom, 'hit', -2)], {
      actionId: 3, reactions: [reaction(shroom, 'Poison Aura', [row(F2, 'effect', null, { chips: [poisonChip(1, { side: 0, slot: 1 })] })], { poisonGiven: [{ side: 1, slot: 2, gained: 1 }] })]
    });
    const assassin = hero(0, 2, 'Assassin');
    const strike = ability(assassin, 'Poison Strike', [row(F1, 'hit', -2, { chips: [poisonChip(2, { side: 0, slot: 2 })] })], { actionId: 4 });
    assert.ok(!did(run([touch(F1, 3, 1), touch(F2, 2, 2), aura, strike])[0]));
  });

  test('Pyromancer: Defeat 2 heroes with one Incinerate', () => {
    const { M, F1, F2, run, did } = cast('Pyromancer');
    const burn = (target, id) => ability(M, 'Incinerate', [row(target, 'hit', -6, killed)], { actionId: id });
    const [mine, theirs] = run([burn(F1, 4), burn(F2, 4)]);
    assert.ok(did(mine));
    assert.ok(!did(theirs));
    assert.ok(!did(run([burn(F1, 4), burn(F2, 5)])[0]), 'two actions are not one Incinerate');
  });

  test('Ranger: Deal damage with Ranger', () => {
    const { M, F1, F2, run, count } = cast('Ranger');
    const log = [attack(M, [row(F1, 'hit', -4)], { actionId: 1 }), ability(M, 'Piercing Shot', [row(F2, 'hit', -6)], { actionId: 2 })];
    const [mine, theirs] = run(log);
    assert.equal(count(mine), 10);
    assert.equal(count(theirs), 0);
  });

  test('Reaper: Heal to full with Soul Harvest', () => {
    const { M, F1, F2, run, count } = cast('Reaper');
    const harvest = (target, id) => ability(M, 'Soul Harvest', [
      row(target, 'hit', -6, killed), row(M, 'heal', 8, { chips: [{ text: 'healed to full', tone: 'good' }] })
    ], { actionId: id });
    const [mine, theirs] = run([harvest(F1, 1), harvest(F2, 2)]);
    assert.equal(count(mine), 1, 'at most once a battle');
    assert.equal(count(theirs), 0);
  });

  test('Shaman: Hit with Elemental Strike at 3 Totems', () => {
    const { M, F1, run, count } = cast('Shaman');
    const strike = totems => ability(M, 'Elemental Strike', [row(F1, 'hit', -5)], { actionId: 1, totems });
    const [mine, theirs] = run([strike(3)]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
    assert.equal(count(run([strike(2)])[0]), 0);
  });

  test('Shroomguard: Remove Poison from allies with Cleansing Spores', () => {
    const { M, A1, F1, run, count } = cast('Shroomguard');
    const spores = ability(M, 'Cleansing Spores', [
      row(F1, 'hit', -2), row(A1, 'effect', null, { chips: [{ text: 'Poison cleansed', tone: 'good' }] })
    ], { actionId: 1 });
    const [mine, theirs] = run([spores]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
  });

  test('Silencer: Silence enemies', () => {
    const { M, F1, run, count } = cast('Silencer');
    const [mine, theirs] = run([ability(M, 'Silence', [row(F1, 'hit', -2, { chips: [{ text: 'Silenced', tone: 'bad' }] })], { actionId: 1 })]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
  });

  test('Sorcerer: Cast again with Twin Spell', () => {
    const { M, F1, run, count } = cast('Sorcerer');
    const orb = ability(M, 'Chromatic Orb', [row(F1, 'hit', -4)], { actionId: 1, reactions: [reaction(M, 'Twin Spell', [], { text: 'may cast again' })] });
    const [mine, theirs] = run([orb]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
  });

  test('Swordsman: Land critical hits', () => {
    const { M, F1, F2, run, count } = cast('Swordsman');
    const [mine, theirs] = run([attack(M, [row(F1, 'crit', -8)], { actionId: 1 }), ability(M, 'Colossal Strike', [row(F2, 'crit', -9)], { actionId: 2 })]);
    assert.equal(count(mine), 2);
    assert.equal(count(theirs), 0);
  });

  test('Timekeeper: Defeat heroes with Chrono Shift', () => {
    const { M, A1, F1, run, count } = cast('Timekeeper');
    const log = [
      ability(M, 'Chrono Shift', [row(A1, 'effect', null)], { actionId: 1 }),
      ability(A1, 'Cleave', [row(F1, 'hit', -5, killed)], { actionId: 1, orderedBy: { side: 0, slot: 0 } })
    ];
    const [mine, theirs] = run(log);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
  });

  test('Warden: Retaliate against attackers', () => {
    const { M, F1, run, count } = cast('Warden');
    const [mine, theirs] = run([attack(F1, [row(M, 'miss', null)], { actionId: 1, reactions: [reaction(M, 'Retaliation', [row(F1, 'hit', -4)])] })]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0);
  });

  test('Warden: a game started before the rename still names Retaliation Shield Bash', () => {
    const { M, F1, run, count } = cast('Warden');
    const [mine] = run([attack(F1, [row(M, 'miss', null)], { actionId: 1, reactions: [reaction(M, 'Shield Bash', [row(F1, 'hit', -4)])] })]);
    assert.equal(count(mine), 1);
  });

  test('Warden: an action entry named Shield Bash (the Dual Defender ability) is not a Retaliation', () => {
    const { M, F1, run, count } = cast('Warden');
    const [mine] = run([ability(M, 'Shield Bash', [row(F1, 'hit', -2)], { actionId: 1 })]);
    assert.equal(count(mine), 0);
  });

  test('Warlock: Heal HP with Vitality Drain', () => {
    const { M, F1, run, count } = cast('Warlock');
    const drain = ability(M, 'Vitality Drain', [row(F1, 'hit', -3), row(M, 'heal', 3, { chips: [{ text: 'self heal', tone: 'good' }] })], { actionId: 1 });
    const [mine, theirs] = run([drain]);
    assert.equal(count(mine), 3);
    assert.equal(count(theirs), 0);
  });

  test('Wizard: Defeat 2 heroes with one Fireball', () => {
    const { M, F1, F2, run, did } = cast('Wizard');
    const [mine, theirs] = run([ability(M, 'Fireball', [row(F1, 'hit', -5, killed), row(F2, 'hit', -5, killed)], { actionId: 1 })]);
    assert.ok(did(mine));
    assert.ok(!did(theirs));
  });

  test('heroTally covers every hero achievement', () => {
    const heroes = ACHIEVEMENTS.filter(a => a.id.startsWith('h_'));
    assert.equal(heroes.length, 43);
    heroes.forEach(a => {
      const rule = HERO_RULES[a.hero];
      assert.ok(rule, a.id);
      assert.equal(rule.kind, a.kind === 'career' ? 'career' : 'feat', a.id);
      assert.equal(`h_${a.hero.toLowerCase().replace(/ /g, '_')}`, a.id);
    });
  });
});


describe('Hacker', () => {
  test('Hacker: Defeat heroes with hacked heroes (only kills by a hero this Hacker controlled)', () => {
    const { M, F1, F2, run, count } = cast('Hacker');
    // M controls side 1's slot 1 (F1), which defeats its own teammate F2
    const stolen = { ...ability(F1, 'Fire Breath', [row(F2, 'hit', -6, killed)], { actionId: 1 }), controlledBy: M };
    const [mine, theirs] = run([stolen]);
    assert.equal(count(mine), 1);
    assert.equal(count(theirs), 0, 'the same hero on the other side controlled nobody');
    // A defeat by Hacker's own attack does not count
    const own = attack(M, [row(F1, 'hit', -4, killed)], { actionId: 2 });
    assert.equal(count(run([own])[0]), 0);
    // Two entries of one action that both mark the same fall count it once
    const splash = { ...ability(F1, 'Fire Breath', [row(F2, 'hit', -2, killed)], { actionId: 1 }), controlledBy: M };
    assert.equal(count(run([stolen, splash])[0]), 1);
  });

  test("a controlled hero's entries count for none of its own achievements", () => {
    const { M, F1, run, count } = cast('Dragon Rider');
    const hacker = { name: 'Hacker', side: 1, slot: 1 };
    const breath = { ...ability(M, 'Fire Breath', [row(F1, 'hit', -6, killed)], { actionId: 1 }), controlledBy: hacker };
    assert.equal(count(run([breath])[0]), 0);
  });
});
