# Bot arena: how to run it

The bot plays Hero's Call against itself on your PC to measure how strong each hero is.
Everything is run from the `backend` folder, in PowerShell.

## Before you start

- **Stop the PC from sleeping** for the whole run (Settings > System > Power > Sleep: Never). A sleeping PC pauses
  the run; a PC that restarts loses only the games in progress.
- **If you run it from a git worktree** (a folder under `.worktrees`) that has no `node_modules` folder, tell Node
  where the main checkout's packages are first. In the same PowerShell window:

  ```powershell
  $env:NODE_PATH = "C:\Users\David\Documents\David's Files\Businesses\Hero's Call\Game\backend\node_modules"
  node bot/arena.js sanity
  ```

  Use the Windows form of the path (`C:\...`), not `/c/...`. The setting lasts until you close the window.

## The runs, in order

The bot that plays every run below (`FULL`, level 10 in `bot/brain.js`) is the **old play**: 256 look-forwards a
move, with all the v2 play options switched off (see "The v2 play options" below). The times are from the bot v2
runs on David's PC (11 workers, 2026-12-02 and 03), except dial and luck, which were not run again for v2.

| Step | Command | What it does | How long |
|---|---|---|---|
| 1 | `node bot/arena.js speed` | Measures how fast your PC plays games. | about 2.5 minutes |
| 2 | `node bot/arena.js sanity` | Proves the bot plays well, four marks (1,600 games): it must beat random moves (90%), the tutorial routine (65%) and its own quick routine (65%), and draw even with itself. | about 1 hour |
| 3 | `node bot/arena.js habits` | Plays 1,000 more games and writes down what each hero did each turn, to check the bot plays the way a person would (seven figures, below). Needs no sanity run. | about 1 hour (56.5 minutes) |
| 4 | `node bot/arena.js report` | The balance report: 10,000 games. | about 8 to 8.5 hours (494 minutes) |
| 5 | `node bot/learn.js` | Plays no games: reads the report's games and writes the team model `backend/bot/teamModel.json` and `backend/bot/out/learn.json`. Then `node bot/report.js` adds the **Combos and counters** section to the report (below). | about 7.5 minutes (443 seconds) |
| 6 | `node bot/arena.js draftcheck` | Checks the team drafter: 1,200 draft games, 800 against the old strength-list drafter and 400 against random drafting. It needs `backend/bot/teamModel.json` from step 5. | about 70 minutes (68 minutes) |
| 7 | `node bot/arena.js dial` | Measures how much weaker each difficulty level is (3,600 draft games). | about 3 to 5 hours (not timed in v2) |
| 8 | `node bot/arena.js luck` | Plays 1,000 more games and saves every dice roll, to show how much luck decides. | about 1 hour (67.8 minutes in project 1) |

- `report` only starts after `sanity` has passed on the same code.
- A shorter report: `node bot/arena.js report --games 4000` (about 3.3 hours at the v2 pace). Its numbers are less
  precise.
- Two bots against each other: `node bot/arena.js versus --games N (--a <dial json> | --play-a <list>)
  (--b <dial json> | --play-b <list>) [--tries N | --tries-a N --tries-b N]`. `--tries` sets the look-forwards of
  both bots, `--tries-a` / `--tries-b` of one each. Fewer tries on both sides makes a fair, faster comparison.
- After the report (step 4) and the learner (step 5), commit `backend/bot/tables.json` and
  `backend/bot/teamModel.json` before step 6 (or after step 7, not in between), so draftcheck and dial use the same
  data. Both draft runs may start with only these two files uncommitted.
- `draftcheck` prints two lines. **Team drafter v strength list**: how often the new drafter beats the old one
  (both bots play the battles at full strength, so only the drafting differs). It passes when this win rate less
  its margin is above 50%; the goal is 60% or more. **Team drafter v random**: how often it beats picking at random,
  shown next to the old drafter's 64.9% against random for comparison. It refuses to start without a fitted
  `teamModel.json`.
- `luck` can run any time after the report, on committed code. It does not need a new sanity run. When it ends it
  rebuilds the balance report with the luck numbers in it (it never changes `tables.json`).
