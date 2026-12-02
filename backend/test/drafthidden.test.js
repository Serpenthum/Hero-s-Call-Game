// Draft secrecy: neither player sees the other's ban, or the other's pick in a pick round, until both have
// made theirs. Then both are revealed. The server says only whether each player has chosen (draftChosen).
const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager } = require('./support/battle');
const { createHub } = require('../realtime/hub');
const { createRouter, handleFetch } = require('../http/router');
const { createGameServer } = require('../gameServer');
const { createTestDatabase } = require('./support/db');

// ---------- Engine level: the view prepared for each viewer ----------

let gm;
beforeEach(() => { gm = makeManager(); });

const make = (id, name, hand) => ({
  id, name, userId: null, connected: true, team: [], draftCards: hand, bannedCard: null,
  attackOrder: [], currentHeroIndex: 0, hasUsedAttack: false, hasUsedAbility: false, usedAbilities: [],
  selectedTarget: null, twinSpellUsed: false, oneTwoPunchUsed: false, monkAttacksRemaining: 1,
  oneTwoPunchAttacksRemaining: 0, profile_icon: 'Sorcerer', monkDeflectUsed: false
});

// A game in the ban round: five heroes in each hand, nobody has acted
function newDraft() {
  const gameId = `draft-${Math.random().toString(36).slice(2)}`;
  const game = gm.createNewGame(gameId, 'draft');
  const heroes = gm.allHeroes.filter(h => !h.disabled).slice(0, 10).map(h => gm.resetHeroToOriginalState(h));
  game.players = [make('p0', 'Alice', heroes.slice(0, 5)), make('p1', 'Bob', heroes.slice(5, 10))];
  game.phase = 'draft';
  game.currentDraftPhase = 0;
  game.draftTurn = 0;
  game.draftCards = {
    player1: game.players[0].draftCards.map(h => h.name),
    player2: game.players[1].draftCards.map(h => h.name)
  };
  gm.games.set(gameId, game);
  game.players.forEach(p => gm.playerGameMap.set(p.id, gameId));
  return game;
}

const viewFor = (game, viewerId) => gm.draftViewFor(game, gm.getFullGameState(game), viewerId);
// The view without the yes/no "has chosen" flags, so two views can be compared for anything else. It is also a
// deep copy: a view shares arrays with the live game (getFullGameState sends p.team as it is), so a "before" view
// must be copied when taken, or the next pick (team.push) would change it too.
const strip = view => JSON.parse(JSON.stringify({ ...view, players: view.players.map(({ draftChosen, ...p }) => p) }));
const card = (game, i, k = 0) => game.players[i].draftCards[k].name;
const banBoth = game => { gm.banCard('p0', card(game, 0)); gm.banCard('p1', card(game, 1)); };

describe('Draft secrecy: ban', () => {
  test('the opponent learns nothing from the state until both have banned, except that a ban was made', () => {
    const game = newDraft();
    const before = strip(viewFor(game, 'p1'));
    const banned = card(game, 0, 2);
    const result = gm.banCard('p0', banned);
    assert.equal(result.success, true);

    const theirs = gm.draftResultFor(game, result, 'p1');
    assert.equal(theirs.gameState.players[0].bannedCard, null);
    assert.equal(theirs.gameState.players[0].draftChosen, true);
    assert.equal(theirs.gameState.players[1].draftChosen, false);
    assert.equal(theirs.draftCards, null);
    // Alice's hand is shown as it was before the ban (all five, in order), in both places it is sent
    assert.equal(theirs.gameState.players[0].draftCards.length, 5);
    assert.deepEqual(theirs.gameState.draftCards.player1, before.draftCards.player1);
    // Apart from the flags, Bob's view is exactly what it was before Alice banned
    assert.deepEqual(strip(theirs.gameState), before);
    assert.deepEqual(strip(viewFor(game, 'p1')), before);
  });

  test('the player who banned sees their own ban at once', () => {
    const game = newDraft();
    const banned = card(game, 0, 1);
    const result = gm.banCard('p0', banned);
    const mine = gm.draftResultFor(game, result, 'p0').gameState;
    assert.equal(mine.players[0].bannedCard, banned);
    assert.equal(mine.players[0].draftChosen, true);
    assert.equal(mine.players[0].draftCards.length, 4);
    assert.ok(!mine.draftCards.player1.includes(banned));
  });

  test('both bans are revealed once both have banned', () => {
    const game = newDraft();
    const b0 = card(game, 0), b1 = card(game, 1);
    gm.banCard('p0', b0);
    const result = gm.banCard('p1', b1);
    assert.equal(game.currentDraftPhase, 1);
    for (const viewer of ['p0', 'p1', 'spectator', null]) {
      const view = gm.draftResultFor(game, result, viewer).gameState;
      assert.equal(view.players[0].bannedCard, b0);
      assert.equal(view.players[1].bannedCard, b1);
    }
  });
});

