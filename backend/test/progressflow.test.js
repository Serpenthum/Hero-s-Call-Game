// Every ending of a counted battle goes through handleGameCompletion, which tallies the battle's log and records
// it for both players once: a win on the board, a surrender, a disconnect, a tie, a Survival match.
// Real engine, real test database, two mapped accounts and a ProgressService on a fixed clock.
const { test, before, after, beforeEach, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { ProgressService, dayKey, weekKey } = require('../progress');
const heroList = require('../heros.json');
const {
  makeManager, startBattle, newPlayer, setD20, setRandom, resetDice, select
} = require('./support/battle');
const { createTestDatabase, createUser } = require('./support/db');
const { presetQuests } = require('./support/quests');

const START = '2026-11-28T10:00:00Z';
// Play 3 battles, Win 1 battle, and a battle quest none of these battles finish (no natural 20 is rolled)
const DAILIES = ['d_play3', 'd_win1', 'd_crit2'];

let database;
let cleanup;
let clock;
let gm;
let a; // the account on seat p0
let b; // the account on seat p1
let userCount = 0;

before(async () => { ({ database, cleanup } = await createTestDatabase()); });
after(async () => { await cleanup(); });

async function account(dailies = DAILIES, weekly = 'w_play20') {
  const userId = await createUser(database, `flow${++userCount}`);
  await presetQuests(database, userId, dailies, { weekly, date: clock.current });
  return userId;
}

beforeEach(async () => {
  clock = { current: new Date(START) };
  gm = makeManager(database);
  gm.progress = new ProgressService({ database, getHeroes: () => heroList, now: () => clock.current });
  a = await account();
  b = await account();
  gm.setUserSession('p0', a);
  gm.setUserSession('p1', b);
});
afterEach(() => resetDice());

const sleep = ms => new Promise(r => setTimeout(r, ms));
const counters = userId => database.getCounters(userId);
const coins = async userId => (await database.getUserById(userId)).victory_points;
const streakOf = async userId => (await database.getPlayerStats(userId)).win_streak;
const dailyRow = async (userId, questId, date = clock.current) =>
  (await database.getQuestRows(userId, dayKey(date), 'daily')).find(r => r.quest_id === questId);
const progressOf = async (userId, questId, date) => (await dailyRow(userId, questId, date)).progress;
const questRows = async userId => [
  ...await database.getQuestRows(userId, dayKey(clock.current), 'daily'),
  ...await database.getQuestRows(userId, weekKey(clock.current), 'weekly'),
];

const battle = (mode = 'random') => startBattle(gm, ['Fighter', 'Cleric', 'Monk'], ['Wizard', 'Silencer', 'Warden'], { mode });
// Side `winner` defeats every enemy (HP set straight to 0, so nothing is in the log) and the win check runs
const winOnBoard = (game, winner = 0) => {
  game.players[1 - winner].team.forEach(h => { h.currentHP = 0; });
  gm.checkWinCondition(game);
  return game.progressSettled;
};
// Side 0 (Reaper first) against three 1-HP enemies: every hit that lands defeats its target
const strikeBattle = () => {
  setD20(15);
  setRandom(0.5);
  const game = startBattle(gm, ['Reaper', 'Ranger', 'Cleric'], ['Fighter', 'Swordsman', 'Brawler']);
  game.players[1].team.forEach(h => { h.currentHP = 1; });
  return game;
};
const hit = (pid, target) => { gm.selectTarget(pid, target); return gm.basicAttack(pid, target); };

describe('the tally reads the whole log', () => {
  test('the tally sees the attack that ended the battle', async () => {
    const game = strikeBattle();
    hit('p0', 'Fighter');
    gm.endTurn('p0');
    gm.endTurn('p1');
    hit('p0', 'Swordsman');
    gm.endTurn('p0');
    gm.endTurn('p1');
    hit('p0', 'Brawler');
    assert.equal(game.phase, 'ended', 'precondition: the last blow won the battle');
    await game.progressSettled;
    assert.equal((await counters(a)).defeats, 3);
    assert.equal((await counters(b)).defeats || 0, 0);
  });

  test('in a Monk mirror the defending side gets Deflect', async () => {
    setD20(4); // 4 + 2 + 1 (Bless) = 7: hits Wizard (Defense 5) but is below the Monk's Defense 9
    setRandom(0.5);
    const game = startBattle(gm, ['Monk', 'Fighter', 'Cleric'], ['Monk', 'Wizard', 'Warden']);
    select(gm, 'p0', 'Wizard');
    gm.basicAttack('p0', 'Wizard');
    const deflected = game.log[game.log.length - 1];
    assert.ok(deflected.reactions.some(r => r.action === 'Deflect' && r.actor.side === 1),
      'precondition: side 1\'s Monk deflected');
    // Side 1's Monk deflects a second attack later in the battle (the same entry again, as a new action)
    game.log.push({ ...JSON.parse(JSON.stringify(deflected)), id: game.logSeq + 1, actionId: game.actionSeq + 1 });
    await winOnBoard(game, 1);
    assert.equal((await database.getAchievementSteps(b)).h_monk, 1);
    assert.equal((await database.getAchievementSteps(a)).h_monk, undefined);
  });
});

describe('every ending counts for both players', () => {
  test('a win on the board counts both players', async () => {
    await winOnBoard(battle());
    assert.equal((await counters(a)).wins, 1);
    assert.equal((await counters(b)).wins || 0, 0);
    assert.equal(await progressOf(a, 'd_play3'), 1);
    assert.equal(await progressOf(b, 'd_play3'), 1);
  });

  test('a surrender win counts as a win, and every event counts for the winner', async () => {
    const game = strikeBattle();
    hit('p0', 'Fighter');
    assert.equal(gm.surrenderGame('p1').success, true);
    await game.progressSettled;
    const mine = await counters(a);
    assert.equal(mine.wins, 1);
    assert.equal(mine.defeats, 1);
    assert.ok(mine.damage > 0, 'the damage dealt before the surrender counts');
    assert.equal((await dailyRow(a, 'd_win1')).completed, 1);
    // The surrendering side had lost a hero: a loss, which counts as a battle played
    assert.equal((await counters(b)).wins || 0, 0);
    assert.equal(await progressOf(b, 'd_play3'), 1);
  });

  test('the quitter who lost no hero gets nothing but loses the streak', async () => {
    await database.setWinStreak(b, 2);
    const game = battle();
    assert.equal(gm.surrenderGame('p1').success, true);
    await game.progressSettled;
    await gm.getPayout(game.id).coins;
    assert.equal(await streakOf(b), 0);
    assert.ok((await questRows(b)).every(r => r.progress === 0), 'no quest moved');
    assert.equal(await coins(b), 0);
    assert.deepEqual(await database.getReveals(b), []);
    assert.equal((await counters(a)).wins, 1);
    assert.equal(await progressOf(a, 'd_play3'), 1);
  });

  test('a disconnect forfeit counts like a surrender', async () => {
    const game = strikeBattle();
    hit('p0', 'Fighter');
    game.players[1].connected = false;
    const result = await gm.finishDisconnectedGame(game, 'p1');
    assert.equal(result.outcome, 'forfeit');
    await game.progressSettled;
    const mine = await counters(a);
    assert.equal(mine.wins, 1);
    assert.equal(mine.defeats, 1);
    assert.equal((await dailyRow(a, 'd_win1')).completed, 1);
    // The seat that never came back is released at once; its account still gets its loss
    assert.equal(await progressOf(b, 'd_play3'), 1);
    assert.equal(await streakOf(b), 0);
  });

  test('a disconnect during the draft is a win with nothing else', async () => {
    const game = gm.createNewGame('draft-forfeit', 'draft');
    game.players = [newPlayer('p0', 'Alice'), newPlayer('p1', 'Bob')];
    game.phase = 'draft';
    gm.games.set(game.id, game);
    game.players.forEach(p => gm.playerGameMap.set(p.id, game.id));
    game.players[1].connected = false;
    await gm.finishDisconnectedGame(game, 'p1');
    await game.progressSettled;
    const mine = await counters(a);
    assert.equal(mine.wins, 1);
    assert.equal(mine.damage || 0, 0);
    assert.equal(mine.defeats || 0, 0);
    assert.equal(await database.addWonHeroes(a, []), 0, 'no team, so no hero won with');
    assert.equal((await dailyRow(a, 'd_win1')).completed, 1);
  });

  test('an abandoned battle counts for nobody', async () => {
    const game = battle();
    game.players.forEach(p => { p.connected = false; });
    const result = await gm.finishDisconnectedGame(game, 'p1');
    assert.equal(result.outcome, 'abandoned');
    assert.equal(game.progressSettled, undefined);
    await sleep(50);
    for (const userId of [a, b]) {
      assert.deepEqual(await counters(userId), {});
      assert.ok((await questRows(userId)).every(r => r.progress === 0));
      assert.deepEqual(await database.getReveals(userId), []);
    }
  });
});

describe('Survival', () => {
  test('a Survival match counts per match, a tie included', async () => {
    const c = await account(['d_survival2', 'd_win1', 'd_crit2']);
    const d = await account(['d_survival2', 'd_win1', 'd_crit2']);
    gm.setUserSession('p0', c);
    gm.setUserSession('p1', d);
    // Survival matches neither advance nor end a streak
    await database.setWinStreak(c, 2);

    const first = battle('survival');
    await winOnBoard(first);
    assert.equal(gm.getPayout(first.id), null, 'Survival pays no coins per match');

    const second = battle('survival');
    second.players.forEach(p => p.team.forEach(h => { h.currentHP = 0; }));
    assert.equal(gm.checkWinCondition(second), 'TIE');
    await second.progressSettled;

    const mine = await counters(c);
    assert.equal(mine.wins, 1);
    assert.equal(mine.survival_wins, 1);
    assert.equal(await streakOf(c), 2, 'the win and the tie left the streak alone');
    assert.equal((await counters(d)).wins || 0, 0);
    for (const userId of [c, d]) {
      const row = await dailyRow(userId, 'd_survival2');
      assert.equal(row.progress, 2, 'the win (or loss) and the tie are two matches played');
      assert.equal(row.completed, 1);
    }
  });

  test('a Survival run of 5 wins moves the weekly', async () => {
    const c = await account(DAILIES, 'w_survival5');
    gm.setUserSession('s0', c);
    await database.setSurvivalPaid(c, true);
    await gm.settleSurvivalRun('s0', 5);
    const row = (await database.getQuestRows(c, weekKey(clock.current), 'weekly')).find(r => r.quest_id === 'w_survival5');
    assert.equal(row.progress, 1);
    assert.equal(row.completed, 1);
    assert.equal((await counters(c)).best_survival, 5);
  });
});

describe('battles that never count', () => {
  test('friend rooms, the tutorial and Gauntlet never count', async () => {
    const friendly = battle('random');
    friendly.isFriendly = true;
    const games = [friendly, battle('tutorial'), battle('gauntlet')];
    for (const game of games) {
      assert.deepEqual(await winOnBoard(game), {});
    }
    await gm.getPayout(friendly.id).coins;
    await sleep(100); // the tutorial's and Gauntlet's own payouts are not awaited by the win check
    for (const userId of [a, b]) {
      assert.deepEqual(await counters(userId), {});
      assert.ok((await questRows(userId)).every(r => r.progress === 0), 'no quest row with progress');
      assert.deepEqual(await database.getReveals(userId), []);
    }
  });
});

describe('a result handled twice', () => {
  test('repeated win checks and a late surrender count once', async () => {
    await database.setWinStreak(a, 2);
    const game = battle();
    game.players[1].team.forEach(h => { h.currentHP = 0; });
    for (let i = 0; i < 4; i++) gm.checkWinCondition(game);
    const settled = game.progressSettled;
    await gm.handleGameCompletion(game.id, 'p0', 'surrender');
    assert.equal(game.progressSettled, settled, 'the late surrender settles nothing new');

    const recorded = await settled;
    assert.deepEqual(recorded.p0.lines, [
      { label: 'First win of the day', coins: 5, bonus: true },
      { label: '3 wins in a row', coins: 2, bonus: true },
    ]);
    await gm.getPayout(game.id).coins;
    await sleep(50);

    const mine = await counters(a);
    assert.equal(mine.wins, 1);
    assert.equal(mine.best_streak, 3);
    assert.equal(await streakOf(a), 3);
    assert.equal(await progressOf(a, 'd_play3'), 1);
    assert.equal((await dailyRow(a, 'd_win1')).completed, 1);
    // 5 for the win (2 + 3 alive), 5 first win, 2 streak, 10 for Win 1 battle: each once
    assert.equal(await coins(a), 22);
    assert.equal((await database.getPlayerStats(a)).first_win_date, dayKey(clock.current));
    assert.equal(await progressOf(b, 'd_play3'), 1);
    assert.equal(await coins(b), 2);
  });
});

describe('the clock', () => {
  test('a battle that ends after midnight counts for the new day', async () => {
    clock.current = new Date('2026-11-28T23:59:30Z');
    const game = battle();
    const next = new Date('2026-11-29T00:00:30Z');
    await presetQuests(database, a, DAILIES, { date: next });
    await presetQuests(database, b, DAILIES, { date: next });
    clock.current = next;
    await winOnBoard(game);

    const today = new Date(START);
    assert.equal(await progressOf(a, 'd_play3', next), 1);
    assert.equal(await progressOf(a, 'd_play3', today), 0);
    assert.equal((await dailyRow(a, 'd_win1', next)).completed, 1);
    assert.equal((await dailyRow(a, 'd_win1', today)).completed, 0);
    assert.equal(await progressOf(b, 'd_play3', next), 1);
    assert.equal((await database.getPlayerStats(a)).first_win_date, '2026-11-29');
  });
});

describe('the day-one credit', () => {
  test("this battle's win counts once with the day-one credit, for both players", async () => {
    await database._run('UPDATE player_stats SET total_wins = 12 WHERE user_id = ?', [a]);
    await database._run('UPDATE player_stats SET total_wins = 4 WHERE user_id = ?', [b]);
    const game = battle();
    game.players[1].team.forEach(h => { h.currentHP = 0; });
    gm.checkWinCondition(game);

    // The server adds the win to player_stats only after the battle's coins are paid: by then both
    // players' progress, with the credit of their old wins, is recorded
    await gm.getPayout(game.id).coins;
    assert.equal((await counters(a)).wins, 13);
    assert.equal((await counters(b)).wins, 4);

    await database.updatePlayerStats(a, true);
    await database.updatePlayerStats(b, false);
    await gm.progress.ensureBackfill(a);
    await gm.progress.ensureBackfill(b);
    assert.equal((await database.getPlayerStats(a)).total_wins, 13);
    assert.equal((await counters(a)).wins, 13);
    assert.equal((await counters(b)).wins, 4);
  });
});

describe('hero legacy stats', () => {
  test('a real battle saves each hero\'s wins and defeats, by side', async () => {
    const game = strikeBattle();
    hit('p0', 'Fighter');
    gm.endTurn('p0');
    gm.endTurn('p1');
    hit('p0', 'Swordsman');
    gm.endTurn('p0');
    gm.endTurn('p1');
    hit('p0', 'Brawler');
    assert.equal(game.phase, 'ended', 'precondition: the last blow won the battle');
    await game.progressSettled;
    const mine = (await database.getUserById(a)).hero_legacy;
    const theirs = (await database.getUserById(b)).hero_legacy;
    assert.deepEqual([mine.Reaper.wins, mine.Ranger.wins, mine.Cleric.wins], [1, 1, 1]);
    // Turns rotate through the team: Reaper, Ranger and Cleric each struck one blow
    assert.deepEqual([mine.Reaper.defeats, mine.Ranger.defeats, mine.Cleric.defeats], [1, 1, 1]);
    assert.equal(mine.Reaper.lone_wins, undefined, 'all three stood: not a lone win');
    assert.deepEqual([theirs.Fighter?.taunt_taken, theirs.Swordsman?.taunt_taken], [undefined, undefined], 'no taunts: no Tank damage');
    assert.equal(theirs.Fighter?.wins, undefined, 'the losing side has no wins');
  });
});
