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
