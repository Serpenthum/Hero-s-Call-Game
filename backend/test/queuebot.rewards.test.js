// Rewards and records of a queue-bot match (spec 2026-12-15-queue-bot-design.md sections 2 and 6): the player is
// rewarded exactly as in a match against a person (a control match run the same way), the bot account keeps only
// its win/loss and XP, and a bot account is never a friend, never online and never gets a message.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { resetDice, setD20 } = require('./support/battle');
const { presetQuests } = require('./support/quests');
const { setup, fakeLink, until, sleep, botMatchOf } = require('./support/queuebot');
const { dayKey, weekKey } = require('../progress');
const { xpForNextLevel } = require('../economy');

afterEach(() => resetDice());

const DAILIES = ['d_play3', 'd_win1', 'd_draft2'];

async function snapshot(database, userId) {
  const user = await database.getUserById(userId);
  const stats = await database.getPlayerStats(userId);
  const now = new Date();
  const quests = [
    ...await database.getQuestRows(userId, dayKey(now), 'daily'),
    ...await database.getQuestRows(userId, weekKey(now), 'weekly')
  ].map(r => `${r.quest_id}:${r.progress}`).sort();
  return {
    coins: user.victory_points,
    shards: user.shards || 0,
    level: stats.level,
    xp: stats.xp,
    wins: stats.total_wins,
    losses: stats.total_losses,
    streak: stats.win_streak || 0,
    quests,
    counters: await database.getCounters(userId),
    steps: await database.getAchievementSteps(userId),
    legacy: await database.getHeroLegacy(userId)
  };
}

const played = s => s.wins + s.losses;

// The player's (Admin1's) side of one Random match it wins or loses, against a bot or (control) against Admin2.
// Every attack hits (natural 20); the losing side is on 1 health and only ends its turns, so the winner keeps all
// three heroes and both runs end the same way.
async function runMatch(t, { bot, playerWins }) {
  let ctx;
  // The bot plays its backup moves, except when it is to lose: then it only ends its turns
  const link = fakeLink({
    answer: (q) => (!playerWins ? null : (ctx.gm.games.get(q.gameId).phase === 'battle' ? { type: 'endTurn' } : null))
  });
  ctx = await setup(t, { link, env: bot ? {} : { BOT_QUEUE: undefined } });
  const { database } = ctx;
  const a = await ctx.login('Admin1');
  await presetQuests(database, a.userId, DAILIES, { weekly: 'w_play20', date: new Date() });
  let b = null;
  if (bot) {
    // Every bot account one XP short of its next level: a level-up must not pay the bot coins either
    for (const id of await database.getBotUserIds()) {
      const stats = await database.getPlayerStats(id);
      await database._run('UPDATE player_stats SET xp = ? WHERE user_id = ?', [xpForNextLevel(stats.level) - 1, id]);
    }
  } else {
    b = await ctx.login('Admin2');
    await presetQuests(database, b.userId, DAILIES, { weekly: 'w_play20', date: new Date() });
  }

  const playerBefore = await snapshot(database, a.userId);
  a.send('join-game', { name: 'Admin1', mode: 'random' });
  if (b) b.send('join-game', { name: 'Admin2', mode: 'random' });
  await a.waitFor('join-result', r => r.gameReady);
  const game = ctx.gameOf(a);
  const opponent = game.players.find(p => p.id !== a.socketId);
  const opponentUserId = bot ? botMatchOf(ctx).botUserId : b.userId;
  const opponentBefore = await snapshot(database, opponentUserId);

  setD20(20);
  const loserOnOneHealth = (g, side) => { g.players[playerWins ? 1 - side : side].team.forEach(h => { h.currentHP = 1; }); };
  ctx.drive(a, { onBattle: loserOnOneHealth, passive: !playerWins });
  if (b) ctx.drive(b, { passive: playerWins });
  await until(() => game.winner, 60000, 'the end of the match');
  assert.equal(game.winner === a.socketId, playerWins, 'the match ended as set up');
  assert.equal(game.winner === opponent.id, !playerWins);
  await until(async () => played(await snapshot(database, a.userId)) === played(playerBefore) + 1 &&
    played(await snapshot(database, opponentUserId)) === played(opponentBefore) + 1, 5000, 'the records');
  await sleep(100); // anything still settling would show up below
  return {
    ctx, a, opponentUserId,
    player: { before: playerBefore, after: await snapshot(database, a.userId) },
    opponent: { before: opponentBefore, after: await snapshot(database, opponentUserId) }
  };
}

