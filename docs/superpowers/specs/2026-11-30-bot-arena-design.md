# Bot arena and look-ahead bot: design (project 1 of 4)

Date: 2026-11-30. Branch `bot-arena` (worktree `.worktrees/bot-arena`, from main a64a78d).
Status: approved by David 2026-11-30. Nothing in this project is deployed.

Labels: **decided** = David already chose it. **My call** = the designer's choice; David can overrule.

## Why

David wants a bot that fills empty queues. It should have a normal username, play like a person, give an even
match, and keep getting better. He also wants it to teach him balance: which heroes are too strong or too weak.

Four projects, in this order (**decided**):

1. **This one.** A practice arena and a look-ahead bot that run on David's PC, and a first balance report.
2. Queue bot: bot accounts, joins after 15-40 s, human pacing, online list, saved matches. Its brain runs in a
   separate Cloudflare "thinking" Worker.
3. Self-play learning to sharpen the bot's judgement; richer balance reports.
4. Learning from saved human matches.

One brain, two uses (**decided**): full strength playing itself for balance tests; turned down, with human pacing,
for the queue.

## Goals

- A bot brain that can make every decision a player makes: ban, three picks, attack order, go first or second, and
  every action in a turn.
- It moves only through the same engine calls the socket handlers use, so it can never do what a player can't.
- It uses only what a player can see. No peeking at future dice or hidden draft choices.
- A strength dial, built now, because project 2 needs it.
- An arena on David's PC that plays thousands of bot games fast, in parallel.
- Proof the bot is good: it beats a random player and the tutorial bot's play by a wide margin.
- A balance report David opens in his browser: one HTML page plus a JSON file.

## Non-goals (decided)

The queue, bot accounts, any server or site deploy, the thinking Worker, self-play learning, saving human matches,
any screen in the game.

## Anti-goals (a failure even if it works)

- Any change to a game rule or to how dice roll (**decided**).
- A bot that cheats with information a player doesn't have (**decided**).
- Balance numbers shown as truth, without saying they reflect how this bot plays (**decided**).
- An arena game that writes anything to a database, the progress system or a socket.

## Constraints

- Engine changes stay small and change nothing when switched off. Existing tests must still pass (**decided**).
- The brain uses no Node-only features, so it can later run in a Cloudflare Worker (**decided**). The engine
  already runs inside a Cloudflare Durable Object (`backend/wrangler.toml`, `nodejs_compat`), so brain code that
  only uses the engine and plain JavaScript is fine. The arena runner may use Node (`worker_threads`).
- David's standing rule: tests are written while building but run in full only just before going live, not
  after every step (**decided**). For this project "going live" means merging to main.
- Backend is CommonJS, one dependency (`uuid`), tests with `node --test`. No new packages (my call).
- Don't touch the root checkout or other worktrees.

## Approaches

### Where the brain runs

| | Option | Gains | Costs |
|---|---|---|---|
| A | Inside the game server | Simplest wiring; the board is right there | The whole game server is one Durable Object. Seconds of thinking there freeze every live match. |
| **B** | **Separate thinking Worker (picked by David for project 2)** | Thinking never stalls live matches; can scale | Board must be sent over and a move sent back; engine code must be the same version in both Workers |
| C | A program on David's PC | Free, fast, many cores | Only works while his PC is on. Fine for testing, not for a public queue. |

Project 1 is option C (the arena), with the brain written so it can move to B unchanged. The board sent to B in
project 2 is the same object the brain takes here (see "What the brain is given").

### How the bot decides

| Option | Gains | Costs |
|---|---|---|
| **Look-ahead (picked, decided)** | Works on day one, for every hero, with no training. A new hero just works, because the engine plays it out. Easy to turn down for the strength dial. | Slow: hundreds of quick games per decision. Its judgement is only as good as the quick-play policy inside it. |
| Self-play learning (project 3) | Learns real tactics; fast once trained | Needs a working arena and lots of games first; harder to explain |
| Learning from humans (project 4) | Plays like people | Needs many saved human matches; none are saved today |

Look-ahead comes first because projects 3 and 4 both need the arena, the copying and the legal-move list it
forces us to build.

## How the game works today (the parts that matter)

Line numbers are from main a64a78d; they drift, so find code by name.

**Engine.** `backend/gameManager.js` (10.3k lines). `new GameManager(heroes, database = null)` (line 66) runs in
plain Node. Every action looks up the game by player id: `this.games.get(this.playerGameMap.get(playerId))`.
All battle state lives on the game object (`createNewGame`, line 436) and its players and hero objects. These are
plain objects; the only Map is `disconnectionTimers`. The manager itself holds no battle state.

