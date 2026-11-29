# Survival Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the Survival screen on Draft's layout and replace Survival's payout with a paid run that pays coins and special packs at the end and XP after every battle.

**Architecture:** Server first: new economy constants and a special-pack roll, a paid-run flag stored with the run, and one settlement path that pays coins + packs at run end. Survival battles get battle XP through the same `database.updatePlayerXP` path other modes use, and stop paying first-win/streak. The site gets a new `components/survival/` folder (table, top bar, band, hand, foot, result banner, pop-ups) driven by one hook, `useSurvivalRun`, that owns the Survival socket messages; App stops showing the battle end screen for Survival.

**Tech Stack:** Node (Cloudflare Worker + Durable Object, SQLite via `database.js`), socket messages; React 19 + TypeScript + Vite; tests with `node --test` (backend) and vitest + jsdom (frontend).

**Spec:** `docs/superpowers/specs/2026-11-29-survival-redesign-design.md` (read it whole). Approved mockup: `docs/superpowers/specs/2026-11-29-survival-redesign-mockup.html` (open in a browser; layout, copy and motion come from it; the spec wins on conflict).

## Global Constraints

- Entry `SURVIVAL_ENTRY = 20` coins. Prize `SURVIVAL_PRIZE = {0:0, 1:5, 2:10, 3:20, 4:30, 5:45, 6:60, 7:80}`. `SURVIVAL_PACKS = {6:1, 7:2}`. No run XP.
- Battle XP in Survival = `battleXP(ending)`: win 10, loss 5, tie 10, quit_early 0. Level-up coins (20) still paid.
- No coins during a run: Survival matches pay no battle coins, no first-win, no streak, and neither advance nor reset the streak.
- A tie: no win, no loss, no hero used, team stays picked.
- Special pack: one holographic of an enabled hero the player lacks the holographic of (grant hero too if unowned); second pack excludes the first; if none left, 200 shards (`HOLO_CRAFT_PRICE`).
- Copy (exact): title "Survival"; way out "Return to lobby" (computer) / "Lobby" (phone); "Pick N more" / "Find battle" / "Cancel search" / "Searching…"; "Start run · (coin) 20" / "Need 20 coins"; "Prize by wins"; "Win 7 before you lose 3. You get back your 20 coins at 3 wins."; banners "Victory" + "Win N of 7", "Defeat" + "N lives left" / "1 life left", "Tie"; each banner shows "+N XP" and the XP bar, plus "Level N!" on a level-up; pop-ups "Abandon run?", "Run complete!", "Run over", buttons "Abandon run" / "Keep playing", "Open pack(s)", "Back to lobby", "New run · (coin) 20". Never write what a special pack holds on screen.
- Button spots: way out top-right, Filter just left of it, main button bottom centre (never moves), side arrows, Abandon bottom left.
- Card face: the live `HeroCard`; colours only from `frontend/src/styles/tokens.css`.
- Owner rules: no tests while building beyond each task's own; full backend + frontend suites only before go-live. Go live only on David's "go live": server first when nobody is playing, wait until the new server answers, then the site, then merge to main. Animations and drawing go to the Fable model; everything else Opus.

## Review Focus

1. **Paying twice:** two taps on Start run, or two tabs → one charge; the second gets "already in a run". (Task 3 test.)
2. **Run ends while the player is offline** (disconnect forfeit, or the opponent wins after they left): coins and packs are still granted and the pack opening plays at their next Survival or lobby visit. (Tasks 3 and 4 tests.)
3. **Runs in progress at go-live:** a stored run with any wins, losses or used heroes counts as paid and is never charged. (Task 2 test.)
4. **Short of coins:** under 20 coins, Start run is refused by the server and the button reads "Need 20 coins". (Tasks 3 and 6 tests.)
5. **Abandon at 0 wins:** pays nothing, clears the paid flag, the screen goes back to the prize ladder. (Task 3 test.)

---

### Task 1: Economy constants and the special-pack roll

**Files:**
- Modify: `backend/economy.js` (replace `SURVIVAL_PRIZE`, add `SURVIVAL_ENTRY`, `SURVIVAL_PACKS`, export them)
- Modify: `backend/packs.js` (add `rollSpecialPack`)
- Test: `backend/test/economy.test.js`, `backend/test/packs.test.js` (create if missing; else add to the existing packs test file)