describe('Draft secrecy: picks', () => {
  for (const round of [1, 2, 3]) {
    test(`pick round ${round}: hidden from the opponent until both have picked, then both revealed`, () => {
      const game = newDraft();
      banBoth(game);
      for (let r = 1; r < round; r++) { gm.pickCard('p0', card(game, 0)); gm.pickCard('p1', card(game, 1)); }
      assert.equal(game.currentDraftPhase, round);

      const before = strip(viewFor(game, 'p0'));
      const bobsPick = card(game, 1, 1);
      const first = gm.pickCard('p1', bobsPick);
      assert.equal(first.success, true);

      const theirs = gm.draftResultFor(game, first, 'p0');
      assert.equal(theirs.gameState.players[1].team.length, round - 1);
      assert.ok(!theirs.gameState.players[1].team.some(h => h.name === bobsPick));
      assert.equal(theirs.gameState.players[1].draftChosen, true);
      assert.equal(theirs.gameState.players[0].draftChosen, false);
      assert.deepEqual(theirs.teams[1], game.players[1].team.slice(0, round - 1).map(h => h.name));
      // Earlier rounds' picks stay visible
      if (round > 1) assert.equal(theirs.gameState.players[1].team[round - 2].name, game.players[1].team[round - 2].name);
      assert.deepEqual(strip(theirs.gameState), before);
      assert.deepEqual(strip(viewFor(game, 'p0')), before);

      // Bob sees his own pick at once
      const mine = gm.draftResultFor(game, first, 'p1');
      assert.equal(mine.gameState.players[1].team[round - 1].name, bobsPick);
      assert.equal(mine.teams[1][round - 1], bobsPick);

      const alicesPick = card(game, 0);
      const second = gm.pickCard('p0', alicesPick);
      for (const viewer of ['p0', 'p1', 'spectator']) {
        const view = gm.draftResultFor(game, second, viewer);
        assert.equal(view.gameState.players[0].team[round - 1].name, alicesPick);
        assert.equal(view.gameState.players[1].team[round - 1].name, bobsPick);
        assert.deepEqual(view.teams.map(t => t.length), [round, round]);
      }
      if (round === 3) assert.equal(second.gameState.phase, 'setup');
    });
  }
});

// Whether a message (as serialized for the wire) names this hero anywhere other than the chooser's hand from
// before the choice, the one place it is shown on purpose. A name inside a card's rules text is not a match:
// only a JSON string that is exactly the name ("Wizard") counts.
function namesHero(message, name, chooserIndex) {
  const copy = JSON.parse(JSON.stringify(message));
  const state = copy.gameState || copy;
  if (state.players && state.players[chooserIndex]) delete state.players[chooserIndex].draftCards;
  // A profile icon is a hero picture the account chose (the test players have 'Sorcerer'), not a draft choice
  if (Array.isArray(state.players)) state.players.forEach(p => { if (p) delete p.profile_icon; });
  if (state.draftCards) delete state.draftCards[chooserIndex === 0 ? 'player1' : 'player2'];
  return JSON.stringify(copy).includes(JSON.stringify(name));
}

