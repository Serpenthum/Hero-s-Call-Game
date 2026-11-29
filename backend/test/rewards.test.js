// XP / Victory Point payouts. Uses a real temporary SQLite database.
const { test, before, after, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { makeManager, startBattle, hero, setD20, setRandom, resetDice } = require('./support/battle');
const { createTestDatabase, createUser } = require('./support/db');
const { presetQuests } = require('./support/quests');
const { ProgressService } = require('../progress');
const heroList = require('../heros.json');

let env, database, gm, userId, userCount = 0;
const SOCK = 'sock-a';
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => { env = await createTestDatabase(); database = env.database; });
after(async () => { await env.cleanup(); });

beforeEach(async () => {
  gm = makeManager(database);
  userId = await createUser(database, `player${++userCount}`);
  gm.setUserSession(SOCK, userId);
});
afterEach(() => resetDice());

const standing = async () => {
  const user = await database.getUserById(userId);
  const stats = await database.getPlayerStats(userId);
  return { vp: user.victory_points, xp: stats.xp, level: stats.level, best: stats.highest_survival_run };
};
const setRun = async (wins, losses, paid = true) => {
  gm.survivalStates.set(SOCK, { wins, losses, usedHeroes: [], isActive: true, paid });
  await database.updateSurvivalState(userId, wins, losses, []);
  await database.setSurvivalPaid(userId, paid);
  // A new run id, as paying for a run gives; resolves it
  await sql('UPDATE users SET survival_run = survival_run + 1 WHERE id = ?', [userId]);
  const run = (await database.getUserById(userId)).survival_run;
  gm.survivalStates.get(SOCK).run = run;
  return run;
};
const team = [{ name: 'Fighter' }, { name: 'Cleric' }, { name: 'Monk' }];
const ENABLED = heroList.filter(h => !h.disabled).map(h => h.name);
const sql = (query, params) => new Promise((resolve, reject) => database.db.run(query, params, e => (e ? reject(e) : resolve())));
const account = () => database.getUserById(userId);

describe('Starting a Survival run', () => {
  test('starting charges 20 coins once, even when two starts race', async () => {
    await database.updateUserVictoryPoints(userId, 64);
    const results = await Promise.all([gm.startSurvivalRun(SOCK), gm.startSurvivalRun(SOCK)]);
    assert.equal(results.filter(r => r.success).length, 1);
    assert.deepEqual(results.filter(r => !r.success).map(r => r.message), ['Already in a run.']);
    assert.equal(results.find(r => r.success).state.paid, true);
    const user = await account();
    assert.equal(user.victory_points, 44);
    assert.equal(user.survival_paid, true);
  });

  test('starting with 19 coins is refused and charges nothing', async () => {
    await database.updateUserVictoryPoints(userId, 19);
    assert.deepEqual(await gm.startSurvivalRun(SOCK), { success: false, message: 'Need 20 coins.' });
    const user = await account();
    assert.equal(user.victory_points, 19);
    assert.equal(user.survival_paid, false);
  });

  test('starting needs a logged in player', async () => {
    assert.deepEqual(await gm.startSurvivalRun('stranger'), { success: false, message: 'Log in to play Survival.' });
  });

  test('a run already under way from before paid runs counts as paid, with no charge', async () => {
    await database.updateUserVictoryPoints(userId, 30);
    await database.updateSurvivalState(userId, 2, 0, []);
    const state = await gm.getSurvivalState(SOCK);
    assert.equal(state.paid, true);
    const user = await account();
    assert.equal(user.survival_paid, true);
    assert.equal(user.victory_points, 30);
    assert.deepEqual(await gm.startSurvivalRun(SOCK), { success: false, message: 'Already in a run.' });
  });
});

