// The owner's notes (self-taught bot Task 9): the four figures on three hand-made records with known answers, and
// the rule that nothing the learner runs requires the report files.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { notesSummary, notesLines, attacksOf } = require('../bot/notes');

const turn = (side, steps, enemies) => ({ side, hero: 'H', health: 10, steps, enemies: enemies.map(([name, health]) => ({ name, health, canAbility: true, danger: 1 })) });

// A: side 0 faces Arcane Archer, Champion and Angel; also a go-first choice (went first)
const recordA = {
  status: 'done', gameNo: 0, pairNo: 0, winner: 0,
  teams: [['X', 'Y', 'Z'], ['Arcane Archer', 'Champion', 'Angel']],
  goFirst: { side: 1, value: true },
  trace: [
    // Archer at full health, others standing: 2 attacks, both on the Archer; Champion stands too: 0 of 2 on it
    turn(0, ['focus:Arcane Archer', 'attack', 'attack'], [['Arcane Archer', 18], ['Champion', 18], ['Angel', 17]]),
    // side 1 faces no hero the notes look at
    turn(1, ['focus:X', 'attack'], [['X', 10], ['Y', 10], ['Z', 10]]),
    // Archer hurt: not a case for it; Champion with others: 1 of 1 on it
    turn(0, ['focus:Champion', 'attack'], [['Arcane Archer', 10], ['Champion', 18], ['Angel', 17]]),
    // Champion the only one standing: not a case
    turn(0, ['focus:Champion', 'attack'], [['Arcane Archer', 0], ['Champion', 5], ['Angel', 0]])
  ]
};
// B: side 0 faces Angel and the Archer; its first attack has no focus (left out), its first known one is on Angel
const recordB = {
  status: 'done', gameNo: 1, pairNo: 0, winner: 1,
  teams: [['P', 'Q', 'R'], ['Angel', 'S', 'Arcane Archer']],
  trace: [
    turn(0, ['attack', 'focus:Angel', 'attack'], [['Angel', 17], ['S', 10], ['Arcane Archer', 18]]),
    turn(0, ['focus:S', 'attack'], [['Angel', 5], ['S', 10], ['Arcane Archer', 0]])
  ]
};
// C: a Draft game with no trace whose initiative winner went second
const recordC = { status: 'done', gameNo: 2, pairNo: 1, winner: 0, teams: [['P', 'Q', 'R'], ['X', 'Y', 'Z']], goFirst: { side: 0, value: false } };

test('notes: attacksOf takes the last focus before each attack in the turn; an attack with no focus is unknown', () => {
  assert.deepEqual(attacksOf({ steps: ['attack', 'focus:A', 'attack', 'ability', 'focus:B', 'attack', 'endTurn'] }),
    { targets: ['A', 'B'], unknown: 1 });
});

test('notes: the four figures on three hand-made records', () => {
  const s = notesSummary([recordA, recordB, recordC], { maxHealth: { 'Arcane Archer': 18 } });
  assert.deepEqual(s.archerFullHealth, { share: 2 / 3, events: 3, games: 2 });
  assert.deepEqual(s.championWithOthers, { share: 1 / 3, events: 3, games: 1 });
  assert.deepEqual(s.goSecond, { share: 1 / 2, events: 2, games: 2 });
  assert.deepEqual(s.angelFirstAttacked, { share: 1 / 2, events: 2, games: 2 });
  assert.deepEqual(s.unknownTargets, { attacks: 1, games: 1 });
  const lines = notesLines(s);
  assert.equal(lines.length, 5);
  assert.match(lines[0], /66\.7% of 3 attacks \(2 games\)/);
});

test('notes: a broken game is left out, and no events give a null share', () => {
  const s = notesSummary([{ ...recordA, status: 'error', goFirst: null }], { maxHealth: { 'Arcane Archer': 18 } });
  for (const key of ['archerFullHealth', 'championWithOthers', 'goSecond', 'angelFirstAttacked']) {
    assert.deepEqual(s[key], { share: null, events: 0, games: 0 });
  }
});

test('notes: the learner never requires the report files (notes.js, checklist.js, habits.js)', () => {
  const requires = file => [...fs.readFileSync(path.join(__dirname, '..', 'bot', file), 'utf8')
    .matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => path.basename(m[1]).replace(/\.js$/, ''));
  for (const file of ['selfplay.js', 'judgeTrain.js', 'judgeBrain.js']) {
    const used = requires(file);
    for (const banned of ['notes', 'checklist', 'habits']) {
      assert.ok(!used.includes(banned), `${file} requires ${banned}.js`);
    }
  }
});
