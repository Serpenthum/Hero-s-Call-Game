# Dice rolls: the non-visual half (plan)

Date: 2026-11-30. Branch `dice-rolls`. Design: `docs/superpowers/specs/2026-11-30-dice-rolls-design.md`.
The drawing side (`diceRenderer.ts`, `playDice.ts`, `dice.css`) is written in parallel and not touched here.

## Task 1: die sizes in the battle log (server)

Files: `backend/utils.js`, `backend/gameManager.js`, `backend/battleLog.js`, `frontend/src/battle/log.ts`.

- `rollMultipleDice`, `rollDiceString`, `calculateDamage` return `sides` next to `rolls` (same order, same
  length). Champion's Last Stand pushes a 6, Hoarder's collected dice push their own size, a crit fills the
  sizes it maximised. No random call is added, removed or moved.
- Where the engine copies `.rolls` into a result (`damageRoll: x.rolls`, `healRoll: x.rolls`), it also copies
  `damageSides` / `healSides`. Results that pass the whole roll object already carry `.sides`.
- Heals that were rolled but never reported their dice get them: Healing Word, Emergency Heal (per med bot),
  turret shots and Explosion get `damageRoll`/`damageSides` too, so reaction rows can show them.
- `battleLog.js`: one helper reads `{ dice, sides }` from a piece (array + separate sides, a roll object, or
  Elemental Strike's list of roll objects). Rows get `sides` (null when unknown or the lengths disagree).
  Heal rows from abilities get the dice of the `heal` results on that target; reaction rows get the dice
  their piece carries.
- Old clients: one extra field per row, nothing renamed.

## Task 2: `frontend/src/battle/dice/specs.ts`

`rollGroups(entries, players): RollGroup[]`, pure.
- Per entry: its rows are one group, then one group per reaction. Empty groups dropped.
- Row with `roll` -> `check`; row with `dice` -> `amount` (heal when amount > 0, total = |amount|).
- Key `"<players[side].id>:<slot>"`, the same as `HeroCard animKey` in `BattlePhase.tsx`, also for a hero
  Hacker controls (its card keeps its own seat's key). No player or no card in that seat: spec dropped.
- `sides` missing: smallest of 4/6/8 that fits every value. Sizes outside 4/6/8/20 map to the next size up.
- Also `diceTimeMs(groups, speed)`: the expected length, for the gate's safety timer.

## Task 3: the gate (`frontend/src/battle/dice/gate.ts`)

`createDiceGate({ currentGameId })` returns `{ run, flush, busy }`:
- `run(gameState, apply)`: every battle message that changes game state goes through it.
  - Works out the log entries this client has not seen (mirrors `mergeLog`: same game and growing ids =
    the new tail; a new game or a smaller last id = everything; an empty log = start over).
  - Idle, and no dice to show (setting Off, no new rolls, tab hidden): `apply()` at once, synchronously.
    With Off this is exactly today's code path.
  - Otherwise the message joins a FIFO queue. The queue head with dice: lock input, `await playDice`,
    race a safety timer (expected length + 4 s), then `apply()`. Items behind it wait their turn.
- `flush()`: our own full resync (reconnect-success, spectate-result) and game endings (game-surrendered,
  game-ended-by-disconnection): apply everything queued now, in order, drop the wait, unlock.
- Leaving the battle: when the queue resumes after the dice and the current game is no longer the one the
  dice were for, that game's queued messages are dropped (they would put the battle back on screen).
- Input lock: `body.battle-dice-busy` makes `.battle-layout` (cards and action bar) ignore the pointer.
  Not a full-screen shield like `.battle-fx-lock`: chat, Surrender, the timer, Friends stay usable.

Through `run`: attack-result, ability-result, turn-ended, special-activated, control-returned,
target-selected, battle-start, initiative-rolled, player-reconnected. Through `flush` then direct:
reconnect-success, spectate-result, game-surrendered, game-ended-by-disconnection.
Not touched: chat, turn-timer, draft events, lobby events.

Edge cases:
- A `turn-ended` right behind an `attack-result`: queued, applied after it, its own dice after that.
- A reply with no new log rows that roll (Focus, End Turn with no effects): passes, or waits if busy.
- The new-entry marker advances when a message is accepted (not when applied), so a queued state is never
  counted twice; `flush` keeps it.
- `playDice` throws or never settles: the safety timer applies the state.
- Setting switched to Off while dice play: the current wait finishes, later items go through without dice.
- Tutorial: the bot's moves arrive as attack-result/ability-result and get the same dice; the rigged d20 is the
  real roll, so the die shows it.

## Tests (at the end, one run each)

- `backend/test/dicesides.test.js`: `sides` matches `rolls` for plain, crit, Champion, Hoarder; log rows carry
  `sides`; heal rows carry dice; random call order unchanged (seeded Math.random sequence count).
- `frontend/src/battle/dice/specs.test.ts`, `frontend/src/battle/dice/gate.test.ts` (`playDice` mocked).
- `npm test` in `backend` and `frontend`.
