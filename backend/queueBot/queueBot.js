// The queue bot: a bot account takes the other seat when a player searches Random or Draft alone. gameServer.js
// creates it only when the Worker runs with BOT_QUEUE=on; without that nothing here runs and the server behaves as
// before. Spec: docs/superpowers/specs/2026-12-15-queue-bot-design.md sections 1, 3, 5, 7.
//
// How a match starts: a lone Random or Draft search (nobody else waiting in that mode) starts a timer of
// waitMinMs-waitMaxMs. When it fires the bot is seated only if the player is still searching and still alone, the
// owner's PC (the brain link) is connected and on the deployed commit, and fewer than BOT_MATCH_LIMIT (default 12)
// bot matches are running. A free bot account then searches like a player (gameManager.addPlayer) with a socket-less
// id, is matched with the player and the server tells the room as for any queue match (act.announceMatch).
//
// Playing: one loop per match polls the game and acts when the bot has a choice to make (as in the local practice
// bot, botPractice.js on branch bot-play). Each choice is asked of the PC with buildBoard(game, side), so the PC
// sees only what that seat may see; no answer (link down, slow, mismatch) means the backup move (backupMove.js).
// A human-like pause follows, counted from when the question was asked. If anything the choice depends on changed
// meanwhile, the answer is dropped and the loop asks again. Moves are played through `act`, the same functions a
// player's socket messages run, so the player's site gets exactly what a match against a person sends.
//
// Strength: the player's bot level (database getBotLevel, 1-10) is read once per match and sent with every
// question. When the match ends with a winner, or the player left, the level moves one step (level.js nextLevel;
// a player who left or surrendered lost) and the match is logged in bot_matches.
const { buildBoard } = require('../bot/board');
const { listCandidates, turnsOf } = require('../bot/moves');
const { DIAL_LEVELS } = require('../bot/brain');
const { createBotAccounts } = require('../scripts/create-bot-accounts');
const { START_LEVEL, nextLevel } = require('./level');
const { backupMove } = require('./backupMove');
const { v4: uuidv4 } = require('uuid');
const DEFAULT_MATCH_LIMIT = 12;
const MODES = new Set(['random', 'draft']);