**Interfaces:**
- Produces: `SURVIVAL_ENTRY: 20`, `SURVIVAL_PRIZE`, `SURVIVAL_PACKS` from `economy.js`.
- Produces: `rollSpecialPack({ heroes, owned, holo, exclude = [], random }) -> { card: { name, kind: 'holo'|'holo_upgrade', holo: true } | null, shards: number }` — `card` null and `shards: 200` when every enabled hero is already holographic (counting `exclude`).

- [ ] **Step 1: Write the failing tests**

```js
test('Survival economy tables', () => {
  assert.equal(SURVIVAL_ENTRY, 20);
  assert.deepEqual(SURVIVAL_PRIZE, { 0: 0, 1: 5, 2: 10, 3: 20, 4: 30, 5: 45, 6: 60, 7: 80 });
  assert.deepEqual(SURVIVAL_PACKS, { 6: 1, 7: 2 });
});
test('special pack gives a holographic the player lacks', () => {
  const heroes = [{ name: 'A' }, { name: 'B' }, { name: 'C', disabled: true }];
  const r = rollSpecialPack({ heroes, owned: ['A'], holo: ['A'], random: () => 0 });
  assert.deepEqual(r, { card: { name: 'B', kind: 'holo', holo: true }, shards: 0 });
});
test('special pack upgrades an owned hero', () => {
  const r = rollSpecialPack({ heroes: [{ name: 'A' }], owned: ['A'], holo: [], random: () => 0 });
  assert.equal(r.card.kind, 'holo_upgrade');
});
test('second pack skips the first pick; none left pays 200 shards', () => {
  const heroes = [{ name: 'A' }, { name: 'B' }];
  assert.equal(rollSpecialPack({ heroes, owned: [], holo: ['A'], exclude: ['B'], random: () => 0 }).card, null);
  assert.equal(rollSpecialPack({ heroes, owned: [], holo: ['A'], exclude: ['B'], random: () => 0 }).shards, 200);
});
```

- [ ] **Step 2:** `cd backend && node --test test/economy.test.js test/packs.test.js` → FAIL (not exported).
- [ ] **Step 3:** Implement. The pool is enabled heroes not in `holo` and not in `exclude`; pick `pool[Math.floor(random() * pool.length)]`. Keep a code comment saying this is the "non-common card" draw that later rarities extend.
- [ ] **Step 4:** Same command → PASS. Update `backend/test/rewards.test.js` "Survival run payouts" expectations only after Task 3 (leave it failing is not allowed: mark those cases `todo` with a pointer to Task 3 if they break here).
- [ ] **Step 5:** Commit `feat: Survival entry, prize table and special-pack roll`.

### Task 2: Store the paid run, perfect runs and unseen pack openings

**Files:**
- Modify: `backend/database.js` — `addColumn('users', 'survival_paid', 'INTEGER DEFAULT 0')`, `addColumn('users', 'survival_pack_reveal', "TEXT DEFAULT '[]'")`; add both to `getUserById` (L388) and the login SELECT (L302) and to the user objects built from them; change `updateSurvivalStats(uid, wins)` to return `{ newHighest, highestUpdated }` only (no XP table); add `setSurvivalPaid(uid, paid: boolean)`, `setSurvivalPackReveal(uid, cards: PackCard[])`, `takeSurvivalPackReveal(uid) -> PackCard[]` (reads then clears).
- Modify: test schemas in `backend/test/support/db.js` (and the hand-written schemas in `shards.test.js`, `progressdb.test.js` if they create `users`).
- Test: `backend/test/survivalStore.test.js` (create)

**Interfaces:**
- Produces: the four database functions above; `user.survival_paid` (boolean) and `user.survival_pack_reveal` (array) on `getUserById` results.
- Perfect runs use the existing counter: `database.addCounters(uid, { perfect_runs: 1 })`.