describe('Survival run payouts', () => {
  test('a perfect 7-win run pays 80 coins and two different holographics, and no XP', async () => {
    await setRun(6, 1);
    const state = await gm.updateSurvivalWin(SOCK, team);
    assert.equal(state.runEnded, true);
    const s = state.settlement;
    assert.equal(s.wins, 7);
    assert.equal(s.coins, 80);
    assert.equal(s.packs.length, 2);
    assert.notEqual(s.packs[0].name, s.packs[1].name);
    for (const card of s.packs) {
      assert.equal(card.holo, true);
      assert.ok(card.kind === 'holo' || card.kind === 'holo_upgrade');
      assert.equal(card.hero.name, card.name);
    }
    assert.equal(s.shards, 0);
    assert.equal(s.perfectRuns, 1);
    assert.equal(s.bestRun, 7);
    assert.equal(s.newBest, true);
    const user = await account();
    assert.equal(s.newBalance, 80);
    assert.equal(user.victory_points, 80);
    for (const card of s.packs) {
      assert.ok(user.holo_heroes.includes(card.name));
      assert.ok(user.available_heroes.includes(card.name));
    }
    assert.equal(user.survival_paid, false);
    assert.equal((await gm.getSurvivalState(SOCK)).paid, false);
    assert.deepEqual(user.survival_pack_reveal, s.packs);
    assert.equal((await database.getCounters(userId)).perfect_runs, 1);
    assert.deepEqual(await standing(), { vp: 80, xp: 0, level: 1, best: 7 });
  });

  test('a loss in the middle of a run pays nothing', async () => {
    await setRun(3, 0);
    const state = await gm.updateSurvivalLoss(SOCK, team);
    assert.equal(state.runEnded, false);
    assert.equal(state.losses, 1);
    assert.equal(state.paid, true);
    assert.deepEqual(await standing(), { vp: 0, xp: 0, level: 1, best: 0 });
  });

  test('the 3rd loss at 6 wins pays 60 coins and one pack, once', async () => {
    await setRun(6, 2);
    const state = await gm.updateSurvivalLoss(SOCK, team);
    assert.equal(state.runEnded, true);
    assert.equal(state.settlement.coins, 60);
    assert.equal(state.settlement.packs.length, 1);
    assert.equal(state.settlement.perfectRuns, 0);
    const user = await account();
    assert.equal(user.victory_points, 60);
    assert.equal(user.holo_heroes.length, 1);
    assert.equal(user.survival_paid, false);
    // The next run is not paid for, so it pays nothing again
    await gm.updateSurvivalLoss(SOCK, team);
    assert.equal((await account()).victory_points, 60);
  });

  test('the 3rd loss at 3 wins pays 20 coins and no pack', async () => {
    await setRun(3, 2);
    const state = await gm.updateSurvivalLoss(SOCK, team);
    assert.equal(state.runEnded, true);
    assert.equal(state.settlement.coins, 20);
    assert.deepEqual(state.settlement.packs, []);
    assert.deepEqual(await standing(), { vp: 20, xp: 0, level: 1, best: 3 });
    assert.deepEqual((await account()).holo_heroes, []);
  });

  test('a run that ends with no wins pays nothing', async () => {
    await setRun(0, 2);
    const state = await gm.updateSurvivalLoss(SOCK, team);
    assert.equal(state.runEnded, true);
    assert.deepEqual(await standing(), { vp: 0, xp: 0, level: 1, best: 0 });
    assert.equal((await account()).survival_paid, false);
  });

  test('abandoning at 0 wins pays nothing and ends the paid run', async () => {
    await setRun(0, 1);
    const result = await gm.resetSurvivalState(SOCK);
    assert.equal(result.settlement.coins, 0);
    assert.deepEqual(result.settlement.packs, []);
    assert.equal(result.paid, false);
    assert.equal((await account()).survival_paid, false);
    assert.deepEqual(await standing(), { vp: 0, xp: 0, level: 1, best: 0 });
  });

  test('abandoning at 6 wins pays 60 coins and one pack, once', async () => {
    await setRun(6, 0);
    const result = await gm.resetSurvivalState(SOCK);
    assert.equal(result.settlement.coins, 60);
    assert.equal(result.settlement.packs.length, 1);
    await gm.resetSurvivalState(SOCK);
    const user = await account();
    assert.equal(user.victory_points, 60);
    assert.equal(user.holo_heroes.length, 1);
    assert.equal(user.survival_paid, false);
  });

  test('with every holographic owned, a perfect run pays two packs of 200 shards', async () => {
    await sql('UPDATE users SET available_heroes = ?, holo_heroes = ? WHERE id = ?', [JSON.stringify(ENABLED), JSON.stringify(ENABLED), userId]);
    const shardsBefore = (await account()).shards;
    await setRun(6, 0);
    const { settlement } = await gm.updateSurvivalWin(SOCK, team);
    assert.deepEqual(settlement.packs, [
      { name: null, kind: 'shards', holo: false, hero: null },
      { name: null, kind: 'shards', holo: false, hero: null }
    ]);
    assert.equal(settlement.shards, 400);
    assert.equal((await account()).shards, shardsBefore + 400);
  });

  test('new pack cards are added to openings the player has not watched yet', async () => {
    const unseen = { name: 'Fighter', kind: 'holo_upgrade', holo: true, hero: { name: 'Fighter' } };
    await database.setSurvivalPackReveal(userId, [unseen]);
    await setRun(6, 2);
    const { settlement } = await gm.updateSurvivalLoss(SOCK, team);
    assert.deepEqual((await account()).survival_pack_reveal, [unseen, ...settlement.packs]);
  });

  test('the coin prize is paid in the same write that claims the run: the balance after settlement', async () => {
    await database.updateUserVictoryPoints(userId, 15);
    await setRun(6, 0);
    // A separate coin write after the claim is never used (a crash between the two would lose the prize)
    const add = database.updateUserVictoryPoints;
    database.updateUserVictoryPoints = async () => { throw new Error('no separate prize write'); };
    let result;
    try {
      result = await gm.resetSurvivalState(SOCK);
    } finally {
      database.updateUserVictoryPoints = add;
    }
    assert.equal(result.settlement.coins, 60);
    assert.equal(result.settlement.newBalance, 75);
    const user = await account();
    assert.equal(user.victory_points, 75);
    assert.equal(user.survival_paid, false);
    // Claiming again pays nothing
    assert.equal(await database.claimSurvivalRun(userId, 60), false);
    assert.equal((await account()).victory_points, 75);
  });

  test('a stale copy of a run that was already settled pays nothing', async () => {
    // The player dropped out of a match (old socket, cached run on 6 wins and 2 losses), came back on a new
    // socket and abandoned: the run is settled. Then the old socket's forfeit gives its cached run a 3rd loss.
    const oldRun = await setRun(6, 2);
    gm.setUserSession('sock-new', userId);
    const abandon = await gm.resetSurvivalState('sock-new');
    assert.equal(abandon.settlement.coins, 60);
    const stale = await gm.updateSurvivalLoss(SOCK, team, oldRun);
    assert.equal(stale.stale, true);
    assert.equal(stale.runEnded, false);
    assert.equal(stale.settlement, undefined);
    // A settlement called again for the claimed run pays nothing either
    assert.equal((await gm.settleSurvivalRun(SOCK, 6)).coins, 0);
    const user = await account();
    assert.equal(user.victory_points, 60);
    assert.equal(user.holo_heroes.length, 1);
  });

  test('a stale run end does not wipe a newer paid run', async () => {
    const oldRun = await setRun(6, 2);
    gm.setUserSession('sock-new', userId);
    await gm.resetSurvivalState('sock-new');
    await database.updateUserVictoryPoints(userId, 20);
    const started = await gm.startSurvivalRun('sock-new');
    assert.equal(started.success, true);
    assert.equal(started.state.run, oldRun + 1, 'paying gives the run a new id');
    await gm.updateSurvivalWin('sock-new', team, started.state.run);
    const stale = await gm.updateSurvivalLoss(SOCK, team, oldRun);
    assert.equal(stale.stale, true);
    const user = await account();
    assert.equal(user.survival_paid, true);
    assert.equal(user.survival_wins, 1);
    assert.equal(user.survival_losses, 0);
    assert.equal(user.victory_points, 60, 'the stale run end paid nothing');
  });

  test("after a re-login, the old seat's forfeit and the new socket's next result both count", async () => {
    // Network drop mid-match: the old socket has the run cached on 3-1, the player logs in on socket B (loads 3-1)
    const run = await setRun(3, 1);
    gm.setUserSession('sock-b', userId);
    assert.equal((await gm.getSurvivalState('sock-b')).losses, 1);
    // The old seat's grace runs out: its forfeit is a loss on the same run
    const forfeit = await gm.updateSurvivalLoss(SOCK, team, run);
    assert.equal(forfeit.stale, undefined);
    assert.deepEqual([forfeit.wins, forfeit.losses], [3, 2]);
    // B's cache still says 3-1; its next real result lands on the saved 3-2
    const next = await gm.updateSurvivalWin('sock-b', team, run);
    assert.equal(next.stale, undefined);
    assert.deepEqual([next.wins, next.losses], [4, 2]);
    const user = await account();
    assert.deepEqual([user.survival_wins, user.survival_losses], [4, 2]);
  });

  test('a result whose save failed does not make the next result stale', async () => {
    const run = await setRun(3, 1);
    const save = database.updateSurvivalState;
    database.updateSurvivalState = async () => { throw new Error('database is down'); };
    try {
      await gm.updateSurvivalWin(SOCK, team, run); // the cache is now 4-1, the account still 3-1
    } finally {
      database.updateSurvivalState = save;
    }
    const next = await gm.updateSurvivalLoss(SOCK, team, run);
    assert.equal(next.stale, undefined);
    assert.deepEqual([next.wins, next.losses], [3, 2]);
    assert.deepEqual([(await account()).survival_wins, (await account()).survival_losses], [3, 2]);
  });

  test('a 7th win and an abandon at the same time pay the run once', async () => {
    await setRun(6, 0);
    const [win, abandon] = await Promise.all([gm.updateSurvivalWin(SOCK, team), gm.resetSurvivalState(SOCK)]);
    assert.equal(win.runEnded, true);
    assert.equal(win.settlement.coins, 80);
    assert.equal(abandon.settlement.coins, 0);
    const user = await account();
    assert.equal(user.victory_points, 80);
    assert.equal(user.holo_heroes.length, 2);
    assert.equal((await database.getCounters(userId)).perfect_runs, 1);
  });
});

