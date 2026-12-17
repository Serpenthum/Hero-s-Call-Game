// Sudden death (docs/superpowers/specs/2026-12-02-sudden-death-design.md): from turn 40 on, every standing hero
// loses (turn - 39) HP at the end of each turn. Plain HP loss, applied once per turn whichever way the turn ends.
const { test, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, heroAt, setD20, setRandom, resetDice } = require('./support/battle');
const { playGame } = require('../bot/play');
const GameManager = require('../gameManager');

const PLAIN_A = ['Fighter', 'Swordsman', 'Brawler'];
const PLAIN_B = ['Barbarian', 'Cleric', 'Warden'];

let gm;
beforeEach(() => { gm = makeManager(); setD20(15); setRandom(0.5); });
afterEach(() => resetDice());

const heroes = game => game.players.flatMap(p => p.team);
const hps = game => heroes(game).map(h => h.currentHP);
const turnOf = game => game.turnsTaken[0] + game.turnsTaken[1];
const mover = game => gm.getCurrentTurnInfo(game).player.id;
const endTurn = game => gm.endTurn(mover(game));
// Jumps the turn count so the turn in progress is turn n (the side to move does not change)
const atTurn = (game, n) => { game.turnsTaken = [Math.ceil(n / 2), Math.floor(n / 2)]; };
const setHp = (h, hp) => { h.currentHP = hp; };
const sdEntries = game => game.log.filter(e => e.action === 'Sudden death');

describe('when it happens and how much', () => {
  test('constants are the ones the design gives', () => {
    assert.equal(GameManager.SUDDEN_DEATH_START, 40);
    assert.equal(GameManager.SUDDEN_DEATH_WARNING, 35);
  });

  test('no loss in turns 1 to 39; then 1, 2, 3, 4 at the ends of turns 40, 41, 42, 43', () => {
    const game = startBattle(gm, PLAIN_A, PLAIN_B);
    const full = hps(game);
    for (let turn = 1; turn <= 39; turn++) {
      assert.equal(turnOf(game), turn);
      const r = endTurn(game);
      assert.equal(r.success, true);
      assert.equal(r.suddenDeath, null);
      assert.deepEqual(hps(game), full, `no loss at the end of turn ${turn}`);
    }
    let lost = 0;
    for (const [turn, loss] of [[40, 1], [41, 2], [42, 3], [43, 4]]) {
      assert.equal(turnOf(game), turn);
      const r = endTurn(game);
      lost += loss;
      assert.deepEqual(r.suddenDeath && { turn: r.suddenDeath.turn, loss: r.suddenDeath.loss }, { turn, loss });
      assert.deepEqual(hps(game), full.map(hp => hp - lost), `every hero lost ${loss} more at the end of turn ${turn}`);
    }
    assert.equal(sdEntries(game).length, 4);
  });

  test('a hero with less HP than the loss loses what it has and the hit says so', () => {
    const game = startBattle(gm, PLAIN_A, PLAIN_B);
    atTurn(game, 44); // loss 5
    setHp(hero(game, 1, 'Cleric'), 2);
    const r = endTurn(game);
    const hit = r.suddenDeath.hits.find(h => h.name === 'Cleric');
    assert.deepEqual(hit, { side: 1, slot: 1, name: 'Cleric', lost: 2, hp: 0 });
  });
});

