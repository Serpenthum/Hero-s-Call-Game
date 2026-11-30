// Battle Focus: a hero must focus an enemy before acting; the focus locks as soon as it is chosen.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice, select } = require('./support/battle');
const { classifyAbility } = require('../abilityTargeting');
const heroList = require('../heros.json');

const ENEMIES = ['Warlock', 'Shroomguard', 'Plague Spreader'];
let gm;

beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(resetDice);

// The named hero acts first for p0, with Fighter and Cleric behind it.
function battle(first, enemies = ENEMIES) {
  return startBattle(gm, [first, 'Fighter', 'Cleric'], enemies);
}

function killFocus(game) {
  hero(game, 1, 'Warlock').currentHP = 1;
  setD20(20);
  select(gm, 'p0', 'Warlock');
  const result = gm.basicAttack('p0', 'Warlock');
  assert.equal(result.success, true, result.error);
  assert.ok(hero(game, 1, 'Warlock').currentHP <= 0, 'the focus fell');
}

const FALLEN = { success: false, error: 'Your focused target has fallen' };
const pick = (r) => ({ success: r.success, error: r.error });

test('classifyAbility matches the design table', () => {
  const self = { kind: 'self', damaging: false };
  const all = { kind: 'all', damaging: true };
  const enemy = { kind: 'enemy', damaging: true };
  const selfAbilities = ['Druid', 'Champion', 'Berserker', 'Engineer', 'Medic'];
  const allAbilities = ['Wizard', 'Bomber'];

  for (const h of heroList) {
    if (h.disabled) continue;
    const caster = { name: h.name, statusEffects: {} };
    for (const ability of h.Ability || []) {
      let expected = enemy;
      if (selfAbilities.includes(h.name)) expected = self;
      if (allAbilities.includes(h.name)) expected = all;
      if (h.name === 'Beast Tamer') expected = self;
      assert.deepEqual(classifyAbility(ability, caster), expected, `${h.name} / ${ability.name}`);
    }
  }

  const tamer = heroList.find(h => h.name === 'Beast Tamer');
  assert.deepEqual(classifyAbility(tamer.Ability[0], { name: 'Beast Tamer', statusEffects: { beast_active: false } }), self);
  assert.deepEqual(classifyAbility(tamer.Ability[0], { name: 'Beast Tamer', statusEffects: { beast_active: true } }), enemy);
});

test('every action needs a focus', () => {
  const cases = [
    ['Barbarian', (g) => gm.basicAttack('p0', 'Warlock')],
    ['Barbarian', (g) => gm.useAbility('p0', 0, 'Warlock')],
    ['Druid', (g) => gm.useAbility('p0', 0, 'Warlock')],
    ['Berserker', (g) => gm.useAbility('p0', 0, 'Warlock')],
    ['Wizard', (g) => gm.useAbility('p0', 0, 'Warlock')],
    ['Beast Tamer', (g) => gm.useAbility('p0', 0, 'Warlock')],
    ['Mech', (g) => gm.activateSpecial('p0')],
    ['Diplomat', (g) => gm.activateSpecial('p0')],
    ['Timekeeper', (g) => gm.useTimekeeperSelectedAbility('p0', 'Warlock', 'Fighter', 0)]
  ];
  for (const [name, act] of cases) {
    gm = makeManager();
    const game = battle(name);
    const result = act(game);
    assert.deepEqual(pick(result), { success: false, error: 'Focus an enemy first' }, name);
    assert.equal(!!game.players[0].focusLocked, false, name);
  }
});

test('focus locks when chosen', () => {
  const game = battle('Barbarian');
  select(gm, 'p0', 'Warlock');
  assert.equal(game.players[0].focusLocked, true);
  assert.deepEqual(pick(gm.selectTarget('p0', 'Shroomguard')), { success: false, error: 'Focus is locked for this turn' });
  assert.equal(game.players[0].selectedTarget, 'Warlock');
});

