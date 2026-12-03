# Bot v2: sensible play, learned combos, a drafter that forms a team

Date: 2026-12-02. Branch `bot-v2` (worktree `Game/.worktrees/bot-v2`). Status: design approved by David 2026-12-02, with his two
corrections to step 1 (special timing, danger judged now).
Follows project 1 (`2026-11-30` bot arena, results in `2026-12-02-bot-arena-results.md`).

## Why

David wants two things from the bot, and both matter (2026-12-02):

1. **Balance numbers he can trust.** The first report says Diplomat wins 27.5% and Hoarder 36.6%. He does not
   believe those numbers, because the bot plays those heroes badly.
2. **A bot that plays like a strong human**, so that it can later fill the queue (project 2).

In his words, the skill in Hero's Call is mostly in **forming a team**: "There is a lot deeper strategy to forming
a team." His examples:

- Diplomat goes in the middle; on its turn he uses the special first, then the ability, then the attack.
- Hoarder goes with high-damage or high-priority heroes (Champion, Angel), so the opponent focuses them first and
  Hoarder gains their damage dice.
- Dual Defender or Monk with low-Defense heroes. Timekeeper with heroes that have strong abilities.
- Three damage heroes against a high-health team. Piercer against a team with one or two tanks. Hacker to steal a
  high-damage or area-damage hero. Silencer against enemies with good abilities.
- "I'm still discovering combos and counters myself."

His goal for drafting (2026-12-01): a good drafter wins 60% or more.

## What is wrong today (read from the code on main, 75ab975)

- **The bot's imagined games are played badly.** To judge a move, the bot plays the rest of the game many times
  with a quick routine (`quickRoutine` in `bot/policies.js`). That routine always focuses the enemy with the least
  health, gives an ability to a random ally, uses abilities in random order, attacks, and only then uses an
  activated special on a 1-in-3 chance. So in every imagined future, supports are misplayed, the dangerous hero is
  never hit first (no bait effect for Hoarder), and Diplomat never uses its special first.
- **Attack order is chosen from those same imagined games**, so the middle spot for Diplomat stands out less than
  it should.
- **The drafter is a strength list.** It adds a pair bonus only for pairs with 150+ games, and no pair has that
  many, so the bonus never fires. It ignores the opponent's team and the cards it passes on.
- **The old report was played without sudden death**, which is now a rule.

A turn is one hero with few choices (focus, ability, attack, special, end), and the bot already tries each. So
"plan the whole turn" is likely a smaller fix than the two above. It is kept as a measured experiment (step 1d).

## Goals

1. The quick routine plays every kind of hero sensibly, without naming any hero.
2. A new proof run and a new 10,000-game balance report, with sudden death.
3. The bot learns which kinds of hero win together and which beat which, from its own games, and shows David a
   "Combos and counters" page.
4. A drafter that scores whole teams and thinks the rest of the draft through. Test: it beats the strength-list
   drafter. David's goal is 60%.

## Not in this project

- The queue bot itself (project 2), self-play learning (project 3), learning from human matches (project 4).
- Any change to the live game, the server, or a hero's numbers. Balance changes are David's, after he reads the
  report.
- Survival team building.
- Finding why the reverted two-pass order search made seat 0 win 54%. The proof run's "self" check keeps watching
  for a seat lean.

## What would make this a failure even if it runs

- David's combos written into the bot as rules. They are the **test**, never the input. Otherwise the report only
  repeats his opinions.
- Hero names in the play rules or the learner. A new hero must work as soon as it is in `heros.json` and
  `roles.json`.