describe('once per turn, whichever way the turn ends', () => {
  test('a second end-of-turn pass in the same turn takes nothing', () => {
    const game = startBattle(gm, PLAIN_A, PLAIN_B);
    atTurn(game, 40);
    assert.ok(gm.applySuddenDeath(game), 'the first pass applies');
    const after = hps(game);
    assert.equal(gm.applySuddenDeath(game), null, 'the second pass in turn 40 does not');
    assert.deepEqual(hps(game), after);
  });

  test('a hero that falls in its own turn ends the turn (auto end-turn): the loss is applied once', () => {
    // Fighter attacks Warden and misses by enough for Retaliation; Fighter at 1 HP falls and the turn ends itself
    const game = startBattle(gm, PLAIN_A, ['Warden', 'Cleric', 'Barbarian']);
    atTurn(game, 40);
    const fighter = hero(game, 0, 'Fighter');
    setHp(fighter, 1);
    setD20(1);
    gm.selectTarget('p0', 'Warden');
    const before = hps(game);
    const r = gm.basicAttack('p0', 'Warden');
    assert.equal(r.success, true);
    assert.equal(fighter.currentHP, 0, 'precondition: Retaliation defeated the Fighter');
    assert.equal(turnOf(game), 41, 'the turn ended itself');
    assert.equal(sdEntries(game).length, 1, 'one loss for turn 40');
    // Everyone else lost exactly 1
    heroes(game).forEach((h, i) => { if (h !== fighter && h.name !== 'Warden') assert.equal(h.currentHP, before[i] - 1); });
  });

  test("a Mech's Self Destruct that defeats the Mech ends the turn: the loss is applied once, then turn 41 starts", () => {
    const game = startBattle(gm, ['Mech', 'Fighter', 'Swordsman'], PLAIN_B);
    atTurn(game, 40);
    gm.selectTarget('p0', 'Cleric');
    const mech = hero(game, 0, 'Mech');
    const r = gm.activateSpecial('p0');
    assert.equal(r.success, true);
    assert.equal(mech.currentHP, 0, 'precondition: the Mech fell');
    assert.equal(turnOf(game), 41);
    const sd = r.results.find(x => x.type === 'sudden_death');
    assert.equal(sd.loss, 1);
    assert.equal(sd.hits.some(h => h.name === 'Mech'), false, 'the fallen Mech is not hit');
    assert.equal(sdEntries(game).length, 1);
    assert.equal(sdEntries(game)[0].turn.side, 0, "the entry belongs to the Mech's turn");
    // The next end of turn is turn 41's: 2
    const r2 = endTurn(game);
    assert.equal(r2.suddenDeath.loss, 2);
  });

  test("Hacker falling in its own turn (the Hack control path) ends the turn once", () => {
    const game = startBattle(gm, ['Hacker', 'Fighter', 'Swordsman'], PLAIN_B);
    atTurn(game, 40);
    const hacker = hero(game, 0, 'Hacker');
    // Hacker falls in its own turn (settleControlAfterAction ends the turn through endTurn)
    setHp(hacker, 0);
    gm.updatePassiveEffectsOnDeath(game, hacker, null, 'test');
    const ended = gm.settleControlAfterAction(game, 'p0', hacker, false);
    assert.equal(ended, true);
    assert.equal(sdEntries(game).length, 1);
    assert.equal(turnOf(game), 41);
  });
});