- [ ] **Step 1: Failing tests** — `setSurvivalPaid(uid, true)` then `getUserById(uid).survival_paid === true`; `setSurvivalPackReveal(uid, [card])` then `takeSurvivalPackReveal(uid)` deep-equals `[card]` and a second call returns `[]`; `updateSurvivalStats(uid, 5)` resolves `{ newHighest: 5, highestUpdated: true }` and does not change XP.
- [ ] **Step 2:** `node --test test/survivalStore.test.js` → FAIL.
- [ ] **Step 3:** Implement. Grandfathering: in `getSurvivalState` (Task 3) not here.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat: store paid Survival run, pack reveal; drop run XP`.

### Task 3: Run lifecycle on the server (start, results, settlement, abandon)

**Files:**
- Modify: `backend/gameManager.js` — `getSurvivalState` (L7879), `prepareSurvivalTeam` (L8733), `updateSurvivalWin` (L7917), `updateSurvivalLoss` (L7980), `resetSurvivalState` (L8047), `settleSurvivalRun` (L8092), `handleSurvivalRunEnd` (L8383); add `startSurvivalRun`.
- Modify: `backend/progress.js` `_recordBattle` — when `mode === 'survival'`: skip first-win and streak coins and do not touch the streak (`setWinStreak`); counters and quests unchanged.
- Test: `backend/test/rewards.test.js` (rewrite "Survival run payouts"), `backend/test/trust.test.js` (Survival team selection), `backend/test/progressflow.test.js` L194, `backend/test/progress.achievements.test.js` L203.

**Interfaces:**
- State shape everywhere: `{ wins, losses, usedHeroes, isActive, paid: boolean }`. `getSurvivalState` sets `paid = user.survival_paid || wins > 0 || losses > 0 || usedHeroes.length > 0` (grandfathered runs) and persists `survival_paid = 1` when it inferred it.
- `startSurvivalRun(playerId) -> { success: true, state } | { success: false, message: 'Already in a run.' | 'Need 20 coins.' | 'Log in to play Survival.' }` — serialised per user (reuse the `runExclusive` pattern from `shop.js`, or a per-user promise chain inside gameManager), charges `SURVIVAL_ENTRY` via `updateUserVictoryPoints(uid, -20)`, sets paid.
- `prepareSurvivalTeam` adds the check `state.paid` else `{ success: false, message: 'Start a run first.' }`.
- `settleSurvivalRun(playerId, wins) -> { wins, coins, packs: PackCard[], shards, newBalance, bestRun, perfectRuns, newBest: boolean }`: pays `SURVIVAL_PRIZE[wins]`, rolls `SURVIVAL_PACKS[wins] || 0` special packs (second excludes first) and grants each with `savePack(uid, { cost: 0, shards, addHeroes, addHolo })`, `updateSurvivalStats`, `addCounters({ perfect_runs: 1 })` at 7, `progress.recordSurvivalRun`, `progress.afterPack` per pack, stores the cards with `setSurvivalPackReveal`, clears paid. Never throws. Runs for every end: 7th win, 3rd loss, abandon (any wins, including 0 → nothing paid, paid cleared).
- `PackCard` = shop's card shape `{ name, kind, holo, hero }`; a 200-shard pack is `{ name: null, kind: 'shards', holo: false, hero: null }` with shards counted in `shards`.
- `updateSurvivalWin/Loss` return `{ ...state, runEnded, settlement? }` as today, with the new settlement.

- [ ] **Step 1: Failing tests** (each its own `test`):
  - start charges 20 once: balance 64 → `startSurvivalRun` twice in parallel → one `{success:true}`, one `'Already in a run.'`, balance 44.
  - start with 19 coins → `'Need 20 coins.'`, balance unchanged.
  - `prepareSurvivalTeam` without a paid run → `'Start a run first.'`.
  - grandfathered: a user row with `survival_wins = 2, survival_paid = 0` → `getSurvivalState().paid === true`, no charge.
  - 7 wins: settlement `coins 80`, `packs.length 2`, distinct names, both now in `holo_heroes`, `perfectRuns 1`, paid false, no XP change from the run.
  - 3rd loss at 6 wins: `coins 60`, one pack. 3rd loss at 3 wins: `coins 20`, no pack.
  - abandon at 0 wins: nothing paid, `paid` false. Abandon at 6 wins: 60 coins + 1 pack.
  - all holographics owned at 7 wins: `packs` are two `kind:'shards'` cards, `shards 400` added.
  - a Survival win pays no first-win/streak coins and leaves `win_streak` unchanged; a Random win afterwards still gets first-win.
- [ ] **Step 2:** `node --test test/rewards.test.js test/trust.test.js test/progressflow.test.js test/progress.achievements.test.js` → the new cases FAIL.
- [ ] **Step 3:** Implement as the Interfaces block says. Remove `SURVIVAL_PRIZE` use from `handleSurvivalRunEnd` (fold into `settleSurvivalRun`).
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat: paid Survival runs with coins and special packs at run end`.