test('a taunt forces the focus, and locks it', () => {
  const game = battle('Fighter');
  hero(game, 0, 'Fighter').statusEffects.taunt = { target: 'Shroomguard', duration: 1 };
  const result = gm.selectTarget('p0', 'Warlock');
  assert.equal(result.success, true, result.error);
  assert.equal(result.forced, true);
  assert.equal(game.players[0].selectedTarget, 'Shroomguard');
  assert.equal(game.players[0].focusLocked, true);
  assert.deepEqual(pick(gm.selectTarget('p0', 'Shroomguard')), { success: false, error: 'Focus is locked for this turn' });
});

test('focus stays locked after the first action', () => {
  const locked = { success: false, error: 'Focus is locked for this turn' };
  const actions = [
    ['Barbarian', () => gm.basicAttack('p0', 'Shroomguard')],
    ['Barbarian', () => gm.useAbility('p0', 0, 'Shroomguard')],
    ['Diplomat', () => gm.activateSpecial('p0')]
  ];
  for (const [name, act] of actions) {
    gm = makeManager();
    const game = battle(name);
    select(gm, 'p0', 'Shroomguard');
    const result = act();
    assert.equal(result.success, true, `${name}: ${result.error}`);
    assert.equal(gm.getCurrentTurnInfo(game).player.id, 'p0', `${name}: still p0's turn`);
    assert.equal(game.players[0].focusLocked, true, name);
    assert.deepEqual(pick(gm.selectTarget('p0', 'Warlock')), locked, name);
    assert.equal(game.players[0].selectedTarget, 'Shroomguard', name);
  }
});

test('Mech Self Destruct ends the turn and clears its focus', () => {
  const game = battle('Mech');
  select(gm, 'p0', 'Shroomguard');
  assert.equal(gm.activateSpecial('p0').success, true);
  // The Mech died, so p1 now acts; p0's stale focus must not be broadcast during p1's turn
  assert.equal(game.phase, 'battle');
  assert.equal(gm.getCurrentTurnInfo(game).player.id, 'p1');
  assert.equal(game.players[0].selectedTarget, null);
  assert.equal(game.players[0].focusLocked, false);
  assert.equal(game.players[1].focusLocked, false);
  const state = gm.getFullGameState(game);
  assert.equal(state.players[0].selectedTarget, null);
  assert.equal(state.players[0].focusLocked, false);
});

test('single-target damaging actions are lost when the focus falls', () => {
  let game = battle('Barbarian');
  killFocus(game);
  assert.deepEqual(pick(gm.useAbility('p0', 0, 'Warlock')), FALLEN, 'Barbarian ability');

  // Cleave hits the focus and splashes a neighbour: still lost with the focus
  gm = makeManager();
  game = startBattle(gm, ['Fighter', 'Wizard', 'Cleric'], ENEMIES);
  killFocus(game);
  assert.deepEqual(pick(gm.useAbility('p0', 0, 'Warlock')), FALLEN, 'Cleave');

  gm = makeManager();
  game = battle('Timekeeper');
  killFocus(game);
  assert.deepEqual(pick(gm.useAbility('p0', 0, 'Warlock', 'Fighter')), FALLEN, 'Chrono Shift');
  assert.deepEqual(pick(gm.useTimekeeperSelectedAbility('p0', 'Warlock', 'Fighter', 0)), FALLEN, 'Chrono Shift pick');
});

test('a silenced hero with a fallen focus is told it is silenced', () => {
  const game = battle('Barbarian');
  killFocus(game);
  hero(game, 0, 'Barbarian').statusEffects.silenced = true;
  assert.deepEqual(pick(gm.useAbility('p0', 0, 'Warlock')),
    { success: false, error: 'Hero is silenced and cannot use abilities' });
});

test('a stunned hero is refused its ability', () => {
  const game = battle('Barbarian');
  hero(game, 0, 'Barbarian').statusEffects.stun = { active: true, duration: 1 };
  // Focus comes first on every turn, so the stun is what refuses the ability
  select(gm, 'p0', 'Warlock');
  assert.deepEqual(pick(gm.useAbility('p0', 0, 'Warlock')),
    { success: false, error: 'This hero is stunned and cannot use abilities' });
});