describe('plain health loss', () => {
  test('Defense, Arcane Shield, Protective Gear, Health Link, Poison Aura and Vanish do not answer it', () => {
    const game = startBattle(gm, ['Wizard', 'Engineer', 'Angel'], ['Shroomguard', 'Ninja', 'Warden']);
    atTurn(game, 49); // loss 10: more than Arcane Shield's 7
    const wizard = hero(game, 0, 'Wizard');
    const engineer = hero(game, 0, 'Engineer');
    const angel = hero(game, 0, 'Angel');
    const shroom = hero(game, 1, 'Shroomguard');
    const ninja = hero(game, 1, 'Ninja');
    wizard.currentHP = 15; wizard.statusEffects.arcaneShieldAvailable = true;
    engineer.statusEffects.turret_count = 2;
    hero(game, 1, 'Warden').statusEffects.health_link = { source: 'Angel', sourceId: angel.id };
    const before = hps(game);
    endTurn(game);
    heroes(game).forEach((h, i) => assert.equal(h.currentHP, Math.max(0, before[i] - 10), `${h.name} lost exactly 10`));
    assert.equal(wizard.statusEffects.arcaneShieldUsed, undefined, 'Arcane Shield not spent');
    assert.equal(engineer.statusEffects.turret_count, 2, 'no Turret sacrificed');
    assert.ok(hero(game, 1, 'Warden').statusEffects.health_link, 'Health Link not spent: nothing reflected');
    heroes(game).forEach(h => assert.ok(!(h.statusEffects.poison > 0), `${h.name} got no Poison from Poison Aura`));
    assert.ok(!ninja.statusEffects.untargetable, 'no Vanish');
    assert.ok(shroom.currentHP < before[3]);
  });

  test('summons are not hit: Turrets, Totems and the Beast stay', () => {
    const game = startBattle(gm, ['Engineer', 'Medic', 'Shaman'], ['Beast Tamer', 'Fighter', 'Warden']);
    atTurn(game, 41);
    hero(game, 0, 'Engineer').statusEffects.turret_count = 2;
    hero(game, 0, 'Shaman').statusEffects.totem_count = 2;
    hero(game, 1, 'Beast Tamer').statusEffects.beast_active = true;
    const r = endTurn(game);
    assert.equal(r.suddenDeath.hits.length, 6, 'one hit per hero, none for a summon');
    assert.equal(hero(game, 0, 'Engineer').statusEffects.turret_count, 2);
    assert.equal(hero(game, 0, 'Shaman').statusEffects.totem_count, 2);
    assert.equal(hero(game, 1, 'Beast Tamer').statusEffects.beast_active, true);
  });

  test('a heal at the end of the turn comes first, the loss after it', () => {
    const game = startBattle(gm, ['Druid', 'Fighter', 'Swordsman'], PLAIN_B);
    atTurn(game, 40);
    const fighter = hero(game, 0, 'Fighter');
    fighter.currentHP = 5;
    setRandom(0.99); // Healing Word 1D6 rolls 6
    endTurn(game);
    assert.equal(fighter.currentHP, 5 + 6 - 1);
    const end = game.log.filter(e => e.when === 'end').map(e => e.action);
    assert.deepEqual(end.slice(-2), ['Healing Word', 'Sudden death']);
  });
});

