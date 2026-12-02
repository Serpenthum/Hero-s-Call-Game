// Hero roles for the balance report's team shapes (spec 2026-12-01 "Roles"): every enabled hero has exactly one of
// the six roles, and the file names no hero that is not enabled.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const roles = require('../bot/roles.json');
const heroes = require('../heros.json');
const { ROLES } = require('../bot/shapes');

test('roles.json: every enabled hero has one of the six roles, and only enabled heroes are named', () => {
  assert.deepEqual(ROLES, ['Tank', 'Support', 'Burst', 'AOE', 'Specialist', 'DPS']);
  const enabled = heroes.filter(h => !h.disabled).map(h => h.name);
  const missing = enabled.filter(name => !(name in roles));
  assert.deepEqual(missing, [], `enabled heroes with no role (add them to backend/bot/roles.json): ${missing.join(', ')}`);
  const strange = Object.entries(roles).filter(([, role]) => !ROLES.includes(role));
  assert.deepEqual(strange, [], 'every role is one of the six');
  const extra = Object.keys(roles).filter(name => !enabled.includes(name));
  assert.deepEqual(extra, [], `heroes in roles.json that are not enabled: ${extra.join(', ')}`);
});

test('roles.json: the counts David gave (7 Tank, 6 Support, 9 Burst, 6 AOE, 7 Specialist, 6 DPS)', () => {
  const counts = {};
  Object.values(roles).forEach(role => { counts[role] = (counts[role] || 0) + 1; });
  assert.deepEqual(counts, { Tank: 7, Support: 6, Burst: 9, AOE: 6, Specialist: 7, DPS: 6 });
});