**Dice.** `backend/utils.js`: `rollDice` (line 10) uses `Math.random`, with the tutorial's `rig` hook that can
force d20s. `shuffleArray` (line 211) uses `Math.random`. In `gameManager.js`, battle code calls `Math.random`
directly in two places: Shroomguard's random poisoned ally (line 4470) and Engineer's turrets picking a random
enemy (line 5752). Other direct calls are outside battles: the tutorial's initiative (512-513), the draft clock's
auto-pick (6346), special packs (`this.random`, line 73).

**Logging.** The engine prints a great deal to the console. Separately, every action
(`basicAttack`, `useAbility`, `useTimekeeperSelectedAbility`, `activateSpecial`, `endTurn`, `returnControl`) is
wrapped at the bottom of the file (lines 10200-10285): it snapshots the battle, runs the action, and writes the
structured battle log (`battleLog.js`). This is the slowest part of a simulated game (see "Speed").

**Game end.** `checkWinCondition` (line 6023) calls `handleGameCompletion` (line 8826), which pays coins, XP and
quests. It does nothing if `game.rewardsSettled` is already true (line 8835).

**Timers.** The only timer inside the engine is the disconnect countdown (`setTimeout`, line 6421). The turn
clock (40 s, `gameServer.js` line 12 and `startTurnTimer` line 805), the 3 s auto end-turn when a hero has nothing
left to do (`scheduleAutoEndTurn`, line 921, using `hasNoActionsLeft`, gameManager line 5557) and the draft clock
(`tickDraftTimers`, gameManager 6329) live in the server or are called by it.

**Player decisions and the engine call behind each socket message** (`gameServer.js` lines 2213-2432):

| Decision | Socket message | Engine call |
|---|---|---|
| Ban 1 of 5 | `ban-card {cardName}` | `banCard` (979) |
| Pick (3 rounds) | `pick-card {cardName}` | `pickCard` (1042) |
| Attack order | `set-attack-order {heroOrder}` | `setAttackOrder` (1147) |
| Go first or second | `choose-turn-order {goFirst}` | `chooseTurnOrder` (1232) |
| Focus an enemy | `select-target {targetId}` | `selectTarget` (5101) |
| Basic attack | `basic-attack {targetId}` | `basicAttack` (2644) |
| Ability | `use-ability {abilityIndex, targetId, allyTargetId}` | `useAbility` (2898) |
| Timekeeper's follow-up pick | `use-timekeeper-selected-ability {...}` | `useTimekeeperSelectedAbility` (3203) |
| Activated special | `activate-special` | `activateSpecial` (5284) |
| Hacker hands the hero back | `return-control` | `returnControl` (7334) |
| End turn | `end-turn` | `endTurn` (5656) |

`roll-initiative` exists but is not a real choice: in Draft, initiative is rolled automatically once both players
set their order (`setAttackOrder`, using `rollInitiativeWithReroll`, line 161).

**How the modes differ before the battle.** The battle engine is the same in all modes.

| | Draft | Random | Survival |
|---|---|---|---|
| Teams | Each bans 1 from a 5-hero hand of the *other* player's heroes; hands swap; 3 pick rounds, hands swap after each (`buildDraftPools` 787, `banCard`, `pickCard`) | 3 random heroes from each player's own collection (`startRandomMode` 876) | Player picks 3 owned heroes before queueing; a hero that won in this run can't be used again (`prepareSurvivalTeam` 9381) |
| Attack order | Chosen in a setup step, both at once | Fixed: draw order | Fixed: the order picked |
| Who goes first | Initiative auto-rolled; winner chooses | Higher roll goes first, no choice | Initiative auto-rolled at start (`startSurvivalBattle` 643); winner chooses |

In every mode the first player's first hero can't use its ability on turn 1 ("First Pick Disadvantage",
`applyFirstPlayerDisadvantage` 1596). Between Survival battles heroes are fully reset (`resetHeroToOriginalState`).

**The existing bot.** Only the scripted tutorial bot (`tutorialBotStep`, gameServer line 1006): focus Druid if
alive, else the enemy with the fewest HP; use ability 0 if it can, else basic attack; then end turn.

**Test helpers.** `backend/test/support/battle.js` builds battles headless (`makeManager`, `newPlayer`,
`startBattle`). Warning: `startBattle` removes the First Pick Disadvantage silence for test convenience. The arena
must not use it as is.