describe('falls and the end of the match', () => {
  test('a hero that falls to it goes through the normal death path (Last Stand, Collect Weapons)', () => {
    const game = startBattle(gm, ['Champion', 'Fighter', 'Swordsman'], ['Hoarder', 'Cleric', 'Warden']);
    atTurn(game, 40);
    setHp(hero(game, 0, 'Fighter'), 1);
    endTurn(game);
    const fighter = hero(game, 0, 'Fighter');
    assert.equal(fighter.currentHP, 0);
    assert.equal(fighter.deathProcessed, true);
    assert.equal(hero(game, 0, 'Champion').scalingBuffs.defense > 0, true, 'Last Stand counts the fallen ally');
    assert.equal(hero(game, 1, 'Hoarder').scalingBuffs.collectedDice.length, 1, 'Hoarder collects its dice');
    const entry = sdEntries(game)[0];
    assert.deepEqual(entry.falls.map(f => f.name), ['Fighter']);
    assert.equal(entry.rows.find(r => r.target.name === 'Fighter').killed, true);
    assert.equal(game.phase, 'battle');
  });

  test('a team that falls to it loses: the match ends with the other side the winner', () => {
    const game = startBattle(gm, PLAIN_A, PLAIN_B);
    atTurn(game, 42); // loss 3
    game.players[1].team.forEach(h => setHp(h, 3));
    const r = endTurn(game);
    assert.equal(game.phase, 'ended');
    assert.equal(game.winner, 'p0');
    assert.equal(r.winner, 'p0');
    assert.equal(r.gameState.winner, 'p0');
  });

  test('both teams falling together is the existing tie', () => {
    const game = startBattle(gm, PLAIN_A, PLAIN_B);
    atTurn(game, 40);
    heroes(game).forEach(h => setHp(h, 1));
    const r = endTurn(game);
    assert.equal(game.phase, 'ended');
    assert.equal(game.winner, 'TIE');
    assert.equal(r.winner, 'TIE');
  });

  test("a match the turn's own end already decided is left alone (a win is not turned into a tie)", () => {
    // Side 0's last hero falls to its own Poison at the end of its turn; side 1's last hero has 1 HP
    const game = startBattle(gm, PLAIN_A, PLAIN_B);
    atTurn(game, 40);
    const [a0, a1, a2] = game.players[0].team;
    setHp(a1, 0); setHp(a2, 0);
    a1.deathProcessed = true; a2.deathProcessed = true;
    game.playerHeroIndex[0] = 0;
    setHp(a0, 2); a0.statusEffects.poison = 2;
    const [b0, b1, b2] = game.players[1].team;
    setHp(b0, 1); setHp(b1, 0); setHp(b2, 0);
    const r = endTurn(game);
    assert.equal(r.suddenDeath, null);
    assert.equal(b0.currentHP, 1);
    assert.equal(game.winner, 'p1');
  });

  test("an Angel raises an ally that falls to it; an Angel that falls in the same loss can't", () => {
    let game = startBattle(gm, ['Angel', 'Fighter', 'Swordsman'], PLAIN_B);
    atTurn(game, 40);
    setHp(hero(game, 0, 'Fighter'), 1);
    endTurn(game);
    const fighter = hero(game, 0, 'Fighter');
    assert.equal(fighter.currentHP, Math.ceil(fighter.HP / 2), 'raised at half HP');
    const entry = sdEntries(game)[0];
    assert.equal(entry.rows.find(r => r.target.name === 'Fighter').killed, true);
    const raise = entry.reactions.find(r => r.action === 'Resurrect');
    assert.equal(raise.actor.name, 'Angel');
    assert.equal(raise.rows[0].amount, fighter.currentHP);
    assert.equal(game.log.filter(e => e.action === 'Healed').length, 0, 'the raise is not read as a heal');

    gm = makeManager();
    game = startBattle(gm, ['Angel', 'Fighter', 'Swordsman'], PLAIN_B);
    atTurn(game, 40);
    setHp(hero(game, 0, 'Fighter'), 1);
    setHp(hero(game, 0, 'Angel'), 1);
    endTurn(game);
    assert.equal(hero(game, 0, 'Fighter').currentHP, 0);
    assert.equal(hero(game, 0, 'Angel').currentHP, 0);
  });
});

describe('what the client is sent', () => {
  test('the state field before the warning, during it, and once sudden death is on', () => {
    const game = startBattle(gm, PLAIN_A, PLAIN_B);
    assert.deepEqual(gm.getFullGameState(game).suddenDeath, {
      startsAtTurn: 40, warningAtTurn: 35, turn: 1, warning: false, active: false, turnsLeft: 39, nextLoss: 0
    });
    atTurn(game, 34);
    endTurn(game);
    assert.deepEqual(gm.getFullGameState(game).suddenDeath, {
      startsAtTurn: 40, warningAtTurn: 35, turn: 35, warning: true, active: false, turnsLeft: 5, nextLoss: 0
    });
    atTurn(game, 39);
    const r = endTurn(game);
    assert.deepEqual(r.gameState.suddenDeath, {
      startsAtTurn: 40, warningAtTurn: 35, turn: 40, warning: false, active: true, turnsLeft: 0, nextLoss: 1
    });
    assert.equal(gm.getFullGameState(game).suddenDeath.nextLoss, 1);
  });

  test('the battle-log entry', () => {
    const game = startBattle(gm, PLAIN_A, PLAIN_B);
    atTurn(game, 41);
    const r = endTurn(game);
    const entry = sdEntries(game)[0];
    assert.equal(entry.actor, null);
    assert.equal(entry.kind, 'effect');
    assert.equal(entry.when, 'end');
    assert.equal(entry.note, 'every hero loses 2 health');
    assert.deepEqual(entry.suddenDeath, { turn: 41, loss: 2 });
    assert.equal(entry.turn.side, 0);
    assert.equal(entry.rows.length, 6);
    entry.rows.forEach(row => {
      assert.equal(row.outcome, 'hit');
      assert.equal(row.amount, -2);
      assert.equal(row.killed, false);
    });
    assert.deepEqual(entry.rows.map(r => `${r.target.side}:${r.target.slot}`), ['0:0', '0:1', '0:2', '1:0', '1:1', '1:2']);
    assert.deepEqual(r.gameState.log.slice(-1)[0], entry, 'the result carries it');
    assert.equal(game.log.filter(e => e.action === 'Damage').length, 0, 'no unexplained damage entries');
  });

  test("it credits nobody in the tally (no side's damage or defeats)", () => {
    const { tallyBattle } = require('../tally');
    const game = startBattle(gm, PLAIN_A, PLAIN_B);
    atTurn(game, 40);
    setHp(heroAt(game, 1, 0), 1);
    endTurn(game);
    const sides = tallyBattle({ log: game.log, teams: [[], []], winnerSide: null });
    assert.equal(sides[0].counters.damage, 0);
    assert.equal(sides[1].counters.damage, 0);
    assert.equal(sides[0].counters.defeats, 0);
  });
});