test('self, area and special actions survive a fallen focus', () => {
  let game = battle('Druid');
  hero(game, 0, 'Druid').currentHP = 5;
  killFocus(game);
  let result = gm.useAbility('p0', 0, 'Warlock');
  assert.equal(result.success, true, result.error);
  assert.ok(hero(game, 0, 'Druid').currentHP > 5);

  gm = makeManager();
  game = battle('Berserker');
  killFocus(game);
  result = gm.useAbility('p0', 0, 'Warlock');
  assert.equal(result.success, true, result.error);

  gm = makeManager();
  game = battle('Diplomat');
  killFocus(game);
  result = gm.activateSpecial('p0');
  assert.equal(result.success, true, result.error);

  gm = makeManager();
  game = battle('Beast Tamer');
  killFocus(game);
  result = gm.useAbility('p0', 0, 'Warlock');
  assert.equal(result.success, true, result.error);
  assert.equal(hero(game, 0, 'Beast Tamer').statusEffects.beast_active, true);

  // Area attacks still go off: Fireball and Self Destruct hit the enemies left standing
  gm = makeManager();
  game = battle('Wizard');
  killFocus(game);
  result = gm.useAbility('p0', 0, 'Warlock');
  assert.equal(result.success, true, result.error);
  assert.equal(result.target, 'All Enemies');

  gm = makeManager();
  game = battle('Mech');
  killFocus(game);
  result = gm.activateSpecial('p0');
  assert.equal(result.success, true, result.error);
});

test('Chrono Shift pick is made once, and only after Chrono Shift', () => {
  const game = startBattle(gm, ['Timekeeper', 'Blood Hunter', 'Cleric'], ENEMIES);
  const warlock = hero(game, 1, 'Warlock');
  warlock.HP = 200;
  warlock.currentHP = 200;
  select(gm, 'p0', 'Warlock');
  const none = { success: false, error: 'No Chrono Shift pick is pending' };
  assert.deepEqual(pick(gm.useTimekeeperSelectedAbility('p0', 'Warlock', 'Blood Hunter', 0)), none, 'no Chrono Shift yet');

  setD20(20);
  const shift = gm.useAbility('p0', 0, 'Warlock', 'Blood Hunter');
  assert.equal(shift.success, true, shift.error);
  assert.ok(shift.results.some(r => r.type === 'ability_selection_required'), 'Blood Hunter has two abilities to pick from');

  assert.deepEqual(pick(gm.useTimekeeperSelectedAbility('p0', 'Warlock', 'Cleric', 0)), none, 'a different ally');
  const first = gm.useTimekeeperSelectedAbility('p0', 'Warlock', 'Blood Hunter', 0);
  assert.equal(first.success, true, first.error);
  assert.deepEqual(pick(gm.useTimekeeperSelectedAbility('p0', 'Warlock', 'Blood Hunter', 1)), none, 'a second pick');
});

test('hasNoActionsLeft is false while a Chrono Shift pick is pending', () => {
  const game = startBattle(gm, ['Timekeeper', 'Blood Hunter', 'Cleric'], ENEMIES);
  const warlock = hero(game, 1, 'Warlock');
  warlock.HP = 200;
  warlock.currentHP = 200;
  select(gm, 'p0', 'Warlock');
  setD20(20);
  assert.equal(gm.basicAttack('p0', 'Warlock').success, true);
  const shift = gm.useAbility('p0', 0, 'Warlock', 'Blood Hunter');
  assert.equal(shift.success, true, shift.error);
  assert.ok(game.players[0].pendingChronoPick, 'a pick is pending');
  assert.equal(gm.hasNoActionsLeft(game), false, 'the pick is still open');
  assert.equal(gm.useTimekeeperSelectedAbility('p0', 'Warlock', 'Blood Hunter', 0).success, true);
  assert.equal(gm.hasNoActionsLeft(game), true, 'nothing left once the pick is made');
});

test('a revived focus is still focused', () => {
  const game = startBattle(gm, ['Barbarian', 'Fighter', 'Cleric'], ['Fighter', 'Angel', 'Cleric']);
  const fighter = hero(game, 1, 'Fighter');
  fighter.currentHP = 1;
  setD20(20);
  select(gm, 'p0', 'Fighter');
  assert.equal(gm.basicAttack('p0', 'Fighter').success, true);
  assert.ok(fighter.currentHP > 0);
  assert.equal(fighter.resurrected, true);
  assert.equal(game.players[0].selectedTarget, 'Fighter');
  assert.equal(gm.isFocusFallen(game, game.players[0]), false);
  const result = gm.useAbility('p0', 0, 'Fighter');
  assert.equal(result.success, true, result.error);
});