describe('Gauntlet payouts', () => {
  const playBattle = async won => {
    const run = gm.gauntletRuns.get(SOCK);
    run.battle_team_indices = [0, 1, 2];
    const used = run.roster.slice(0, 3).map(r => ({ name: r.hero_id, currentHP: r.max_hp }));
    return gm.processGauntletPostBattle(SOCK, won, used);
  };

  test('abandoning before winning a battle pays nothing', async () => {
    await gm.initializeGauntletRun(SOCK, 'Alice');
    const result = await gm.abandonGauntletRun(SOCK);
    assert.equal(result.rewards.xp, 0);
    assert.equal(result.rewards.victoryPoints, 0);
    assert.deepEqual(await standing(), { vp: 0, xp: 0, level: 1, best: 0 });
  });

  test('skipping a trial does not count as a win', async () => {
    await gm.initializeGauntletRun(SOCK, 'Alice');
    const skip = await gm.performGauntletShopAction(SOCK, 'skip_trial', {});
    assert.equal(skip.success, true);
    const result = await gm.abandonGauntletRun(SOCK);
    assert.equal(result.rewards.xp, 0);
    assert.equal(result.rewards.victoryPoints, 0);
  });

  test('pays the reward for battles actually won, with XP applied exactly once', async () => {
    await gm.initializeGauntletRun(SOCK, 'Alice');
    await playBattle(true);
    await playBattle(true);
    await playBattle(true);
    const result = await gm.abandonGauntletRun(SOCK);
    assert.equal(result.rewards.xp, 15);
    assert.equal(result.rewards.victoryPoints, 2);
    assert.deepEqual(await standing(), { vp: 2, xp: 15, level: 1, best: 0 });
  });

  test('a lost battle does not count', async () => {
    await gm.initializeGauntletRun(SOCK, 'Alice');
    await playBattle(true);
    await playBattle(false);
    const result = await gm.abandonGauntletRun(SOCK);
    assert.equal(result.rewards.xp, 5);
  });

  test('the run-end payout is returned with level information so the server need not pay again', async () => {
    await gm.initializeGauntletRun(SOCK, 'Alice');
    await playBattle(true);
    const payout = await gm.calculateAndAwardGauntletRewards(SOCK, 1);
    assert.equal(payout.xp, 5);
    assert.ok(payout.xpUpdate, 'carries the XP update (level, leveledUp) for the client message');
    assert.equal((await standing()).xp, 5);
  });
});