describe('matches that end before turn 40 are untouched', () => {
  // The same seeded bot game played twice on this code: with the rule, and with it stubbed out. A game that
  // ends before turn 40 must be the same game (winner, turns, every log entry). (Checked once against the code
  // before the rule too: the same seeds gave the same log hashes.)
  const play = async (seed, rule) => {
    const m = makeManager();
    if (!rule) m.applySuddenDeath = () => null;
    const job = {
      run: 'sd', match: 'sd', gameNo: seed, pairNo: seed, seed, dealSeed: seed * 7919, kind: 'battle', orders: 'draw',
      firstSide: 0, sides: [{ battle: 'fast' }, { battle: 'fast' }]
    };
    const record = await playGame(m, job);
    return { record, log: m.games.get(`arena-sd-${seed}`).log };
  };

  // Seeds picked for games that end late, just before turn 40 (re-picked 2026-12-03 for balance pass 2: seed 9
  // now runs to turn 42; 95 ends at 39; the one-off check against the code before the rule was made on 4, 9, 13;
  // re-picked 2026-12-14 for Crusher and Planar, which change the deals: 82 ends at 37, 249 at 36, 257 at 38;
  // re-picked 2026-12-16 for balance 4: 82 now runs to 47, 249 to 70, 257 ends at 25; 55 ends at 38, 131 at 36, 37 at 34)
  for (const seed of [55, 131, 37]) {
    test(`seeded game ${seed} ends before turn 40 and plays out exactly as without the rule`, async () => {
      resetDice();
      const on = await play(seed, true);
      const off = await play(seed, false);
      assert.equal(off.record.status, 'done');
      assert.ok(off.record.turns < 40, `precondition: ended at turn ${off.record.turns}`);
      assert.equal(on.record.winner, off.record.winner);
      assert.equal(on.record.turns, off.record.turns);
      assert.deepEqual(on.log, off.log);
    });
  }

  test('a seeded game that goes past turn 40 is the same game up to turn 39, then ends soon after', async () => {
    resetDice();
    // Seed 249 runs to turn 70 without the rule (re-picked 2026-12-03 for balance pass 2: seed 36 now ends at 43;
    // re-picked 2026-12-14 for Crusher and Planar: seed 31 now ends at 22; re-picked 2026-12-16 for balance 4: seed 7
    // now ends at 23, seed 249 runs to 70)
    const on = await play(249, true);
    const off = await play(249, false);
    assert.ok(off.record.turns > 50, `precondition: without the rule it ran to turn ${off.record.turns}`);
    assert.deepEqual(on.log.filter(e => e.turn.n <= 38), off.log.filter(e => e.turn.n <= 38));
    assert.equal(on.record.status, 'done');
    assert.ok(on.record.turns <= 50, `ended at turn ${on.record.turns}`);
  });
});

