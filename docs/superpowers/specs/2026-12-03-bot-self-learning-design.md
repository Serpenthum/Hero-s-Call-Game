# Hero's Call bot: self-taught play (project 3)

Date: 2026-12-03. Branch `bot-learn` (from main 9d762c0). Status: design, waiting for David's approval.

## Why

David wants the bot to play like a strong human and to give balance numbers he can trust. Two rounds of
hand-written play did not get there: the four v2 play rules did not beat the old play (proof run 2026-12-02), and
the team drafter reached 53% against a 60% goal. When David played the bot he saw mistakes a person would not
make (it never hit Arcane Archer, it attacked the self-healing Champion, it chose to go first, it ignored Angel).

His ruling, 2026-12-03: "let's not do any hand written play, I want it to be all self taught." Nothing about
strategy is typed in, by Claude or from David's notes. His notes and combos are the test at the end, never the
input.

## Goals

1. The bot learns from the results of its own games how good a position is, and uses that in place of the
   hand-written quick routine when it thinks ahead.
2. The same learning chooses the ban, the picks, the attack order and going first or second.
3. Each new version must clearly beat the version before it, or it is thrown away.
4. At the end: the learned bot clearly beats today's bot (`FULL` in `backend/bot/brain.js`) head to head, and
   David gets a page saying which of his notes and combos it picked up by itself.
5. Drafting goal, unchanged from bot v2: the learned drafter wins 60% or more against the old strength-list
   drafter, both sides playing the battles with the same bot.

## Not in this project

- The live game. This stays a tool on David's PC. Nothing is merged to main or deployed without his word.
- The queue bot (project 2), bot accounts, pacing, the "thinking" Worker.
- Learning from saved human matches (project 4).
- A bot that picks moves with no thinking ahead (it may come later, taught by this one).
- Changes to the game rules or to any hero.

## What would make it a failure even if it "works"

- Any strategy typed in: target rules, special timing, team recipes, hero-specific code, weights set by hand.
- Feeding David's notes or his combo checklist into the learning in any form.
- A version accepted without beating the one before it on the stated mark.
- A bot that wins by a trick of the arena (for example a seed or seat effect) and not by play. Every head-to-head
  uses paired games: same teams and dice seeds, sides swapped.

## Constraints

- Plain JavaScript and JSON only, no new packages, no GPU, no Node-only features in the files the brain loads
  (the brain must be able to run in a Cloudflare Worker later).
- The saved model is one JSON file, small enough to commit (aim: under 2 MB).
- Never write into `Game/.worktrees/bot-arena/backend/bot/out/`.
- David's standing rules: no tests run while building, the full test run only before a merge; no visible browser;
  no Docker; planning, code and reviews on Opus.
- Long runs are started by Claude in the background with the run wrapper (keeps the PC awake, writes a log).
  David is told each morning what the night's run decided.
- Existing arena runs keep working: `sanity`, `report`, `versus`, `draftcheck`, `habits`, `luck`, `dial`.

## Approaches

1. **Learn to judge a position, keep thinking ahead (picked by David, 2026-12-03).** The bot learns a "judge":
   given a position, the chance that a side wins. The look-ahead uses the judge where it now plays a line out
   with the quick routine. It learns in rounds of self-play. This is the method the self-taught backgammon, chess
   and Go programs used, and it reuses the arena.
2. **Learn to pick a move directly, no thinking ahead.** Fast, which would suit the live queue, but needs many
   times more games and usually ends weaker. Left for later.
3. **Tune the numbers inside the existing rules.** Cheap, but the rules stay hand-written, which David ruled out.

## The design

### The judge

A small learned model: position in, one number out (the chance that the side to be judged wins).

What it is shown, all of it read from the game state and the hero cards, none of it opinion:

- For each of the six spots: which hero, its spot (left, middle, right), alive or not, health now and at full,
  the numbers on its card (Defense, Accuracy, attack die, ability and special numbers as `facts.js` already reads
  them), every effect on it and how long it lasts, whether its special is used up, ability locked or not.
- For the game: whose turn, which hero acts, what that hero has already done this turn, the turn number, how
  close sudden death is, the focus rules in force (Taunt and the like).
- The position is always shown from the judged side's point of view, so one model serves both seats.

The card numbers are inputs so that a balance change does not make the judge blind to a hero it knew.

The model's form (a small neural net with a learned description per hero is the starting proposal) and its size
are the builder's call, inside the constraints.

### Where the judge is used