### Task 4: Socket messages, ties and battle XP for Survival

**Files:**
- Modify: `backend/gameServer.js` — new `'start-survival-run'`; `checkSurvivalGameCompletion` (L1309) tie and win/loss branches; replace `emitSurvivalSettlement` (L1264) and remove `emitSurvivalBonuses` (L1282); `'reset-survival-state'` (L2629); new `'survival-packs-seen'`; send the stored reveal with `'survival-state-response'`.
- Modify: `frontend/src/types.ts` L479-482 to the new payloads (shared contract for Tasks 5-8).
- Test: `backend/test/gameServer.test.js` (L470, L504 rewritten), `backend/test/reconnect.test.js` L320.

**Interfaces (the contract the site uses):**
- `'start-survival-run'` → reply `'survival-state-update' { type: 'start', state }` or `'survival-start-failed' { message }`.
- `'survival-state-response' { state, packReveal: PackCard[] }`.
- `'survival-state-update' { type: 'win'|'loss'|'tie'|'start'|'reset', state, runEnded: boolean, settlement?: Settlement, xp?: { xpGained, newXP, newLevel, leveledUp } }`. `victoryPoints` is removed; the balance arrives by `'victory-points-update' { type: 'survival_prize', totalVictoryPoints, pointsAwarded }` (only when a run ends and pays, or on start with the charge as `type: 'survival_entry'`).
- `'survival-packs-seen'` → `takeSurvivalPackReveal(uid)`; no reply.
- Tie: no `updateSurvivalWin/Loss` for either player; emit `type: 'tie'` with unchanged state.
- Battle XP: for each Survival player (in sequence, awaited), `xpGain = battleXP(ending)` where ending comes from `endingFor` (tie → 'tie'), `database.updatePlayerXP(uid, xpGain)`; put the result in that player's `survival-state-update.xp` and also emit the usual `'xp-update'` so the lobby counters stay right. Do this after quest XP (keep L1318 order).
- Players still connected to a socket get the update; an offline player's settlement is still applied (Task 3) and their reveal waits in the DB.

- [ ] **Step 1: Failing tests:** a Survival tie leaves both states unchanged and sends `type 'tie'` with `xp.xpGained 10`; a win sends `xp.xpGained 10`, a loss 5, with no `'victory-points-update'` of type `survival_bonus`; a 7th win sends `runEnded true` with `settlement.packs.length 2` and a `survival_prize` balance update; a disconnect forfeit on the last life still settles and `getSurvivalState` + `'survival-state-response'` on reconnect carries `packReveal` with the cards; `'survival-packs-seen'` empties it.
- [ ] **Step 2:** `node --test test/gameServer.test.js test/reconnect.test.js` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** → PASS; then the whole backend once: `cd backend && npm test` → all pass (update `economy.sim.test.js` only if its Survival assumptions break; it does not model Survival today).
- [ ] **Step 5:** Commit `feat: Survival socket contract, ties, battle XP`.

### Task 5: Site run state: `useSurvivalRun` and socket calls

**Files:**
- Modify: `frontend/src/socketService.ts` — add `startSurvivalRun()`, `markSurvivalPacksSeen()`.
- Create: `frontend/src/survival/useSurvivalRun.ts`, `frontend/src/survival/survivalRules.ts`
- Test: `frontend/src/survival/useSurvivalRun.test.tsx`, `frontend/src/survival/survivalRules.test.ts`

**Interfaces:**
- `survivalRules.ts`: `PRIZE`, `PACKS`, `ENTRY` (copied from the spec, one source for the site); `livesLeft(losses) -> number`; `lifeWord(n) -> 'life'|'lives'`; `handList(heroes, { usedHeroes, showUsed, sort: 'name'|'hp'|'defense'|'accuracy'|'damage', query, favourites, favouritesFirst }) -> { hero, used: boolean }[]` (used last, unpickable).
- `useSurvivalRun(user) -> { state: SurvivalState | null, pending: SurvivalResult | null, packReveal: PackCard[], start(): void, startError: string | null, abandon(): void, ackResult(): void, ackPacks(): void }`. `SurvivalResult = { type: 'win'|'loss'|'tie', before: SurvivalState, after: SurvivalState, xp, runEnded, settlement? }` — `before` is the state the screen showed, so the animation can play from it. `ackPacks` calls `markSurvivalPacksSeen`.
- The hook is the only place that listens to `survival-state-response` / `survival-state-update` / `survival-start-failed`; App's two listeners at L1021/L1037 keep only their user-object sync.