- A bot too slow to finish a 10,000-game report in one night and one day (limit: full-strength speed no more than
  25% below v1's, measured with `arena.js speed`).
- Damage to project 1's saved runs in `.worktrees/bot-arena/backend/bot/out/`. New runs are saved under the
  `bot-v2` worktree's own `backend/bot/out/`.

## Constraints

- Everything runs on David's PC with Node. No Docker, no new services, no new packages unless there is no simple
  way without one.
- Brain files (`brain.js`, `policies.js`, `moves.js`, `board.js`, and the new drafter and team-score files) use no
  Node-only features: they will run in a Cloudflare Worker in project 2. The learner and the report may use Node.
- The bot only sees what a player sees (`bot/board.js`); it never sees future dice.
- David's rule: no tests while building; the full test run once, at the end. Planning, code and reviews on Opus.
- Long runs tie up his PC. Each is started only when he says so, and can be stopped and resumed (already built).
- Known traps: `versus` draws attack orders at random, so it cannot test order choice (use `sanity`, `report` or
  `luck`); use `--game-timeout-min 40` on long runs; a plain `node bot/report.js` rewrites the date in
  `tables.json`; the worktree has no `node_modules`, set `NODE_PATH` as the bot README says.

## Approaches considered (for how the bot judges a team)

- **A. David's rules written down.** Quick, drafts like him at once. Only knows what he knows, needs new rules for
  every hero, and the report would repeat his opinions.
- **B. Learn the combos from the bot's own games, by kinds of hero. Chosen by David, 2026-12-02.** Each hero gets a
  fact sheet from its card; the learner finds which mixes of facts win. Needs far fewer games than a table of named
  pairs, can find combos he has not, gives him a combos page, and works for a new hero at once. It only learns what
  the bot can play, which is why step 1 comes first.
- **C. No learning, quick games at every pick.** No tables and always up to date, but slow, only as smart as the
  quick play, heavy for the live queue bot, and no combos page.

## The design

Five steps, in this order. Each ends with a measurement, and David sees the result before the next long run.

### Step 1: sensible quick play

Change `quickRoutine` (and so the fast policy built on it). The v1 routine stays in the file under its own name,
frozen, as the yardstick. Every rule reads the hero's card data and the state of the game, never a name.

- **1a. Focus by danger.** Focus the enemy that is the best trade: how much harm it does per turn (its own damage,
  area damage counted per hero hit, healing and control counted as harm) against how many of my turns it takes to
  bring it down (its health, its Defense, my hit chance). A hero that can be finished this turn comes first.
  Danger is what the enemy can do **now**, not what its card says, and it is judged again every turn: a hero that
  has lost its ability or its damage is no longer worth finishing first. David's example (2026-12-02): hit Dragon
  Rider first, and once it is low and has dismounted (no ability, little damage), switch to a more dangerous enemy.
  Vanished and Taunt rules stay as they are.
- **1b. The right ally.** An ability that asks for an ally picks the ally it helps most: for "use the ally's
  ability" (Chrono Shift), the ally whose ability is worth most on this target; for a heal, the ally missing the
  most health.
- **1c. Specials at the right time.** An activated special is used when it pays, judged from its effect type
  and the state of the game, and there is no fixed place for it in the turn (David, 2026-12-02). A special with a
  cost comes last: Mech attacks and uses its ability first, and only then destroys itself, and only when its own
  health is low enough that the trade is worth it. A special that the rest of the turn builds on comes first
  (David's Diplomat line). No more 1-in-3 chance.
- **1d. Whole-turn lines (experiment).** In the real decision (`decideBattle`), let the candidates be whole lines
  for the turn (focus, then special / ability / attack in each allowed order) instead of single moves; play only
  the first move of the best line, then think again. Keep it only if it passes the rule below.

**Keep-or-drop rule (my call).** Each of 1a to 1d is measured by itself against the build before it, full bot
against full bot on paired seeds, 800 games. It stays if it wins more than half by more than the margin, and the
speed limit holds. The exact formulas inside 1a to 1c are the builder's to tune by this rule. Small gains can each
fall inside the margin, so if a change misses alone, the changes that scored above half are also measured
**together** against v1 (1,600 games) and kept as a set if the set passes.

**Stop and ask after step 1.** If nothing is kept, v2 plays like v1 and the project stops here: David is told, and
he decides between another try at the play rules and a report on v1 play with sudden death. Nothing in steps 2 to
4 starts without a passed proof run. A proof run that misses one mark by less than its margin may be run once
more on a new seed; both results are shown to David. Any other miss stops and goes to him.

**Outcome and David's decision (2026-12-02).** Measured at 128 look-forwards against the old play: focus by
danger 49.94% ±3.70; right ally 53.37% ±3.61; special timing 53.06% ±3.76; whole-turn lines 48.63% ±3.73 (800
games each); right ally + special timing 52.53% ±2.69 and all three without lines 50.97% ±2.61 (1,600 games each).
Nothing passed the keep rule. David chose to accept focus by danger, right ally and special timing as the v2 play
on a **"not worse than the old bot"** mark (win rate at least 50% minus the margin), because they play the way he
described at the same strength, and danger targeting is the only way bait effects can appear. Whole-turn lines are
dropped. The proof run's v1 check below uses the same "not worse" mark.

**Proof run.** `sanity` again, same marks as v1 (random 90%, tutorial 65%, self even within the margin), with two
changes: the "beats its own quick routine 65%" check is played against the **frozen v1 routine**, and a new check
is added: **v2 bot is not worse than v1 bot** on paired seeds: win rate at least 50% minus the margin (800
games; changed from "clearly beats" by David's decision above).

**Human-play checks, reported, not pass marks.** From a 1,000-game run with the bot choosing orders: how often
Diplomat is in the middle and Dual Defender has its lowest-Defense ally on its right (v1 figures are in the old
report's "best spot" table); how often Diplomat's special comes before its ability and attack; how often Mech's Self Destruct comes
after its attack and ability, and Mech's health when it is used; how often the focus leaves a dismounted Dragon
Rider for another enemy; how often the hero
the opponent focuses first is the team's highest-damage hero.

### Step 2: new balance report

`node bot/arena.js report --game-timeout-min 40`: 10,000 games, random teams, full bot in both seats, sudden death
on. Same report page as now. The results document lists which heroes moved against the first report and by how
much. `tables.json` is rebuilt from it (the strength list the old drafter uses).

### Step 3: fact sheets and the combo learner

**Fact sheets** (new brain file, built from `heros.json` and `roles.json` when the bot starts, nothing typed by
hand):

- Numbers, each cut into low / middle / high across the enabled heroes: health, Defense, accuracy, average basic
  attack damage, average ability damage.
- Yes / no facts read from the card's effect data: area damage; heals itself; heals allies; hurts itself;
  controls an enemy (Silence, Disarm, Taunt, Hack); summons; gets a bonus from the target's Defense; helps or
  needs a neighbour (an effect aimed at an adjacent ally or the ally on its right); uses another hero's ability;
  no basic attack; gains from deaths; its own special is a drawback; takes away its killer's special.
- David's role (Tank, Support, Burst, AOE, Specialist, DPS).

If a card has an effect type the fact sheet does not know, the build says so loudly instead of guessing.

**The learner** (Node, new file; reads the report's `results.jsonl`, writes `bot/teamModel.json`, committed like
`tables.json`). It fits one formula that gives team A's chance to beat team B, both in their attack orders:

- a term per hero (its plain strength);
- combo terms: two facts in the same team (for example "lends its Defense" with "low Defense");
- neighbour terms: a fact with the spot (left, middle, right), and a fact with a fact of the hero beside it;
- counter terms: a fact or a count in my team against a fact or a count in theirs (for example "bonus against
  high Defense" against "number of tanks"; "number of damage heroes" against "total health");
- going first.

Swapping the two teams must give exactly the opposite answer. Every term is pulled towards zero, so only combos
with evidence stay. One game in five is held back and never used for fitting; the pull's strength is chosen on
those. The fit is repeated on reshuffled games (about 200 times) to get a range for every term.

**Checks.**

- On the held-back games, the formula predicts the winner better than the same formula with hero terms only. If it
  does not, there is nothing learnable beyond single heroes at this number of games: stop and tell David, with the
  option of more games.
- **David's checklist**, each line marked found / not found / too few games: Dual Defender with low-Defense
  allies; Monk with low-Defense allies; Timekeeper with strong-ability allies; three damage heroes against a
  high-health team; Piercer against tanks; Hacker against high-damage or area-damage enemies; Silencer against
  strong-ability enemies; Diplomat in the middle; Hoarder with a high-damage teammate; Dragon Rider against
  Hacker (David, 2026-12-02: killing Hacker takes away the killer's special, and Dragon Rider's special is a
  drawback, so losing it is good for Dragon Rider). A "not found" is looked
  into (a few saved games replayed) before the drafter is trusted: either the bot cannot play the combo yet, or it
  is not as strong as it feels. David decides which.

**Combos and counters page** (a new section in `report.html`). In plain words, strongest first, only those whose
range does not include zero: the combo or counter, the win rate with it and without it from the raw games, the
number of games, and the hero examples seen most. Then the checklist above. No learner jargon on the page.

### Step 4: the team drafter

**Team score** (brain file): `teamModel.json` plus the fact sheets give the chance that one ordered team beats
another. For a team whose order is not known yet, the score takes that team's best order against the other
side's best reply.

**The draft, as the engine runs it.** Each player bans one of five cards from the hand the opponent will pick
from. Then three rounds; in each, both pick one card in secret, and the hands swap. So after the bans the bot
knows both hands, and every later hand is known too: its second pick comes from what the opponent left, and its
third from what came back. Nothing is hidden but the opponent's pick in the current round.

**Picks.** The bot searches the rest of the draft to the end (at most 4 x 4, then 3 x 3, then 2 x 2 choices) and
scores each final pair of teams with the team score. In each round both pick at once, so the bot takes the card
that does best against an opponent who also picks well. This covers "take what fits my team", "take what answers
their team" and "don't hand them the card they need" in one rule.

**Ban.** The bot sees the hand it bans from. Its own first hand (five of its own heroes, which the opponent is
banning from) is treated as **not known yet**, as on the site's draft screen, which does not show it. It tries
each ban against a sample of the hands it could be dealt from its own collection, runs the pick search on each,
and bans the card that leaves it best off.

**A leak to close first.** `bot/board.js` clears the opponent's hand during the draft but leaves
`draftHandBefore`. In the arena seat 0 bans first, so seat 1's board then shows the five cards seat 1 will pick
from: a hidden lean between the seats. `board.js` must clear it too, before any draft run. (Finding for David, not
fixed in this project: the live server sends each player's browser that same hand during the ban. The site does
not show it, but a tampered client could read it.)

**Attack order and go first.** Unchanged: chosen by quick games, which step 1 makes better.

**Strength levels.** The slip of levels 1 to 9 stays: a slip takes the second or third best card.

The strength-list drafter stays selectable, as the opponent for the test.

**Test (`draftcheck`, extended).** Same full bot playing both sides, only the drafter differs, seats swapped
evenly, hands dealt from all enabled heroes:

- team drafter against the strength-list drafter (on the new `tables.json`): 800 games;
- team drafter against the random drafter: 400 games (v1's strength list scored 64.9% here).

Pass (my call): the team drafter beats the strength list by more than the margin. David's goal is 60%. The dice
cap what drafting can do (the better team wins about 65 games in 100), so the result is reported as it is, and if
it passes but falls short of 60%, David decides whether that is enough.

### Step 5: write-up

A results document (`docs/superpowers/specs/<date>-bot-v2-results.md`) in the style of project 1's: what was run,
which heroes moved, the combos found, the checklist, the draft test, what is still open. The bot README gets the
new commands. The full test suite runs once here, with new tests for the fact sheets, the learner on a small made
-up set of games, the team score's swap rule, and the draft search.

## Long runs David will be asked to start

| Run | Games | About |
|---|---|---|
| Keep-or-drop measurements (step 1), four of them | 800 each | 1 to 1.5 hours each |
| Proof run | about 2,400 | 3 hours |
| Human-play checks | 1,000 | 1 hour |
| Balance report | 10,000 | 11 to 14 hours |
| Draft test | 1,200 | 1.5 to 2 hours |

The learner and the report page take minutes and play no games.

## Left to the builder

- The exact danger formula, ally choice and special timing in step 1, tuned by the keep-or-drop rule.
- The cut points for low / middle / high, the exact list of facts and terms, and the fitting method, as long as
  the checks in step 3 are met and the output file is plain JSON a Worker can read.
- How many sample hands the ban uses.
- File names, and whether `arena.js` (already 1,039 lines) is split while adding the new commands.

## My calls in this document (David did not decide these)

- The order of the steps: play first, then the report, then the learner and drafter on the new numbers.
- Whole-turn planning as an experiment (1d) instead of the main piece.
- The keep-or-drop rule, the 25% speed limit, and the pass marks.
- The v1 quick routine as the frozen yardstick in the proof run.
- Attack order stays with quick games.
- The drafter assumes an opponent who drafts well.
- The stop-and-ask point after step 1, the "together" measurement, and the one allowed re-run of a narrow miss.
- During the ban the bot does not know its own first hand (as the draft screen shows it), although the live server
  sends it.