test('untargetable enemies cannot be focused', () => {
  const game = battle('Barbarian');
  hero(game, 1, 'Warlock').statusEffects.untargetable = true;
  assert.deepEqual(pick(gm.selectTarget('p0', 'Warlock')), { success: false, error: "Can't be Focused" });
  assert.equal(game.players[0].selectedTarget, null);
});

test('the hero that triggered a Vanish can still focus it', () => {
  const game = battle('Barbarian');
  const warlock = hero(game, 1, 'Warlock');
  warlock.statusEffects.untargetable = true;
  warlock.statusEffects.untargetableAttacker = 'Barbarian';
  warlock.statusEffects.untargetableAttackerId = hero(game, 0, 'Barbarian').id;
  const result = gm.selectTarget('p0', 'Warlock');
  assert.equal(result.success, true, result.error);
  assert.equal(game.players[0].selectedTarget, 'Warlock');
});

test('no focusable enemy leaves no actions', () => {
  const game = battle('Barbarian');
  assert.equal(gm.hasNoActionsLeft(game), false);
  for (const name of ENEMIES) hero(game, 1, name).statusEffects.untargetable = true;
  assert.equal(gm.hasNoActionsLeft(game), true);
});

test('hasNoActionsLeft after the focus falls', () => {
  let game = battle('Barbarian');
  killFocus(game);
  assert.equal(gm.hasNoActionsLeft(game), true, 'Barbarian has only damaging actions left');

  gm = makeManager();
  game = battle('Druid');
  killFocus(game);
  assert.equal(gm.hasNoActionsLeft(game), false, 'Druid can still Wildshape');
  assert.equal(gm.useAbility('p0', 0, 'Warlock').success, true);
  assert.equal(gm.hasNoActionsLeft(game), true);

  gm = makeManager();
  game = battle('Wizard');
  killFocus(game);
  assert.equal(gm.hasNoActionsLeft(game), false, 'Wizard can still Fireball');
  assert.equal(gm.useAbility('p0', 0, 'Warlock').success, true);
  assert.equal(gm.hasNoActionsLeft(game), true);

  gm = makeManager();
  game = battle('Mech');
  killFocus(game);
  assert.equal(gm.hasNoActionsLeft(game), false, 'Mech can still Self Destruct');
});

test('focus lock resets at turn change', () => {
  const game = battle('Barbarian');
  select(gm, 'p0', 'Shroomguard');
  assert.equal(gm.basicAttack('p0', 'Shroomguard').success, true);
  assert.equal(gm.endTurn('p0').success, true);
  assert.equal(game.players[0].focusLocked, false);
  assert.equal(game.players[0].selectedTarget, null);
  select(gm, 'p1', 'Barbarian');
  assert.equal(game.players[1].selectedTarget, 'Barbarian');
});

test('focus lock survives rekeyPlayer', () => {
  const game = battle('Barbarian');
  select(gm, 'p0', 'Shroomguard');
  assert.equal(gm.basicAttack('p0', 'Shroomguard').success, true);
  gm.rekeyPlayer(game, 'p0', 'p0b');
  assert.deepEqual(pick(gm.selectTarget('p0b', 'Warlock')), { success: false, error: 'Focus is locked for this turn' });
  assert.equal(game.players[0].selectedTarget, 'Shroomguard');
  assert.equal(gm.getFullGameState(game).players[0].focusLocked, true);
});

test('game state carries focus and targeting', () => {
  const game = battle('Barbarian');
  select(gm, 'p0', 'Warlock');
  let state = gm.getFullGameState(game);
  assert.equal(state.players[0].selectedTarget, 'Warlock');
  assert.deepEqual(state.activeHero.abilityTargeting, [{ kind: 'enemy', damaging: true }]);
  assert.equal(state.players[0].focusLocked, true, 'locked when chosen');
  assert.equal(gm.basicAttack('p0', 'Warlock').success, true);
  state = gm.getFullGameState(game);
  assert.equal(state.players[0].focusLocked, true);
});

