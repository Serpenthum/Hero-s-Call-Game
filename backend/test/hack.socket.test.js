// Hacker over the socket layer, end to end (plan 2026-11-29-hacker.md, Task 13): a whole Hack turn the way a
// player plays it, and the turn clock running out while a hero is controlled (Review Focus 2).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHub } = require('../realtime/hub');
const { createRouter, handleFetch } = require('../http/router');
const { createGameServer } = require('../gameServer');
const { createTestDatabase } = require('./support/db');
const { rig: d20Rig } = require('../utils');

const TURN_MS = 1500;
let testDb, io, router, server;

before(async () => {
  testDb = await createTestDatabase();
  io = createHub();
  router = createRouter();
  server = await createGameServer({ io, router, database: testDb.database, env: { ADMIN_PASSWORD: 'pw123456' }, timing: { turnTimeMs: TURN_MS } });
});
after(async () => {
  d20Rig.value = null;
  server.stop();
  await testDb.cleanup();
});

const api = async (method, path, body) => {
  const res = await handleFetch(router, new Request('http://t' + path, {
    method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined
  }));
  return { status: res.status, json: await res.json() };
};

function connect() {
  const frames = [];
  const conn = io.attach({ send: t => frames.push(JSON.parse(t)), close() {} });
  const send = (t, ...d) => conn.receive(JSON.stringify({ t, d }));
  // Waits for a frame of type t matching pred, received after `from` frames
  const waitFor = async (t, pred = () => true, from = 0) => {
    for (let i = 0; i < 400; i++) {
      const f = frames.slice(from).find(x => x.t === t && pred(x.d[0]));
      if (f) return f.d[0];
      await new Promise(r => setTimeout(r, 10));
    }
    throw new Error(`never received ${t}: ` + JSON.stringify(frames.map(f => f.t)).slice(0, 800));
  };
  return { frames, send, waitFor };
}

async function loggedInClient(username) {
  await api('POST', '/api/register', { username, password: 'secret1' });
  const login = await api('POST', '/api/login', { username, password: 'secret1' });
  const client = connect();
  client.send('authenticate', { userId: login.json.user.id, token: login.json.token });
  return client;
}

// A friend room put into battle with set teams; `first` (host or guest) acts first, with slot 0
async function setBattle(tag, hostNames, guestNames, first = 'host') {
  const host = await loggedInClient(`hsh${tag}`);
  const guest = await loggedInClient(`hsg${tag}`);
  await host.waitFor('authentication-success');
  const { userId: guestId } = await guest.waitFor('authentication-success');
  host.send('create-friendly-room', { roomName: `hsroom-${tag}`, playerName: 'Hana' });
  await host.waitFor('friendly-room-created', r => r.success);
  guest.send('join-friendly-room', { roomName: `hsroom-${tag}`, playerName: 'Gus' });
  const { gameId } = await guest.waitFor('friendly-room-joined', r => r.success);
  const gm = server.gameManager;
  const game = gm.games.get(gameId);
  game.phase = 'battle';
  const guestIndex = game.players.findIndex(p => p.userId === guestId);
  const hostIndex = 1 - guestIndex;
  const build = names => names.map(n => gm.resetHeroToOriginalState(gm.allHeroes.find(h => h.name === n)));
  game.players[hostIndex].team = build(hostNames);
  game.players[guestIndex].team = build(guestNames);
  game.players.forEach((p, side) => p.team.forEach((h, slot) => { h.id = `${side}-${slot}`; }));
  game.currentPlayerTurn = first === 'host' ? hostIndex : guestIndex;
  game.playerHeroIndex = [0, 0];
  game.players.forEach(p => Object.assign(p, {
    hasUsedAttack: false, usedAttacks: 0, hasUsedAbility: false, usedAbilities: [], selectedTarget: null, focusLocked: false
  }));
  gm.applyPassiveEffects(game);
  return { host, guest, game, gm, hostSeat: game.players[hostIndex], guestSeat: game.players[guestIndex] };
}