describe('Match victory points are paid once', () => {
  async function finishedGame(mode = 'random') {
    const second = await createUser(database, `rival${++userCount}`);
    gm.setUserSession('p1', second);
    gm.setUserSession('p0', userId);
    const game = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Wizard', 'Silencer', 'Warden'], { mode });
    return game;
  }

  test('repeated win checks do not pay again', async () => {
    const game = await finishedGame();
    game.players[1].team.forEach(h => { h.currentHP = 0; });
    for (let i = 0; i < 4; i++) gm.checkWinCondition(game);
    await sleep(300);
    assert.equal((await standing()).vp, 5, '2 + 1 per surviving hero, once');
  });
});

describe('Battle coins', () => {
  let rivalId;
  async function finishedGame(mode = 'random') {
    rivalId = await createUser(database, `rival${++userCount}`);
    gm.setUserSession('p1', rivalId);
    gm.setUserSession('p0', userId);
    return startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Wizard', 'Silencer', 'Warden'], { mode });
  }
  const coinsOf = async id => (await database.getUserById(id)).victory_points;

  test('a gauntlet-mode win pays what it paid before', async () => {
    const game = await finishedGame('gauntlet');
    game.players[1].team.forEach(h => { h.currentHP = 0; });
    gm.checkWinCondition(game);
    await sleep(300);
    assert.equal(await coinsOf(userId), 5);
    assert.equal(await coinsOf(rivalId), 0);
  });

  const winOnBoard = async (game, aliveForWinner = 3) => {
    game.players[0].team.slice(aliveForWinner).forEach(h => { h.currentHP = 0; });
    game.players[1].team.forEach(h => { h.currentHP = 0; });
    gm.checkWinCondition(game);
    return gm.getPayout(game.id).coins;
  };

  test('random win with 3 alive pays the winner 5 and the loser 2', async () => {
    await winOnBoard(await finishedGame('random'));
    assert.equal(await coinsOf(userId), 5);
    assert.equal(await coinsOf(rivalId), 2);
  });

  test('random win with 1 alive pays 3', async () => {
    await winOnBoard(await finishedGame('random'), 1);
    assert.equal(await coinsOf(userId), 3);
  });

  test('draft win with 3 alive pays 6, loss 2', async () => {
    await winOnBoard(await finishedGame('draft'));
    assert.equal(await coinsOf(userId), 6);
    assert.equal(await coinsOf(rivalId), 2);
  });

  test('random surrender after the loser lost a hero: winner 3, loser 2', async () => {
    const game = await finishedGame('random');
    game.players[1].team[0].currentHP = 0;
    assert.equal(gm.surrenderGame('p1').success, true);
    await gm.getPayout(game.id).coins;
    assert.equal(await coinsOf(userId), 3);
    assert.equal(await coinsOf(rivalId), 2);
  });

  test('draft surrender: winner 4', async () => {
    const game = await finishedGame('draft');
    gm.surrenderGame('p1');
    await gm.getPayout(game.id).coins;
    assert.equal(await coinsOf(userId), 4);
  });

  test('surrender with no hero down: winner 3, quitter 0', async () => {
    const game = await finishedGame('random');
    gm.surrenderGame('p1');
    await gm.getPayout(game.id).coins;
    assert.equal(await coinsOf(userId), 3);
    assert.equal(await coinsOf(rivalId), 0);
  });

  test('disconnect forfeit with no hero down: winner 3, quitter 0', async () => {
    const game = await finishedGame('random');
    game.players[1].connected = false;
    await gm.finishDisconnectedGame(game, 'p1');
    await gm.getPayout(game.id).coins;
    assert.equal(await coinsOf(userId), 3);
    assert.equal(await coinsOf(rivalId), 0);
  });

  test('a tie pays 2 each, once', async () => {
    const game = await finishedGame('random');
    game.players.forEach(p => p.team.forEach(h => { h.currentHP = 0; }));
    for (let i = 0; i < 3; i++) gm.checkWinCondition(game);
    await gm.getPayout(game.id).coins;
    await sleep(100);
    assert.equal(await coinsOf(userId), 2);
    assert.equal(await coinsOf(rivalId), 2);
  });

  const friendGame = async (mode = 'draft') => {
    const game = await finishedGame(mode);
    game.isFriendly = true;
    return game;
  };

  test('a friend-room win with 3 heroes alive pays the winner 5 and the loser 2', async () => {
    await winOnBoard(await friendGame());
    assert.equal(await coinsOf(userId), 5);
    assert.equal(await coinsOf(rivalId), 2);
  });

  test("a friend-room Draft game pays Random's amounts", async () => {
    await winOnBoard(await friendGame('draft'), 2);
    assert.equal(await coinsOf(userId), 4);
    assert.equal(await coinsOf(rivalId), 2);
  });

  test('a friend-room tie pays 2 each', async () => {
    const game = await friendGame();
    game.players.forEach(p => p.team.forEach(h => { h.currentHP = 0; }));
    gm.checkWinCondition(game);
    await gm.getPayout(game.id).coins;
    assert.equal(await coinsOf(userId), 2);
    assert.equal(await coinsOf(rivalId), 2);
  });

  test('a friend-room surrender after losing a hero: winner 3, loser 2 (a createFriendlyGame room, empty name)', async () => {
    rivalId = await createUser(database, `rival${++userCount}`);
    gm.setUserSession('p0', userId);
    gm.setUserSession('p1', rivalId);
    const { gameId } = gm.createFriendlyGame('p0', 'Alice', '', 'Sorcerer', userId);
    assert.equal((await gm.addPlayerToGame(gameId, 'p1', 'Bob', 'Sorcerer', rivalId)).success, true);
    const game = gm.games.get(gameId);
    game.roomName = '';
    [['Fighter', 'Cleric', 'Monk'], ['Wizard', 'Silencer', 'Warden']].forEach((names, i) => {
      game.players[i].team = names.map(n => gm.resetHeroToOriginalState(gm.allHeroes.find(h => h.name === n)));
    });
    game.phase = 'battle';
    game.players[1].team[0].currentHP = 0;
    assert.equal(gm.surrenderGame('p1').success, true);
    await gm.getPayout(gameId).coins;
    assert.equal(await coinsOf(userId), 3);
    assert.equal(await coinsOf(rivalId), 2);
    assert.equal(gm.getFullGameState(game).isFriendly, true);
  });

  test('a friend who quits at once by surrender: nobody gets coins', async () => {
    const game = await friendGame();
    gm.surrenderGame('p1');
    assert.deepEqual(await gm.getPayout(game.id).coins, {
      p0: { coins: 0, battleCoins: 0, total: 0, lines: [] },
      p1: { coins: 0, battleCoins: 0, total: 0, lines: [] },
    });
    assert.equal(await coinsOf(userId), 0);
    assert.equal(await coinsOf(rivalId), 0);
  });

  test('a friend who quits at once by disconnect: nobody gets coins', async () => {
    const game = await friendGame();
    game.players[1].connected = false;
    await gm.finishDisconnectedGame(game, 'p1');
    await gm.getPayout(game.id).coins;
    assert.equal(await coinsOf(userId), 0);
    assert.equal(await coinsOf(rivalId), 0);
  });

  test("getPayout lists each player's ending", async () => {
    const game = await finishedGame('random');
    gm.surrenderGame('p1');
    const payout = gm.getPayout(game.id);
    assert.deepEqual(payout.endings, { p0: 'win_by_surrender', p1: 'quit_early' });
    assert.deepEqual(await payout.coins, {
      p0: { coins: 3, battleCoins: 3, total: 3, lines: [{ label: 'Win by surrender', coins: 3, bonus: false }] },
      p1: { coins: 0, battleCoins: 0, total: 0, lines: [] },
    });
    assert.equal(gm.getPayout('no-such-game'), null);
  });

  // With the progress service on a fixed clock, and no wins quest: these battles finish none of the quests
  // (no draft battle, no hit landed, so no defeats or crits), so no quest coins or XP
  const DAY = new Date('2026-11-28T10:00:00Z');
  const FIRST_WIN = { label: 'First win of the day', coins: 5, bonus: true };
  const withProgress = async (...ids) => {
    gm.progress = new ProgressService({ database, getHeroes: () => heroList, now: () => DAY });
    for (const id of ids) await presetQuests(database, id, ['d_draft2', 'd_defeat4', 'd_crit2'], { weekly: 'w_play20', date: DAY });
  };

  test("getPayout's coins include the bonus once", async () => {
    const game = await finishedGame('random');
    await withProgress(userId, rivalId);
    game.players[1].team.forEach(h => { h.currentHP = 0; });
    for (let i = 0; i < 4; i++) gm.checkWinCondition(game);
    const paid = await gm.getPayout(game.id).coins;
    await sleep(100);
    assert.deepEqual(paid.p0, {
      coins: 10, battleCoins: 5, total: 10,
      lines: [{ label: 'Win, 3 heroes alive', coins: 5, bonus: false }, FIRST_WIN],
    });
    assert.deepEqual(paid.p1.lines, [{ label: 'Good fight', coins: 2, bonus: false }]);
    assert.equal(await coinsOf(userId), 5 + 5, 'the battle and the first win of the day, once');
    assert.equal(await coinsOf(rivalId), 2);
  });

  // Two devices on one account: two battles that end at the same moment share one first win of the day
  test('two battles one account wins at once pay the first win of the day once', async () => {
    const first = await finishedGame('random');
    const firstRival = rivalId;
    const second = startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Wizard', 'Silencer', 'Warden'], { mode: 'random' });
    const secondRival = await createUser(database, `rival${++userCount}`);
    second.players[0].userId = userId;
    second.players[1].userId = secondRival;
    await withProgress(userId, firstRival, secondRival);
    first.players[1].team.forEach(h => { h.currentHP = 0; });
    second.players[1].team.forEach(h => { h.currentHP = 0; });
    gm.checkWinCondition(first);
    gm.checkWinCondition(second);
    const [a, b] = await Promise.all([gm.getPayout(first.id).coins, gm.getPayout(second.id).coins]);
    const withBonus = [a.p0, b.p0].filter(p => p.lines.some(line => line.label === FIRST_WIN.label));
    assert.equal(withBonus.length, 1, 'one battle shows the first win of the day');
    assert.equal(a.p0.coins + b.p0.coins, 5 + 5 + 5);
    assert.equal(await coinsOf(userId), 15);
    assert.equal((await database.getPlayerStats(userId)).win_streak, 2);
  });
});