## Hidden information in a match

Per the site (`frontend/src/draft/draftRules.ts` `visibleBans`, `components/DraftPhase.tsx`):

- **The opponent's ban** is hidden until you have banned too.
- **Picks are made at the same time.** The opponent's pick for the current round shows once they make it. The bot
  decides each round without waiting to see it (my call: simplest, and never unfair).
- **The opponent's attack order** is decided at the same time as yours; the bot ignores it until the battle
  starts (my call).
- **In the battle, nothing is hidden except future dice.** Both teams, HP, statuses, focus, pending taunts and
  Hack control are all sent to both players (`getFullGameState`, line 6613).
- **Survival:** you pick your team before you know your opponent.

Finding (not fixed in this project): on main a64a78d the server sends the full game state to both players during
the draft, including the opponent's ban before you have banned. **David's ruling 2026-11-30:** neither player may
see a ban or a pick until both have submitted theirs. That is being built separately on branch `draft-hidden`.
The bot already follows the stricter rule (it never looks at the opponent's same-round choice), so nothing here
changes; `board.js` should hide the same fields the server will.

## The design

### Pieces (all new code in `backend/bot/` unless marked)

| File | What it does | Runs in a Worker later? |
|---|---|---|
| `rng.js` | A small seeded random generator (e.g. sfc32) | Yes |
| `copyGame.js` | Makes a safe, separate copy of a game | Yes |
| `board.js` | Builds what the brain is given for one side, hiding what that side can't see | Yes |
| `moves.js` | Lists the candidate moves for the side to act, and plays a move through the engine | Yes |
| `policies.js` | Quick policies: random, tutorial-style, and the fast policy used inside look-ahead | Yes |
| `brain.js` | `decide(board, side, dial)`: look-ahead for battle moves, tables plus quick games for draft, order and go first | Yes |
| `tables.json` | Hero and pair win rates from the latest report, used by the draft (committed, small) | Yes |
| `arena.js` | Command-line runner on the PC: sanity, dial, speed and report runs, in parallel | No (Node) |
| `arenaWorker.js` | One worker thread: plays whole games, sends results back | No (Node) |
| `report.js` | Turns results into `report.json` and a self-contained `report.html` | No (Node) |
| `backend/test/bot.*.test.js` | Unit tests (see Testing) | |

Output goes to `backend/bot/out/` (added to `.gitignore`, my call). David opens `report.html` by double-clicking.

### Engine changes (decided: minimal and behaviour-neutral)

1. **A seedable random source** in `utils.js`: `random()` and `setRandomSource(fn | null)`. `rollDice` and
   `shuffleArray` use `random()`, and so do the two battle calls in `gameManager.js` (4470, 5752).
   With no source set, `random()` calls `Math.random()` *at the moment of the call*. That matters: today's tests
   swap `Math.random` itself (`setRandom` in `test/support/battle.js`), and they must keep working. The `rig`
   hook stays exactly as it is. Non-battle calls (tutorial, draft clock, packs) are left alone.
2. **A battle-log switch**: `gm.recordBattleLog = true` in the constructor. When false, the action wrapper skips
   the snapshot and the log write. It still does its other work (clearing and handing back `deathTriggerEffects`,
   `logRunning`), because those affect results. Default true, so nothing changes for the live game.
3. **Quiet console**: no engine edit (my call). The engine has hundreds of `console.log` lines; editing them is
   risky. The arena worker and the brain's entry point replace `console.log`/`console.warn` in their own thread,
   as `test/support/battle.js` `quiet()` already does.
4. **Copying a game**: no engine edit (my call). `copyGame` lives in `backend/bot/` and needs nothing new from the
   engine. Decided wanted "a clean way to copy a game"; this gives it without touching `gameManager.js`.

Arena games and copies never pay rewards: the runner sets `game.rewardsSettled = true` when it creates a game, so
`handleGameCompletion` returns at once (my call; uses an existing guard, no engine change). The manager is created
with `database = null`, no `progress`, no `io`.

### Copying a game, and what makes it safe

`copyGame(game)` = `structuredClone` of the game with these fields replaced: `disconnectionTimers` -> new empty
Map, `spectators` -> [], `log`, `battleLog`, `soundNotes` -> [] (presentation only; no rule reads them, the
builder confirms with a search). `structuredClone` is built into Node and Cloudflare Workers. It keeps shared
references inside the copy (if two places point at the same hero, they still do), copies Maps and Sets, and
refuses functions with an error rather than copying them wrongly.

Copies run in a separate scratch `GameManager` (one per thread), never in the arena's or the server's manager.
The copy is registered there under its player ids (`games`, `playerGameMap`), played, and thrown away.

Safety comes from three tests (written now, run before merge):

- **Same seed, same game**: play many random games; at random moments copy the game; continue the original and the
  copy with the same seed and the same moves; the two must end identical (compared as JSON).
- **No leaks**: play a whole game on a copy; the original must be unchanged, byte for byte.
- **Refusals change nothing**: from many random states, send every candidate move; whenever the engine says
  `success: false`, the game must be unchanged. (Look-ahead relies on this.)

Measured on David's PC: a mid-game copy takes about 0.2 ms without logs, 0.8 ms with them.

**Dice can't leak into copies.** The random source is module-level, not part of the game object, so a copy never
carries the real game's future rolls. Each look-ahead game sets its own fresh seed from the bot's private stream.

### What the brain is given

`board.js` builds a board for one side: a `copyGame` of the internal game, with what that side can't see removed.
In the draft, before that side has banned, the opponent's `bannedCard` is cleared; during the current pick round,
the opponent's pick is ignored; during setup, the opponent's team order is replaced by draw order. In a battle the
board is the whole game. In project 2 the server sends exactly this board to the thinking Worker (server to
server, never to a browser). The engine code and `heros.json` in the thinking Worker must be the same version as
the game server's; project 2 deploys them together.

### Finding legal moves (decided: a legal-move list)

`moves.js` lists **candidates** by the same rules the site uses to show buttons, then the engine decides. A move is
a small object that maps one-to-one to a socket message:

`focus {target}`, `attack`, `ability {index, ally}`, `chronoPick {ally, index}`, `special`, `returnControl`,
`endTurn`, and before the battle `ban {card}`, `pick {card}`, `order {names}`, `goFirst {value}`.

- Focus: each living enemy (the engine forces a taunt and refuses Vanished heroes). Only while focus isn't locked.
- Attack: if `canHeroAttack` (line 5624).
- Ability: each index, if `canHeroUseAbility` (5633). With an ally for each living ally only where the site asks
  for one (`needsAlly` in `frontend/src/battle/actionButtons.ts`: Timekeeper's Chrono Shift, `requires_ally_target`,
  `selected_ally`); otherwise `ally: null`.
- Chrono pick: only while `player.pendingChronoPick` is set; one per ability of that ally.
- Special: if `canHeroActivateSpecial` (5650). Return control: only while this side's Hacker controls a hero.
- End turn: always.
- The acting hero is `getActingHero` (the stolen hero while Hacker controls it), never the turn hero directly.

The engine is the final judge. A candidate it refuses is dropped. This costs nothing extra: look-ahead plays each
candidate on a copy anyway. So a new hero can't make the bot cheat; at worst it misses a move (a test catches that,
see Risks).