test('focusedHero looks only at the enemy team', () => {
  const game = startBattle(gm, ['Barbarian', 'Fighter', 'Cleric'], ['Fighter', 'Angel', 'Cleric']);
  select(gm, 'p0', 'Fighter');
  assert.equal(gm.focusedHero(game, game.players[0]), hero(game, 1, 'Fighter'));
});

test('a bribed hero that kills the Hoarder can still use an area ability', () => {
  const game = battle('Wizard', ['Hoarder', 'Shroomguard', 'Plague Spreader']);
  const hoarder = hero(game, 1, 'Hoarder');
  hero(game, 0, 'Wizard').statusEffects.cannotTargetWithAbility = { owner: 'Hoarder', ownerId: hoarder.id, duration: 1, source: 'Hoarder' };
  select(gm, 'p0', 'Hoarder');
  hoarder.currentHP = 1;
  setD20(20);
  assert.equal(gm.basicAttack('p0', 'Hoarder').success, true, 'the Bribe does not stop basic attacks');
  assert.ok(hoarder.currentHP <= 0, 'the Hoarder fell');
  const result = gm.useAbility('p0', 0, 'Hoarder');
  assert.equal(result.success, true, result.error);
});

// `first` acts, Bribed by the enemy Hoarder; the enemies have plenty of HP so nobody falls
function bribedBattle(first, enemies) {
  const game = startBattle(gm, [first, 'Cleric', 'Druid'], enemies);
  for (const h of game.players[1].team) { h.HP = 200; h.currentHP = 200; }
  const hoarder = hero(game, 1, 'Hoarder');
  hero(game, 0, first).statusEffects.cannotTargetWithAbility = { owner: 'Hoarder', ownerId: hoarder.id, duration: 1, source: 'Hoarder' };
  return { game, hoarder };
}
// An ability roll (hit or miss) against the named hero
const touched = (result, name) => result.results.some(r => r && r.type === 'ability_comprehensive' && r.target === name);

test('a bribed area ability skips the bribing Hoarder, focused or not', () => {
  for (const focusName of ['Hoarder', 'Shroomguard']) {
    gm = makeManager();
    setD20(20);
    const { game, hoarder } = bribedBattle('Wizard', ['Hoarder', 'Shroomguard', 'Plague Spreader']);
    select(gm, 'p0', focusName);
    const result = gm.useAbility('p0', 0, focusName);
    assert.equal(result.success, true, result.error);
    assert.equal(hoarder.currentHP, 200, `focus ${focusName}: the Hoarder takes no damage`);
    assert.ok(!touched(result, 'Hoarder'), `focus ${focusName}: no roll against the Hoarder`);
    assert.ok(hero(game, 1, 'Shroomguard').currentHP < 200 && hero(game, 1, 'Plague Spreader').currentHP < 200);
  }
});

test('a bribed Cleave at the Hoarder hits only its neighbour; a single-target ability is refused', () => {
  setD20(20);
  // Cleave hits the focus and the enemy to its left
  let { game, hoarder } = bribedBattle('Fighter', ['Shroomguard', 'Hoarder', 'Plague Spreader']);
  select(gm, 'p0', 'Hoarder');
  const cleave = gm.useAbility('p0', 0, 'Hoarder');
  assert.equal(cleave.success, true, cleave.error);
  assert.equal(hoarder.currentHP, 200, 'the Hoarder is skipped');
  assert.ok(hero(game, 1, 'Shroomguard').currentHP < 200 || hero(game, 1, 'Plague Spreader').currentHP < 200, 'the neighbour is hit');
  assert.ok(!touched(cleave, 'Hoarder'));

  gm = makeManager();
  ({ game, hoarder } = bribedBattle('Barbarian', ['Shroomguard', 'Hoarder', 'Plague Spreader']));
  select(gm, 'p0', 'Hoarder');
  assert.deepEqual(pick(gm.useAbility('p0', 0, 'Hoarder')), { success: false, error: 'Cannot use abilities against Hoarder (Bribed)' });
  assert.equal(game.players[0].hasUsedAbility, false);
});

