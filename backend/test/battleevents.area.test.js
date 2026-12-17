// Battle event `hits` on the triggers of the two area specials (Pyromancer's Endless Burn, Plague Spreader's Aura of
// Death): who was reached and the HP each lost to it, so the client can play each special apart from whatever else
// changed a hero's HP in the same turn change. Built the way gameServer's withBattleEvent builds them.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, setD20, setRandom, resetDice } = require('./support/battle');
const { snapshotBattle, buildBattleEvent } = require('../battleEvents');

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const endTurnEvent = (game, playerId) => {
  const before = snapshotBattle(game);
  game.soundNotes = [];
  const result = gm.endTurn(playerId);
  const event = buildBattleEvent(before, game, { kind: 'tick' });
  delete game.soundNotes;
  return { result, event };
};
const lostBy = trigger => Object.fromEntries(trigger.hits.map(h => [h.key, h.lost]));

test('Endless Burn: the trigger lists the Pyromancer and every enemy with what each lost', () => {
  const game = startBattle(gm, ['Pyromancer', 'Swordsman', 'Fighter'], ['Paladin', 'Swordsman', 'Warden']);
  const { result, event } = endTurnEvent(game, 'p0');
  assert.equal(result.success, true);
  const burn = (event.triggers || []).find(t => t.special === 'Endless Burn');
  assert.ok(burn, 'the event carries an Endless Burn trigger');
  assert.equal(burn.key, 'p0:0');
  assert.deepEqual(burn.hits.map(h => h.key).sort(), ['p0:0', 'p1:0', 'p1:1', 'p1:2']);
  // Nothing else happened in this turn change: each row's loss is exactly the burn's
  const lost = lostBy(burn);
  event.targets.forEach(t => assert.equal(-t.delta, lost[t.key], `${t.key} lost what the burn took`));
  burn.hits.forEach(h => assert.ok(h.lost >= 1 && h.lost <= 4, '1D4'));
});

test('Endless Burn and the next hero\'s Aura of Death in one turn change: two triggers whose losses add up to each row', () => {
  const game = startBattle(gm, ['Pyromancer', 'Swordsman', 'Fighter'], ['Plague Spreader', 'Swordsman', 'Warden']);
  const { event } = endTurnEvent(game, 'p0');
  const burn = event.triggers.find(t => t.special === 'Endless Burn');
  const aura = event.triggers.find(t => t.special === 'Aura of Death');
  assert.ok(burn && aura);
  assert.equal(aura.key, 'p1:0');
  // The aura reaches every other hero, both sides, never the Plague Spreader
  assert.deepEqual(aura.hits.map(h => h.key).sort(), ['p0:0', 'p0:1', 'p0:2', 'p1:1', 'p1:2']);
  const burned = lostBy(burn);
  const sick = lostBy(aura);
  event.targets.forEach(t => {
    assert.equal(-t.delta, (burned[t.key] || 0) + (sick[t.key] || 0), `${t.key}: burn + aura = its loss`);
  });
});