Like the server, the arena ends a turn by itself when `hasNoActionsLeft` is true and no hero is under Hack control
(the 3 s auto end-turn). It is not a decision.

### Look-ahead (decided: the method; my call: the details)

At each battle decision:

1. List candidates. Only one? Play it.
2. Split the dial's **tries** across the candidates in rounds, dropping the worse half after each round
   ("sequential halving"), so the budget goes to the close calls.
3. One try = copy the board, give the copy a fresh seed, play the candidate, then let the **fast policy** play both
   sides to the end. Score 1 for a win, 0.5 for a tie, 0 for a loss.
4. Within a round, every candidate uses the same list of seeds, so they face the same luck and the comparison is
   fairer.
5. Play the candidate with the best average, but lean on the quick routine (the fast policy without its random
   action) in close calls. An "ending move" is End turn or Return control; a candidate can only be switched to if
   it has at least half as many tries as the best one. (a) If the best is an ending move, the best-scoring
   non-ending candidate (focus, attack, ability, Chrono Shift pick, special) is played instead unless the ending
   move beats it by 0.10. (b) Only if (a) did not switch: the quick routine's own choice is played instead unless
   the best beats it by 0.05; (b) never switches to an ending move while a non-ending candidate was scored. A slip
   then weighs the other candidates from the top average. Without this, noise in the tries made the bot end about
   one turn in ten with an action unused (fix 2026-12-01, after the first sanity run: see below).

**Dice.** Dice are never predicted. The candidate rolls its own dice inside each copy, differently in each try,
so the average already covers good and bad luck.