test('a bribed Cleave next to the Hoarder skips it as the neighbour', () => {
  setD20(20);
  const { game, hoarder } = bribedBattle('Fighter', ['Hoarder', 'Shroomguard', 'Plague Spreader']);
  select(gm, 'p0', 'Shroomguard');
  const cleave = gm.useAbility('p0', 0, 'Shroomguard');
  assert.equal(cleave.success, true, cleave.error);
  assert.equal(hoarder.currentHP, 200);
  assert.ok(hero(game, 1, 'Shroomguard').currentHP < 200);
});

test('the state marks a bribed ability that has no one left to hit', () => {
  const { game } = bribedBattle('Barbarian', ['Hoarder', 'Shroomguard', 'Plague Spreader']);
  select(gm, 'p0', 'Hoarder');
  assert.deepEqual(gm.getFullGameState(game).activeHero.abilityBribed, [true]);
  gm = makeManager();
  const wiz = bribedBattle('Wizard', ['Hoarder', 'Shroomguard', 'Plague Spreader']);
  select(gm, 'p0', 'Hoarder');
  assert.deepEqual(gm.getFullGameState(wiz.game).activeHero.abilityBribed, [false]);
});

test('a bribed ally ordered by Chrono Shift to use an area ability skips the Hoarder', () => {
  const enemies = ['Hoarder', 'Shroomguard', 'Plague Spreader'];
  const game = startBattle(gm, ['Timekeeper', 'Wizard', 'Cleric'], enemies);
  for (const h of game.players[1].team) { h.HP = 200; h.currentHP = 200; }
  const hoarder = hero(game, 1, 'Hoarder');
  hero(game, 0, 'Wizard').statusEffects.cannotTargetWithAbility = { owner: 'Hoarder', ownerId: hoarder.id, duration: 1, source: 'Hoarder' };
  select(gm, 'p0', 'Hoarder');
  assert.ok(!gm.getFullGameState(game).activeHero.chronoShiftBlocks.some(b => b.name === 'Wizard'), 'Fireball still has targets');
  setD20(20);
  const result = gm.useAbility('p0', 0, 'Hoarder', 'Wizard');
  assert.equal(result.success, true, result.error);
  assert.equal(hoarder.currentHP, 200);
  assert.ok(hero(game, 1, 'Shroomguard').currentHP < 200);
});

test('Chrono Shift cannot order a silenced or stunned ally, and nothing is spent', () => {
  const game = startBattle(gm, ['Timekeeper', 'Fighter', 'Cleric'], ENEMIES);
  const warlock = hero(game, 1, 'Warlock');
  warlock.HP = 200;
  warlock.currentHP = 200;
  select(gm, 'p0', 'Warlock');
  hero(game, 0, 'Fighter').statusEffects.silenced = { active: true, duration: 1 };
  hero(game, 0, 'Cleric').statusEffects.stun = { active: true, duration: 1 };
  assert.deepEqual(pick(gm.useAbility('p0', 0, 'Warlock', 'Fighter')),
    { success: false, error: 'Fighter is silenced and cannot be ordered' });
  assert.deepEqual(pick(gm.useAbility('p0', 0, 'Warlock', 'Cleric')),
    { success: false, error: 'Cleric is stunned and cannot be ordered' });
  assert.equal(game.players[0].hasUsedAbility, false, 'Chrono Shift is not used up');
  assert.equal(warlock.currentHP, 200);

  hero(game, 0, 'Fighter').statusEffects.silenced = false;
  setD20(20);
  const shift = gm.useAbility('p0', 0, 'Warlock', 'Fighter');
  assert.equal(shift.success, true, shift.error);
});

test('a Chrono Shift pick is refused if the ally is silenced', () => {
  const game = startBattle(gm, ['Timekeeper', 'Blood Hunter', 'Cleric'], ENEMIES);
  const warlock = hero(game, 1, 'Warlock');
  warlock.HP = 200;
  warlock.currentHP = 200;
  select(gm, 'p0', 'Warlock');
  setD20(20);
  assert.equal(gm.useAbility('p0', 0, 'Warlock', 'Blood Hunter').success, true);
  hero(game, 0, 'Blood Hunter').statusEffects.silenced = true;
  assert.deepEqual(pick(gm.useTimekeeperSelectedAbility('p0', 'Warlock', 'Blood Hunter', 0)),
    { success: false, error: 'Blood Hunter is silenced and cannot be ordered' });
});

