// Specials have one gate: specialsOf / isSpecialOn in utils.js. A special lost to Hacker's System Failure
// (hero.specialLost) must be off everywhere at once, so no rules code may read hero.Special directly.
// Spec: docs/superpowers/specs/2026-11-29-hacker-design.md, "Special is on": one shared check.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { specialsOf, isSpecialOn, calculateAttackRoll } = require('../utils');
const { makeManager, setD20, resetDice } = require('./support/battle');

afterEach(() => resetDice());

const fresh = (gm, name) => gm.resetHeroToOriginalState(gm.allHeroes.find(h => h.name === name));

test('specialsOf wraps a single special and an array', () => {
  const gm = makeManager();
  assert.equal(specialsOf(fresh(gm, 'Assassin')).length, 1);
  const barbarian = fresh(gm, 'Barbarian');
  assert.ok(Array.isArray(barbarian.Special), 'Barbarian keeps its specials as an array');
  assert.equal(specialsOf(barbarian).length, barbarian.Special.length);
  const two = { name: 'Test', Special: [{ name: 'a', effects: [] }, { name: 'b', effects: [] }] };
  assert.equal(specialsOf(two).length, 2);
  assert.deepEqual(specialsOf({ name: 'None' }), []);
  assert.deepEqual(specialsOf(null), []);
});

test('specialsOf is empty once specialLost is set', () => {
  const gm = makeManager();
  const cleric = fresh(gm, 'Cleric');
  assert.equal(isSpecialOn(cleric), true);
  cleric.specialLost = { by: '0-0', special: 'Bless' };
  assert.equal(specialsOf(cleric).length, 0);
  assert.equal(isSpecialOn(cleric), false);
  // Only Arcane Archer's existing marks read through a loss (David's ruling)
  assert.equal(specialsOf(cleric, { includeLost: true }).length, 1);
});

// Removes // and /* */ comments; keeps line numbers so a failure can name the line
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .split('\n')
    .map(line => line.replace(/(^|[^:'"`\\])\/\/.*$/, '$1'))
    .join('\n');
}

// [start, end) of the body of the function or method called `name` (first definition)
function bodyRange(src, header) {
  const at = src.indexOf(header);
  if (at < 0) return null;
  // Skip the parameter list first: a default like `{ includeLost = false } = {}` has braces of its own
  let open = -1;
  for (let i = at + header.length, parens = 1; i < src.length; i++) {
    if (src[i] === '(') parens++;
    else if (src[i] === ')' && --parens === 0) { open = src.indexOf('{', i); break; }
  }
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return [open, i + 1];
  }
  return null;
}

test('no .Special read outside specialsOf', () => {
  // Writes that copy a hero's data are allowed, named by their function. None read .Special today.
  const ALLOWED = {
    'utils.js': ['function specialsOf('],
    'gameManager.js': ['  resetHeroToOriginalState('],
  };
  const offenders = [];
  for (const file of Object.keys(ALLOWED)) {
    const src = stripComments(fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n'));
    const ranges = ALLOWED[file].map(h => bodyRange(src, h)).filter(Boolean);
    const re = /\.Special\b/g;
    let m;
    while ((m = re.exec(src))) {
      if (ranges.some(([a, b]) => m.index >= a && m.index < b)) continue;
      const lineNo = src.slice(0, m.index).split('\n').length;
      offenders.push(`${file}:${lineNo}: ${src.split('\n')[lineNo - 1].trim()}`);
    }
  }
  assert.ok(bodyRange(stripComments(fs.readFileSync(path.join(__dirname, '..', 'utils.js'), 'utf8')), 'function specialsOf('),
    'utils.js must define specialsOf');
  assert.deepEqual(offenders, [], `Read specials through specialsOf / isSpecialOn:\n${offenders.join('\n')}`);
});

test('name-keyed special sites check isSpecialOn', () => {
  // Specials found by the hero's name rather than its data must ask the gate themselves
  const src = stripComments(fs.readFileSync(path.join(__dirname, '..', 'gameManager.js'), 'utf8').replace(/\r\n/g, '\n'));
  const NAME_KEYED = ['  tryMonkDeflect(', '  processAngelResurrection(', '  checkPaladinShieldOfFaith('];
  for (const header of NAME_KEYED) {
    const range = bodyRange(src, header);
    assert.ok(range, `${header.trim()} exists`);
    assert.ok(src.slice(...range).includes('isSpecialOn('), `${header.trim()} must call isSpecialOn`);
  }
  // Inline checks: each name test that switches a special on also asks isSpecialOn on the same line
  const INLINE = [
    /name === 'Ace' && isSpecialOn\(/g,
    /name === 'Cavalier' && isSpecialOn\(/g,
    /name === 'Sorcerer' && isSpecialOn\(/g,
  ];
  const bare = [/name === 'Ace' && attackRoll/, /name === 'Cavalier' && damage/, /name === 'Sorcerer' && player\.twinSpellActive/];
  for (const re of bare) assert.ok(!re.test(src), `a name check without isSpecialOn: ${re}`);
  for (const re of INLINE) assert.ok((src.match(re) || []).length > 0, `expected ${re}`);
});

test('Swordsman crits only on 20 once its special is lost', () => {
  const gm = makeManager();
  const swordsman = fresh(gm, 'Swordsman');
  setD20(18);
  assert.equal(calculateAttackRoll(swordsman.Accuracy, false, false, swordsman).isCritical, true);
  swordsman.specialLost = { by: '1-0', special: 'Critical Strikes' };
  setD20(18);
  assert.equal(calculateAttackRoll(swordsman.Accuracy, false, false, swordsman).isCritical, false);
  setD20(20);
  assert.equal(calculateAttackRoll(swordsman.Accuracy, false, false, swordsman).isCritical, true);
});