**Several actions in one turn.** Each action is its own decision: focus, then ability, then attack, and so on.
After each real action the bot sees what really happened and decides again. Mid-action follow-ups (Timekeeper's
pick after Chrono Shift hits) are simply the next decision. Ending the turn early is always a candidate.

**Fast policy** (inside the tries, both sides). It must know nothing about particular heroes, so a new hero never
breaks it:
focus the living enemy with the fewest HP (ties at random); use an unused ability (random order; a random living
ally if it needs one); then basic attacks until refused; an activated special with a 1-in-3 chance each turn it is
available; then end the turn. One action in ten is a random candidate instead, so it does not repeat the same
mistake in every try; that random action is never End turn or Return control while another move is listed.
Weak spots of this policy bias the bot's judgement; project 3 replaces it with a learned one.

*Fix 2026-12-01.* The first sanity run failed the tutorial mark (FULL 62.9% v tutorial). The cause: the random
action ended the turn early in about one turn in ten (3,783 of 39,464 turns in 4,000 quick games), so the fast
policy lost 60% of its games to the tutorial-style one. Without a random End turn it draws even with the tutorial
policy (48.7% over 4,000) and beats the old fast policy 58%. The brain had the same fault from noisy tries (22
early End turns in 481 decisions), hence the leaning rule in step 5. On paired seeds (not the sanity seeds) FULL v
tutorial went 61.0% (new fast policy only) -> 67.7% (+ End turn margin) -> 71.0% (+ routine margin), 200 games
each. The sanity run's "fast" opponent is the new fast policy, as it is the one inside the tries.

**Endless games.** The real game has no turn limit. The arena and the tries stop at **200 turns** (my call). A try
that hits it scores 0.5. A real arena game that hits it is "unfinished": left out of win rates, counted and shown
in the report (a high count is itself a balance finding). With random play about 1 game in 100 reached 300 turns.

**Engine errors.** A try that throws is scored as a loss for the move tried and counted. A real arena game that
throws is recorded with its seed (so it can be replayed) and the run goes on. The report lists them; they are
engine bugs worth fixing.

### Draft, order and go-first (my call)

Full look-ahead for a pick would have to imagine the rest of the draft and then whole battles; too slow for
little gain in v1. Instead:

- **Ban** (5 of the opponent's heroes): ban the one with the highest win rate in `tables.json`, since the opponent
  picks from that hand next.
- **Pick**: score each card = its win rate + its average pair bonus with heroes already on my team (only pairs
  with 150+ games; others count as zero). Take the best. No denial picks and no hero-against-hero term in v1: that
  table has about 1,640 cells and is far too noisy at 10,000 games. `report.json` still stores the raw
  hero-against-hero counts so a later project can use them; they are not shown on the page.
- **Attack order** (both teams known after the draft): try my 6 orders against each of the opponent's 6 orders with
  fast-policy games (about 30 per cell, ~1,000 quick games, a few seconds) and take the order with the best average.
  *Changed 2026-12-01 (branch bot-order):* the search runs in two passes. All 36 cells get 40 quick games each on one
  shared seed list; the best 3 orders then get 80 more per cell on a second shared list, and the finalist with the
  best average over both passes is taken (a slipping dial takes the second best finalist). 2,880 quick games, about
  7 s on an idle core (was 1,080, about 2.2 s). Why: a measurement of 300 order decisions (150 seeded matchups,
  weighted towards Diplomat, Timekeeper, Warlock, Dual Defender, Paladin, Fighter, Mech, Elementalist; reference =
  1,500 quick games per order) found the old search picked an order within 1 point of the reference best 62% of
  the time, losing 1.4 points of win rate on average; the two-pass search: 76%, 0.7 points. More games for every
  cell (100 a cell: 75%, 0.8 points) cost more for less. Judging an order by the opponent's best reply instead of
  the average did worse on both measures, also when scored against the best-reply reference, so the average stays.
  Seeds were already shared across cells.
  *Note 2026-12-02:* the finalists are picked on the first pass and its games stay in the final average, so the
  first-pass leader is slightly favoured among the finalists (accepted: the measurement above includes this). Low dial
  levels still pay the full order search; only a slip (second best finalist) makes them order worse.
- **Go first or second**: 200 fast-policy games each way from the real teams and orders; take the better.
- **Survival team pick** (not in David's list, needed if a project 2 bot plays Survival): best 3 by the pick score
  from the heroes it may use. Built in project 2 if Survival bots are wanted.
- Before the first report exists, `tables.json` is empty and ban and picks are random. The first balance run uses
  random teams anyway, so it doesn't need the tables.

### Strength dial (decided: built now; my call: the settings)

`dial = { tries, slip }`.
- `tries`: look-ahead games per decision. Full strength = 256 (tuned by the speed run).
- `slip`: the chance of not taking the best move. A slip takes another candidate, weighted toward the ones that
  scored almost as well, so a weaker bot makes believable mistakes rather than silly ones.
- Named levels 1-10 map to pairs, e.g. level 10 = {256, 0}, level 5 = {32, 0.15}, level 1 = {4, 0.4}. The arena's
  dial run fills in the real numbers.
- Draft decisions also slip (take the second or third best card).

The **dial run** plays each level against full strength (400 full Draft games each, seats swapped; it runs after
the first report, see "Sanity proof") and writes a ladder:
level -> win rate against full strength, with its margin. Project 2 uses the ladder to give each human an even match.

### Arena runner (decided: on the PC, in parallel)

`node bot/arena.js <run> [--games N] [--seed S] [--workers W]`, from `backend/`.

- Workers: one per CPU core minus one (David's PC has 12, so 11).
- Every game has its own seed (`base seed + game number`), set with `setRandomSource` for the real game. Any game
  can be replayed exactly from its seed and the code version. The bot's own randomness (tries, slips) has a
  separate stream.
- **Matchups are played in pairs** (decided): same two teams twice, the first player swapped. Who goes first is
  forced the way `test/support/battle.js` does it (initiative rolls set, then `chooseTurnOrder`), but **with**
  First Pick Disadvantage kept.
- Teams for the report: 6 different enabled heroes drawn at random, 3 per side (my call: no mirror heroes, as in a
  real draft). Each side's attack order is chosen by the bot's order logic (my call: heroes are judged as they
  play when ordered well).
- Results stream back per game: teams, orders, first player, winner, turns, every move type with hero and
  ability, errors. Saved as the run goes, so a stopped run still reports what it finished.
- For special and reaction counts (Deflect, Retaliation, Resurrect...), 1 game in 10 runs with the battle log on,
  and the report counts special entries from those logs (my call: keeps the other 9 in 10 fast).

Runs:
- `speed`: 2 minutes, prints games per second for each policy and for full strength.
- `sanity`: the proof below.
- `report`: the balance report. Default 10,000 games (5,000 pairs).
- `draftcheck`: the draft proof (see "Sanity proof").
- `dial`: the ladder above.

### Sanity proof (decided: before any balance number is trusted)

400 games each (200 pairs), full strength against:

| Opponent | Pass mark (my call) |
|---|---|
| Random legal moves | at least 90% wins |
| Tutorial-style policy | at least 65% wins (was 75%; owner's decision 2026-12-01: the tutorial routine proved as strong as the bot's own quick routine) |
| The fast policy alone | at least 65% wins |
| Full strength itself | 50% within the margin (proves the pairing is fair) |

`report` refuses to run until `sanity` has passed on the same code version (it checks a stamp in `bot/out/`), and
the report says which sanity run it relied on.

**What each run plays (my call).** `sanity` and `report` play battle-only games set up the same way (6 random
heroes, bot-chosen orders, first player forced). They prove and measure battle play, and need no tables. After the
first report has written `tables.json`, two more runs play **full Draft games** through the real draft calls
(`buildDraftPools`, `banCard`, `pickCard`, `setAttackOrder`, the real initiative roll and `chooseTurnOrder`), each
side seeing only its own board:

- `draftcheck`: 400 games (200 pairs with the two bots' seats swapped), table drafting against random drafting,
  both at full strength in battle. Pass mark: table drafting wins more than 50%, clear of the margin. If it
  fails, the queue bot drafts at random until project 3; the report is not affected.
- `dial`: runs here, on full Draft games, so the ladder includes draft slips.

Order of runs: `speed`, `sanity`, `report`, `draftcheck`, `dial`.

### Balance report (decided: contents; my call: layout and maths)

All heroes are meant to be equally strong (David's rule), so every number is shown as distance from even (50%).

**Margins.** 95% margin of error. A mirrored pair is one unit (scored 0, 0.5 or 1), because its two games share
teams and are not independent. A hero whose margin crosses 50% is shown as "even, within the margin".

What 10,000 games give: each hero appears in about 1,460 team-sides (41 enabled heroes), a margin of about
±2.5 points. Each of the 820 hero pairs appears only about 70 times (±12 points), so pairs are listed only with at
least 150 games and their margin; a longer `report --games 40000` makes the pair list useful.

Contents:
- Per hero: win rate, margin, games, distance from 50%, flag if within the margin.
- Strongest and weakest pairs (with the minimum-games rule).
- First-player advantage: win rate of the side going first, with margin.
- Average game length in turns; unfinished games; engine errors with seeds.
- How often each ability and activated special is used per game, ability hit rate, and how often each reaction
  special fires (from the logged sample).
- Header: date, code version, games, sanity result, and the caveat.

Sketch of `report.html` (one self-contained file, no internet needed; the numbers are made up):

```
Hero's Call balance report                         30 Nov 2026 · main a64a78d · 10,000 games
This shows how THIS BOT plays. A strong human may find different answers. Sanity run passed (93% vs random).

First player wins 54.1% (± 1.4)      Average game 22 turns      Unfinished 0.3%      Engine errors 2

HEROES (distance from even, 50%)
Mech           58.2%  ±2.5  +8.2  ███████▌        too strong
Swordsman      55.0%  ±2.6  +5.0  ████▌           too strong
Cleric         51.1%  ±2.5  +1.1  █               even, within the margin
...
Druid          44.3%  ±2.5  -5.7  █████▌          too weak

STRONGEST PAIRS (150+ games)         WEAKEST PAIRS (150+ games)
Cleric + Swordsman  61% ±8           Bomber + Medic  39% ±8

ABILITIES AND SPECIALS
Hero        Ability uses/game  hit rate   Special             used/fired per game
Mech        Charged Fist 3.1   71%        Self Destruct 0.6
...
```

`report.json` holds the same numbers plus raw counts, and `report.js` writes `tables.json` from it for the draft.

### Speed (decided: measure early and set a target)

Measured on David's PC (single thread, Node 22, random moves, console silenced), 1,000 games each:
- Battle log on: about **90 games per second**, a copy 0.8 ms.
- Battle log off: about **330 games per second**, a copy 0.2 ms. The log switch is worth 3.5x.

Estimate for full strength: about 60 real decisions per game, 256 tries each, each try about half a game:
roughly 20 s per game per thread, so about **0.5 games per second on 11 threads**.

Targets (my call):
- Fast-policy games: at least 250 per second per thread.
- Full strength: at least 0.5 games per second on David's PC. A 10,000-game report then takes **about 5-6 hours**
  (overnight); a 2,000-game quick report about an hour; the sanity run about 30 minutes.
- If the speed run falls short, in this order: stop tries early when one move is clearly ahead; cut each try off
  after 8 turns and score it by remaining HP share; lower full-strength tries to 128. Each fallback is checked
  against the previous version with a 400-game match before it is used.

- The estimate above is tight: at exactly 250 quick games per second the sum comes to about 0.36 full-strength
  games per second, so expect to need the first fallback. If the target is still missed after all three, the
  priority is (my call): **strength first** (the report bot must pass sanity), **then the number of games, then
  run time**. So the run simply takes longer: up to about 16 hours for 10,000 games is acceptable (it saves as it
  goes and can be stopped and resumed). Beyond that, the first report drops to 4,000 games with wider margins
  (about ±4 points per hero) and says so in its header.

The first build step is the `speed` run, before the brain is finished, so the targets are checked early.

## Risks

- **Copy cost with a big engine.** Measured small (0.2 ms), because battle state is plain objects. Kept small by
  dropping logs from copies.
- **Refused moves that still change something.** Look-ahead tries moves the engine may refuse. Every try starts
  from its own fresh copy, so a refusal that changes state can only spoil that one copy, never the real game: the
  refused candidate is dropped and the copy thrown away. The "refusals change nothing" test still runs, as a bug
  finder.
- **Engine bugs found along the way are reported, not fixed here (my call).** The refusal test, the per-hero move
  test and the arena's error count will find engine bugs. Fixing one changes how the live game behaves, which this
  project must not do. Each goes into `docs/superpowers/specs/2026-11-30-bot-arena-engine-findings.md` with a seed
  or steps to replay it, and David decides which to fix, each as its own small change. The bot works around them:
  a move that throws or misbehaves on a copy is dropped; a test that fails only because of a listed engine bug is
  marked as a known finding rather than blocking the merge.
- **Unusual turns.** Timekeeper (a second decision after a hit, `pendingChronoPick`), Diplomat (Declare War orders
  neighbours to attack; Peace Treaty is an activated special), Hacker (another team's hero acts; `returnControl`;
  the turn end hands it back; no auto end-turn during control), Monk and double-attack heroes (several attacks),
  Sorcerer's Twin Spell and Blood Hunter (two abilities in a turn), Brawler (no ability). All are handled by
  "list candidates, let the engine judge, decide again after each action". A test plays 50 games for every enabled
  hero and checks that the hero used each of its ability, attack and activated special at least once where the
  rules allow it.
- **New heroes.** Nothing in the brain names a hero except the ally-picker rule copied from the site. Add to the
  new-hero checklist (`.claude/skills/new-hero/SKILL.md`, section 5 "by hand"): "the bot test above passes for the
  new hero; if the hero adds a new kind of choice (a new picker or button), add it to `bot/moves.js`". The builder
  adds this line.
- **Endless games.** Turn cap, counted and reported.
- **The fast policy's blind spots** make the bot undervalue heroes that need careful play (heals, Taunt timing,
  specials). The report's caveat says so; project 3 attacks it.
- **Global random source.** One source per thread, swapped around each simulated action. Safe because everything
  is synchronous. Never set it in the live server in this project.
- **Engine drift.** If the engine changes, old reports and `tables.json` go stale. The report header carries the
  code version.

## Decided by David (summary)

Four projects in this order; one brain, two uses; thinking Worker for project 2; look-ahead first; brain in
`backend/bot/` with no Node-only features; legal-move list, game copies, look-ahead with many dice outcomes and a
fast policy; moves only through the engine calls the sockets use; no hidden information; minimal behaviour-neutral
engine changes (seedable random, game copy, quiet logging); every decision covered, tables allowed for draft and
order; strength dial built now and measured against full strength; sanity proof against random and tutorial play;
balance report with pairs swapped, margins, caveat, HTML + JSON; speed measured early; the non-goals and anti-goals
above; tests run in full only before going live.

## My calls (David can overrule)

- Copying and console silencing need no engine edit; the only engine edits are the random source and the
  battle-log switch.
- Arena games are kept from paying rewards with the existing `rewardsSettled` guard.
- The bot decides draft rounds and order without looking at the opponent's same-round choice.
- Sequential halving, shared seeds between candidates, the fast policy as described, turn cap 200.
- Draft by tables; order and go-first by quick games; no denial picks in v1.
- Dial = tries + slip, with levels 1-10; slips favour near-best moves.
- Report teams: 6 different heroes, bot-chosen order; pairs listed only with 150+ games; 1 in 10 games logged
  for special counts; mirrored pairs as the unit for margins.
- Sanity pass marks: 90% / 65% / 65% / 50% (tutorial lowered from 75%: owner's decision 2026-12-01).
- Speed targets: 250 quick games per second per thread, 0.5 full-strength games per second on the PC.
- Output in `backend/bot/out/` (not in git); `tables.json` committed.
- Sanity and the report play battle-only games; a separate draft check and the dial ladder play full Draft games
  after the first report.
- No hero-against-hero term in the pick score in v1.
- If the bot is slower than hoped: keep its strength, then the number of games, and let the run take longer.
- Engine bugs the arena finds are listed for David, not fixed in this project.

## Left to the builder

- The exact seeded generator, and how `setRandomSource` is swapped in and out around each simulated action.
- How sequential halving splits the tries at each round.
- Worker-thread messaging and how partial results are saved.
- The HTML styling of the report (plain, readable, works offline, light and dark).
- Whether the order search needs fewer quick games once the speed run is in.
- Confirming by search that no rule reads `game.log`, `game.battleLog` or `game.soundNotes` before dropping them
  from copies.

## Open questions for David

None. David's ruling 2026-11-30: train the bot first; Survival team building is looked at after the first
balance report, using its data. So no Survival team pick is built in this project.

## Testing

Written while building, run in full only before merging (David's rule):
- Existing backend tests unchanged and passing (proves the engine changes are neutral).
- `utils` random source: with no source, rolls still follow `Math.random` (including when a test swaps it); with a
  seed, the same seed gives the same rolls.
- Battle-log switch: same game, same seed, switch on and off, same result; with it on, the log matches today's.
- `copyGame`: the three safety tests above.
- `moves`: every enabled hero gets each of its kinds of move in 50 games; no candidate the engine accepts is ever
  missing from the list for the site's buttons (spot check against `actionButtons.ts` rules).
- `brain`: from a few hand-built boards, it takes an obvious winning move (a kill shot, a heal that saves the last
  hero).
- Arena runs (`speed`, `sanity`) are commands, not part of `npm test`, because they take minutes.