test('a whole Hack turn: Hack, the stolen Fighter attacks and Cleaves its own team, auto-return, Hacker attacks it', async () => {
  const { host, guest, game, hostSeat, guestSeat } = await setBattle('A', ['Hacker', 'Swordsman', 'Druid'], ['Fighter', 'Cleric', 'Wizard']);
  d20Rig.value = 15;
  const fighter = guestSeat.team[0];
  const cleric = guestSeat.team[1];
  const hacker = hostSeat.team[0];

  host.send('select-target', { targetId: 'Fighter' });
  await host.waitFor('target-selected');
  host.send('use-ability', { abilityIndex: 0, targetId: 'Fighter' });
  const hacked = await host.waitFor('ability-result', r => (r.results || []).some(x => x.type === 'hack'));
  assert.ok(game.control, 'the Fighter is controlled');
  assert.equal(hacked.gameState.control.hero.name, 'Fighter');
  assert.equal(hacked.gameState.activeHero.controlled, true);
  await guest.waitFor('ability-result', r => r.gameState && r.gameState.control);

  // The stolen Fighter focuses its old team and attacks
  host.send('select-target', { targetId: 'Cleric' });
  await host.waitFor('target-selected', r => r.gameState && r.gameState.control);
  const clericHP = cleric.currentHP;
  const fighterHP = fighter.currentHP;
  host.send('basic-attack', { targetId: 'Cleric' });
  const hit = await host.waitFor('attack-result');
  assert.equal(hit.success, true, hit.error);
  assert.ok(cleric.currentHP < clericHP, 'the Cleric took the hit');
  assert.ok(game.control, 'the ability is still there, so control stays (rule 11)');

  // Its ability, then control comes back by itself
  host.send('use-ability', { abilityIndex: 0, targetId: 'Cleric' });
  const cleave = await host.waitFor('ability-result', r => !(r.results || []).some(x => x.type === 'hack'));
  assert.equal(cleave.success, true, cleave.error);
  assert.equal(fighter.currentHP, fighterHP, 'never hits itself');
  assert.equal(game.control, null, 'auto-return');
  assert.equal(cleave.gameState.control, null);
  assert.deepEqual((cleave.battleEvent.control || []).map(c => c.kind), ['return']);
  assert.equal(hostSeat.hasUsedAbility, true, 'Hack shows as used');
  assert.equal(hostSeat.hasUsedAttack, false, 'Hacker can still attack');
  assert.equal(game.players[game.currentPlayerTurn], hostSeat, "still Hacker's turn");

  // Hacker's own focus is still the Fighter: he attacks it
  host.send('basic-attack', { targetId: 'Fighter' });
  const own = await host.waitFor('attack-result', r => r.battleEvent && r.battleEvent.actor && r.battleEvent.actor.name === 'Hacker');
  assert.equal(own.success, true, own.error);
  assert.ok(fighter.currentHP < fighterHP, "Hacker's attack landed on the Fighter");

  // The log: the Hack, two actions under control credited to Hacker's seat, the return, Hacker's attack
  const entries = game.log || [];
  const controlled = entries.filter(e => e.controlledBy);
  assert.equal(controlled.length, 2, 'attack and Cleave are logged as under control');
  controlled.forEach(e => assert.equal(e.controlledBy.side, game.players.indexOf(hostSeat)));

  // The turn ends normally and the guest's turn starts clean
  host.send('end-turn');
  const ended = await host.waitFor('turn-ended');
  assert.equal(ended.success, true);
  assert.equal(game.players[game.currentPlayerTurn], guestSeat);
  assert.equal(game.control, null);
  assert.ok(hacker.currentHP > 0);
  d20Rig.value = null;
});

test('the turn clock runs out while a hero is controlled: control ends, the next turn starts normally', async () => {
  // The host plays a plain turn so the server starts the guest's clock; the guest's Hacker then Hacks and waits
  const { host, guest, game, hostSeat, guestSeat } = await setBattle('B', ['Paladin', 'Cleric', 'Warden'], ['Hacker', 'Swordsman', 'Druid']);
  d20Rig.value = 15;
  host.send('select-target', { targetId: 'Swordsman' });
  await host.waitFor('target-selected');
  host.send('end-turn');
  await host.waitFor('turn-ended');
  assert.equal(game.players[game.currentPlayerTurn], guestSeat);
  const hacker = guestSeat.team[0];
  const paladin = hostSeat.team[0];
  assert.equal(game.players[game.currentPlayerTurn].team[game.playerHeroIndex[game.currentPlayerTurn]], hacker);

  const mark = guest.frames.length;
  guest.send('select-target', { targetId: 'Paladin' });
  await guest.waitFor('target-selected', () => true, mark);
  guest.send('use-ability', { abilityIndex: 0, targetId: 'Paladin' });
  await guest.waitFor('ability-result', r => (r.results || []).some(x => x.type === 'hack'), mark);
  assert.ok(game.control, 'precondition: the Paladin is controlled');

  // Nobody acts: the clock ends the turn
  const ended = await guest.waitFor('turn-ended', () => true, mark);
  assert.equal(ended.success, true);
  assert.equal(game.control, null, 'control ended with the turn');
  assert.deepEqual((ended.battleEvent && ended.battleEvent.control || []).map(c => [c.kind, c.reason]), [['return', 'turn_end']]);
  assert.equal(game.players[game.currentPlayerTurn], hostSeat, "the host's turn");
  assert.equal(game.players[game.currentPlayerTurn].team[game.playerHeroIndex[game.currentPlayerTurn]].name, 'Cleric');
  assert.equal(hostSeat.hasUsedAttack, false);
  assert.equal(hostSeat.hasUsedAbility, false);
  assert.equal(hostSeat.selectedTarget, null);
  assert.equal(guestSeat.hasUsedAbility, false, "Hacker's player starts its next turn clean");
  assert.ok(paladin.currentHP > 0 && hacker.currentHP > 0);
  d20Rig.value = null;
});