describe('Draft secrecy: nothing in the whole message names the hidden hero', () => {
  test('ban: the opponent\'s message names the ban nowhere', () => {
    for (const first of [0, 1]) {
      const game = newDraft();
      const banned = card(game, first, 2);
      const result = gm.banCard(`p${first}`, banned);
      const theirs = gm.draftResultFor(game, result, `p${1 - first}`);
      assert.equal(namesHero(theirs, banned, first), false, `seat ${first}'s ban is in the opponent's message`);
      for (const viewer of ['spectator', null]) assert.equal(namesHero(gm.draftResultFor(game, result, viewer), banned, first), false);
      assert.equal(namesHero(viewFor(game, `p${1 - first}`), banned, first), false, 'nor in the state on rejoin');
    }
  });

  for (const round of [1, 2, 3]) {
    for (const first of [0, 1]) {
      test(`pick round ${round}, players[${first}] picks first: the opponent's message names the pick nowhere`, () => {
        const game = newDraft();
        banBoth(game);
        for (let r = 1; r < round; r++) { gm.pickCard('p0', card(game, 0)); gm.pickCard('p1', card(game, 1)); }
        const pick = card(game, first, 1);
        const result = gm.pickCard(`p${first}`, pick);
        assert.equal(result.success, true);
        const theirs = gm.draftResultFor(game, result, `p${1 - first}`);
        // The acting hero would be a team's hero (players[0]'s first pick in round 1): never sent in the draft
        assert.equal(theirs.gameState.activeHero, null);
        assert.equal(namesHero(theirs, pick, first), false, `the pick ${pick} is in the opponent's message`);
        for (const viewer of ['spectator', null]) assert.equal(namesHero(gm.draftResultFor(game, result, viewer), pick, first), false);
        assert.equal(namesHero(viewFor(game, `p${1 - first}`), pick, first), false, 'nor in the state on rejoin');
        // The picker's own message does show it
        assert.equal(namesHero(gm.draftResultFor(game, result, `p${first}`), pick, first), true);
      });
    }
  }

  test('no acting hero is built for any draft-phase state, even unfiltered', () => {
    const game = newDraft();
    banBoth(game);
    gm.pickCard('p0', card(game, 0));
    assert.equal(gm.getFullGameState(game).activeHero, null);
  });
});

describe('Draft secrecy: the clock, spectators and other phases', () => {
  test('a ban made by the clock is hidden like any other until both have banned', () => {
    const game = newDraft();
    gm.tickDraftTimers(1000);
    const events = gm.tickDraftTimers(1000 + 30000);
    assert.deepEqual(events.map(e => e.kind), ['ban', 'ban']);
    const first = gm.draftResultFor(game, events[0].result, 'p1').gameState;
    assert.equal(first.currentDraftPhase, 0);
    assert.equal(first.players[0].bannedCard, null);
    assert.equal(first.players[0].draftChosen, true);
    assert.equal(first.players[0].draftCards.length, 5);
    const second = gm.draftResultFor(game, events[1].result, 'p0').gameState;
    assert.equal(second.players[0].bannedCard, game.players[0].bannedCard);
    assert.equal(second.players[1].bannedCard, game.players[1].bannedCard);
  });

  test('a pick made by the clock is hidden like any other until both have picked', () => {
    const game = newDraft();
    banBoth(game);
    gm.tickDraftTimers(1000);
    const events = gm.tickDraftTimers(1000 + 30000);
    assert.deepEqual(events.map(e => e.kind), ['pick', 'pick']);
    const first = gm.draftResultFor(game, events[0].result, 'p1');
    assert.equal(first.gameState.players[0].team.length, 0);
    assert.deepEqual(first.teams[0], []);
    assert.equal(first.gameState.players[0].draftChosen, true);
    const second = gm.draftResultFor(game, events[1].result, 'p1');
    assert.equal(second.gameState.players[0].team.length, 1);
  });

  test('a clock pick for the second player after a hand pick by the first reveals both', () => {
    const game = newDraft();
    banBoth(game);
    gm.tickDraftTimers(1000);
    const mine = gm.pickCard('p0', card(game, 0));
    assert.equal(gm.draftResultFor(game, mine, 'p1').gameState.players[0].team.length, 0);
    const events = gm.tickDraftTimers(1000 + 30000);
    assert.deepEqual(events.map(e => e.kind), ['pick']);
    const view = gm.draftResultFor(game, events[0].result, 'p0').gameState;
    assert.equal(view.players[0].team.length, 1);
    assert.equal(view.players[1].team.length, 1);
  });

  test('a spectator, or nobody in particular, sees no player\'s choice before the reveal', () => {
    const game = newDraft();
    gm.banCard('p1', card(game, 1));
    for (const viewer of ['spectator', null, undefined]) {
      const view = viewFor(game, viewer);
      assert.equal(view.players[1].bannedCard, null);
      assert.equal(view.players[1].draftChosen, true);
      assert.equal(view.players[1].draftCards.length, 5);
    }
    gm.banCard('p0', card(game, 0));
    gm.pickCard('p0', card(game, 0));
    const view = viewFor(game, 'spectator');
    assert.equal(view.players[0].team.length, 0);
    assert.equal(view.players[0].draftChosen, true);
  });

  test('outside the draft phase the state is passed through untouched', () => {
    const game = newDraft();
    game.phase = 'setup';
    const state = gm.getFullGameState(game);
    assert.equal(gm.draftViewFor(game, state, 'p0'), state);
    const result = { success: true, gameState: state };
    assert.equal(gm.draftResultFor(game, result, 'p0'), result);
    assert.equal(gm.draftViewFor(game, null, 'p0'), null);
  });
});

