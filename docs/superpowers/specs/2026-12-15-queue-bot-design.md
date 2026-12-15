# Queue bot: a bot fills empty Random and Draft queues, thinking on David's PC

Date: 2026-12-15. Branch `queue-bot` (from main 6020fe4). Status: design, awaiting David's approval.

## Why

Hero's Call is a public game with few players online at once, so a player who searches Random or Draft often waits
with nobody to play. David wants a bot to take the other seat when no human turns up, so every search becomes a
game. This is "project 2" of the bot work (see `2026-12-02-bot-arena-results.md`, `2026-12-03-bot-v2-results.md`,
`2026-12-05-bot-self-learning-results.md`); until now the bot has been a PC tool and a local practice server only
(worktree `bot-play`, `backend/botPractice.js`).

Success: a lone searcher in Random or Draft gets a match within 15-40 s; the match feels like one against a person;
it is close (the player wins about half their bot games, whatever their skill); the live game never freezes or
gets slower because of the bot; David's PC stays fully usable; it costs nothing extra.

## Goals

1. A bot joins a Random or Draft search after a random 15-40 s wait, only if no human is searching that mode.
2. The game server seats and plays the bot (David's pick, approach A). David's PC does only the thinking.
3. The bot's strength follows each player's record against bots so games are close (David's pick).
4. David's PC: at most 4 moves thought about at once, low Windows priority, connects out only.
5. If the PC is off or drops, nothing breaks: no new bots are seated, and bots already in a match keep playing
   simple moves.

## Non-goals

- Survival and Gauntlet (David, 2026-12-15: "just random and draft for now").
- Making the bot stronger, or the self-taught bot (project 3 closed; balance work keeps using the old bot).
- A leaderboard (Hero's Call has none yet; see "Bot accounts").
- Hosting the brain on Cloudflare or a rented server (David chose his PC; the design keeps the brain behind one
  message format so it could move later without redesign).
- Friendly rooms, challenges, the tutorial.

## Anti-goals (a failure even if it works)

- A player stuck in a match because the bot or the PC went quiet.
- A player given a bot while another human was searching the same mode.
- Anything on David's PC reachable from the internet (no open ports, no router changes).
- David's PC noticeably slower while he works or plays.
- The game server kept awake around the clock by the PC's link, using up Cloudflare's free allowance (see
  Constraints).
- A bot that reveals itself through impossible behaviour: instant moves, or knowing hidden draft picks.
- Helper text on screens (David's standing rule: screens must be intuitive without explanation sentences). Nothing
  on the player's screens changes, so this should not come up.

## David's rulings that hold (2026-11-30, confirmed 2026-12-15)

- Joins after 15-40 s, only when no human is searching.
- Players get normal coins, XP, quests and achievements against a bot.
- Bots have real-looking profiles. Players are not told it is a bot.
- Friend requests to a bot stay pending forever.
- Even match, not maximum strength (refined 2026-12-15: strength follows the player's record).
- Bot thinking runs on David's PC, with the two limits: at most 4 moves at once, low priority (2026-12-15).
- Approach A: the server seats and plays the bot, the PC only thinks (2026-12-15).

## Constraints (from the code as it is today)

- The live server is one Cloudflare Durable Object (`backend/worker/GameServer.js`) running `gameServer.js` and
  `gameManager.js`, with player WebSockets on `/ws` through `realtime/hub.js`, accepted with `server.accept()` (not
  the hibernation API). Accounts and stats live in its SQLite (`users`, `player_stats` in `database.js`).
- **Staying awake costs.** A non-hibernating WebSocket keeps the Durable Object awake. If the PC link held it awake
  24 hours a day, it would use most or all of the free daily Durable Object duration allowance. The PC link must
  therefore use the Durable Object WebSocket Hibernation API (`ctx.acceptWebSocket`) and keep-alive pings must be
  answered without waking the object (`setWebSocketAutoResponse`), so an idle server with only the PC connected can
  sleep. The builder checks this against Cloudflare's current limits and the plan the game is on, and reports the
  expected daily usage to David before going live.
- Queues: `join-game` (Random and Draft) in `gameServer.js` around line 1734; `gameManager.addPlayer(playerId,
  name, mode, icon, userId)`. The practice bot (`bot-play` worktree, `botPractice.js`, hooks in `gameServer.js` at
  `afterQueue` / `cleanup` / `stop`) already shows how to seat a socketless player through `addPlayer`, play through
  the same server functions a player's socket messages use (`act`), and poll the game for its next choice. Reuse
  that, not a new route into the engine.
- The brain (`backend/bot/brain.js`, `createBrain`, `DIAL_LEVELS` 1-10) decides from `buildBoard(game, side)`
  (`bot/board.js`), which hides what the side may not see (hidden draft picks, future dice). Cost per move grows
  with the level: level 1 tries 4 futures, level 5 tries 32, level 10 tries 256 (about 250 ms on David's PC).
- Known engine issue to fix or guard first: `copyGame` throws on live tutorial games (not used here, since the
  tutorial is out of scope, but the builder confirms live Random/Draft games copy cleanly); the fast policy can
  target a Vanished enemy and lose its turn (fix before using it as the backup move, or use a different backup).
- David's PC: Ryzen 5 3600 (6 cores, 12 threads), 16 GB RAM, Windows 10. The game repo's backend has its own
  `node_modules` in the main checkout.
- Testing: never run tests without asking David first; suggest which and how long, run only what he picks.
- Merging to main does not deploy the game server by itself (Hero's Call deploys with wrangler); going live is a
  separate step on David's word.

## Approaches considered

- **A. Server seats and plays the bot; the PC only thinks (PICKED by David).** The server owns the seat, pacing and
  a backup move; it sends the board to the PC over a link the PC opened and receives the choice. A PC drop never
  stalls a match; the server decides when to seat, so it cannot race a human; the brain keeps its full view through
  `buildBoard`. Cost: more change on the live server.
- **B. The PC logs bot accounts in as ordinary players.** Small server change, but a PC drop looks like a
  disconnecting player (40 s turns run out, forfeits), and a player connection only sees the player's view, so the
  look-ahead brain would need rebuilding and would likely be weaker. Rejected.
- **C. The PC checks the server every second or so.** Slower, and constant requests to Cloudflare even with nobody
  playing. Dropped.

## The design

### 1. When a bot joins

- When a player starts a Random or Draft search and is alone in that mode's queue, the server starts a timer with a
  random length between 15 and 40 s.
- When it fires, the server seats a bot only if: the player is still searching, still alone in that queue, the PC
  brain is connected, the number of bot matches running is under the limit (default 12, changeable without a
  deploy), and the bot switch is on. Otherwise nothing happens and the player keeps searching as today.
- A second human searching meanwhile is matched with the first exactly as today; the timer is dropped.
- "Alone" means no other human in that queue. David (2026-12-15): every player always owns enough heroes to be
  matched in Draft, so the `canDraftTogether` case needs no special handling.
- The bot joins through `addPlayer` like a player, and the normal match start follows (same events to the player's
  site as a human match).

### 2. Bot accounts

- About 50 accounts in `users` / `player_stats`, marked as bots in a way no client can see or set (for example a
  new column or a separate small table of bot user ids). Their passwords are unusable, so nobody can log in as one.
- Names: believable player-style usernames, kid-safe, generated by Claude and shown to David for approval before
  they are created.
- Profiles: a random profile icon each, a level and win/loss record that look like an ordinary mid-level player
  (seeded once at creation). After that their stats update from their real bot matches like anyone's.
- Heroes: every bot owns every enabled hero, new ones included as they are enabled (David, 2026-12-15). In Draft
  each player bans and picks from the other's heroes, so this gives the human a full, fair choice every match.
- A bot is never "online" for anyone: friend requests to it stay pending, it never accepts, never chats, never
  challenges. "Add friend" from a battle against a bot works and stays pending.
- Which bot account sits down: a random one not already in a match.

### 3. Strength follows the player's record

- Each player has a "bot level" (1-10), stored server-side, starting at 6 (the ladder runs put an even match at
  level 5-7).
- After each finished bot match: the player won, their level goes up 1; lost, down 1; kept within 1-10. Over a few
  games this settles where they win about half.
- A match the player left early counts as a loss for this purpose. The player never sees their level.
- The level picks `DIAL_LEVELS[level]` for that match's brain choices, draft and battle alike.

### 4. The link to David's PC

- A small Node program on David's PC (in the game repo under `backend/bot/`, run from the main checkout) opens a
  WebSocket to the live server on a separate path (for example `/brain`), signing in with a secret key stored as a
  Cloudflare secret and in a local file on the PC that git ignores. One link at a time; a second link replaces the
  first.
- The server sends "decide" messages: match id, which choice is wanted, the level, and `buildBoard(game, side)`.
  The PC answers with the choice. Nothing else crosses the link: no account data, no passwords.
- On the PC: at most 4 decisions are worked on at once (others wait in a queue), the program runs at low Windows
  priority (below normal), and it starts when David logs in (Task Scheduler), showing a small minimised window with
  one status line: connected or not, matches running.
- If the link drops, the PC program reconnects by itself, waiting longer between tries.
- **Same rules on both sides.** The brain plays futures with its own copy of the engine and hero stats
  (`bot/brain.js` loads `../gameManager`), so the PC must run exactly the code that is deployed. The PC program
  runs from its own worktree (for example `.worktrees/brain-live`), never David's main checkout. On connecting, it
  sends the commit it runs; the server knows the commit it was deployed from. If they differ, the server seats no new
  bots (matches already running finish on backup moves) and the PC window says "update needed". Every Hero's Call
  server deploy gains one step: move `brain-live` to the deployed commit and restart the PC program (a small script
  does both). New heroes missing from `bot/tables.json` (Crusher, Planar today) get a neutral default so the drafter
  never breaks.
- Keep-alive pings must not wake the server (see Constraints).

### 5. Playing the match on the server

- The server loop for each bot match (as in `botPractice.js`) notices when the bot has a choice, asks the PC, waits
  a human-like pause (draft about 2 s, setup and battle about 1.5 s, a little random), and plays the choice through
  the same server functions a player's clicks use.
- **Backup move:** if the PC has not answered within 8 s, or the link is down, the server plays a simple legal
  move itself (a cheap rule, never the look-ahead, so the server stays fast), and goes back to asking the PC for the
  next choice. The bot never lets its turn timer run out.
- A late answer from the PC for a choice already made is ignored.
- If the player leaves, the match ends as it does today; the bot side is cleaned up (`cleanup`).

### 6. Rewards and records

- The player is rewarded exactly as in any Random or Draft match (coins, XP, quests, achievements, hero legacy,
  stats).
- Bot accounts get their win/loss and XP updates but no coins, quests or achievements processing (nobody reads
  them).
- Every bot match is noted in a small server log line (bot account, level, result) so David can later see how close
  the games are and how often the backup move was used.

### 7. Switching it off

- Closing the PC program stops new bots (no link, no seating).
- A server-side switch (a setting changeable without a code change, such as a Cloudflare variable or an admin-only
  command) turns seating off entirely even with the PC connected, and the match limit can be changed the same way.

## Notes for the builder (from the builder check)

- The practice-bot code (`botPractice.js`, the `act` helpers, the `afterQueue` / `cleanup` / `stop` hooks) is NOT on
  main: it is one unmerged commit on branch `bot-play` (051bdd0, built on code from about 2026-12-02). Port it onto
  this branch by hand; expect conflicts with two weeks of later changes.
- Workers logs are off in `wrangler.toml`, so the bot match log must be a table, not log lines.

## Left to the builder

- Exact table or column for bot accounts, bot levels and the match log; the message format on the link.
- The backup move's rule (must be legal in every phase: ban, pick, order, battle, Chrono Shift picks, Hack control).
- How the PC program is packaged and started (Task Scheduler task, PowerShell starter), and its status window.
- How the server switch and match limit are stored and changed.
- The exact pause lengths, as long as they look human and never approach the turn timer.

## Calls made for David (he may change any of them)

- Bot level starts at 6, moves 1 per game, range 1-10; a left match counts as a loss.
- 8 s before the backup move; match limit 12; pauses about 1.5-2 s.
- About 50 bot accounts; stats seeded mid-level, then real.
- Bots never appear online and never accept friends.
- The PC program lives in the game repo and starts at logon with a minimised status window.
- The PC runs from its own `brain-live` worktree, matched to the deployed commit; a mismatch stops new bots until
  it is updated, and every server deploy updates it.