const DEFAULT_TIMING = {
  waitMinMs: 15000,
  waitMaxMs: 40000,
  pauseMs: { draft: 2000, setup: 1500, battle: 1500 },
  jitterMs: 500,
  pollMs: 250,
  // After this long on one battle turn the bot stops asking and plays backup moves, so a slow PC can never run
  // the 40 s turn clock out (a question may take up to the link's 8 s: 15 + 8 s, then backup moves with their pauses)
  turnBudgetMs: 15000
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function levelOf(value) {
  const n = Number(value);
  return Number.isInteger(n) && DIAL_LEVELS[n] ? n : START_LEVEL;
}

// What the bot's next choice is decided on: when any of it changes while the bot waits, the answer is dropped
function stampOf(gameManager, game, side) {
  const p = game.players[side];
  let turn = '';
  if (game.phase === 'battle') {
    const info = gameManager.getCurrentTurnInfo(game);
    turn = info ? `${info.playerIndex}:${info.heroIndex}` : 'none';
  }
  return [
    game.phase, game.currentDraftPhase, turnsOf(game), turn, p.bannedCard ? p.bannedCard.name || p.bannedCard : '',
    p.team.length, p.isReady ? 1 : 0, p.selectedTarget || '', p.focusLocked ? 1 : 0, p.hasUsedAttack ? 1 : 0,
    p.hasUsedAbility ? 1 : 0, (p.usedAbilities || []).length, p.pendingChronoPick ? 1 : 0,
    game.control ? `${game.control.hackerSide}` : ''
  ].join('|');
}

// The PC's answer must at least look like a move; anything else counts as no answer
const isMove = move => !!move && typeof move === 'object' && typeof move.type === 'string';

function createQueueBot({
  gameManager, database, act, brainLink, env = {}, log = (...args) => console.log(...args), random = Math.random,
  timing = {}
}) {
  const t = {
    ...DEFAULT_TIMING, ...timing, pauseMs: { ...DEFAULT_TIMING.pauseMs, ...(timing.pauseMs || {}) }
  };
  const matches = new Map(); // gameId -> match
  const waits = new Map(); // player id -> timeout: lone searches the bot will answer
  const seating = new Set(); // bot user ids being seated right now
  // Bot seat ids: UUIDs like the hub's socket ids (realtime/hub.js), so nothing in a frame tells a bot from a
  // person; never registered with the hub, so io.sockets.sockets never finds one
  const botSeats = new Set();
  let accounts = []; // [{ id, username }]
  let botIds = new Set();
  let active = false; // init() loaded the bot accounts
  let stopped = false;

  const enabledHeroes = () => gameManager.heroes.filter(h => h && !h.disabled);

  async function init() {
    try {
      const report = await createBotAccounts(database);
      if (report.created.length) log(`🤖 Queue bot: created ${report.created.length} bot accounts`);
      if (report.clashes.length) log(`🤖 Queue bot: bot names not created (taken or failed): ${report.clashes.join(', ')}`);
    } catch (err) {
      log(`🤖 Queue bot: creating bot accounts failed: ${err && err.message}`);
    }
    try {
      const bots = await database.getBotAccounts();
      const names = enabledHeroes().map(h => h.name);
      const list = JSON.stringify(names);
      for (const bot of bots) {
        if (JSON.stringify(bot.availableHeroes) !== list) await database.setOwnedHeroes(bot.id, names);
      }
      accounts = bots.map(bot => ({ id: bot.id, username: bot.username }));
      botIds = new Set(accounts.map(bot => bot.id));
    } catch (err) {
      log(`🤖 Queue bot is off: loading the bot accounts failed: ${err && err.message}`);
      return;
    }
    if (accounts.length === 0) {
      log('🤖 Queue bot is off: there are no bot accounts');
      return;
    }
    // Bots own every enabled hero (new ones too, the moment they are enabled); every other account as before
    const ownedHeroes = gameManager.getOwnedHeroes.bind(gameManager);
    gameManager.getOwnedHeroes = async (userId) => (botIds.has(userId)
      ? enabledHeroes().map(h => ({ ...h }))
      : ownedHeroes(userId));
    active = true;
    log(`🤖 Queue bot is on: ${accounts.length} bot accounts`);
  }

  const running = () => Array.from(matches.values()).filter(m => !m.done).length;
  const matchLimit = () => Number(env.BOT_MATCH_LIMIT) || DEFAULT_MATCH_LIMIT;
  const isBotSeat = id => botSeats.has(id);
  // A bot account's user id (the accounts init() loaded; none before it or when it failed)
  const isBotUser = userId => userId !== null && userId !== undefined && botIds.has(userId);

  function unqueueBots() {
    gameManager.draftQueue = gameManager.draftQueue.filter(entry => !isBotSeat(entry.playerId));
  }

  // The player still searches this mode, and nobody else does
  function aloneInQueue(playerId, mode) {
    const queue = gameManager.draftQueue;
    return queue.some(e => e.playerId === playerId && e.mode === mode) &&
      !queue.some(e => e.playerId !== playerId && e.mode === mode);
  }

  // `reserved`: seats already counted in `seating` that belong to this seating (not counted against the limit)
  function maySeat(playerId, mode, reserved = 0) {
    return active && !stopped && aloneInQueue(playerId, mode) && brainLink.isReady() &&
      running() + seating.size - reserved < matchLimit();
  }

  // After join-game handled a search (gameManager.addPlayer's result): a Random or Draft search left waiting may
  // get a bot when its timer fires. A second search by the same player replaces the timer.
  function afterQueue(result, mode, playerId) {
    if (!active || stopped || !MODES.has(mode) || !result || !result.success || !result.waiting || !playerId) return;
    clearTimeout(waits.get(playerId));
    const ms = t.waitMinMs + random() * (t.waitMaxMs - t.waitMinMs);
    waits.set(playerId, setTimeout(() => {
      waits.delete(playerId);
      seatBot(playerId, mode).catch(err => log(`🤖 Queue bot could not be seated: ${err && err.stack ? err.stack : err}`));
    }, ms));
  }

  function pickBot() {
    const busy = new Set(seating);
    for (const m of matches.values()) if (!m.done) busy.add(m.botUserId);
    const free = accounts.filter(bot => !busy.has(bot.id));
    return free.length ? free[Math.floor(random() * free.length)] : null;
  }

  async function seatBot(playerId, mode) {
    if (!maySeat(playerId, mode)) return; // cancelled, matched with a person, no brain, at the limit, or off
    const bot = pickBot();
    if (!bot) return;
    seating.add(bot.id);
    const botId = uuidv4();
    botSeats.add(botId);
    let result;
    try {
      let icon = 'Sorcerer';
      try {
        const stats = await database.getPlayerStats(bot.id);
        if (stats && stats.profile_icon) icon = stats.profile_icon;
      } catch (_) { /* the default icon, as join-game does */ }
      if (!maySeat(playerId, mode, 1)) { botSeats.delete(botId); return; } // checked again after the database read
      try {
        result = await gameManager.addPlayer(botId, bot.username, mode, icon, bot.id);
      } finally {
        unqueueBots(); // the bot never stays in the queue (the player cancelled while it was being matched)
      }
    } finally {
      seating.delete(bot.id);
    }
    // (A bot queue entry lives only between addPlayer's push and the finally above, with no await between them
    // that a person's search could run in, so nobody is ever matched with it.)
    if (!result || !result.success || !result.gameReady || !result.gameId || !gameManager.games.get(result.gameId)) {
      botSeats.delete(botId);
      log(`🤖 Queue bot found nobody to play (${(result && result.error) || 'the search was cancelled'})`);
      return;
    }
    startMatch(result.gameId, botId, bot, mode);
    await act.announceMatch(botId, result);
  }

  function startMatch(gameId, botId, bot, mode) {
    const game = gameManager.games.get(gameId);
    const seat = game && game.players.find(p => p.id === botId);
    if (!seat || matches.has(gameId)) return;
    const human = game.players.find(p => p.id !== botId);
    const match = {
      game, botId, botUserId: bot.id, playerUserId: human ? human.userId ?? null : null, mode: game.mode || mode,
      level: START_LEVEL, backupMoves: 0, done: false, recorded: false, turnKey: null, turnStarted: 0
    };
    matches.set(gameId, match);
    log(`🤖 Queue bot ${bot.username} seated in ${match.mode} game ${gameId}`);
    run(match);
  }

  // Whether the match is still on and the bot still in it
  function live(match) {
    const { game } = match;
    return !stopped && gameManager.games.get(game.id) === game && game.phase !== 'ended' && !game.winner &&
      game.players.some(p => p.id === match.botId) && game.players.some(p => p.id !== match.botId);
  }

  // Whether the bot has a choice to make now (draft and setup choices are made by both players at once)
  function botMayAct(game, side) {
    if (game.phase === 'battle') {
      const info = gameManager.getCurrentTurnInfo(game);
      return !!info && game.phase === 'battle' && info.playerIndex === side;
    }
    if (game.phase === 'draft' || game.phase === 'setup' || game.phase === 'initiative') {
      return listCandidates(gameManager, game, side).length > 0;
    }
    return false;
  }

  // Plays a move through the server's own functions (what the matching socket message does)
  async function play(game, side, move) {
    const player = game.players[side];
    const id = player.id;
    switch (move.type) {
      case 'ban': return act.ban(id, move.card);
      case 'pick': return act.pick(id, move.card);
      case 'order': return act.order(id, move.names);
      case 'goFirst': return act.goFirst(id, move.value);
      case 'focus': return act.focus(id, move.target);
      case 'attack': return act.attack(id, player.selectedTarget);
      case 'ability': return act.ability(id, move.index, player.selectedTarget, move.ally);
      case 'chronoPick': return act.chronoPick(id, player.selectedTarget, move.ally, move.index);
      case 'special': return act.special(id);
      case 'returnControl': return act.returnControl(id);
      case 'endTurn': return act.endTurn(id);
      default: return { success: false, error: `Unknown move ${move.type}` };
    }
  }

  // Whether this battle turn has run long enough that the bot stops asking the PC
  function overTurnBudget(match, side) {
    const { game } = match;
    if (game.phase !== 'battle') return false;
    const info = gameManager.getCurrentTurnInfo(game);
    const key = `${turnsOf(game)}:${side}:${info ? info.heroIndex : ''}`;
    if (match.turnKey !== key) {
      match.turnKey = key;
      match.turnStarted = Date.now();
    }
    return Date.now() - match.turnStarted > t.turnBudgetMs;
  }

  async function ask(match, side) {
    try {
      const move = await brainLink.ask({
        gameId: match.game.id, side, level: match.level, board: buildBoard(match.game, side)
      });
      return isMove(move) ? move : null;
    } catch (err) {
      log(`🤖 Queue bot: asking the brain failed (${err && err.message})`);
      return null;
    }
  }

  async function run(match) {
    const { game } = match;
    let refusals = 0;
    try {
      if (match.playerUserId !== null && match.playerUserId !== undefined) {
        try {
          match.level = levelOf(await database.getBotLevel(match.playerUserId));
        } catch (err) {
          log(`🤖 Queue bot: reading the bot level failed (${err && err.message}); level ${START_LEVEL}`);
        }
      }
      while (live(match)) {
        await sleep(t.pollMs);
        if (!live(match)) break;
        const side = game.players.findIndex(p => p.id === match.botId);
        // In battle the bot waits while the player is away (their turn clock is stopped too)
        if (game.phase === 'battle' && gameManager.hasDisconnectedPlayer(game)) continue;
        if (!botMayAct(game, side)) continue;

        const stamp = stampOf(gameManager, game, side);
        const phase = game.phase;
        const asked = Date.now();
        let move = overTurnBudget(match, side) ? null : await ask(match, side);
        const pause = (t.pauseMs[phase] ?? t.pauseMs.setup) + random() * t.jitterMs;
        await sleep(Math.max(0, pause - (Date.now() - asked)));
        if (!live(match)) break;
        if (game.phase === 'battle' && gameManager.hasDisconnectedPlayer(game)) continue;
        if (stampOf(gameManager, game, side) !== stamp) continue; // the game moved on while it waited

        if (!move) {
          move = backupMove(gameManager, game, side);
          if (!move) continue;
          match.backupMoves++;
        }
        const result = await play(game, side, move);
        if (result && result.success) {
          refusals = 0;
          continue;
        }
        refusals++;
        log(`🤖 Queue bot: ${move.type} refused (${result && result.error})`);
        // A refused battle move ends the turn; in the draft the next poll asks again
        if (game.phase === 'battle' && live(match)) {
          const ended = await act.endTurn(game.players[side].id);
          if (!ended || !ended.success) log(`🤖 Queue bot: End turn refused too (${ended && ended.error})`);
        } else if (refusals >= 3 && live(match)) {
          const plain = backupMove(gameManager, game, side);
          if (plain) {
            match.backupMoves++;
            await play(game, side, plain);
          }
        }
      }
    } catch (err) {
      log(`🤖 Queue bot loop failed in game ${game.id}: ${err && err.stack ? err.stack : err}`);
    } finally {
      match.done = true;
      await record(match);
      cleanup(game.id);
    }
  }

  // The match result moves the player's bot level and is logged. A player who left (or surrendered, or ran out
  // their reconnect countdown) lost. No result is recorded when the server stops, or for a match with no winner
  // that the player is still in.
  async function record(match) {
    if (match.recorded || stopped) return;
    const { game } = match;
    if (game.winner === 'TIE') return; // gameManager checkWinCondition: both sides fell at once; nobody won
    let playerWon;
    if (game.winner) playerWon = game.winner !== match.botId;
    else if (!game.players.some(p => p.id !== match.botId)) playerWon = false;
    else return;
    match.recorded = true;
    try {
      if (match.playerUserId !== null && match.playerUserId !== undefined) {
        await database.setBotLevel(match.playerUserId, nextLevel(match.level, playerWon));
      }
      await database.logBotMatch({
        gameId: game.id, botUserId: match.botUserId, playerUserId: match.playerUserId, mode: match.mode,
        level: match.level, playerWon, backupMoves: match.backupMoves
      });
    } catch (err) {
      log(`🤖 Queue bot: saving the match result failed (${err && err.message})`);
    }
    log(`🤖 Queue bot match ${game.id} over: player ${playerWon ? 'won' : 'lost'} at level ${match.level}, ` +
      `${match.backupMoves} backup moves`);
  }

  // Closes a bot game nobody plays any more: the player went back to the lobby, or left and is not being waited
  // for (a held seat in its reconnect countdown keeps the game). Called by the server when a player leaves a
  // game, and when a bot loop stops. Other games are never touched.
  function cleanup(gameId) {
    if (!gameId) return;
    const match = matches.get(gameId);
    if (!match) return;
    const { game } = match;
    if (gameManager.games.get(gameId) !== game) {
      matches.delete(gameId); // already gone (an abandoned draft)
      gameManager.playerGameMap.delete(match.botId);
      botSeats.delete(match.botId);
      return;
    }
    const timers = game.disconnectionTimers;
    const humanHere = game.players.some(p => p.id !== match.botId && (p.connected !== false ||
      (timers && timers.has(p.id) && !timers.get(p.id).surrendered)));
    if (humanHere) return;
    matches.delete(gameId);
    gameManager.closeGame(game);
    botSeats.delete(match.botId);
  }

  function stop() {
    stopped = true;
    for (const timer of waits.values()) clearTimeout(timer);
    waits.clear();
    unqueueBots();
  }

  return { init, afterQueue, cleanup, stop, matches, isBotSeat, isBotUser };
}

module.exports = { createQueueBot };