// ---------- Over the socket: what each connection actually receives ----------

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function setup(t) {
  const testDb = await createTestDatabase();
  const io = createHub();
  const router = createRouter();
  const server = await createGameServer({ io, router, database: testDb.database, env: { ADMIN_PASSWORD: 'pw123456' }, timing: { reconnectGraceMs: 10000 } });
  t.after(async () => {
    server.stop();
    await testDb.cleanup();
  });

  const api = async (method, path, body) => {
    const res = await handleFetch(router, new Request('http://t' + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    }));
    return { status: res.status, json: await res.json() };
  };

  function connect() {
    const frames = [];
    const raw = [];
    const conn = io.attach({ send: s => { raw.push(s); frames.push(JSON.parse(s)); }, close() {} });
    const send = (ev, ...d) => conn.receive(JSON.stringify({ t: ev, d }));
    const all = (ev, pred = () => true) => frames.filter(x => x.t === ev && pred(x.d[0])).map(x => x.d[0]);
    const waitFor = async (ev, pred = () => true, ms = 3000) => {
      for (let i = 0; i < ms / 10; i++) {
        const found = all(ev, pred);
        if (found.length) return found[0];
        await sleep(10);
      }
      throw new Error(`never received ${ev}`);
    };
    const socketId = frames.find(x => x.t === '__welcome').d[0];
    return { frames, raw, send, all, waitFor, socketId, close: () => conn.closed() };
  }

  async function login(username) {
    const res = await api('POST', '/api/login', { username, password: 'pw123456' });
    const client = connect();
    client.send('authenticate', { userId: res.json.user.id, token: res.json.token });
    client.auth = await client.waitFor('authentication-success');
    return client;
  }

  return { io, gm: server.gameManager, api, connect, login };
}

