# Battle numbers and faster dice: design

Date: 2026-11-30. Branch `battle-numbers` (worktree `.worktrees/economy-core`, from main).
Mockup the owner approved: `2026-11-30-battle-numbers-mockup.html` (also https://claude.ai/artifact/XoPpnqMBMAutjoLpjHmuXv).
Builds on `2026-11-30-dice-rolls-design.md`.

## Why

Today's damage number is 24px (36px for a crit), drifts up for a second and is easy to miss, and the health on the
card has already started counting before the number appears. The dice made each action longer, and a player who
already knows what to do next has to wait them out.

## What the owner asked for

A. Battle numbers
1. Damage and healing numbers are much bigger and dramatic. The number slams onto the middle of the card's picture,
   hangs just long enough to read, then flies into the card's health number and hits it.
2. The health number reacts when it is hit, not before: it jumps, turns red (damage) or green (healing), counts
   down or up to the new amount, then returns to its normal colour.
3. No "+" in front of heals. Green is the signal.

B. Faster dice
4. If dice are playing and the player presses another ability or attack, the dice speed up to show the result and
   deal the damage, so the next action can happen quickly.
5. That same press both finishes the dice and chooses the pressed ability or attack.

## Goals, non-goals, anti-goals

- Goal: the health shown always ends equal to the server's health, whatever is lost on the way.
- Goal: battle cards only. Binder, draft, shop, packs, survival band and the details panel behave as today.
- Non-goal: no server change, no rule change, no turn timer change. Dice, sounds, "Miss" and status words unchanged.
- Anti-goal: a press during dice that does something the player could not have done once the result applied.

## Approaches

**Health waits for impact.**
1. *Impact messages (chosen).* BattleFX announces each flight when the event plays (the gate always runs the event
   just before the state, and `battleEventBus.emit` is synchronous), and sends a landing with that target's
   `hpAfter` when the number arrives. HeroCard counts only on landings. Exact per hit, and a change nobody announced
   counts at once.
2. Hold the whole game state in the gate until the numbers land. Simple for health, but buttons, statuses and the
   turn all arrive a second later, which works against part B.
3. HeroCard waits a fixed delay after `currentHP` changes. No wiring, but it cannot know about crits, two hits,
   unnumbered changes or a lost flight.

**Rush.**
1. *Hurry signal into the running dice (chosen).* `playDice` takes a hurry handle; on hurry each frame stops its
   sequence, every die jumps to its landed face, the sum and stamp show at once, then the overlay goes.
2. Cancel the dice and apply at once: fastest, but the player never sees the roll that just decided the hit.
3. Replay the remaining sequence at a high speed factor: reuses code, but the chips and stamps flicker unreadably.

## How it works

**Numbers (Fable work: drawing and motion).** `play()` in `frontend/src/components/BattleFX.tsx` replaces
`floatText` for damage, heal and poison with a new `flyNumber(card, amount, kind, side, f)`, ported from the mockup's
`fly()`. Kinds: hit, crit, heal, poison. Size from the card's width: 0.44, crit 0.62 (gold, burst ring, harder
shake, no "!"), poison and other unrolled ticks 0.32 in purple (today's poison is green #84cc16, which would now
read as healing). Display font, heavy, dark outline, glow; a red, green or purple wash on `.card-art`. The number
lives in a body-level fixed layer like today's float (cards clip and shake); the slam point is the art's centre,
and the health gem's rect is read when the flight starts. Normal: slam 0.2 s, hang to 0.46 s (crit 0.62 s), flight
0.3 s; Fast multiplies by `speedFactor`. On landing BattleFX bumps `.card-gem-hp`, adds the spark, and sends the
landing. Two numbers on one card are offset sideways (`side` = -1, +1).

