# Battle Numbers and Faster Dice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Damage and healing numbers slam onto the card's picture and fly into its health, which reacts only when hit; a press of Attack, an ability or End turn during dice speeds them up and is then carried out if still allowed; other screens keep up; the tutorial bot waits for the animations.

**Architecture:** Server first: one `anim` hold on the tutorial bot (the only server change). Then the site's logic with plain placeholders: a small impact registry (`battle/hpImpact.ts`) that BattleFX announces and lands flights on and battle-board HeroCards listen to; the dice gate gains a rush, an idle promise, keep-up and a hold that starts at landing; the action buttons' rules move into one pure module so a remembered press can be re-checked; App and a dev screen wire it up. Last the look: the flying number, the gem's reaction, and the rushed dice with the hand-off from dice to number.

**Tech Stack:** Node (Cloudflare Worker + Durable Object, `backend/gameServer.js`); React + TypeScript + Vite; Web Animations API; unit tests with `node --test` (backend) and vitest + jsdom (frontend), run only in the go-live task.

**Spec:** `docs/superpowers/specs/2026-11-30-battle-numbers-design.md` (read it whole; the owner approved every rule, including those marked "(my call)"). Approved mockups: `docs/superpowers/specs/2026-11-30-battle-flow-mockup.html` (wins over the other: its `playCheck`, `flyNumber`, `countHp`, `rush`) and `docs/superpowers/specs/2026-11-30-battle-numbers-mockup.html` (sizes, wash, ring, spark, bump CSS). The spec wins over both.

## Global Constraints