- [ ] **Step 1: Failing tests:** `handList` puts favourites first, hides used heroes unless `showUsed`, sorts by each key; `lifeWord(1) === 'life'`; the hook turns a `'win'` update into `pending` with `before.wins === 3, after.wins === 4`, a `'tie'` into `pending.type 'tie'` with equal states, and exposes `packReveal` from `survival-state-response`.
- [ ] **Step 2:** `cd frontend && npx vitest run src/survival` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat: useSurvivalRun and Survival rules on the site`.

### Task 6: The Survival table (bar, band, hand, foot, filter)

**Files:**
- Create: `frontend/src/components/survival/SurvivalTable.tsx`, `SurvivalTopBar.tsx` (title, track, Filter, way out), `SurvivalBand.tsx` (team spots or prize ladder), `SurvivalHand.tsx` (row of cards + side arrows + dots; big card in focus layout), `SurvivalFoot.tsx` (main button, Searching…, Abandon), `frontend/src/styles/SurvivalTable.css`
- Modify: `frontend/src/components/SurvivalMode.tsx` — becomes a thin wrapper rendering `SurvivalTable` with `useSurvivalRun`; same props as today minus `rewardsData`.
- Reuse: `chooseLayout` / `useDraftLayout` sizing from `frontend/src/draft/` for table vs focus; `BinderFilter`-style panel (new `SurvivalFilter.tsx` if `BinderView` does not fit "Show used heroes" and "Favourites first"); binder arrow markup and icons (`BinderIcons.tsx`); `HeroCard` with `readable="press"` only in focus layout.
- Test: `frontend/src/components/survival/SurvivalTable.test.tsx`

**Interfaces:**
- `SurvivalTable` props: `{ user, run: ReturnType<typeof useSurvivalRun>, searching: boolean, onFindBattle(team: Hero[]): void, onCancelSearch(): void, onReturnToLobby(): void }`.
- Team selection is local state in `SurvivalTable`; it keeps the picked team after a loss or tie (Task 7 clears it after a win).

- [ ] **Step 1: Failing tests** (jsdom, `frontend/src/testing/dom.ts`): no paid run → prize ladder with 8 steps and button "Start run · 20"; with 19 coins → "Need 20 coins" and disabled; paid run, 1 picked → "Pick 2 more" disabled; 3 picked → "Find battle"; searching → the same button element (same DOM node) reads "Cancel search" and "Searching…" is present; way-out button text "Return to lobby" at 1280 wide and "Lobby" at 640; used heroes hidden until the Filter switch is on, then shown last with "Used" and not clickable.
- [ ] **Step 2:** `npx vitest run src/components/survival` → FAIL.
- [ ] **Step 3:** Implement to match the mockup at 1280×720, 844×390 and 640×360.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat: Survival table on Draft's layout`.

### Task 7 (Fable): Result banner, used-hero flight and pop-ups

**Files:**
- Create: `frontend/src/components/survival/SurvivalResult.tsx`, `SurvivalPopups.tsx` (Abandon, Run complete, Run over), CSS in `SurvivalTable.css`
- Modify: `PackOpening.tsx` — add optional prop `prize?: boolean` that hides "Buy another" and the price.
- Test: `frontend/src/components/survival/SurvivalResult.test.tsx`

**Interfaces:**
- `SurvivalResult` props: `{ result: SurvivalResult, onDone(): void }`; plays from `result.before` to `result.after` with the mockup's timeline (banner in, mark fills/cracks at ~700 ms, Used stamps ~1400 ms, flight ~2500 ms, counts ~3300 ms, banner out ~3600 ms, `onDone` ~3900 ms); tie: banner only. With reduced motion or animations off, jump to the end state and call `onDone` at once.
- Pop-ups use `run.state` + `result.settlement`: Abandon shows only payout boxes (coins, and the pack picture at 6 wins); Run complete / Run over show prize boxes and "New best run." when `settlement.newBest`. "Open pack(s)" renders `PackOpening` with `prize` and `result.cards = settlement.packs` (a `kind:'shards'` card shows as the shards line), then `ackPacks()`.
- A `packReveal` waiting at login opens the same `PackOpening` on the Survival screen or in the lobby, whichever is opened first (lobby: reuse `useLobbyReveals` queue).