**Health reaction.** A small module `frontend/src/battle/hpImpact.ts`:
`expect(key)`, `land(key, hpAfter, kind)`, `subscribe(key, listener)`. HeroCard opts in only when it has an
`animKey` (only the three battle-board cards in `BattlePhase.tsx` pass one) and `disableHPAnimations` is false; every
other card keeps the effect at HeroCard lines 189-290. In impact mode HeroCard keeps `shownHP`:
- `currentHP` changes with a flight pending for this card: wait. A safety snap counts to `currentHP` if no landing
  comes within 2 s (hidden tab, lost animation).
- A landing: count to its `hpAfter`, one point per step, the whole count at most 0.6 s, red or green, colour back
  0.8 s after the count ends. With nothing more pending, finish at `currentHP`.
- `currentHP` changes with nothing pending (state sync, reconnect, `special-activated` whose event is not played,
  Off): count at once.
The `dead` class and the fall animation follow `shownHP`, so a hero falls when the number lands. Choosing a card
still uses the real health.

**Faster dice.** `frontend/src/battle/dice/gate.ts` gains `rush()` and an `onIdle(listener)`. `rush()` hurries the
running `playDice` (about 0.3 s, dice settle via a new `DiceStage.settle()` in `diceRenderer.ts` that moves each die
to the end of its throw), and every roll still queued is shown the same way at once on its own card, then all
states apply in order. The events of a rushed drain play at Fast and skip BattleFX's input shield (`LOCK_MS`).

Presses: during dice `body.battle-dice-busy .battle-layout` has `pointer-events: none`, which also covers the action
bar. The Attack, ability and End turn buttons get `pointer-events: auto` while busy (my call: End turn too). Their
click handlers in `BattlePhase.tsx` become named functions; when the gate is busy and it is this player's turn, a
click stores `{ action, abilityIndex, abilityName, actor }` (only the latest) and calls `rush()`. When the gate goes
idle and React has rendered the new state, BattlePhase checks the press against one pure function
`actionAllowed(gameState, playerId, press)` built from the same tests the buttons use today (used, Silenced,
Stunned, Disarmed, Bribed, focus gate, battle phase, same acting hero) and runs the handler or drops it silently.

**Other screens.** In `run()`, when an `attack-result` or `ability-result` with its own rolls arrives while dice are
playing, the gate rushes itself. Opponents and spectators stay level with a fast presser.

## Edge cases

- Abilities that need a pick (Chrono Shift, ally-target abilities): the replayed press opens the pick (my call).
- Focus, Activate special, Return control and the Timekeeper choice stay locked during dice (my call).
- Auto end turn: the server sends `turn-ended` 3 s after the last action, often mid-dice. It has no player roll, so
  it never rushes (my call: only attack and ability replies trigger keep-up).
- Revive: its number flies green; the resurrection count from 0 starts at landing. A revive with no number keeps
  today's resurrection animation.
- Companions and turrets show no health of their own: nothing to do.
- Hack: the stolen card moves to the Hacker's stack with the same `animKey`; a remount starts at the real health.
- Safety timer: `SAFETY_MS` unchanged; a rush resolves the wait early through the existing `release`.
- `flush()` and `clear()` drop a remembered press.
- Off: no dice, nothing flies, no expectations, so health changes when the state lands.
- Turn timer keeps running during dice and rushes, as today.
- Open, for the owner: the tutorial bot acts every 1.4 s whatever the dice are doing, so keep-up would rush most of
  its rolls (proposed: no keep-up in the tutorial; the player's own presses still rush). The end hold
  (`END_HOLD_MS` 1.5 s from the event) ends before a critical ability's number has landed and the hero fallen
  (about 1.7 s; proposed: count the hold from the landing). Off today still counts health 100 ms a point
  (proposed: keep a colour and the new 0.6 s count, starting at once).

## What is left to the builder

- How the press reaches `BattlePhase` (prop from `App.tsx` or a tiny module beside the gate).
- Fitting several rushed summaries on one card in the 0.3 s.
- Readability of 0.32 × width poison on the smallest phone cards.

## Process

Drawing and animation (the number, wash, ring, spark, rushed dice look) on the Fable model; everything else on
Opus. No tests while working; full unit and e2e suites once, before go-live. Go live only on the owner's word.
Browser checks headless only, never a visible window.