const delta = ({ before, after }) => ({
  coins: after.coins - before.coins,
  level: after.level,
  xp: after.xp,
  wins: after.wins - before.wins,
  losses: after.losses - before.losses,
  streak: after.streak,
  quests: after.quests,
  counters: { wins: after.counters.wins || 0, best_streak: after.counters.best_streak || 0 },
  hasSteps: Object.keys(after.steps).length > 0,
  hasLegacy: Object.keys(after.legacy).length > 0
});

for (const playerWins of [true, false]) {
  test(`the player ${playerWins ? 'wins' : 'loses'}: rewarded as against a person; the bot account keeps only its record and XP`, async (t) => {
    const control = await runMatch(t, { bot: false, playerWins });
    const vsBot = await runMatch(t, { bot: true, playerWins });

    // The player: exactly as in the control match
    assert.deepEqual(delta(vsBot.player), delta(control.player));
    const mine = delta(vsBot.player);
    assert.equal(mine.wins, playerWins ? 1 : 0);
    assert.equal(mine.losses, playerWins ? 0 : 1);
    assert.ok(mine.coins > 0, 'the player was paid coins');
    assert.ok(vsBot.player.after.quests.includes('d_play3:1'), 'the player\'s quests moved');
    if (playerWins) {
      assert.ok(mine.hasSteps, 'the winner got achievement steps');
      assert.ok(mine.hasLegacy, 'the winner\'s heroes got legacy stats');
    }
    // The control opponent (a person) got their rewards too, so the comparison means something
    assert.notDeepEqual(control.opponent.after.quests, control.opponent.before.quests);

    // The bot account: win/loss and XP, nothing else
    const { before, after } = vsBot.opponent;
    assert.equal(after.wins - before.wins, playerWins ? 0 : 1, 'bot wins');
    assert.equal(after.losses - before.losses, playerWins ? 1 : 0, 'bot losses');
    assert.ok(after.level > before.level, 'the bot gained XP (and levelled up)');
    assert.equal(after.coins, before.coins, 'no coins for the bot, not even level-up coins');
    assert.equal(after.shards, before.shards, 'no shards for the bot');
    assert.equal(after.streak, before.streak, 'no win streak for the bot');
    assert.deepEqual(after.quests, [], 'no quests for the bot');
    assert.deepEqual(after.counters, before.counters, 'no achievement counters for the bot');
    assert.deepEqual(after.steps, before.steps, 'no achievements for the bot');
    assert.deepEqual(after.legacy, before.legacy, 'no hero legacy for the bot');
    assert.equal((await vsBot.ctx.rows('SELECT * FROM pending_reveals WHERE user_id = ?', [vsBot.opponentUserId])
      .catch(() => [])).length, 0, 'no reveals waiting for the bot');
  });
}

test('a bot account never accepts a friend request, is never online and never gets a message', async (t) => {
  const ctx = await setup(t);
  const a = await ctx.login('Admin1');
  a.send('join-game', { name: 'Admin1', mode: 'random' });
  await a.waitFor('join-result', r => r.gameReady);
  const game = ctx.gameOf(a);
  const match = botMatchOf(ctx);
  const botSeat = game.players.find(p => p.id === match.botId);

  // "Add friend" from the battle
  a.send('send-friend-request', { username: botSeat.name });
  const sent = await a.waitFor('friend-request-response');
  assert.equal(sent.success, true, 'the request looks sent, as to anyone');
  await sleep(200);
  const pending = await ctx.database.getFriendRequests(match.botUserId);
  assert.deepEqual(pending.map(r => r.id), [a.userId], 'the request stays pending');
  assert.deepEqual(await ctx.database.getFriends(a.userId), [], 'never a friend');

  await sleep(1100); // the online list is rate-limited per socket
  a.send('get-online-players');
  const online = await a.waitFor('online-players-response', r => r.success);
  assert.ok(!online.onlinePlayers.some(p => p.id === match.botUserId), 'the bot is never online');
  assert.ok(!(online.offlineFriends || []).some(p => p.id === match.botUserId), 'nor listed as a friend');
  assert.ok(!online.friendIds.includes(match.botUserId));

  a.send('send-message', { targetUserId: match.botUserId, message: 'gg' });
  const reply = await a.waitFor('message-response');
  assert.equal(reply.success, false);
  assert.deepEqual(await ctx.database.getMessages(a.userId, match.botUserId), [], 'no message is stored');
});
