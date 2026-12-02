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