- **In battle.** The look-ahead keeps its shape: try each move on a copy of the game with real dice, many times.
  What changes is the score of a try: the judge's number for the position reached, in place of a played-out
  game. How far a try plays before the judge is asked (after the one move, to the end of the turn, or through the
  opponent's reply) is measured by head-to-head runs, starting with the shortest.
- **Leaning on the quick routine goes.** Today the brain prefers the routine's own choice when scores are close
  (`leanChoice`, `END_MARGIN`, `ROUTINE_MARGIN`). The learned bot has no routine to lean on. If ending turns too
  early comes back, the answer must come from learning, not from a margin set by hand.
- **Before the battle.** The judge scores a starting position (six heroes, their spots, who goes first), so:
  - attack order: the order that scores best against the opponent's best answer;
  - go first or second: whichever start scores better;
  - ban and picks: the existing draft look-ahead (`drafter.js`), with the judge as the team scorer in place of
    `teamScore.js` and the strength list.
  If the judge proves too rough for whole teams, the fallback is quick games played by the learned bot itself.
  That is Claude's call, to be told to David if used.

### Learning in rounds

Round 0 starts from nothing: random moves, random teams. No game by today's bot is used for learning, so none of
its habits are copied.

Each round:

1. **Play.** The current version plays itself. Some moves are picked a little at random so it sees positions it
   would otherwise never reach. Every position is saved with the judge's inputs and, at the end, who won.
   Draft, order and go-first choices are part of the games, so the starts it learns from include the ones it
   would choose.
2. **Learn.** Fit a new judge on the saved positions of the last few rounds. Some games are kept aside to check
   that it predicts winners better than the last judge on games it has not seen.
3. **Gate.** New version against the last accepted version, paired games on random teams. It is accepted only
   if its win rate minus the margin is above 50%. A failed version is thrown away; the round is played again
   with more games or a changed setting, and the ledger says what was changed.

Sizes (games per round, tries per move, how much randomness) are set from a speed measurement at the start. A
try that asks the judge is far cheaper than a played-out game, so rounds should be much faster than today's
9 games a minute; the first task measures this rather than assuming it.

### Stop rules

- Three rounds in a row with no accepted version: stop and tell David, with the numbers.
- After five nights of runs in total: stop and tell David where it stands, whatever the result.
- Stop for good when a new version no longer beats the last and the bot already clearly beats today's bot.

### The end tests

Run once learning has stopped, on the last accepted version:

1. **Against today's bot**: paired games, random teams. Pass: win rate minus margin above 50%.
2. **The proof run** (`sanity`): beats random moves 90%, beats the tutorial routine 65%, even with itself. The
   fourth mark (beats its own quick routine) is replaced by test 1.
3. **Drafting** (`draftcheck`): learned drafter against the strength list. Goal 60%.
4. **David's notes, as a report and not a pass mark**, each as a share over many games:
   - how often it attacks Arcane Archer while that hero is at full health;
   - how often it keeps hitting Champion when another enemy stands;
   - how often it chooses to go second;
   - how often Angel is its first target when Angel is on the other team;
   - the seven `habits` figures and the ten combos in `checklist.js`.
5. If tests 1 and 2 pass, the learned bot becomes the report bot and a new balance report is run on it.

### After a balance change

A change to hero numbers needs a few more rounds before the next report. The proof run tells when: it must pass
again on the changed heroes.

## Calls made by Claude (David can change any of them)

- **A fair head-to-head is equal thinking time per move.** The learned bot may use as many tries, or look as
  deep, as fits in the time today's bot takes per move on the same PC (measured at the start; about a quarter to
  half a second). Every gate and end test is run this way. This also keeps it inside what a Worker allows later.
- **Runs go day or night, 11 workers, as the bot v2 runs did.** "Five nights" means about 60 hours of run time.
- **One command runs several rounds without anyone there.** A version that fails its gate gets one retry with
  twice the games; a second failure ends the run. Claude reads the log, decides any other change, and writes it
  in the ledger before the next run.
- **The gate between rounds:** 1,600 paired games, 3,200 when the first 1,600 land inside the margin. Accepted
  when win rate minus margin is above 50% (the existing `margin()`). The end tests use 3,200 games.
- **The draft test:** both sides play the battles with the learned bot, so only the drafting differs. The old
  drafter uses `tables.json` as committed on 9d762c0; that file is not rewritten until the draft test is done.
- **What counts as typed-in strategy.** The search's own machinery stays, because it holds no opinion about the
  game: the candidate list, the halving of tries, early stop, the slip, the turn cap. A try may play some random
  moves before the judge is asked. It may not use the quick routine, the tutorial routine or the danger rules.
- **A new hero needs a few rounds of learning** before the bot plays it well, the same as a balance change. A
  learned description per hero is therefore allowed.
- **No difficulty levels for the learned bot in this project.** The old bot keeps levels 1 to 9 and the `dial`
  run. Levels for the learned bot belong to the queue bot project.

## Left to the builder

- The judge's exact inputs, form and size; the training method and its settings.
- How positions are saved and how many rounds of them are kept.
- How deep a try plays before the judge is asked.
- File and command names (note: `bot/learn.js` already exists and fits the team model; the new learner needs its
  own name).
- Whether old code (`policies.js` quick routine, `danger.js`, `teamScore.js`) is deleted or left for the old
  bot. It must stay while it is the comparison in the end tests.

## Risks, told plainly

- **It may not beat today's bot.** Today's bot plays whole games out, which is slow but honest. A judge that is
  a little wrong can be worse. The gate and the stop rules are there so this is found in days, not weeks.
- **The 60% draft goal may stay out of reach.** In 10,000 games no combo beat chance, and luck decides much
  (the luckier side wins about 69%). A learned judge cannot find an edge that the game does not hold.
- **It may learn things that look odd to a person** and still win. David's notes are reported so he can see.