- [ ] **Step 1: Failing tests:** win result ends with empty team spots and `onDone` called; loss result shows "1 life left" when `after.losses === 2` and keeps the team; tie shows "Tie" and "+10 XP" and no other text; Abandon pop-up has no sentence, only the boxes; Run complete at 7 shows two pack pictures and button "Open packs"; `PackOpening` with `prize` has no "Buy another".
- [ ] **Step 2:** `npx vitest run src/components/survival src/components/packs` → FAIL.
- [ ] **Step 3:** Implement; match the mockup's motion.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat: Survival result animation, pop-ups and prize pack opening`.

### Task 8: App wiring — no battle end screen in Survival

**Files:**
- Modify: `frontend/src/App.tsx` — the Survival return: replace the turn-ended-only 3 s `survivalReturnTimeoutRef` (L804-866) with one effect on `gameState.phase === 'ended' && isSurvivalMode` that returns to Survival after 1200 ms (whatever event ended the battle: attack, ability, surrender, tie, disconnect); drop the Survival use of `rewardsData` / `endRewards` and the `survival_bonus` branches (L1074, L1146); remove the legacy `.survival-info` block (L2105-2110).
- Modify: `frontend/src/components/BattlePhase.tsx` — `renderGameOverOverlay` returns null when `isSurvivalMode`.
- Modify: `frontend/src/app/battleRewards.ts` — remove `withSurvivalBonus` and its tests.
- Test: `frontend/src/components/BattlePhase.focus.test.tsx` or a new `BattlePhase.survival.test.tsx`; `frontend/src/app/battleRewards.test.ts`.

- [ ] **Step 1: Failing tests:** BattlePhase with `isSurvivalMode` and phase 'ended' renders no "Return to Survival" and no RewardsDisplay; a non-Survival ended battle still does.
- [ ] **Step 2:** `npx vitest run src/components/BattlePhase* src/app` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat: Survival battles go straight back to the table`.

### Task 9: Profile, dev screen and clean-up

**Files:**
- Modify: `backend/gameServer.js` `/api/player-stats/:userId` (L503) — add `perfect_runs` from `player_counters`.
- Modify: `frontend/src/components/ProfileModal.tsx` L259 — add "Perfect Survival Runs" next to "Highest Survival Run".
- Modify: `frontend/src/components/ui/DevScreens.tsx` — `case 'survival'`: `/#screens/survival?state=start|pick|ready|search|won|lost|tie|abandon|runwin|run6|runlost&vp=pc|ph` with canned data (stub sockets like DevShop stubs fetch); add to the default list (L631).
- Delete: `SurvivalTeamBuilder.tsx`, `SurvivalProgress.tsx`, `SurvivalUsedHeroes.tsx`, `SurvivalBattleTransition.tsx` (and its use in App L2195, go straight to battle), their CSS files, `styles/Survival.css` / `SurvivalMode.css` if unused; update `SurvivalMode.test.tsx`.
- Test: `ProfileModal` test for the new stat (create `ProfileModal.test.tsx` if none).

- [ ] **Step 1: Failing test:** profile shows "Perfect Survival Runs" with the API value.
- [ ] **Step 2:** `npx vitest run src/components/ProfileModal*` → FAIL.
- [ ] **Step 3:** Implement; delete the old files; `npx tsc --noEmit -p frontend` clean.
- [ ] **Step 4:** → PASS; headless screenshot each dev-screen state at 1280×720 and 640×360 (Edge `--headless=new`, never a visible window) and compare with the mockup.
- [ ] **Step 5:** Commit `feat: perfect runs on profile, Survival dev screen, old Survival screen removed`.

### Task 10: Whole-branch review and go-live (only on David's word)

- [ ] **Step 1:** Fresh reviewer over the whole branch against the spec; fix wave.
- [ ] **Step 2:** `cd backend && npm test` and `cd frontend && npm test` → all pass; `npm run build` in frontend succeeds.
- [ ] **Step 3:** Wait for David's "go live". Then deploy the server when nobody is playing, poll until the new server answers (a Survival state response carries `paid`), then deploy the site; tell players to refresh.
- [ ] **Step 4:** Merge `survival-redesign` into main and push.
