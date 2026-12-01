# Battle numbers and faster dice: design

Date: 2026-11-30. Branch `battle-numbers` (worktree `.worktrees/economy-core`, from main).
**Approved by the owner on 2026-11-30, including every "(my call)" below.**
Approved mockups: `2026-11-30-battle-flow-mockup.html` (the whole flow: roll to hit, damage dice, the number into the
health, press to speed up; also https://claude.ai/artifact/KxifVr9sc8HKb8hGsEUWWs) and
`2026-11-30-battle-numbers-mockup.html` (the numbers alone; also https://claude.ai/artifact/XoPpnqMBMAutjoLpjHmuXv).
Where the two mockups disagree the flow mockup wins; this document wins over both.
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

Answers given on 2026-11-30:
- Tutorial: "change the pacing for tutorial to be slower so the animations happen". The tutorial bot waits until
  the dice and the flying number of the action before it have finished before it acts. Nothing in the tutorial is
  rushed by keep-up; the player's own presses still speed the dice up there.
- End of battle: the hold starts when the final number lands.
- Animations Off: nothing flies; the health keeps its colour and the count of at most 0.6 s, starting at once.
- Flow (from the flow mockup): when damage or healing dice land, the small total chip ("−7" / "+6") is no longer
  shown. After a short beat (0.38 s) the dice fade, the scrim lifts, and the big number slams onto the picture
  where the dice were, then flies to the health. The hit-check readout (die + accuracy = total vs Defense, and the
  stamp) is unchanged.

## Goals, non-goals, anti-goals

- Goal: the health shown always ends equal to the server's health, whatever is lost on the way.
- Goal: battle cards only. Binder, draft, shop, packs, survival band and the details panel behave as today.
- Non-goal: no rule change, no turn timer change. Dice faces, sounds, "Miss" and status words unchanged.
- One server change: the tutorial bot's pacing (below). Nothing else on the server.
- Anti-goal: a press during dice that does something the player could not have done once the result applied.

## Approaches

**Health waits for impact.**
1. *Impact messages (chosen).* BattleFX announces each flight when the event plays (the gate always runs the event
   just before the state, and `battleEventBus.emit` is synchronous), and sends a landing with that target's
   `hpAfter` when the number arrives. HeroCard counts only on landings. Exact per hit, and a change nobody announced
   counts at once.
2. Hold the whole game state in the gate until the numbers land: buttons, statuses and the turn all arrive a second
   later, which works against part B.
3. HeroCard waits a fixed delay after `currentHP` changes: cannot know about crits, two hits or a lost flight.

**Rush.**
1. *Everything left runs at 0.12 of its time (chosen, as in the flow mockup).* Dice in the air land within 80 ms,
   waits in progress end, and every later wait and throw of that drain takes 0.12 of its normal time. The player
   still sees each step, just very fast.
2. Cancel the dice and apply at once: the player never sees the roll that decided the hit.
3. Jump to a summary (final faces, sum and stamp together): needs a second layout of the readout for little gain.

## How it works

**Numbers (Fable work: drawing and motion).** `play()` in `frontend/src/components/BattleFX.tsx` replaces
`floatText` for damage, heal and poison with `flyNumber`, ported from the flow mockup's `flyNumber`. Kinds: hit,
crit, heal, poison. No sign on the number: red is damage, green is healing. Size from the card's width: 0.44, crit
0.62 (gold, burst ring, harder shake, no "!"), poison and other unrolled ticks 0.32 in purple (today's poison is
green, which would now read as healing). Display font, heavy, dark outline, glow; a wash on the picture. The number
lives in a body-level fixed layer (cards clip and shake). For a rolled amount it starts where the dice landed
(`playDice` leaves that point for the card); otherwise at the picture's centre. The health gem's position is read
when the flight starts. Normal: slam 0.2 s, hang to 0.46 s (crit 0.62 s), flight 0.3 s; Fast multiplies by
`speedFactor`; after a rush the number plays at the Fast factor. On landing the gem bumps and sparks and the landing
is sent. Two numbers on one card are offset sideways.

**The dice hand off to the number.** In `playDice.ts` `playAmount` no longer shows the total chip; 0.38 s after the
dice land they fade and the overlay goes, then the event plays and the number slams where they were. The hit check
is unchanged. In the real game the attacker's lunge plays with the event, after the dice (the mockup lunges first),
so the slam comes at the lunge's contact, about 0.35 s after the dice fade (my call).

**Health reaction.** A small module `frontend/src/battle/hpImpact.ts`. HeroCard opts in only when it has an
`animKey` (only the battle-board cards in `BattlePhase.tsx` pass one) and `disableHPAnimations` is false; every
other card keeps the effect at HeroCard lines 189-288. In impact mode HeroCard keeps `shownHP`:
- `currentHP` changes with a flight pending for this card: wait. A safety snap counts to `currentHP` if the landing
  has not come 2.5 s after the flight was announced (hidden tab, lost animation).
- A landing: count to its `hpAfter`, one point per step, the whole count at most 0.6 s, red or green, colour back
  0.8 s after the count ends. With nothing more pending, finish at `currentHP`.
- `currentHP` changes with nothing pending (state sync, reconnect, `special-activated` whose event is not played,
  animations Off): the same colour and count, at once.
The defeated look and the fall follow `shownHP`, so a hero falls when the number lands. Choosing a card still uses
the real health.

**Faster dice.** `frontend/src/battle/dice/gate.ts` gains `rush()` and `idle()`. `rush()` switches the running drain
to 0.12 pace (approach 1). The events of a rushed drain play their numbers at Fast and skip BattleFX's input shield.

Presses: during dice `body.battle-dice-busy .battle-layout` ignores the pointer, action bar included. The Attack,
ability and End turn buttons take the pointer while busy (my call: End turn too). When the gate is busy and it is
this player's turn, a click remembers `{ action, ability, acting hero }` (only the latest) and rushes. When the gate is
idle and the new state has rendered, `BattlePhase` checks the press with `actionAllowed`, built from the same tests
the buttons use (used, Silenced, Stunned, Disarmed, Bribed, focus, battle over, same acting hero), and runs it or
drops it silently.

**Other screens.** When an `attack-result` or `ability-result` with its own rolls arrives while dice are playing, the
gate rushes itself, except in the tutorial.

**Tutorial pacing (the one server change).** The bot's 1.4 s pause lives on the server (`TUTORIAL_BOT_DELAY_MS`,
`backend/gameServer.js:945`, slept in `tutorialBotLoop`). The site cannot hold the bot today: holds are only added
by the server (`withTutorialRig`, L960) and released by `tutorial-continue` (L1860). So: after every successful
tutorial attack or ability the server adds an `anim` hold; the site sends `tutorial-continue { hold: 'anim' }` once
the gate is idle and every number has landed. A 15 s fallback releases it if no word comes (hidden tab, old page).
Go-live therefore deploys the server first.

**End of battle.** The gate holds the finished state until every number has landed (at most 3 s), then 1.0 s (times
the Fast factor) for the fall; Off keeps 0.6 s.

## Edge cases

- Abilities that need a pick (Chrono Shift, ally-target abilities): the replayed press opens the pick (my call).
- Focus, Activate special, Return control and the Timekeeper choice stay locked during dice (my call).
- Auto end turn: the server sends `turn-ended` 3 s after the last action, often mid-dice. It is not an action
  reply, so it never rushes (my call).
- Revive: its number flies green; the count from 0 starts at landing. A revive with no number keeps today's
  resurrection animation.
- Companions and turrets show no health of their own: nothing to do.
- Hack: the stolen card moves to the Hacker's stack with the same `animKey`; a remount starts at the real health.
- `flush()` and `clear()` drop a remembered press and every pending flight.
- Turn timer keeps running during dice and rushes, as today.

## What is left to the builder

- Readability of 0.32 × width poison on the smallest phone cards.

## Process

Drawing and animation (the number, wash, ring, spark, gem reaction, rushed dice) on the Fable model; everything else
on Opus. No tests while working; full unit suites, lint, token check, build and smoke once, before go-live. Go live
only on the owner's word, server first. Browser checks headless only, never a visible window.

## Quick dice switch (added 2026-11-30 at the owner's request)

The owner: "Put a small toggle bar in every battle to speed up dice. I want it as quick as the fast dice you showed in
the mockup."

1. A small switch labelled "Quick dice" on the battle screen in every battle (Random, Draft, Survival, friend games,
   spectators), at the bottom of the Actions side panel just above Surrender (and the turn timer) on a computer, and
   in the same spot of the phone layout. It sits in the panel's flow, so it never covers cards or action buttons and
   never moves Surrender or the action buttons. It reuses the Settings switch's look (shared `.sett-switch` rules in
   `styles/Switch.css`, drawn smaller). `role="switch"`, `aria-checked`, `aria-label="Quick dice"`; pressable while
   dice roll.
2. On, every dice roll on this device plays rushed from its first frame, exactly as a press during the dice: the
   same `RUSH_K`, the result still shown (real face, sum, stamp), the numbers at the Fast factor, no input shield.
   Turning it on during a roll rushes that roll; turning it off counts from the next roll.
3. This device's own choice, stored like the animation setting (`heroscall.quickDice`), default off. The opponent sees
   nothing different.
4. Hidden in the tutorial, which also ignores a stored "on" (so every animation is seen). Hidden when Battle
   animations is Off.
5. A press during the dice (the remembered press) works exactly as before, switch on or off.
6. No server change.