describe('the log: falls and the killing blow', () => {
  test('a hero Poison hurts and sudden death finishes: only the sudden-death row is the blow, and it falls there', () => {
    // Side 1 opens with Plague Spreader, whose Aura of Death makes a start-of-turn entry after the loss
    const game = startBattle(gm, PLAIN_A, ['Plague Spreader', 'Cleric', 'Warden']);
    atTurn(game, 40);
    const fighter = hero(game, 0, 'Fighter');
    setHp(fighter, 2);
    fighter.statusEffects.poison = 1;
    endTurn(game);
    assert.equal(fighter.currentHP, 0);
    const poison = game.log.find(e => e.action === 'Poison');
    const sd = sdEntries(game)[0];
    assert.equal(poison.rows[0].amount, -1);
    assert.equal(poison.rows[0].killed, false, 'the Poison tick did not defeat it');
    assert.equal(sd.rows.find(r => r.target.name === 'Fighter').killed, true);
    assert.deepEqual(sd.falls.map(f => f.name), ['Fighter']);
    const later = game.log.slice(game.log.indexOf(sd) + 1);
    assert.ok(later.length > 0, 'precondition: a start-of-turn entry follows');
    later.forEach(e => assert.equal(e.falls.some(f => f.name === 'Fighter'), false));
    // The tally credits the Poison's side with no defeat
    const { tallyBattle } = require('../tally');
    const sides = tallyBattle({ log: game.log, teams: [[], []], winnerSide: null });
    assert.equal(sides[1].counters.defeats, 0);
  });
});

describe('the animation step', () => {
  const { splitSuddenDeath, heroKey } = require('../battleEvents');
  const target = (key, delta, hpAfter, extra = {}) => ({
    key, playerId: key.split(':')[0], heroIndex: Number(key.split(':')[1]), name: 'H', delta, hpAfter,
    died: false, revived: false, poisoned: false, statusesAdded: [], ...extra
  });
  const game = { players: [{ id: 'p0' }, { id: 'p1' }] };

  test('the engine hands each sudden-death loss to the action that ended the turn', () => {
    const g = startBattle(gm, PLAIN_A, PLAIN_B);
    atTurn(g, 40);
    g.suddenDeathNotes = [];
    endTurn(g);
    assert.equal(g.suddenDeathNotes.length, 1);
    assert.equal(g.suddenDeathNotes[0].loss, 1);
  });

  test("an attack that ended the turn keeps its own numbers; sudden death's are a second step after it", () => {
    // Fighter (p0:0) attacked, took 3 from Retaliation and fell to 0, which ended turn 41: sudden death took 2
    // from everyone still standing. The diff saw Fighter -3, Warden (p1:0) -2, Swordsman (p0:1) -2.
    const event = {
      id: 'e1', kind: 'attack', actor: { playerId: 'p0', heroIndex: 0, key: 'p0:0' }, targets: [
        target('p0:0', -3, 0, { died: true }),
        target('p1:0', -6, 10),
        target('p0:1', -2, 15)
      ]
    };
    const notes = [{ loss: 2, hits: [
      { side: 1, slot: 0, name: 'Warden', lost: 2, hp: 10 },
      { side: 0, slot: 1, name: 'Swordsman', lost: 2, hp: 15 }
    ] }];
    const { event: action, suddenDeathEvent: sd } = splitSuddenDeath(event, game, notes);
    assert.deepEqual(action.targets.map(t => [t.key, t.delta, t.hpAfter]), [['p0:0', -3, 0], ['p1:0', -4, 12]]);
    assert.equal(action.actor.key, 'p0:0');
    assert.equal(sd.kind, 'tick');
    assert.equal(sd.actor, null);
    assert.equal(sd.suddenDeath, 2);
    assert.equal(sd.id, 'e1-sd');
    assert.deepEqual(sd.targets.map(t => [t.key, t.delta, t.hpAfter, t.died, t.poisoned]),
      [['p1:0', -2, 10, false, false], ['p0:1', -2, 15, false, false]]);
    assert.equal(heroKey('p1', 0), 'p1:0');
  });

  test("the ending hero's Poison tick and its sudden-death loss are two numbers", () => {
    const event = { id: 'e2', kind: 'tick', actor: null, targets: [target('p0:0', -3, 0, { poisoned: true, died: true })] };
    const notes = [{ loss: 2, hits: [{ side: 0, slot: 0, name: 'Fighter', lost: 2, hp: 0 }] }];
    const { event: tick, suddenDeathEvent: sd } = splitSuddenDeath(event, game, notes);
    assert.deepEqual(tick.targets.map(t => [t.delta, t.hpAfter, t.poisoned, t.died]), [[-1, 2, true, false]]);
    assert.deepEqual(sd.targets.map(t => [t.delta, t.hpAfter, t.poisoned, t.died]), [[-2, 0, false, true]]);
  });

  test('a hero an Angel raised from it lands on its final health', () => {
    const event = { id: 'e3', kind: 'tick', actor: null, targets: [target('p0:2', 7, 9, { revived: false })] };
    const notes = [{ loss: 3, hits: [{ side: 0, slot: 2, name: 'Fighter', lost: 2, hp: 0 }] }];
    const { event: tick, suddenDeathEvent: sd } = splitSuddenDeath(event, game, notes);
    assert.equal(tick.targets.length, 0);
    assert.deepEqual(sd.targets.map(t => [t.delta, t.hpAfter, t.died, t.revived]), [[-2, 9, true, true]]);
  });

  test('no sudden death: the event is left as it was', () => {
    const event = { id: 'e4', kind: 'tick', actor: null, targets: [target('p0:0', -1, 5)] };
    const out = splitSuddenDeath(event, game, []);
    assert.equal(out.event, event);
    assert.equal(out.suddenDeathEvent, null);
  });
});