- `habits` can run any time, on committed code; it needs no sanity run. Its seven figures are for reading, not
  pass marks. Each is a share (or, for Mech's health, an average):
  - **Diplomat in the middle**: of the teams with Diplomat, how often the bot put it in the middle.
  - **Dual Defender, lowest-Defense ally on its right**: of the teams with Dual Defender, how often its weaker
    ally stood on its right.
  - **Diplomat heals first**: of the turns Diplomat used its heal-everyone special, how often before its ability
    and attack.
  - **Mech blows up last**: of the turns Mech used its self-destruct, how often after both its attack and ability.
  - **Mech's health when it blows up**: its average health at the start of those turns (low is good).
  - **First focus is the most dangerous enemy**: of the teams, how often the first enemy they hit was the most
    dangerous one then.
  - **Focus leaves a hero that lost its ability** (Dragon Rider once dismounted): when the enemy being hit lost
    its ability for good (a one-turn Silence or Stun does not count) and a more dangerous enemy stood, how often
    the bot switched within its next two turns.
  - The figures run slightly low: a side forced onto a Taunting enemy counts as a miss in the two focus figures,
    and a special used by a hero under Hack control is not counted.
  - To work the seven figures out again from the saved games, without playing any: `node bot/habits.js`
    (or `node bot/habits.js --dir <folder>`). It rewrites `habits.json`.
- To rebuild the balance report from the saved games at any time (for example after changing `roles.json`):
  `node bot/report.js`. It takes a few seconds and plays no games. It leaves `tables.json` as it is when only its
  date would change.
- **The team drafter's model** (`backend/bot/teamModel.json`) comes from the report's saved games:
  `node bot/learn.js` (step 5; plays no games; 443 seconds for 10,000 games). It writes that file (commit it, like
  `tables.json`) and
  `backend/bot/out/learn.json`, and prints three numbers for the games it kept aside: how well it picks winners
  knowing the combos, knowing each hero alone, and always saying 50-50. If the combos do no better than the heroes
  alone it prints `NOTHING LEARNED BEYOND SINGLE HEROES`, stops with exit code 2 and writes no model: more games
  are needed. Then run `node bot/report.js` again: it reads `backend/bot/out/learn.json` and the report gets a
  **Combos and counters** section in `report.html` (the combos and counters that held up, and David's checklist
  marked found / not found / too few games). The section is left out when `learn.json` is missing or was learned
  from another run folder.
  Options: `--dir <run folder>` (default `bot/out/report`), `--model-out <file>`, `--learn-out <file>`,
  `--resamples N` (default 200; each one is a refit on reshuffled games, about 0.7 seconds each),
  `--null-runs N` and `--null-resamples N` (default 10 and 40: the made-up "nothing real" worlds that set how far
  from zero a combo must stand; about 4.5 minutes of the run).
  The model file and `learn.json` carry a stamp of `heros.json`; a draft run prints a WARNING when the hero numbers
  changed since the model was fitted (it still runs).

## The v2 play options (switched off)

The bot's quick routine (the one it plays forward with to judge a move) was given four new play options:
`focus` (hit the most dangerous enemy), `ally` (give a helping ability to the ally it helps most), `special` (use
a special when it pays, not at random) and `lines` (plan the whole turn); a fifth, `bind`, makes the special rules
bind the bot's real move. The bot looks forward 256 times a move. The first six lines were measured against the
old play:

| What was tried | Win rate | Games |
|---|---|---|
| focus | 49.94% ±3.70 | 800 |
| ally | 53.37% ±3.61 | 800 |
| special | 53.06% ±3.76 | 800 |
| lines | 48.63% ±3.73 | 800 |
| ally + special | 52.53% ±2.69 | 1,600 |
| focus + ally + special | 50.97% ±2.61 | 1,600 |
| v2 play on both sides: 128 look-forwards against 256 | 46.81% ±3.78 | 800 |

The first six lines were played at 128 look-forwards on both sides. The last line is not against the old play:
both sides play v2, one at 128 look-forwards and one at 256; it is why 256 stays. The set `focus` + `ally` +
`special` was accepted by the owner as "not worse than v1" and made the default, then measured again:

- The proof run on the v2 default (code 090e049, 2,400 games): random 100.00%, tutorial 62.38% ±5.14 FAILED, fast
  73.50% ±4.56, self 50.88% ±5.35, v2 against v1 46.50% ±3.71.
- The binding special rule (`bind`): 51.75% ±3.72 against v2 without it (800 games at 128 look-forwards).

The owner chose the old play for the report on 2026-12-02: the bot plays as before v2. The options stay in the
code and can be tried with `--play-a` / `--play-b` (for example `--play-a focus,ally,special --play-b none`).

## The self-taught bot

A second bot that writes none of its play by hand: it learns a "judge" (a battle position -> the chance to win)
from games against itself, then thinks ahead with that judge. Its model is `backend\bot\judgeModel.json`
(generation 6, trained 2026-12-04/05). Results: `docs/superpowers/specs/2026-12-05-bot-self-learning-results.md`.

| Step | Command | What it does | How long |
|---|---|---|---|
| 1 | `node bot/selfplay.js rounds --rounds 8 --games 6000 --gate-games 1600 --gate-tries 128 --depth reply` | Learns by itself: each round plays 6,000 games, trains a new judge on them, and keeps it only if it beats the last version (1,600 games). Stopped runs carry on from `bot\out\selfplay\state.json`. Exit 3 = a round failed twice (start it again); exit 4 = a stop rule. | 45-105 minutes a round |
| 2 | `node bot/arena.js versus --games 800 --a <judge dial> --b <judge dial>` | Compares two judge set-ups, e.g. depths. A judge dial is `{"judge":"current","tries":512,"depth":"reply","slip":0,"earlyStop":true}`; in Windows PowerShell 5.1 write every `"` inside it as `\"`. | about 25 minutes |
| 3 | `node bot/arena.js sanity --bot judge --depth reply` | The judge bot against random moves (90%), the tutorial routine (65%), itself (50%) and the old bot `FULL` (must win). 2,000 games. Refuses on uncommitted code (a new `judgeModel.json` from self-play is allowed: the run names it by its hash). | about 57 minutes |
| 4 | `node bot/arena.js draftcheck --bot judge --depth reply` | The judge drafts and plays: 800 games against the strength-list drafter, 400 against random drafting. | about 48 minutes |
| - | `habits --bot judge`, then `node bot/notes.js --dir bot/out/habits-judge`; `report --bot judge` | Not run yet: the play-habit figures from David's practice-match notes, and the 10,000-game balance report with the judge. | 1 hour; 8+ hours |

- Depths: `move` (one move ahead), `turn` (the whole own turn), `reply` (also the enemy's answer). `reply` won.
- Equal time: `JUDGE_TRIES` in `bot/judgeBrain.js` (move 768, turn 768, reply 512). Under full load the judge at
  reply/512 took 385 ms a decision, `FULL` 524 ms.
- Do not run `node bot/habits.js --dir bot/out/habits-judge`: it overwrites the old bot's `out/habits.json`.

## Stopping and going on

- **Ctrl+C is safe.** Every finished game is already saved. Run **the same command** again and it carries on
  where it stopped; only the games that were in progress are played again.
- Press Ctrl+C a second time only if the first one seems stuck: it quits at once.
- A game that runs longer than 20 minutes is stopped and listed as an error, and the run goes on. To change the
  limit: `--game-timeout-min 30` (0 = no limit).
- To start a run from scratch instead of carrying on, add `--fresh` (the old results are moved aside, not deleted).

## Where the results are

- The balance report: `backend\bot\out\report\report.html` (open it in a browser). Besides the heroes it has:
  - **Team shapes**: how each role does (Tank, Support, Burst, AOE, Specialist, DPS), how each mix of three roles
    does, and which teammate role helps or hurts each hero. The roles are in `backend\bot\roles.json`.
  - **Fair rating** (in the hero table): each hero's chance to win with average teammates against an average team.
  - **Best spot** (in the hero table): where in the team (left, middle, right) each hero wins most, how often the bot
    put it there, and which heroes clearly need the right spot ("position matters"); also Dual Defender with its
    lower-Defense ally on its right or not.
  - **Luck**: how often the same two teams give the same winner twice, the first-player edge, and, once `luck` has
    run, how often misses decide a game.
- The luck run's games: `backend\bot\out\luck\` (shown in the balance report).
- The habits run: `backend\bot\out\habits.json` (the seven figures) and its games in `backend\bot\out\habits\`.
- The sanity result: `backend\bot\out\sanity-stamp.json`; draftcheck and dial: `backend\bot\out\draftcheck.json` and
  `backend\bot\out\dial.json`. Each run also prints its result at the end.
- If a game broke, the report lists it with the exact command that replays it (`... --only <game number>`).
- **Sudden death (since 2026-12-02):** from turn 40 every hero loses health at the end of each turn, so every game
  now ends a few turns after turn 40. The bot looks ahead with the real rules, so it plays long games differently
  too: `--only` on games from a run made before this replays them as different games.

## Queue bot (in the live game)

When a player searches Random or Draft and nobody else is searching, a bot joins after 15 to 40 seconds and plays
the match. The bot's moves are thought out on David's PC.

### What runs where

- **The server (Cloudflare)** seats the bot, plays its moves with short human-like pauses, and asks the PC what to
  play. If the PC has not answered within 8 seconds, or is not connected, the server plays a simple backup move
  itself. At most `BOT_MATCH_LIMIT` bot matches run at once (12).
- **David's PC** runs `node bot/brain-live.js` from its own worktree, `Game\.worktrees\brain-live`, which always
  holds the code the server was deployed from. It starts when David logs on (Task Scheduler task
  "Hero's Call bot"), in a minimised window called "Hero's Call bot", at below-normal priority, using 4 threads.
  If it stops with an error it starts again after 30 seconds.
- **The key file** is `%APPDATA%\HerosCallBot\brain.local.json` (outside the worktree, so updates never touch it):

  ```json
  { "url": "wss://heroscall-server.heros-call-backend.workers.dev/brain", "key": "<the BRAIN_KEY secret>" }
  ```

  If that file is missing, the program reads `backend\bot\brain.local.json` instead (git ignores that file too).
- **The server's key** is the Cloudflare secret `BRAIN_KEY`, set once from the `backend` folder with
  `npx wrangler secret put BRAIN_KEY` (this restarts the server). It is never written in any file in the repo.
  Without it the server refuses the PC link.

### The status line

The window shows one line, updated every second:

| It says | Meaning |
|---|---|
| `connected \| 2 matches \| 1 thinking` | All good: 2 bot matches running, 1 move being worked out. |
| `update needed` | The PC runs different code from the server. No new bots join; running matches finish on backup moves. Fix: `update-brain.ps1` with the deployed commit (below). |
| `key refused` | The key in the key file is not the server's `BRAIN_KEY`. |
| `not connected, retrying in 20 s` | The server cannot be reached (no internet, server restarting, or no `BRAIN_KEY` set). It keeps trying by itself. |
| `connecting` | Trying right now. |

Lines with a time in front are events (started, connected, link lost).

### Switching it off

- **For a while:** close the "Hero's Call bot" window (right-click it on the taskbar, Close window). No new bots
  join; matches already running finish on backup moves. It starts again at the next logon, or with
  `Start-ScheduledTask -TaskName "Hero's Call bot"`.
- **Not at logon any more:** `Disable-ScheduledTask -TaskName "Hero's Call bot"` (`Enable-ScheduledTask` undoes it).
- **On the server, for good:** in `backend\wrangler.toml` set `BOT_QUEUE = "off"`, commit, and deploy
  (`npm run deploy:server`). `"on"` turns it back on the same way. A change made in the Cloudflare dashboard instead
  is overwritten by the next deploy, so always change the file.
- **The match limit:** change `BOT_MATCH_LIMIT` in `backend\wrangler.toml` (for example `"6"`), commit, and deploy.

The bot accounts (names in `backend\queueBot\names.json`) are created by the server itself the first time it
starts with `BOT_QUEUE = "on"`.

### Deploying the server

From the project folder: `npm run deploy:server`. It:

1. refuses if anything in `backend` is not committed (the server must be told a commit that matches its code);
2. refuses if that commit is not on `origin/main` (the PC only runs code from main). To deploy a test commit
   anyway: `npm run deploy:server -- -SkipBotUpdate`; no new bots join until the next deploy from main;
3. deploys with `DEPLOY_COMMIT` set to that commit;
4. runs `update-brain.ps1` with the same commit, which moves the PC program to it and restarts it.

Deploying restarts the server and ends live matches, as before.

To move the PC program by hand (for example after a failed update), from the project folder:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File backend\bot\update-brain.ps1 <commit>
```

It refuses a commit that is not on `origin/main`, stops the bot, moves `Game\.worktrees\brain-live` to the commit
(creating it the first time), runs `npm ci` there only when `package-lock.json` changed or the packages are missing,
and starts the task again.

### Setting it up the first time

In this order:

1. Make the key file with a long random key. Paste this line into PowerShell; it writes
   `%APPDATA%\HerosCallBot\brain.local.json` and prints the key:

   ```powershell
   $d = "$env:APPDATA\HerosCallBot"; New-Item -ItemType Directory -Force $d | Out-Null; $k = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N'); [IO.File]::WriteAllText("$d\brain.local.json", "{ `"url`": `"wss://heroscall-server.heros-call-backend.workers.dev/brain`", `"key`": `"$k`" }"); $k
   ```

2. From `backend`: `npx wrangler secret put BRAIN_KEY` and paste the same key.
3. Deploy the server from main with `BOT_QUEUE = "off"` (`npm run deploy:server`). This also creates the
   `brain-live` worktree.
4. Register the task: `powershell -NoProfile -ExecutionPolicy Bypass -File backend\bot\install-brain-task.ps1`
   (if Windows says "Access is denied", run that PowerShell window as administrator), then
   `Start-ScheduledTask -TaskName "Hero's Call bot"`. The window should say `connected`.
5. Set `BOT_QUEUE = "on"`, commit, push to main, deploy. Watch the first matches in the `bot_matches` table.

### Free plan check

From the free plan's limits (`docs/DEPLOY_CLOUDFLARE.md`): 100,000 requests a day, and 13,000 GB-seconds of Durable
Object running time a day. The game server is one Durable Object, counted at 128 MB while it is awake, so 13,000
GB-seconds is about 29 hours awake a day. Awake all day long would use about 10,800 GB-seconds (83%).

- **PC connected, no players: near zero.** The PC's link uses Cloudflare's "hibernation" kind of connection. With
  only the PC connected and no players, the server can go to sleep while the link stays open. The server's
  1-second clock (idle check and draft timers) runs only while a player is connected or a game is open, and stops
  by itself after that, so it does not keep the server awake. A few short timers can keep it awake a little longer
  after the last player leaves (for example, a login is kept for 5 minutes in case the player comes back). The PC sends a
  `ping` every 30 seconds; Cloudflare answers each one with `pong` itself, without waking the server. That is 2,880
  pings a day; even if each counted as a WebSocket message (1/20 of a request) that is 144 requests, 0.14% of the
  daily allowance.
- **With players:** the server is awake whenever someone is connected, as it was before the bot. The bot adds no
  awake time of its own: a bot match always has a player in it. For example 4 hours of players a day is about
  1,800 GB-seconds (14%). Each bot match adds about one PC answer per bot move, roughly 50 to 100 messages, so
  about 3 to 5 requests a match; 100 bot matches a day is about 500 requests (0.5%).
- **Check after going live:** the day after, look at the server's Durable Object duration in the Cloudflare
  dashboard (Workers & Pages > heroscall-server > Metrics). On a quiet day it should be far below 10,800
  GB-seconds. If it is near that, the server is not sleeping: stop the PC program and look into it.

### Trying it on this PC first (local trial, about 10 minutes)

Only with David's yes. Headless browser only, no visible browser window. From the `queue-bot` worktree:

1. Packages: this worktree has no `node_modules`. `NODE_PATH` is enough for `node`, but wrangler's bundler ignores
   it, so link the main checkout's packages in for the trial (a folder link, removed in step 9), in `backend`:
   `New-Item -ItemType Junction -Path node_modules -Target "C:\Users\David\Documents\David's Files\Businesses\Hero's Call\Game\backend\node_modules"`.
2. Write `backend\.dev.vars` (git ignores it) with `BOT_QUEUE=on`, `BRAIN_KEY=local-trial-key`,
   `BOT_MATCH_LIMIT=12` and `DEPLOY_COMMIT=` the output of `git rev-parse HEAD`. Commit everything first, so HEAD
   is the code that runs.
3. Window 1, in `backend`: `& "C:\Users\David\Documents\David's Files\Businesses\Hero's Call\Game\backend\node_modules\.bin\wrangler.cmd" dev`
   (server on `http://127.0.0.1:8787`). The log should say `Queue bot is on: 50 bot accounts` (or the number of
   names) on the first player request.