// A Timekeeper battle with a living, tough focus
function chronoBattle(allies, enemies = ENEMIES) {
  const game = startBattle(gm, ['Timekeeper', ...allies], enemies);
  const focus = hero(game, 1, enemies[0]);
  focus.HP = 200;
  focus.currentHP = 200;
  select(gm, 'p0', enemies[0]);
  return { game, focus };
}

test('Chrono Shift cannot order a dismounted Dragon Rider, and nothing is spent', () => {
  const { game, focus } = chronoBattle(['Dragon Rider', 'Cleric']);
  hero(game, 0, 'Dragon Rider').permanentDisables = { abilities: true };
  assert.deepEqual(pick(gm.useAbility('p0', 0, 'Warlock', 'Dragon Rider')),
    { success: false, error: "Dragon Rider can't use its ability and cannot be ordered" });
  assert.equal(game.players[0].hasUsedAbility, false);
  assert.equal(focus.currentHP, 200);
  const blocks = gm.getFullGameState(game).activeHero.chronoShiftBlocks;
  assert.deepEqual(blocks.find(b => b.name === 'Dragon Rider').label, 'Dismounted');
});

test('an ally with no ability, or one not on the team, is refused and nothing is spent', () => {
  const { game } = chronoBattle(['Brawler', 'Cleric']);
  assert.deepEqual(pick(gm.useAbility('p0', 0, 'Warlock', 'Brawler')),
    { success: false, error: 'Brawler has no abilities to copy' });
  assert.deepEqual(pick(gm.useAbility('p0', 0, 'Warlock', 'Nobody')),
    { success: false, error: 'Invalid ally selection for Chrono Shift' });
  assert.equal(game.players[0].hasUsedAbility, false, 'Chrono Shift is not used up');
  setD20(20);
  assert.equal(gm.useAbility('p0', 0, 'Warlock', 'Cleric').success, true, 'a valid ally can still be ordered');
});

test('a bribed ally cannot be ordered against the Hoarder who bribed it', () => {
  const enemies = ['Hoarder', 'Shroomguard', 'Plague Spreader'];
  const { game, focus } = chronoBattle(['Fighter', 'Druid'], enemies);
  const bribe = () => ({ owner: 'Hoarder', ownerId: focus.id, duration: 1, duration_unit: 'caster_turn', source: 'Hoarder' });
  hero(game, 0, 'Fighter').statusEffects.cannotTargetWithAbility = bribe();
  hero(game, 0, 'Druid').statusEffects.cannotTargetWithAbility = bribe();
  assert.deepEqual(pick(gm.useAbility('p0', 0, 'Hoarder', 'Fighter')),
    { success: false, error: 'Fighter is bribed and cannot be ordered against Hoarder' });
  assert.equal(game.players[0].hasUsedAbility, false);
  assert.equal(focus.currentHP, 200);
  const blocks = gm.getFullGameState(game).activeHero.chronoShiftBlocks;
  assert.equal(blocks.find(b => b.name === 'Fighter').label, 'Bribed by Hoarder');
  assert.ok(!blocks.some(b => b.name === 'Druid'), 'a self ability never touches the Hoarder');
  setD20(20);
  assert.equal(gm.useAbility('p0', 0, 'Hoarder', 'Druid').success, true, 'a bribed ally may still use a self ability');
});

test('a bribed ally can be ordered at another focus', () => {
  const { game } = chronoBattle(['Fighter', 'Cleric'], ['Shroomguard', 'Hoarder', 'Plague Spreader']);
  const hoarder = hero(game, 1, 'Hoarder');
  hero(game, 0, 'Fighter').statusEffects.cannotTargetWithAbility =
    { owner: 'Hoarder', ownerId: hoarder.id, duration: 1, duration_unit: 'caster_turn', source: 'Hoarder' };
  setD20(20);
  assert.equal(gm.useAbility('p0', 0, 'Shroomguard', 'Fighter').success, true);
});
