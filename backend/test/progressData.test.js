// The quest and achievement lines: counts, totals, one line per enabled hero, and quests every player can do.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  DAILY_QUESTS, WEEKLY_QUESTS, questReward, ACHIEVEMENTS, achievementShards,
} = require('../progressData');
const { streakBonus } = require('../economy');
const heroes = require('../heros.json');

const enabled = heroes.filter(h => !h.disabled).map(h => h.name);
const disabled = heroes.filter(h => h.disabled).map(h => h.name);
const tab = name => ACHIEVEMENTS.filter(a => a.tab === name);

// Steps (careers) plus feats, and the shards they pay in all.
function totals(list) {
  let count = 0;
  let shards = 0;
  for (const a of list) {
    if (a.kind === 'career') {
      a.steps.forEach((_, i) => { count += 1; shards += achievementShards(a, i); });
    } else {
      count += 1;
      shards += achievementShards(a);
    }
  }
  return { count, shards };
}

describe('achievements', () => {
  test('there are 22 general, 41 hero and 7 rare achievements', () => {
    assert.equal(tab('general').length, 22);
    assert.equal(tab('heroes').length, 41);
    assert.equal(tab('rare').length, 7);
    assert.equal(ACHIEVEMENTS.length, 70);
  });

  test('the lists total 179 steps and feats and 5,540 shards', () => {
    assert.deepEqual(totals(ACHIEVEMENTS), { count: 179, shards: 5540 });
  });

  test('general pays 2,120 over 71 steps, heroes 2,820 over 30 careers and 11 feats, rare 600', () => {
    assert.deepEqual(totals(tab('general')), { count: 71, shards: 2120 });
    const heroLines = tab('heroes');
    assert.equal(heroLines.filter(a => a.kind === 'career').length, 30);
    assert.equal(heroLines.filter(a => a.kind !== 'career').length, 11);
    assert.deepEqual(totals(heroLines), { count: 101, shards: 2820 });
    assert.deepEqual(totals(tab('rare')), { count: 7, shards: 600 });
  });

  test('every enabled hero in heros.json has exactly one achievement and no disabled hero has one', () => {
    const heroLines = tab('heroes');
    for (const name of enabled) {
      assert.equal(heroLines.filter(a => a.hero === name).length, 1, name);
    }
    for (const name of disabled) {
      assert.equal(ACHIEVEMENTS.filter(a => a.hero === name).length, 0, name);
    }
    assert.equal(heroLines.length, enabled.length);
  });

  test('ids are unique and careers have rising steps', () => {
    const ids = ACHIEVEMENTS.map(a => a.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const a of ACHIEVEMENTS.filter(x => x.kind === 'career')) {
      assert.ok(a.steps.length >= 1 && a.steps.length <= 5, a.id);
      for (let i = 1; i < a.steps.length; i++) {
        assert.ok(a.steps[i] > a.steps[i - 1], `${a.id} step ${i}`);
      }
    }
  });
});

describe('quests', () => {
  test('one daily per group can always be offered without Survival', () => {
    for (const group of ['play', 'win', 'battle']) {
      assert.ok(DAILY_QUESTS.some(q => q.group === group && !q.needsSurvival), group);
    }
  });

  test('no quest text names a hero or a mode win', () => {
    for (const q of [...DAILY_QUESTS, ...WEEKLY_QUESTS]) {
      for (const name of enabled) {
        assert.ok(!q.text.includes(name), `${q.id} names ${name}`);
      }
      // The only win count a quest may use is wins in any counted mode.
      assert.ok(q.counts === 'wins' || !/win/.test(q.counts), `${q.id} counts ${q.counts}`);
    }
  });

  test('quest rewards are 10 coins and 15 XP daily, 50 and 50 weekly', () => {
    assert.deepEqual(questReward('daily'), { coins: 10, xp: 15 });
    assert.deepEqual(questReward('weekly'), { coins: 50, xp: 50 });
  });
});

describe('streakBonus', () => {
  test('pays 2 coins from the third win in a row', () => {
    assert.deepEqual([1, 2, 3, 10].map(streakBonus), [0, 0, 2, 2]);
  });
});