describe('more health wins (both teams fall to the same loss)', () => {
  // Records every settle call and whether it was the one that paid out (the guard is game.rewardsSettled)
  const watchSettle = (game) => {
    const calls = [];
    const original = gm.handleGameCompletion.bind(gm);
    gm.handleGameCompletion = (gameId, winnerId, reason) => {
      calls.push({ winnerId, reason, paid: !game.rewardsSettled });
      return original(gameId, winnerId, reason);
    };
    return calls;
  };

  test('unequal health: the side that had more just before the loss wins, settled once, and the log says so', () => {
    const game = startBattle(gm, PLAIN_A, PLAIN_B);
    atTurn(game, 41); // loss 2
    const calls = watchSettle(game);
    [1, 1, 2].forEach((hp, i) => setHp(game.players[0].team[i], hp)); // 4
    [1, 1, 1].forEach((hp, i) => setHp(game.players[1].team[i], hp)); // 3
    const r = endTurn(game);
    assert.equal(heroes(game).every(h => h.currentHP === 0), true, 'precondition: nobody standing');
    assert.equal(game.phase, 'ended');
    assert.equal(game.winner, 'p0');
    assert.equal(r.winner, 'p0');
    assert.deepEqual(game.suddenDeathTieBreak, { turn: 41, health: [4, 3], winnerSide: 0 });
    // The ended game's state says why (the end screens read it; reconnect and spectators get the same state)
    assert.deepEqual(r.gameState.suddenDeathResult, { health: [4, 3], winnerSide: 0 });
    assert.deepEqual(gm.getFullGameState(game).suddenDeathResult, { health: [4, 3], winnerSide: 0 });
    const paid = calls.filter(c => c.paid);
    assert.equal(paid.length, 1, 'rewards settled once');
    assert.deepEqual([paid[0].winnerId, paid[0].reason], ['p0', 'victory']);
    assert.equal(calls.some(c => c.reason === 'tie'), false);
    const entry = sdEntries(game)[0];
    assert.deepEqual(entry.suddenDeath.tieBreak, { health: [4, 3], winnerSide: 0 });
    assert.equal(entry.falls.length, 6);
  });

  test('the other side can win it too', () => {
    const game = startBattle(gm, PLAIN_A, PLAIN_B);
    atTurn(game, 40);
    heroes(game).forEach(h => setHp(h, 1));
    setHp(game.players[0].team[0], 0); game.players[0].team[0].deathProcessed = true; // side 0: 2, side 1: 3
    endTurn(game);
    assert.equal(game.winner, 'p1');
  });

  test('equal health: the existing tie', () => {
    const game = startBattle(gm, PLAIN_A, PLAIN_B);
    atTurn(game, 40);
    const calls = watchSettle(game);
    heroes(game).forEach(h => setHp(h, 1));
    endTurn(game);
    assert.equal(game.winner, 'TIE');
    assert.deepEqual(sdEntries(game)[0].suddenDeath.tieBreak, { health: [3, 3], winnerSide: null });
    assert.deepEqual(gm.getFullGameState(game).suddenDeathResult, { health: [3, 3], winnerSide: null });
    assert.deepEqual(calls.filter(c => c.paid).map(c => c.reason), ['tie']);
  });

  test('both teams falling together from another cause at turn 40+ is still a tie', () => {
    // Side 0's last hero and side 1's last hero both fall to the turn's own end (Poison and Endless Burn):
    // sudden death is not applied, so there is no health count
    const game = startBattle(gm, ['Pyromancer', 'Fighter', 'Swordsman'], PLAIN_B);
    atTurn(game, 40);
    const [pyro, a1, a2] = game.players[0].team;
    setHp(a1, 0); setHp(a2, 0); a1.deathProcessed = true; a2.deathProcessed = true;
    setHp(pyro, 1);
    const [b0, b1, b2] = game.players[1].team;
    setHp(b0, 1); setHp(b1, 0); setHp(b2, 0); b1.deathProcessed = true; b2.deathProcessed = true;
    const r = endTurn(game);
    assert.equal(pyro.currentHP, 0, 'precondition: the burn took the Pyromancer');
    assert.equal(b0.currentHP, 0, 'precondition: and the last enemy');
    assert.equal(r.suddenDeath, null);
    assert.equal(game.suddenDeathTieBreak, undefined);
    assert.equal(game.winner, 'TIE');
    assert.equal(gm.getFullGameState(game).suddenDeathResult, null, 'any other ending: no health count');
  });

  test('an Angel raise that leaves someone standing: the normal win, no health count', () => {
    const game = startBattle(gm, ['Angel', 'Fighter', 'Swordsman'], PLAIN_B);
    atTurn(game, 44); // loss 5
    setHp(hero(game, 0, 'Angel'), 6); setHp(hero(game, 0, 'Fighter'), 1); setHp(hero(game, 0, 'Swordsman'), 1); // 8
    game.players[1].team.forEach(h => setHp(h, 5)); // 15: would win a health count
    endTurn(game);
    assert.ok(hero(game, 0, 'Fighter').currentHP > 0, 'precondition: the Angel raised the Fighter');
    assert.equal(game.suddenDeathTieBreak, undefined);
    assert.equal(game.winner, 'p0');
  });

  test("a Mech's Self Destruct hand-over: both teams fall to the loss after it, more health wins", () => {
    const game = startBattle(gm, ['Mech', 'Fighter', 'Swordsman'], PLAIN_B);
    atTurn(game, 49); // loss 10
    gm.selectTarget('p0', 'Cleric');
    setHp(hero(game, 0, 'Mech'), 1);
    [9, 9].forEach((hp, i) => setHp(game.players[0].team[i + 1], hp));
    [9, 9, 10].forEach((hp, i) => setHp(game.players[1].team[i], hp));
    const r = gm.activateSpecial('p0');
    assert.equal(r.success, true);
    assert.equal(heroes(game).every(h => h.currentHP === 0), true, 'precondition: nobody standing');
    const tb = game.suddenDeathTieBreak;
    assert.ok(tb, 'the loss after the blast decided it');
    assert.notEqual(tb.health[0], tb.health[1], 'precondition: unequal');
    assert.equal(game.winner, game.players[tb.health[0] > tb.health[1] ? 0 : 1].id);
    assert.equal(r.results.find(x => x.type === 'sudden_death').tieBreak.winnerSide, tb.winnerSide);
  });
});
