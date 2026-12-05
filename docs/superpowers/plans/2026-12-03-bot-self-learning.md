# Self-Taught Bot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The arena bot learns from its own games to judge a position, and uses that judge (in place of the hand-written quick routine) for battle moves, the ban, the picks, the attack order and going first.

**Architecture:** A small model ("the judge") turns a game position into a win chance. A second brain (`judgeBrain.js`) keeps the existing try-each-move-with-real-dice search but scores a try with the judge. It sits behind the existing `brain.decide(board, side, dial, rng)`: a dial with a `judge` key goes to it, so every arena run and the worker pool work unchanged. A driver (`selfplay.js`) loops play, learn, gate.

**Tech Stack:** Node 22, plain JavaScript (CommonJS), `node:test`, worker threads through the existing `arena.js` pool. No new packages.

**Spec:** `docs/superpowers/specs/2026-12-03-bot-self-learning-design.md`

## Global Constraints

- No strategy typed in: no target rules, no special timing, no team recipes, no hero-specific code, no weights set by hand. David's notes and `checklist.js` combos are never an input to learning.
- The judge brain may not call `fastPolicy`, `quickRoutine`, `tutorialPolicy`, `playout`, `leanChoice`, anything in `danger.js`, `teamScore.js`, `tables.json` or `teamModel.json`. `randomPolicy` is allowed.
- Brain modules (`judgeInputs.js`, `judge.js`, `judgeBrain.js`): plain JS, no Node-only features (`fs`, `path`, `worker_threads`, `Buffer`, `process`).
- The saved model is one JSON file under 2 MB.
- Deterministic: the same job seed gives the same game. No budget measured in clock time inside a decision; the equal-time budget is a fixed number of tries (Task 4).
- Never write into `Game/.worktrees/bot-arena/backend/bot/out/`.
- **Tests are written with each task and NOT run** (David's standing rule). The full suite runs once, in Task 11. Arena runs (`speed`, `versus`, self-play) are measurements, not tests, and are allowed.
- Long runs are started by the controller in the background with the run wrapper; implementers never start a run longer than 5 minutes.
- Existing runs keep working unchanged when no `judge` dial is used: `sanity`, `report`, `versus`, `draftcheck`, `habits`, `luck`, `dial`. `FULL` is not changed.
- `backend/bot/tables.json` is not rewritten until the draft test (Task 10) is done.
- Worktrees have no `node_modules`: set `NODE_PATH` to `C:\Users\David\Documents\David's Files\Businesses\Hero's Call\Game\backend\node_modules` (Windows form).
- Comments and docs in plain, short English, like the rest of `backend/bot/`.

## Review Focus

1. **Seat symmetry.** The judge's number for side 0 plus its number for side 1 on the same position must be exactly 1. (Task 2 builds this in; test there.)
2. **A hero the model has never seen** (new hero, or model older than `heros.json`) must not throw: it plays with a zero description and one warning line. (Task 2 test.)
3. **Fallen heroes, Hack control, Vanish.** The inputs must come out for a board with fallen heroes, a hero under the other side's control and an untargetable hero, with no `NaN`. (Task 1 test.)
4. **Ties and unfinished games.** A tie teaches 0.5; an unfinished or error game teaches nothing. (Task 5 test.)
5. **Same seed, same game.** A judge-brain game replayed from its seed gives the same moves. (Task 3 test.)

---

### Task 1: Judge inputs

**Files:**
- Create: `backend/bot/judgeInputs.js`
- Test: `backend/test/bot.judgeInputs.test.js`

**Interfaces:**
- Consumes: `cardOf(hero)` from `bot/facts.js`; the game object as `brain.js` sees it (a board).
- Produces:
  - `INPUT_VERSION` (integer, bumped on any layout change)
  - `createEncoder(heroes) -> { heroNames: string[], slotSize: number, globalSize: number, encode(game, side) }`
  - `encode(game, side) -> { mine: Slot[3], theirs: Slot[3], global: Float32Array(globalSize) }` where `Slot = { hero: number /* index in heroNames, -1 unknown */, x: Float32Array(slotSize) }`. `mine` is `side`'s team in spot order (left, middle, right), `theirs` the other team's.

What goes in, all read from state and cards (spec "The judge"): per slot: alive, health now / full, health in points / 30, card numbers from `cardOf` (Defense, Accuracy, attack die mean, ability and special numbers), spot one-hot, special used up, ability locked, acts-now flag, already attacked / used ability this turn, and one input per status effect the engine can put on a hero (present, turns left / 5). Global: is it `side`'s turn, turn number / 40, turns to sudden death / 40, phase before battle or battle, who goes first (when known).

- [ ] **Step 1: Find every status effect and per-turn flag.** Read `gameManager.js` for the effect names heroes carry in battle and the per-player turn flags (`hasUsedAttack`, `hasUsedAbility`, `selectedTarget`, control by Hack, taunt, vanish, silence, stun, poison, shields, totems, turrets, and the rest). List them in a header comment. An effect name met at run time that is not in the list goes into one shared "other effect" input and is counted in `encoder.unknownEffects` (never a throw).
- [ ] **Step 2: Write the tests** (not run):

```js
test('same position from both sides swaps mine and theirs', () => {
  const a = enc.encode(game, 0), b = enc.encode(game, 1);
  assert.deepEqual(a.mine.map(s => s.hero), b.theirs.map(s => s.hero));
});
test('no NaN with a fallen hero, a hero under Hack control and a Vanished hero', () => { /* every x and global value is finite */ });
test('an unknown hero name gives hero -1 and finite inputs', () => {});
test('a start-of-battle board and a draft-finished setup board both encode', () => {});
test('slotSize and globalSize are fixed across 200 positions of 20 random games', () => {});
```

- [ ] **Step 3: Implement `createEncoder`.**
- [ ] **Step 4: Commit** `feat(bot): judge inputs`.

### Task 2: The judge model and its trainer

**Files:**
- Create: `backend/bot/judge.js` (brain module), `backend/bot/judgeTrain.js` (Node)
- Test: `backend/test/bot.judge.test.js`

**Interfaces:**
- Consumes: `createEncoder` (Task 1), `createRng` from `bot/rng.js`.
- Produces:
  - `newModel({ heroNames, slotSize, globalSize, rng, embed = 8, hidden = 64 }) -> Model` (random small weights)
  - `createJudge(model, heroes) -> { value(game, side) -> number in (0,1), encoder, warnings: string[] }`
  - `Model` JSON: `{ inputVersion, heroNames, embed, hidden, heroesHash, generation, weights: {...plain arrays} }`
  - `train(samples, { from = null, epochs, rng, holdout = 0.1 }) -> { model, trainLoss, holdoutLoss, holdoutAccuracy }` where a sample is `{ mine, theirs, global, result }` (`result` 1 / 0.5 / 0, for the encoded side).
  - `saveModel(file, model)`, `loadModel(file)`.

Shape of the model (the builder may tune sizes, not the symmetry rule): `team(slots)` = each slot's description (learned vector per hero, zero vector for hero -1) joined to its `x` and passed through a shared layer, kept in spot order; `f(mine, theirs, global)` = small net over both teams and the global inputs to one number; **`value = sigmoid(f(side's view) - f(other side's view))`**, so the two sides always sum to 1. Loss: cross-entropy against `result`. Trainer: plain mini-batch gradient descent with a standard adaptive step (Adam), written by hand; a numeric gradient check lives in the tests.

- [ ] **Step 1: Write the tests** (not run):

```js
test('value(game, 0) + value(game, 1) === 1 within 1e-9', () => {});
test('a hero missing from model.heroNames plays with a zero description and one warning', () => {});
test('gradients match numeric gradients within 1e-4 on 5 random samples', () => {});
test('training learns a planted rule: result = 1 when my total health share > theirs (holdoutAccuracy > 0.9 on 4,000 made-up samples)', () => {});
test('save then load gives the same value on 20 positions', () => {});
test('a saved model of the default size is under 2 MB', () => {});
```

- [ ] **Step 2: Implement `judge.js`** (forward pass only) and **`judgeTrain.js`** (forward + backward, training loop, save/load).
- [ ] **Step 3: Commit** `feat(bot): judge model and trainer`.

### Task 3: The judge brain, battle moves

**Files:**
- Create: `backend/bot/judgeBrain.js`
- Modify: `backend/bot/brain.js` (dispatch only), `backend/bot/arenaWorker.js` (load models)
- Test: `backend/test/bot.judgeBrain.test.js`

**Interfaces:**
- Consumes: `createJudge` (Task 2); `listCandidates`, `playMove`, `autoEndIfIdle`, `sideToAct`, `turnsOf`, `TURN_CAP` from `bot/moves.js`; `copyGame`, `loadInto`; `randomPolicy` from `bot/policies.js`; `setRandomSource` from `utils`.
- Produces:
  - `createJudgeBrain({ heroes, judges }) -> { decide(board, side, dial, rng), stats, resetStats }`; `judges` is a map `name -> Judge`.
  - Judge dial: `{ judge: '<model name>', tries: number, depth: 'move' | 'turn' | 'reply', slip: number, explore: number }`.
  - `createBrain({ ..., judges })` in `brain.js`: `decide` hands any dial with a `judge` key to the judge brain; a dial naming a model that is not loaded throws `brain: no judge model '<name>'`.
  - `arenaWorker.js` loads `bot/judgeModel.json` as `'current'` (if present) and every `bot/out/selfplay/models/*.json` under its file name without `.json`. A model named `'random'` is always there: a `newModel` from a fixed seed (round 0).

Battle decision: the same budget scheme as `decideBattle` (probe on one shared seed, halving rounds, `earlyStop`), with a try's score computed as: play the move on a copy under the try's dice seed; then by `depth`: `'move'` judge the position now; `'turn'` play random legal moves until the turn passes, then judge; `'reply'` the same through the opponent's turn. A finished game scores 1 / 0.5 / 0; the turn cap scores 0.5. No `leanChoice`. `slip` as in `brain.js`. `explore`: with this chance the move is a uniformly random candidate (self-play only; recorded in the decision so the learner can tell).

- [ ] **Step 1: Write the tests** (not run):

```js
test('decide returns one of listCandidates for 50 positions of random games', () => {});
test('same board, same rng seed: same move, 20 times', () => {});
test('a judge that returns 1 for positions where an enemy has fallen makes the brain take a sure kill', () => { /* stub judge, enemy at 1 health, 64 tries */ });
test('with explore 1 the move is uniformly random; with explore 0 it never is', () => {});
test('judgeBrain.js requires nothing from danger.js, teamScore.js, and uses no fastPolicy/quickRoutine/playout', () => { /* read the source text */ });
test('createBrain with a judge dial and no such model throws by name', () => {});
test('a FULL dial still goes to the old brain: same five moves as before on a fixed board', () => {});
```

- [ ] **Step 2: Implement.**
- [ ] **Step 3: Smoke run** (allowed, under 5 minutes): `node bot/arena.js versus --games 40 --a '{"judge":"random","tries":64,"depth":"move","slip":0}' --b '{"tries":8,"slip":0.4}'`. Expected: 40 games done, 0 errors (the win rate does not matter).
- [ ] **Step 4: Commit** `feat(bot): judge brain for battle moves`.

### Task 4: Equal-time budget (measurement, controller)

**Files:**
- Modify: `backend/bot/arena.js` (`speed` run), `backend/bot/judgeBrain.js` (one constant)

**Interfaces:**
- Produces: `JUDGE_TRIES = { move: n1, turn: n2, reply: n3 }` exported from `judgeBrain.js`: for each depth, the tries per decision that take the same time as `FULL` (256 playout tries) on this PC.

- [ ] **Step 1:** Add to the `speed` run a section that times `FULL` and the judge brain (`'random'` model) per decision on the same 200 positions, for each depth at 256 tries, and prints ms per decision and the equal-time tries (rounded down to a power of two times 1 or 1.5).
- [ ] **Step 2:** Controller runs `node bot/arena.js speed`, writes the three numbers into `JUDGE_TRIES` and the ledger.
- [ ] **Step 3: Commit** `feat(bot): equal-time tries for the judge brain`.

### Task 5: Saving positions and one self-play round

**Files:**
- Create: `backend/bot/selfplay.js` (Node)
- Modify: `backend/bot/play.js` (record positions), `backend/bot/arena.js` (export what the driver needs: `runJobs`, `seedsOf`, `longJob`, `margin` if not already exported)
- Test: `backend/test/bot.selfplay.test.js`

**Interfaces:**
- Consumes: Tasks 1-3; `runJobs(jobs, opts, onRecord)` from `arena.js`.
- Produces:
  - Job field `positions: true`: the record gains `positions: [{ mine, theirs, global, side, explored }]`, one per battle decision of each seat (typed arrays written as plain arrays), plus one for the start of the battle from each side.
  - `samplesOf(record) -> sample[]`: adds `result` from the record's winner for each position's side; `[]` for a record whose status is not finished; a tie gives 0.5; positions with `explored: true` are kept (the result that followed is still true) .
  - `node bot/selfplay.js play --model <name> --games N --seed S --out <dir>`: N self-play games (both seats the same judge dial with `explore`), writes `<dir>/positions-<k>.jsonl` (one game per line).
  - `node bot/selfplay.js learn --from <dir>[,<dir>...] --base <model name|none> --out <model file> --generation G`.
  - `node bot/selfplay.js gate --a <name> --b <name> --games N --seed S` -> prints win rate, margin, `ACCEPTED` or `REJECTED`; exit code 0 / 3.

Self-play games: half are battle-only on random teams (`kind: 'battle'`, `orders: 'brain'`), half are full drafts (`kind: 'draft'`), so the judge sees starts it would choose once Task 6 is in; until then before-battle moves are random.

- [ ] **Step 1: Write the tests** (not run):

```js
test('a finished game gives samples with result 1 for the winner side and 0 for the loser', () => {});
test('a tie gives 0.5; an unfinished or error record gives no samples', () => {});
test('positions are recorded for both seats and the start of battle', () => {});
test('play then learn on 40 random-model games writes a loadable model under 2 MB', () => {});
test('gate prints REJECTED and exits 3 when a model plays itself (win rate inside the margin)', () => { /* small stubbed record list through the gate rule */ });
test('the gate rule: accepted only when winRate - margin > 0.5', () => {});
```

- [ ] **Step 2: Implement.** The gate uses paired games exactly as `versusJob` makes them and the `margin()` used by `versus`.
- [ ] **Step 3: Smoke run** (under 5 minutes): `play` 200 games with the `random` model at 16 tries, `learn`, then `gate` the new model v `random` on 200 games. Expected: no errors; report the win rate.
- [ ] **Step 4: Commit** `feat(bot): self-play positions, learner command, gate`.

### Task 6: Before the battle from the judge

**Files:**
- Modify: `backend/bot/judgeBrain.js`, `backend/bot/drafter.js` (only if its scorer interface needs widening)
- Test: add to `backend/test/bot.judgeBrain.test.js`

**Interfaces:**
- Consumes: `createDrafter(scorer, { allHeroes })` and the scorer shape `createTeamScorer` returns (read `teamScore.js` for it, then do not import it); `permutations` from `bot/moves.js`; `setupBattle`, `beginBattle` shape from `bot/play.js` for building a start position on a copy.
- Produces: in `judgeBrain.decide`, for phases draft / setup / initiative:
  - `startValue(teamA, teamB, firstSide) -> number`: the judge's number for side A at the start of a battle with these ordered teams.
  - order: my order with the best worst-case over the opponent's six orders, averaged over who goes first;
  - go first: the better of the two `startValue`s;
  - ban and picks: `createDrafter` with a scorer built on `startValue` (same methods as the team scorer: best orders for both, then the win chance).
  - `slip` behaves as in `brain.js` for each of the four.

- [ ] **Step 1: Write the tests** (not run):

```js
test('order: with a stub judge that likes hero X in the middle, X is placed in the middle', () => {});
test('go first: with a stub judge that prefers going second, the move is go second', () => {});
test('ban and pick return one of the candidates in a full draft played by two judge brains (20 drafts, 0 errors)', () => {});
test('startValue(A, B, f) + startValue(B, A, other f) === 1', () => {});
```

- [ ] **Step 2: Implement.**
- [ ] **Step 3: Smoke run:** 40 draft self-play games with the `random` model, 0 errors.
- [ ] **Step 4: Commit** `feat(bot): judge chooses ban, picks, order and go-first`.

### Task 7: The round driver

**Files:**
- Modify: `backend/bot/selfplay.js`
- Test: add to `backend/test/bot.selfplay.test.js`

**Interfaces:**
- Produces: `node bot/selfplay.js rounds --rounds N [--games G] [--gate-games 1600] [--keep 3] [--hours H]`:
  - state in `backend/bot/out/selfplay/state.json`: `{ generation, accepted: '<model name>', failuresInARow, hoursUsed, history: [...] }`; a run resumes from it.
  - one round: play G games with the accepted model (round 0: `random`), learn on the last `--keep` rounds' positions starting from the accepted model's weights, gate new v accepted at `JUDGE_TRIES` for the current depth.
  - gate inside the margin at 1,600 games: play 1,600 more and judge on all 3,200.
  - accepted: copy the model to `backend/bot/judgeModel.json` and `out/selfplay/models/gen-<G>.json`, `failuresInARow = 0`.
  - rejected: one retry of the round with twice the games; rejected again: stop the run with exit code 3.
  - stop rules from the spec: `failuresInARow >= 3` or `hoursUsed >= 60` -> stop, exit code 4, last line says which rule.
  - one summary line per round in `out/selfplay/rounds.log`: generation, games, holdout loss new v old, gate win rate ± margin, verdict, minutes.

- [ ] **Step 1: Write the tests** (not run), on a driver whose play / learn / gate steps are passed in as functions:

```js
test('accepted round advances the generation and resets failuresInARow', () => {});
test('rejected round retries once with double the games, then stops with code 3', () => {});
test('three failures in a row stop with code 4', () => {});
test('hoursUsed past the limit stops with code 4 before a new round starts', () => {});
test('a run resumed from state.json continues at the saved generation', () => {});
```

- [ ] **Step 2: Implement.**
- [ ] **Step 3: Commit** `feat(bot): self-play round driver`.

### Task 8: CHECKPOINT — the learning runs (controller)

No code. The controller:

- [ ] Starts a short trial: `rounds --rounds 2 --games 400 --gate-games 400`. Reads the log: games per minute, loss falling, no errors. Sets `--games` so one round takes about 60-90 minutes including its gate.
- [ ] Starts the real runs in the background (`rounds --rounds 8 --hours 60`), again each time one ends, until a stop rule or the "no longer improves" rule in the spec. Tells David each morning: rounds played, accepted or not, gate numbers.
- [ ] After the third accepted generation: three 800-game `versus` runs between the depths (`move`, `turn`, `reply`), each at its equal-time tries; the winner becomes the depth for later rounds (noted in the ledger).
- [ ] After any accepted generation it may run `versus` v `FULL` (800 games) to see the distance to today's bot. This is information, not a gate.

### Task 9: End-test commands

**Files:**
- Modify: `backend/bot/arena.js`
- Create: `backend/bot/notes.js` (Node)
- Test: `backend/test/bot.notes.test.js`, add to `backend/test/bot.arena.test.js`

**Interfaces:**
- Produces:
  - `--bot judge` on `sanity`, `habits`, `draftcheck`, `report`: the brain seats use `{ judge: 'current', tries: JUDGE_TRIES[depth], depth, slip: 0 }` in place of `FULL`. Output goes to `out/<run>-judge/` and stamps to `sanity-stamp-judge.json`, so the old bot's results stay.
  - `sanity --bot judge`: matches `random` (90%), `tutorial` (65%), `self` (50% within margin) and `full` (judge v `FULL`, 800 games, pass: win rate - margin > 50%) in place of `fast`.
  - `draftcheck --bot judge`: the judge bot plays every battle; judge drafting v the strength list (`draft: 'tables'`, `tables.json` as committed) 800 games, v random drafting 400 games. Same pass rule and 60% goal line as today.
  - `node bot/notes.js [--dir out/habits-judge]` -> `notes.json` and printed lines, from saved logged games: share of attacks on Arcane Archer made while it is at full health (of attacks made when it is alive and at full health and another enemy stands); share of attacks on Champion when another enemy stands; share of go-second choices; share of games v an Angel team where Angel is the first enemy attacked; then the seven `habits` figures and the ten `checklist.js` lines, each with its game count.

- [ ] **Step 1: Write the tests** (not run): job builders give judge dials in the right seats for each run; `fast` is absent and `full` present in the judge sanity; each `notes.js` figure on three hand-made logged records with a known answer.
- [ ] **Step 2: Implement.** `notes.js` only reads saved games; it shares nothing with the learner (check: `selfplay.js`, `judgeTrain.js` and `judgeBrain.js` do not require `notes.js`, `checklist.js` or `habits.js`).
- [ ] **Step 3: Commit** `feat(bot): end tests for the judge bot`.

### Task 10: CHECKPOINT — end tests (controller)

- [ ] `sanity --bot judge` (2,000 games). Result to David whatever it is.
- [ ] `habits --bot judge` then `notes.js`.
- [ ] `draftcheck --bot judge`.
- [ ] If sanity passed: `report --bot judge --games 10000`, then the hero table next to the 2026-12-03 one.

### Task 11: Docs, full tests, wrap-up

**Files:**
- Modify: `backend/bot/README.md`
- Create: `docs/superpowers/specs/2026-12-XX-bot-self-learning-results.md`

- [ ] **Step 1:** README: a section "The self-taught bot" (the commands of Tasks 5, 7, 9 in order, what each prints, how long each took).
- [ ] **Step 2:** Results doc in plain English: rounds played, gate numbers per generation, the end tests, David's notes figures, what did not work.
- [ ] **Step 3:** Run the full suites: `cd backend; node --test "test/**/*.test.js"` and `cd frontend; npx vitest run src; npm run check:tokens`. Fix failures. Expected: 0 failures (one known `todo`).
- [ ] **Step 4:** Whole-branch review, one fix wave, then tell David. Nothing is merged without his word.