4. Window 2, in `backend`: point the program at the local server without touching the real key file:
   `$env:APPDATA = "$env:TEMP\hc-trial"` (so `%APPDATA%\HerosCallBot\brain.local.json` is not found), write
   `backend\bot\brain.local.json` as `{ "url": "ws://127.0.0.1:8787/brain", "key": "local-trial-key" }`, then
   `node bot/brain-live.js`. It should say `connected | 0 matches | 0 thinking`.
5. Start the website locally (`frontend`: `npm run dev`; it talks to `localhost:8787` by default), sign up a local
   player in a headless browser, search Draft. A bot should join after 15 to 40 seconds and play to the end.
6. Stop the window 2 program mid-battle (Ctrl+C): the match must go on with backup moves to the end.
7. Start it again: it should reconnect by itself (`connected`).
8. Wrong commit: stop it, change `DEPLOY_COMMIT` in `.dev.vars` to any other commit, restart window 1, start window
   2 again: it must say `update needed`, and a new Draft search gets no bot.
9. Clean up: delete `backend\.dev.vars` and `backend\bot\brain.local.json`, and remove the folder link with
   `cmd /c rmdir node_modules` (this removes only the link, never the packages it points to).

Run the trial player through the normal draft: the old `auto-draft` socket message (no screen sends it) drafts both
seats and skips the automatic starting roll, which leaves a bot match waiting for a roll nobody makes.
