// Hero fact sheets (bot v2 plan, Task 1): dice means, the facts read from the real cards, the level facts and their
// words, and the refusal of an effect type the bot has never seen.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const heroList = require('../heros.json');
const roles = require('../bot/roles.json');
const { diceMean, buildFacts, levelIndex, FACT_WORDS, KNOWN_EFFECT_TYPES } = require('../bot/facts');

const LEVEL_KEYS = ['health', 'defense', 'accuracy', 'basic', 'ability'];

test('diceMean', () => {
  assert.equal(diceMean('2D4'), 5);
  assert.equal(diceMean('1D6'), 3.5);
  assert.equal(diceMean('—'), 0);
  assert.equal(diceMean(undefined), 0);
  assert.equal(diceMean('3'), 3);
});

test('cards read the effects', () => {
  const { cards, facts } = buildFacts(heroList, roles);
  assert.equal(cards['Wizard'].abilityArea, true);
  assert.equal(cards['Dual Defender'].neighbour, true);
  assert.equal(cards['Timekeeper'].borrowsAbility, true);
  assert.equal(cards['Assassin'].noBasic, true);
  assert.equal(cards['Barbarian'].hurtsSelf, true);
  assert.equal(cards['Piercer'].defenseBonus, true);
  assert.equal(cards['Hoarder'].gainsFromDeaths, true);
  assert.equal(cards['Champion'].gainsFromDeaths, true, 'Last Stand grows with fallen allies');
  assert.equal(cards['Assassin'].abilityMean, 7, 'per turn: 1D6 used twice');
  assert.equal(cards['Brawler'].basicMean, 10, 'per turn: 2D4 attacking twice');
  assert.equal(cards['Mech'].hurtsAllies, true);
  assert.equal(cards['Plague Spreader'].hurtsAllies, true);
  assert.equal(cards['Wizard'].hurtsAllies, false);
  assert.ok(facts['Mech'].includes('hurtsAllies'));
  assert.equal(cards['Dragon Rider'].specialIsDrawback, true);
  assert.equal(cards['Hacker'].removesKillerSpecial, true);
  assert.equal(cards['Wizard'].specialIsDrawback, false);
  assert.deepEqual(cards['Mech'].activatedSpecial, { kind: 'damage', all: true, selfDestruct: true, mean: 7, enemyMean: 7 });
  assert.equal(cards['Diplomat'].activatedSpecial.kind, 'heal');
  // Peace Treaty (balance pass 3): 2D6 for each ally, 1D6 for each enemy
  assert.equal(cards['Diplomat'].activatedSpecial.mean, 7);
  assert.equal(cards['Diplomat'].activatedSpecial.enemyMean, 3.5);
  assert.ok(facts['Hacker'].includes('defenseLow') && facts['Warden'].includes('defenseHigh'));
  assert.ok(facts['Dual Defender'].includes('roleTank'));
});

test('every enabled hero gets all five level facts, and every fact has words', () => {
  const { facts, cuts } = buildFacts(heroList, roles);
  const enabled = heroList.filter(h => h.disabled !== true).map(h => h.name);
  assert.equal(enabled.length, 43);
  assert.deepEqual(Object.keys(facts).sort(), [...enabled].sort());
  for (const k of LEVEL_KEYS) assert.equal(cuts[k].length, 2, `${k} has two cuts`);
  for (const name of enabled) {
    const keys = facts[name];
    assert.deepEqual(keys, [...keys].sort(), `${name}'s facts are sorted`);
    for (const k of LEVEL_KEYS) {
      const levels = ['Low', 'Mid', 'High'].filter(level => keys.includes(k + level));
      assert.equal(levels.length, 1, `${name} has exactly one ${k} level, got ${levels.join(', ') || 'none'}`);
    }
    for (const k of keys) {
      assert.equal(typeof FACT_WORDS[k], 'string', `${k} has words`);
      assert.ok(FACT_WORDS[k].length > 0, `${k} has non-empty words`);
    }
  }
});

test('level groups: equal cuts split below / equal / above, distinct cuts keep the plain rule', () => {
  assert.deepEqual([1, 2, 3].map(v => levelIndex(v, [2, 2])), [0, 1, 2], 'equal cuts: below, equal, above');
  assert.deepEqual([6, 7, 8].map(v => levelIndex(v, [6, 7])), [0, 1, 2], 'distinct cuts: at the first cut is Low');
  assert.deepEqual([17, 18, 19].map(v => levelIndex(v, [17, 18])), [0, 1, 2]);
  const { facts } = buildFacts(heroList, roles);
  const sizes = k => ['Low', 'Mid', 'High'].map(l => Object.values(facts).filter(f => f.includes(k + l)).length);
  // the real roster after balance 4 (2026-12-16): Accuracy +1 x11, +2 x25, +3 x7 (Wizard and Ranger went +3 -> +2)
  assert.deepEqual(sizes('accuracy'), [11, 25, 7]);
  // balance 5 (2026-12-17): Shaman 19 -> 18 and Sorcerer 15 -> 16 HP moved the health cut, so 6 heroes went Mid -> High
  assert.deepEqual(sizes('health'), [21, 8, 14]);
  assert.deepEqual(sizes('defense'), [23, 7, 13]);
  assert.deepEqual(sizes('basic'), [13, 22, 8]);
  assert.deepEqual(sizes('ability'), [18, 12, 13]);
});

test('every effect type of the enabled heroes is known', () => {
  assert.doesNotThrow(() => buildFacts(heroList, roles));
  assert.ok(KNOWN_EFFECT_TYPES.has('damage') && KNOWN_EFFECT_TYPES.has('take_turn_as_enemy'));
  assert.ok(!KNOWN_EFFECT_TYPES.has('teleport'));
});

test('an unknown effect type is refused by name', () => {
  const odd = JSON.parse(JSON.stringify(heroList.find(h => h.name === 'Wizard')));
  odd.name = 'Oddball';
  odd.Ability[0].primary_effects[0].type = 'teleport';
  assert.throws(() => buildFacts([odd], {}), /Oddball.*teleport/);
});
