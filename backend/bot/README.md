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
