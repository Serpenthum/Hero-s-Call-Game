# Bot arena: engine findings

Engine bugs found while building the bot arena. They are listed here, not fixed (a fix changes the live game;
David decides which to fix, each as its own small change). A test that fails only because of one of these is
marked `{ todo: 'engine finding N' }` or skips that one case with a comment naming the finding.

## 1. Chrono Shift can order a fallen ally

**Found by:** the bot's legal-move check (`backend/test/bot.moves.test.js`, "the list holds every move the engine
accepts"), Task 3. About 1 battle moment in 200 with a Timekeeper in it.

**Steps to replay** (headless, `backend/test/support/battle.js`):

```js
const gm = makeManager();
setD20(20); setRandom(0.5);
const game = startBattle(gm, ['Timekeeper', 'Fighter', 'Cleric'], ['Warlock', 'Shroomguard', 'Plague Spreader']);
hero(game, 0, 'Fighter').currentHP = 0;          // the ally has fallen
select(gm, 'p0', 'Warlock');
gm.useAbility('p0', 0, 'Warlock', 'Fighter');    // Chrono Shift, ordering the fallen Fighter
```

**What happens:** `success: true`; the fallen Fighter uses Cleave ("Fighter used Cleave (Commanded by Timekeeper) on
Warlock") and the Warlock takes the damage. `useAbility`'s Chrono Shift check (`findAllyHeroByName` +
`chronoShiftRefusal`) and `processTimekeeperAbility` never look at the ally's HP.

**What should happen:** refused, like the site, whose ally picker only lets a living ally be clicked
(`BattlePhase.tsx`, `hero.currentHP > 0`). Only a changed client can send it today, so real games are not affected
unless someone sends the message by hand.

**Bot:** `listCandidates` offers living allies only (as the site does), so the bot never plays this.

## 2. Healing stalemates never end (no turn limit in the live game)

**Found by:** the balance report run (8,568 games, code 7163b4e). 21 games did not finish; 17 first showed up as
"timed out after 20 min". They were not hangs: they were still being played.

**What happens:** when the last heroes alive heal about as much as the other side deals, neither team can win.
The arena stops a game at 200 turns and counts it unfinished. Medic was in 13 of the 13 timed-out games whose teams
could be read, and in every game that hit the 200-turn cap. David's read (2026-12-01): healers left alone at the
end heal more than they deal (Medic, Druid).

**Live game:** `gameManager.js` has no turn limit. The only tie is both teams dead. A real match in this state
ends only when a player gives up or leaves.

**Not done:** the exact loop was not replayed with the log on. To replay one, take an unfinished game number from
`backend/bot/out/report/results.jsonl` (`status` not `done`) and run
`node bot/arena.js report --only <gameNo>` with `--game-timeout-min 40`.

**Decision for David:** whether the live game gets a rule for matches that cannot end (a turn limit with a tie or a
most-health-left win, or healing that weakens over time). Long arena runs use `--game-timeout-min 40` so these
games reach the 200-turn cap and are counted, not timed out.

## 3. The live server sends each player the hand they will pick from during the ban

**Status: not fixed.** Found while building the bot v2 drafter (spec `2026-12-02-bot-v2-design.md`, "A leak to
close first"; plan `2026-12-02-bot-v2.md`, Task 11).

**What happens:** in the ban round each player bans one of five cards from the hand the opponent will pick from.
That hand is the banning player's `draftCards`. `getFullGameState` (`gameManager.js`) sends every player's
`draftCards`, and `draftViewFor` (`gameManager.js`), which hides a player's ban until both have banned, still sends
the other player's hand: their `draftCards` before they ban, and the same five cards (`draftHandBefore`) after. So
during the ban each browser receives the five cards its own player will pick from.

**What should happen:** a player sees only the hand they ban from. The site's draft screen does not show the other
hand, so honest players never see it; a changed client could read it from the messages and plan its ban knowing
its own first hand.

**Bot:** `bot/board.js` removes the opponent's `draftHandBefore` from the bot's board and gives it
`draftKnown.theirHand = null` in the ban round, so the bot drafts as a player on the site would (Task 11).

**Decision for David:** whether `draftViewFor` should send an empty hand for the other player during the ban.

## 4. The fast quick routine's random move can be refused, and the seat loses its turn

**Status: not fixed** (bot code, not the live game). Found by the Task 14 test run (2026-12-03,
`.superpowers/sdd/2026-12-02-bot-v2/task-14-tests-report.md`, case 3).

**What happens:** one move in ten, `fastPolicy` (`bot/policies.js`) picks any listed move at random.
`listCandidates` (`bot/moves.js`) lists a Vanished enemy as a focus move (and an attack after the focus fell);
`quickRoutine` skips Vanished enemies, but the random move does not. The engine refuses it ("Can't be Focused").
In a real game `playGame` (`bot/play.js`) counts a refusal and ends that seat's turn. Example: seed 41 with no team
model, a Diplomat's random focus on a Vanished Ninja at turn 20.

**Effect:** in the bot's look-ahead games a refused move only costs a retry. In a real game with a 'fast' seat (the
proof run's "quick routine" match) the fast seat loses that turn, which makes that mark slightly easy. Full-bot
seats (the balance report, the draft test) are not affected.

**Decision for David:** whether the random move should skip moves the engine would refuse. It changes the fast
seat's play, so the proof run's quick-routine mark would move a little.