test('over the socket: bans and picks reach the other player, a watcher and a rejoin only after both have chosen', async (t) => {
  const ctx = await setup(t);
  const a = await ctx.login('Admin1');
  const b = await ctx.login('Admin2');
  a.send('join-game', { name: 'Admin1', mode: 'draft' });
  b.send('join-game', { name: 'Admin2', mode: 'draft' });
  const ra = await a.waitFor('join-result', r => r.gameId);
  await b.waitFor('join-result', r => r.gameId);
  const start = await a.waitFor('game-start');
  assert.equal(start.gameState.phase, 'draft');
  const gameId = ra.gameId;
  const game = ctx.gm.games.get(gameId);
  const seat = id => game.players.findIndex(p => p.id === id);
  const ai = seat(a.socketId);
  const bi = 1 - ai;

  // A socket in the game's room that is not a player (what a spectator is) is told nothing early either
  const watcher = ctx.connect();
  ctx.io.sockets.sockets.get(watcher.socketId).join(gameId);

  // Admin1 bans
  const aBan = game.players[ai].draftCards[3].name;
  a.send('ban-card', { cardName: aBan });
  const mine = await a.waitFor('ban-complete');
  assert.equal(mine.gameState.players[ai].bannedCard, aBan);
  for (const other of [b, watcher]) {
    const seen = await other.waitFor('ban-complete');
    assert.equal(seen.gameState.players[ai].bannedCard, null);
    assert.equal(seen.gameState.players[ai].draftChosen, true);
    assert.equal(seen.gameState.players[ai].draftCards.length, 5);
    assert.ok(!other.raw.some(s => s.includes(`"bannedCard":"${aBan}"`)), 'the ban is in no frame sent');
  }

  // The HTTP game state is nobody's view
  const http = await ctx.api('GET', `/api/game/${gameId}`);
  assert.equal(http.json.players[ai].bannedCard, null);

  // Admin2 refreshes mid-round: the state sent back on rejoin hides the ban too
  b.close();
  await a.waitFor('disconnection-countdown-started');
  const b2 = await ctx.login('Admin2');
  const back = await b2.waitFor('reconnect-success');
  assert.equal(back.phase, 'draft');
  assert.equal(back.players[ai].bannedCard, null);
  assert.equal(back.players[ai].draftChosen, true);
  const told = await a.waitFor('player-reconnected');
  assert.equal(told.gameState.players[ai].bannedCard, aBan, 'Admin1 still sees their own ban');
  // The rejoined Admin2 is also sent player-reconnected: it hides Admin1's ban too, as does every frame so far
  const toldB = await b2.waitFor('player-reconnected');
  assert.equal(toldB.gameState.players[ai].bannedCard, null);
  assert.equal(toldB.gameState.players[ai].draftCards.length, 5);
  assert.ok(!b2.raw.some(s => s.includes(`"bannedCard":"${aBan}"`)), 'the ban is in no frame sent on rejoin');

  // Admin2 bans: both bans are revealed to everyone
  const bBan = game.players[bi].draftCards[0].name;
  b2.send('ban-card', { cardName: bBan });
  for (const c of [a, b2, watcher]) {
    const done = await c.waitFor('ban-complete', d => d.allBanned);
    assert.equal(done.gameState.players[ai].bannedCard, aBan);
    assert.equal(done.gameState.players[bi].bannedCard, bBan);
    assert.equal(done.gameState.currentDraftPhase, 1);
  }

  // Pick round 1: Admin2 picks first
  const bPick = game.players[bi].draftCards[1].name;
  const sentBefore = new Map([[a, a.raw.length], [watcher, watcher.raw.length]]);
  b2.send('pick-card', { cardName: bPick });
  const ownPick = await b2.waitFor('pick-complete');
  assert.equal(ownPick.gameState.players[bi].team[0].name, bPick);
  for (const c of [a, watcher]) {
    const seen = await c.waitFor('pick-complete');
    assert.equal(seen.gameState.players[bi].team.length, 0);
    assert.deepEqual(seen.teams[bi], []);
    assert.equal(seen.gameState.players[bi].draftChosen, true);
    assert.ok(!c.raw.some(s => s.includes(`"teams"`) && s.includes(`"${bPick}"]`)), 'the pick is in no team list sent');
    // Every frame since the pick, whole, names it nowhere (only Admin2's hand from before the pick may)
    for (const s of c.raw.slice(sentBefore.get(c))) {
      const frame = JSON.parse(s);
      assert.equal(namesHero(frame.d[0] ?? null, bPick, bi), false, `the pick is in no frame sent (${frame.t})`);
    }
  }
  const handB = game.players[bi].draftHandBefore.cards.map(h => h.name);
  const httpPick = await ctx.api('GET', `/api/game/${gameId}`);
  assert.equal(httpPick.json.players[bi].team.length, 0);
  assert.deepEqual(httpPick.json.players[bi].draftCards.map(h => h.name), handB);

  // Admin1 refreshes mid pick round: the rejoin hides Admin2's pick and shows Admin2's hand as it was before it
  a.close();
  await b2.waitFor('disconnection-countdown-started', d => d.playerName === 'Admin1');
  const a2 = await ctx.login('Admin1');
  const backA = await a2.waitFor('reconnect-success');
  assert.equal(backA.players[bi].team.length, 0);
  assert.equal(backA.players[bi].draftChosen, true);
  assert.deepEqual(backA.players[bi].draftCards.map(h => h.name), handB);
  assert.deepEqual(backA.draftCards[bi === 0 ? 'player1' : 'player2'], handB);
  const toldA = await a2.waitFor('player-reconnected');
  assert.equal(toldA.gameState.players[bi].team.length, 0);
  const toldB2 = await b2.waitFor('player-reconnected', d => d.playerName === 'Admin1');
  assert.equal(toldB2.gameState.players[bi].team[0].name, bPick, 'Admin2 still sees their own pick');
  for (const s of a2.raw) {
    const d = JSON.parse(s).d[0];
    const st = d && (d.gameState || (d.players ? d : null));
    if (st && st.phase === 'draft') assert.equal(st.players[bi].team.length, 0, 'no frame on rejoin shows the pick');
  }

  // Admin1 picks: both picks are revealed
  const aPick = game.players[ai].draftCards[0].name;
  a2.send('pick-card', { cardName: aPick });
  for (const c of [a2, b2, watcher]) {
    const done = await c.waitFor('pick-complete', d => d.currentDraftPhase === 2);
    assert.equal(done.gameState.players[ai].team[0].name, aPick);
    assert.equal(done.gameState.players[bi].team[0].name, bPick);
  }
});