- Owner rules: no tests while working and no test runs inside tasks; the full suites run once, in Task 13. Tasks may write new unit test files for new pure logic (not run) and edit existing tests that assert changed behaviour. Go live only on David's "go live": server first when nobody is playing, wait until the new server answers, then the site, then merge to main.
- Models: drawing and animation (the flying number, the gem's reaction look, the rushed dice in `playDice.ts` / `diceRenderer.ts`) on **Fable**; everything else on **Opus**.
- Headless only: every browser check and screenshot runs headless (Playwright `chromium.launch({ headless: true })`, as `frontend/scripts/audit-binder.mjs` does). Never open a visible browser window on the owner's screen.
- Battle cards only: impact mode applies to a `HeroCard` with an `animKey` and without `disableHPAnimations`. Every other card keeps today's HP effect (`frontend/src/components/HeroCard.tsx:189-288`) unchanged.
- Number sizes, from the card's width (`cw`): hit and heal `0.44 * cw`, crit `0.62 * cw`, poison and other unrolled ticks `0.32 * cw`. Font `var(--font-display)`, weight 800, line-height 1, dark outline and glow as the numbers mockup's `.num`.
- Number text: the amount only, no sign. No "+" on heals, no "-" on damage, no "!" on crits.
- Colours (new tokens in `frontend/src/styles/tokens.css`, values from the numbers mockup): `--num-hit #ff4d4d`, `--num-hit-deep #7a0f0f`, `--num-crit #ffd24a`, `--num-crit-deep #8a2a00`, `--num-heal #5fe39a`, `--num-heal-deep #0d5a36`, `--num-poison #b79cf0`, `--num-poison-deep #2c1d55`. Glows and washes use `color-mix` of these. `npm run check:tokens` must pass. Poison is purple, never today's `POISON_GREEN` (`BattleFX.tsx:36`).
- Number timing at Normal (flow mockup `flyNumber`): total = hang + 300 ms; hang 460 ms (crit 620); pop at 90 ms to scale 1.45 (crit 1.7); settle at 200 ms; flight ends at scale 0.2 (crit 0.16). Wash 900 ms; crit ring 600 ms; card shake 320 ms (crit 450 ms, double amplitude); spark 450 ms; gem bump 360 ms. Fast: every time × `speedFactor('fast')` (0.6). After a rush the number plays at the Fast factor whatever the setting.
- Slam point: for a rolled amount, the centre of where its dice came to rest (from `playDice`, kept at most 3 s); otherwise the centre of `.card-art`. A second number on a card already showing one is offset sideways by `±0.2 * cw`.
- Health count (flow mockup `countHp`): one point per step, step = `clamp(600 / gap, 25, 90)` ms; red while going down, green while going up; normal colour 800 ms after the count ends. Off: same count and colour, at once, nothing flies.
- Safety snap: a flight not landed 2500 ms after it was announced counts the card to its real `currentHP`.
- Rush: from the press, dice in the air land within 80 ms, waits in progress end, and every later wait and throw of that drain takes `0.12` of its normal time (`RUSH_K = 0.12`). The rushed events skip BattleFX's input shield (`LOCK_MS`, `BattleFX.tsx:34`).
- Dice hand-off: `playAmount` shows no total chip; after the dice land, wait 380 ms, then they fade and the overlay goes. The hit check (`playCheck`) is unchanged.
- End of battle: after the final blow the gate waits until every number has landed (at most 3000 ms), then `END_HOLD_MS = 1000` × Fast factor; Off keeps `END_HOLD_OFF_MS = 600`.
- Tutorial: the server adds hold `'anim'` after every successful tutorial attack or ability; the site releases it with `tutorial-continue { hold: 'anim' }` once the gate is idle and every number has landed; the server releases it on its own after `TUTORIAL_ANIM_HOLD_MAX_MS = 15000`. Keep-up never rushes in the tutorial; the player's own presses still do.
- Copy: none new. "Miss" and status words keep `floatText` as today.

## Review Focus

1. **A remembered press that is no longer allowed** once the result applies (attack already used, Silenced or Stunned by a reaction, the acting hero fell, auto end turn ended the turn, the battle ended): nothing is sent, no message. (Task 4 test file `actionButtons.test.ts`; Task 5 checks the acting hero.)
2. **A lost or hidden flight** (tab hidden mid-flight, BattleFX unmounted, a reconnect `flush`): every battle card ends at the server's health within 2.5 s and the defeated look follows. (Task 2 test file `hpImpact.test.ts`: snap after 2500 ms, `reset()` resolves `whenAllLanded`.)
3. **The final blow**, normal and rushed: the hero falls when the number lands, the result screen comes after the fall, never before the number lands. (Task 3 gate test edit; dev screen `numbers?case=final`.)
4. **Auto end turn and the opponent's screen:** `turn-ended` arriving 3 s after the last action, mid-dice, never rushes; an opponent's `attack-result` with rolls arriving behind dice rushes on every screen except the tutorial. (Task 3 new gate tests.)
5. **Tutorial on an old page or a hidden tab:** no `anim` word ever comes; the bot acts 15 s later and the tutorial finishes. (Task 1 note; the backend test edit sends `anim`.)

---

## Part 1: server and logic (Opus)

### Task 1: The tutorial bot waits for the animations

**Model:** Opus

**Files:**
- Modify: `backend/gameServer.js` — new constant next to `TUTORIAL_BOT_DELAY_MS` (L945); `withTutorialRig` (L960-991): after `result.success`, for player and bot alike; `socket.on('tutorial-continue')` (L1858-1864); the game's cleanup where `autoEndTimers` are cleared (L3273-3274) also clears tutorial anim timers.
- Modify: `frontend/src/types.ts:489` and `frontend/src/socketService.ts:140` — the hold union gains `'anim'`.
- Update test: `backend/test/gameServer.test.js` L166-181 (`the tutorial bot focuses, acts and ends its turn`): after `waitLong('attack-result', ...)` also `c.send('tutorial-continue', { hold: 'anim' })` before waiting for `turn-ended`; and after `battle-start` nothing changes (no action yet).

**Interfaces:**
- Produces: socket message `tutorial-continue { hold: 'anim' }` (site → server). `t.animTimer` on the tutorial state.

- [ ] **Step 1:** Add `const TUTORIAL_ANIM_HOLD_MAX_MS = 15000;`. In `withTutorialRig`, when `result && result.success`, add `t.holds.add('anim')`, clear any `t.animTimer` and set a new one that deletes `'anim'` and calls `tutorialBotLoop(game.id)` when `t.holds.size === 0`. Keep the existing `log` and `poison` holds as they are.
- [ ] **Step 2:** In `tutorial-continue`, when `data.hold === 'anim'` also clear `t.animTimer`. The rest of the handler is unchanged (a stray `anim` with no hold deletes nothing). `TUTORIAL_BOT_DELAY_MS` stays: the bot still pauses 1.4 s after the release.
- [ ] **Step 3:** Widen the two `'intro' | 'log' | 'poison'` unions to include `'anim'`. Edit the backend test as listed.
- [ ] **Step 4:** Commit `feat: tutorial bot waits for the battle animations`.

### Task 2: The impact registry

**Model:** Opus

**Files:**
- Create: `frontend/src/battle/hpImpact.ts`
- Create (not run): `frontend/src/battle/hpImpact.test.ts`

**Interfaces:**
- Produces:
  - `type ImpactKind = 'hit' | 'crit' | 'heal' | 'poison'`
  - `expectFlight(key: string): number` → a flight id; arms that card's 2500 ms snap.
  - `landFlight(key: string, id: number, hpAfter: number, kind: ImpactKind): void`
  - `subscribeImpact(key: string, listener: (e: { type: 'land'; hpAfter: number; kind: ImpactKind } | { type: 'snap' }) => void): () => void`
  - `flightsPending(key: string): number`
  - `whenAllLanded(maxMs: number): Promise<void>` → resolves when no flight is pending anywhere, or after `maxMs`.
  - `resetFlights(): void` → drops every pending flight, sends `snap` to each card that had one, resolves waiters.
  - `noteNumberStart(key: string, x: number, y: number): void` and `takeNumberStart(key: string): { x: number; y: number } | null` (viewport px; older than 3000 ms → null; taking clears it).
- Consumes: nothing.

- [ ] **Step 1:** Implement as a module-level map keyed by `animKey`. A landing for an unknown id (already snapped or reset) is ignored. A snap removes all of that card's pending flights.
- [ ] **Step 2:** Write `hpImpact.test.ts` (fake timers): `land delivers hpAfter to that key only`; `an unlanded flight snaps after 2500 ms`; `whenAllLanded resolves on the last landing, and after maxMs at the latest`; `resetFlights snaps every waiting card and resolves waiters`; `a number start older than 3 s is not used`.
- [ ] **Step 3:** `npx tsc --noEmit` shows no new errors (main already has 11). Commit `feat: impact registry for battle numbers`.

### Task 3: The gate: rush, keep-up, idle and the hold from landing

**Model:** Opus

**Files:**
- Modify: `frontend/src/battle/dice/gate.ts` — `GateStep` (L29-32), `DiceGate` (L34-39), constants (L50-56), `createDiceGate` options (L71-75), `waitForDice` (L115-119), `endHoldMs` (L121-124), `drain` (L126-161), `stop` (L164-172), `run` (L174-185), returned object (L186-199).
- Modify: `frontend/src/battle/dice/playDice.ts` — export `setDiceRush(on: boolean): void` (plain version: while on, `wait` (L18) takes `ms * 0.12` and pending waits resolve at once when it turns on). Task 11 adds the dice's own landing.
- Update tests: `frontend/src/battle/dice/gate.test.ts` L242-264 (`after the dice, held about 1.5 s ...`): now 1.0 s at Normal (assert not ended at 900, ended at 1100) and 0.6 s on Fast (not at 550, ended at 650); retitle. Pass `landed: () => Promise.resolve()` in the test gate's options.
- Add tests (not run) in the same file: `an action reply with rolls behind playing dice rushes them`; `a turn-ended behind playing dice does not rush`; `keepUp false: nothing rushes on its own`; `rush(): the rushed items' events get { rushed: true }`; `idle() resolves at once when nothing waits, else after the drain`; `the final blow's hold starts after landed()`; `flush and clear end a rush and resolve idle()`.

**Interfaces:**
- Consumes: `whenAllLanded`, `resetFlights` (Task 2); `setDiceRush` (this task).
- Produces:
  - `GateStep<S>`: `event?: (pace: { rushed: boolean }) => void`; `state`; new `action?: boolean` (true for `attack-result` and `ability-result`).
  - `DiceGate`: adds `rush(): void` (no-op when nothing is draining), `idle(): Promise<void>`, `onIdle(listener: () => void): () => void` (called after the last state of a drain is applied).
  - `createDiceGate` options add `keepUp?: () => boolean` (default `() => true`), `hurry?: (on: boolean) => void` (default `setDiceRush`), `landed?: (maxMs: number) => Promise<void>` (default `whenAllLanded`).

- [ ] **Step 1:** `rush()` sets `rushed = true` for the current drain and calls `hurry(true)`; the drain ends with `hurry(false)`, `rushed = false`, unlock, then `onIdle` listeners. Every `step.event` call passes `{ rushed }` (also in the direct path, `{ rushed: false }`).
- [ ] **Step 2:** In `run`, when `step.action` and the new item has roll groups and the gate is draining with dice and `keepUp()`, call `rush()`.
- [ ] **Step 3:** The ending branch (L142-153): after the event and the not-yet-ended state, `await landed(3000)`, then `waitAtMost(endHoldMs(), null)`. `END_HOLD_MS` becomes 1000. Update the comment block above it (L51-53).
- [ ] **Step 4:** `stop()` (used by `flush` and `clear`) also ends a rush (`hurry(false)`), calls `resetFlights()`, and resolves `idle()` waiters.
- [ ] **Step 5:** Commit `feat: dice gate rush, keep-up and the hold from landing`.

### Task 4: The action buttons' rules in one place

**Model:** Opus

**Files:**
- Create: `frontend/src/battle/actionButtons.ts`
- Create (not run): `frontend/src/battle/actionButtons.test.ts`
- Modify: `frontend/src/components/BattlePhase.tsx` — the attack button block (L839-909) and the ability buttons (L915-1012) read their `disabled` and label from the new module; markup and click behaviour unchanged.

**Interfaces:**
- Produces:
  - `type Press = { action: 'attack' } | { action: 'ability'; index: number; name: string } | { action: 'end-turn' }`
  - `interface ActorSeat { playerIndex: number; heroIndex: number; name: string }`
  - `attackButton(gameState: GameState, playerId: string): { show: boolean; disabled: boolean; label: string }`
  - `abilityButton(gameState: GameState, playerId: string, index: number): { disabled: boolean; label: string; needsAllyPick: boolean }`
  - `actionAllowed(gameState: GameState, playerId: string, press: Press, actor: ActorSeat): boolean` → false unless `phase === 'battle'`, no winner, it is this player's turn, `gameState.activeHero` matches `actor` (all three fields), and for attack/ability the button would be enabled (abilities matched by `name` at `index`). End turn: allowed when the first three hold and no hero is controlled (Return control replaces it).
- Consumes: `attackGate`, `actionGate`, `readFocus` from `frontend/src/battle/focus.ts`, `attackLabel`, `actionLabel` (focus.ts, imported at BattlePhase L13-14), `isHackAbility` from `battle/control.ts`, and `getAttackDisplay` (for `formatDamageWithStacks`, L263). The component helpers `canUseMultipleAbilities` (L266), `canUseMultipleAttacks` (L277) and `chronoShiftBlock` (L250) move into the module as plain functions taking `gameState`.

- [ ] **Step 1:** Move the rules exactly (Stunned, Disarmed, Monk, Berserker, multi-ability, Sorcerer Twin Spell, Silenced, Dismount, Bribed, focus gate, "No one to Focus", "Can't Hack while hacked"). Labels must come out character-for-character as today.
- [ ] **Step 2:** Write `actionButtons.test.ts`: `attack used: not allowed`; `Silenced: ability not allowed, attack allowed`; `Stunned: neither`; `Disarmed: attack not allowed`; `another hero now acting: nothing allowed`; `not my turn: nothing allowed`; `battle over: nothing allowed`; `ability matched by name at its index`; `end turn allowed on my turn, not while controlling`.
- [ ] **Step 3:** Commit `refactor: action button rules in battle/actionButtons`.

### Task 5: Pressing during dice

**Model:** Opus

**Files:**
- Create: `frontend/src/battle/dice/press.ts`
- Modify: `frontend/src/components/BattlePhase.tsx` — the attack `onClick` (L903-906), ability `onClick` (L1001-1012), both End Turn buttons (L795-798 and L1099-1106) become named handlers `doAttack()`, `doAbility(index)`, `doEndTurn()`; they get `data-press` attributes; a replay effect.
- Modify: `frontend/src/styles/BattleFX.css` — after L20-22: `body.battle-dice-busy .battle-layout .action-button[data-press] { pointer-events: auto; }`.

**Interfaces:**
- Consumes: `Press`, `ActorSeat`, `actionAllowed` (Task 4); `DiceGate.rush`, `busy`, `onIdle` (Task 3).
- Produces (`press.ts`): `bindDiceGate(gate: DiceGate | null): void`; `diceBusy(): boolean`; `rememberPress(press: Press, actor: ActorSeat): void` (replaces any earlier one, then `gate.rush()`); `takePress(): { press: Press; actor: ActorSeat } | null`; `dropPress(): void`; `onDiceIdle(listener: () => void): () => void`.

- [ ] **Step 1:** Each handler: if `diceBusy()` and `isMyTurn()` and not spectating, `rememberPress(...)` with the active hero's seat and return; else today's behaviour (`closeDetails()`, then the socket call or the ally pick).
- [ ] **Step 2:** BattlePhase subscribes to `onDiceIdle` and bumps a counter in state; an effect on `[gameState, idleCount]` runs when `!diceBusy()`: `takePress()`, and if `actionAllowed(gameState, playerId, press, actor)` call the same handler; otherwise drop it with no message.
- [ ] **Step 3:** Commit `feat: a press during dice speeds them up and is carried out after`.

### Task 6: Battle cards wait for the number

**Model:** Opus

**Files:**
- Modify: `frontend/src/components/HeroCard.tsx` — state (L132-140), the HP effect (L189-288), `getCardClasses` (L290-310), the health gem (L745-751).

**Interfaces:**
- Consumes: `subscribeImpact`, `flightsPending` (Task 2); `getAnimSpeed` from `frontend/src/battleAnimations.ts`.
- Produces: in impact mode the gem gets class `hp-down` or `hp-up` while counting (no inline colour); `card-gem-hp` gets class `hp-bump` for 360 ms on a landing (Task 10 styles both); the card's `dead` class follows the shown health.

- [ ] **Step 1:** `const impactMode = !!animKey && !disableHPAnimations;`. When false, everything stays exactly as today. When true, a separate effect keeps `shownHP` per the spec: wait while `flightsPending(animKey) > 0`; on `land` count to `hpAfter`; on `snap` or with nothing pending count to `currentHP`; count rule and 800 ms calm from Global Constraints. A `land` for a target whose `hero.resurrected` is set counts from 0.
- [ ] **Step 2:** `getCardClasses` uses `shownHP <= 0` for `dead` and `current-turn` in impact mode; `canChoose` (L689-690) keeps the real `currentHP`.
- [ ] **Step 3:** Commit `feat: battle cards count health when the number lands`.

### Task 7: BattleFX sends numbers (placeholder look)

**Model:** Opus

**Files:**
- Modify: `frontend/src/components/BattleFX.tsx` — `play` (L194-376): the Off check (L196), the lock (L216-217), the target loop (L288-340).
- Modify: `frontend/src/battleAnimations.ts` — `BattleEvent` (L20-41) gains client-only `pace?: 'rushed'`.
- Update test: `frontend/src/components/BattleFX.test.tsx` only if a case breaks on the removed "+"/"!" text (none assert it today; check).

**Interfaces:**
- Consumes: `expectFlight`, `landFlight`, `takeNumberStart` (Task 2).
- Produces: `flyNumber(card: HTMLElement, key: string, amount: number, kind: ImpactKind, f: number, side: -1 | 0 | 1, onLand: () => void): void` inside BattleFX (Task 10 draws it).

- [ ] **Step 1:** Treat `document.hidden` like Off. With Off: no flights, nothing changes (HeroCard counts at once).
- [ ] **Step 2:** For each target with `delta !== 0`, call `expectFlight(t.key)` synchronously at the top of `play` (before the impact delay), so the card already waits when the state lands. Kind: `poisoned` → poison; `delta > 0` → heal; `ev.crit` → crit; else hit.
- [ ] **Step 3:** At impact, `flyNumber` with `Math.abs(t.delta)`, a side of 0 for the first number on a card and ±1 for any already flying, `f` = Fast factor when `ev.pace === 'rushed'`. Placeholder: a plain absolutely placed number that waits hang + 300 ms then calls `onLand`. `onLand` → `landFlight(key, id, t.hpAfter, kind)` and, if `t.died`, the fall animation (moved from L317-328, without its 250 ms delay).
- [ ] **Step 4:** When `ev.pace === 'rushed'`, skip `setLocked`. Remove `POISON_GREEN` uses for the number (the poison burst keeps its particles, recoloured to the poison token in Task 10).
- [ ] **Step 5:** Commit `feat: battle numbers land on the health (placeholder look)`.

### Task 8: Wiring in App

**Model:** Opus

**Files:**
- Modify: `frontend/src/App.tsx` — `createDiceGate` (L281); `attack-result` (L768-771) and `ability-result` (L790-808): `action: true`; every `event:` passes `pace` on (`attack-result`, `control-returned` L785-788, `ability-result`, `turn-ended` L815-816): `event: pace => battleEventBus.emit(pace.rushed ? { ...data.battleEvent, pace: 'rushed' } : data.battleEvent)`.

**Interfaces:**
- Consumes: Tasks 1, 2, 3, 5.

- [ ] **Step 1:** `createDiceGate({ currentGameId, keepUp: () => gameStateRef.current?.mode !== 'tutorial' })`; `bindDiceGate(diceGate)` once.
- [ ] **Step 2:** Tutorial: in the `attack-result` and `ability-result` handlers, when the game's mode is `'tutorial'` and `data.success`, after `diceGate.run(...)`: `diceGate.idle().then(() => whenAllLanded(4000)).then(() => socketService.tutorialContinue('anim'))`.
- [ ] **Step 3:** Commit `feat: wire rush, keep-up and the tutorial's anim hold`.

### Task 9: Dev screen for the numbers

**Model:** Opus

**Files:**
- Create: `frontend/src/components/ui/DevNumbers.tsx` (lazy, like `DevHack`, `DevScreens.tsx:26`).
- Modify: `frontend/src/components/ui/DevScreens.tsx` — case `numbers` next to `hack` (L917-918) and the name in the default list (L922).

**Interfaces:**
- `/#screens/numbers?case=hit|crit|miss|heal|poison|two|final|revive|rush&speed=normal|fast|off&vp=pc|ph`. Board as `DevHack.tsx` (`BattlePhase` with `playerId="me"`, heroes from `backend/heros.json`, Cleric/Ranger/Barbarian vs Paladin/Mech/Warlock).
- Drive a real `createDiceGate` (bound with `bindDiceGate`) with made-up game states whose `log` carries `LogEntry` rows with `roll` and `dice`/`sides` (`frontend/src/battle/log.ts:23-55`) and a matching `BattleEvent`, so the real dice, gate, numbers and cards play. `rush`: an attack, then 0.8 s later a simulated press (`rememberPress` for the next ability). `speed` sets `localStorage` through `setAnimSpeed` and restores it on unmount.
- `window.__numbers = { play(case), rush() }` for headless scripts; `vp` frames as `DEV_SURVIVAL_VP` (DevScreens L568).

- [ ] **Step 1:** Implement. **Step 2:** `npx tsc --noEmit` shows no new errors. Commit `feat: dev screen for battle numbers`.

## Part 2: the look (Fable)

Each Fable task builds to the mockups at 1280×720 and 640×360, checks `/#screens/numbers` with headless screenshots or short frame sequences (never a visible window), and runs `npx tsc --noEmit` and `npm run check:tokens` in `frontend/`. No test runs.

### Task 10: The flying number and the gem's reaction

**Model:** Fable

**Files:**
- Modify: `frontend/src/components/BattleFX.tsx` — the body of `flyNumber` (Task 7's placeholder), the crit board shake stays (L355-370).
- Modify: `frontend/src/styles/BattleFX.css` — `.battle-num` (kinds `hit`, `crit`, `heal`, `poison`), `.battle-num-wash`, `.battle-num-ring`, `.battle-num-spark`.
- Modify: `frontend/src/styles/HeroCard.css` — `.card-gem-hp.hp-down`, `.hp-up`, `.hp-bump`, with `@media (prefers-reduced-motion: reduce)` dropping the bump.
- Modify: `frontend/src/styles/tokens.css` — the eight `--num-*` tokens.

- [ ] **Step 1:** Port the flow mockup's `flyNumber` keyframes and the numbers mockup's CSS, with Global Constraints sizes, times and tokens; the wash goes on the card's `.card-art` box (a fixed-layer copy clipped to its rect), the spark and bump on `.card-gem-hp`. Read the gem's rect when the flight starts.
- [ ] **Step 2:** Headless frame sequences of `numbers?case=hit|crit|heal|poison|two` at both sizes. Commit `feat: the battle number's look`.

### Task 11: Rushed dice and the hand-off to the number

**Model:** Fable

**Files:**
- Modify: `frontend/src/battle/dice/diceRenderer.ts` — new `DiceStage.hurry(now: number): void` (every die still in the air: `dur = Math.min(dur, Math.max(1, now - t0 + 80))`, then `kick()`); throws made while rushed use `durMs * 0.12`. Fix the two lint errors: `prefer-const` (L57, `let groups`) and `no-this-alias` (L197, `const stage = this`).
- Modify: `frontend/src/battle/dice/playDice.ts` — `setDiceRush(true)` also calls `hurry` on every live stage; `playAmount` (L137-152): remove the chip (L146), wait 380 ms instead of 650 (L148), call `noteNumberStart(key, x, y)` with the viewport centre of the dice's rest spots before `leaveAll()`. `playAmount` gets the card key.
- Modify: `frontend/src/battle/dice/dice.css` — drop `.dice-chip-dmg` / `.dice-chip-heal` if nothing else uses them.

- [ ] **Step 1:** Implement. **Step 2:** Headless frame sequences of `numbers?case=rush` and `case=hit` showing dice → 380 ms → fade → slam where the dice were. Commit `feat: rushed dice and the hand-off to the number`.

## Part 3: review and going live (Opus)

### Task 12: Whole-branch review and the owner's review

**Model:** Opus · **Depends on:** Tasks 1-11

- [ ] **Step 1:** A fresh reviewer reads the spec and `git diff main...battle-numbers`: every goal and anti-goal, the Review Focus list, Global Constraints, non-battle cards unchanged (`grep -n "disableHPAnimations" frontend/src -r` callers untouched), no server change beyond Task 1. No test runs.
- [ ] **Step 2:** Fix findings; commit `fix: final review findings`.
- [ ] **Step 3:** Headless screenshots and frame sequences (Playwright `headless: true`, against `npm run dev` in `frontend/`) of every `numbers` case at Normal, Fast and Off, both sizes, saved under the session scratchpad. Never open a visible browser.
- [ ] **Step 4:** Put them in front of the owner with a note on the one server change (tutorial). Fix what he asks for and re-shoot. Nothing deploys until he says "go live".

### Task 13: Go live — only on the owner's word

**Model:** Opus · **Depends on:** Task 12 and the owner saying "go live". DO NOT START WITHOUT IT.

- [ ] **Step 1: Run the full suites:** `npm test` in `backend/`; `npm test`, `npm run lint`, `npm run check:tokens`, `npm run build` in `frontend/`. Expected: all pass (Task 11 fixed the two `diceRenderer.ts` lint errors main had). This repo has no Playwright suite; the browser-level check is the smoke script: start `cd backend && npx wrangler dev` in the background (dev configuration, never prod) and run `node scripts/smoke.mjs http://127.0.0.1:8787`; every line `ok`. Also run the new test files from Tasks 2-4 (they are part of `npm test`).
- [ ] **Step 2:** Fix every failure (find the cause; a test changes only when the spec says the old expectation is wrong), re-run until green, commit `fix: failures found before going live`.
- [ ] **Step 3:** Confirm nobody is playing (no active battles). From the repo root: `npm run deploy:server`.
- [ ] **Step 4:** Wait until the new server answers: repeat every 30 s `cd backend && npx wrangler deployments list` until the newest deployment is the one just made at 100%, then wait until 4 minutes have passed since the deploy. (The change has no HTTP-visible sign; during the gap an old page in a tutorial waits up to 15 s per action.)
- [ ] **Step 5:** At once: `npm run deploy:site`.
- [ ] **Step 6:** Verify the live site serves the new build: the script name in `curl -s https://heroscall.pages.dev/` (`/assets/index-*.js`) equals the one in `frontend/dist/index.html`.
- [ ] **Step 7:** Merge to main and push: `git switch main`, `git merge --no-ff battle-numbers`, `git push origin main`; report to the owner the commit, the deploy times, the site script name, and that no phone check, no real match and no live tutorial run have been made yet.
