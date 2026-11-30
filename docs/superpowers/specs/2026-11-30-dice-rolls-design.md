# Dice rolls in the hero portrait: design

Date: 2026-11-30. Branch `dice-rolls` (worktree `.worktrees/dice-rolls`, from main a784e3d).
Mockup the owner approved: `2026-11-30-dice-rolls-mockup.html` (also https://claude.ai/artifact/PTXB6nXFqkFuZWHRTf2UtL).

## What the owner asked for

Every roll in a battle is shown as a 3D die thrown inside the portrait of the hero it lands on.

- Hit checks (attacks and abilities): a D20 rolls in the target's frame for about a second, lands with the number
  facing the player, then the roller's accuracy is added and the total is shown against the target's Defense,
  with a Hit / Miss / Critical stamp. The check takes 2 to 4 seconds.
- Damage and healing: just the roll and the total. Damage dice are always red, healing dice always green.
  The hit-check die is bone.
- D20, D8, D6 and D4. Each face blends two hues of its colour, never one flat colour.
- The number must be easy to read once the die lands.
- A crit must be unmistakable: the number turns heavy and red, bursts out of the face, sparks, the die jolts.
- Timing as in the mockup is fine (about 3.2 s check, about 2.3 s damage). Players who want it shorter use the
  existing animation setting (Fast = 0.6x, Off = no dice).

## Goals, non-goals

- Goal: both players and spectators see the same dice; the number on the die is always the real server roll.
- Goal: Health, statuses and the battle log line do not change until that action's dice have finished.
- Non-goal: no change to any rule, roll or to the 30 second turn timer.
- Non-goal: no dice for damage that was not rolled (poison ticks, flat amounts); today's floating number stays.
- Anti-goal: a result that can be read off the board before the dice land.

## Approaches

1. **Hand-written canvas dice, as in the mockup (chosen).** Each solid is real geometry drawn on a 2D canvas with
   flat shading. No library, a few kB, runs on phones, and the look is exactly what the owner approved.
2. three.js / WebGL: nicer lighting, but a large download for four dice and a second render path to keep alive.
3. Pre-rendered sprite sheets: cannot land on an arbitrary face with the right number without one sheet per result.

## How it works

**Server (small addition, my call: the log does not carry enough today).** A damage row has the dice values but
not their sizes, and a heal row has no dice at all. Add to each log row: `sides: number[] | null`, parallel to
`dice`, and fill `dice`/`sides` for rolled heals. Old clients ignore the new field. When `sides` is missing
(old server) the site guesses the smallest of D4/D6/D8 that fits every value.

**Site.**
- `frontend/src/battle/dice/` holds the drawing and the sequence (Fable work):
  - `diceRenderer.ts`: the four solids, looks `bone | ruby | emerald`, `DiceStage` (throw, land on a value, crit, fade).
  - `playDice.ts`: `playDice(groups, speed): Promise<void>`. For each target card (found by `data-anim-key`) it mounts
    an overlay clipped to the card (scrim, canvas, sum line, stamp), runs the sequence from the mockup and removes it.
  - `dice.css`.
- `frontend/src/battle/dice/specs.ts` (plain logic): turns new log entries into roll groups.
  A group is the rows that roll at the same moment: an entry's own rows first, then each reaction's rows, in order.
  Rows on the same target inside one group play one after another. Rows with no `roll` and no `dice` make no dice.
- A gate in front of the battle replies (`attack-result`, `ability-result`, and any other reply that carries new
  log entries with dice): play the dice first, then emit the battle event (today's lunge, shake, floating numbers,
  sounds) and apply the game state. While dice play, input is locked and later game-state messages wait in order.
  The gate always opens: a safety timer applies the state even if the animation never finishes (hidden tab, error).
- Animation setting: Fast multiplies every time by 0.6; Off skips the dice and behaves exactly as today.

## Details settled with the owner

- Advantage / disadvantage: both D20s roll, the unused one fades.
- A crit on any number (Critical Strikes, Ace) gets the red treatment on the number actually rolled.
  A crit deals maximum damage, so its red dice land on their top faces.
- Several targets roll at once, each in its own frame.
- No damage roll on a miss.

## Left to the builder

- Exact file for the gate (App.tsx handlers or a wrapper in the socket layer) and how replies are queued.
- How heal rolls are read out of the engine results.
- Sizes on very small phone cards (the overlay is in em of the card, so it scales; check it stays readable).

## Testing

Per the owner's standing rule: no tests while building; unit tests for `specs.ts`, the gate and the server field,
plus a full run, only before going live. Server deploy only when nobody is playing, on the owner's "go live".
