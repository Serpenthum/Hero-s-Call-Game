# Survival hero grid + drag to place: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Survival's paged hand with a scrolling hero grid (full cards on computers, tiny cards beside the big card on phones), centre the team, and let players drag heroes into, between and out of the three team spots.

**Architecture:** The table keeps its two layouts (`table` = computer, `focus` = phone). `SurvivalHand` (paged row) is replaced by `SurvivalGrid` (CSS grid that scrolls). Team changes go through pure functions in `survival/teamDrag.ts`; pointer handling lives in a hook `useTeamDrag`. In a paid run the band takes the left (counts + Abandon), centre (spots) and right (main button) and the foot row is dropped; before a run the ladder band and foot stay as they are.

**Tech Stack:** React 19 + TypeScript, Vite, Vitest + Testing Library, plain CSS (`styles/SurvivalTable.css`).

**Spec:** `docs/superpowers/specs/2026-12-16-survival-grid-design.md`

## Global Constraints

- Cards are the game's `HeroCard` only: computer grid = full card (`readable="none"`, `minTextPx={READ_TEXT_MIN_PX}`), phone grid and team spots = `tiny`, phone left = full card. No new card look.
- No pop-up, no Add/Remove buttons, no helper sentences on screen.
- Tap/click on a grid card: phone shows it big on the left; both add it to the first free spot or take it off if on the team (today's `tap`). Used heroes can't be picked or dragged.
- Touch on a grid card lifts after holding 300 ms (a move of more than 8 px before then is a scroll); team spots lift at once.
- Toggle text: computer "Show used heroes (N)" / "Hide used heroes (N)"; phone "Used (N)". Banner text "Used".
- Grid order: favourites first, then A–Z; used heroes (when shown) in their normal place.
- **Tests:** write/update the tests below, but do not run any test until David picks which to run (standing rule). Type check (`npx tsc --noEmit -p .`), lint and build may run any time.

## Review Focus

- A drag that ends outside the frame, or is cancelled by the browser (pointercancel), must leave the team unchanged and remove the floating card.
- A drag started while searching for a battle cancels the search, like a tap.
- While a battle result plays (`pending`), the band's spots are not draggable (spent/kept animations own them).
- Taps must still work for keyboard users: team spots keep Enter/Space to take off; grid cards stay buttons via HeroCard `isSelectable`.
- A phone long-press on a grid card must not open the old card reader or the browser's image menu.

---

### Task 1: Team moves as pure functions

**Files:**
- Create: `frontend/src/survival/teamDrag.ts`
- Test: `frontend/src/survival/teamDrag.test.ts`

**Interfaces:**
- Produces: `type DragFrom = { kind: 'grid' } | { kind: 'slot'; index: number }`, `type DropOn = { kind: 'slot'; index: number } | { kind: 'grid' } | { kind: 'none' }`, `moveHero(team: string[], name: string, from: DragFrom, to: DropOn): string[]` (team ≤ 3 names, no gaps).

- [ ] **Step 1: Write the tests** (`teamDrag.test.ts`), team `['A','B']` unless said:
  - grid → empty spot 2 (index 2): `['A','B','C']`; grid → empty spot index 2 when team is `['A']`: `['A','C']` (no gaps).
  - grid → occupied spot 0: `['C','B']` (A goes back).
  - grid → spot holding the same hero (`'B'` onto index 1): unchanged.
  - grid hero already on team (`'A'` onto index 1): `['B','A']`.
  - slot 0 → slot 1: `['B','A']`; slot 1 → empty index 2: `['A','B']` (stays last).
  - slot 0 → grid: `['B']`; anything → none: unchanged; full team `['A','B','C']`, grid `'D'` → index 1: `['A','D','C']`.
- [ ] **Step 2: Implement `moveHero`** — returns a new array; never more than 3; never mutates.
- [ ] **Step 3: Type check** `cd frontend && npx tsc --noEmit -p .` → no errors.
- [ ] **Step 4: Commit** `feat(survival): team moves for drag and drop`

### Task 2: Hand list and sizes

**Files:**
- Modify: `frontend/src/survival/survivalRules.ts` (HandOptions, handList)
- Modify: `frontend/src/survival/useSurvivalLayout.ts`
- Test: `frontend/src/survival/survivalRules.test.ts`, `frontend/src/survival/useSurvivalLayout.test.ts`

**Interfaces:**
- Produces: `HandOptions = { usedHeroes: string[]; showUsed: boolean; favourites: string[] }` (sort/query/favouritesFirst removed; favourites always first). `handList` keeps used heroes in sorted place when `showUsed`.
- Produces: `SurvivalLayout = { layout: 'table'|'focus'; gridCard: number; cols: number; slot: number; bigCard: number }` (`per`, `handCard` removed).

- [ ] **Step 1: Update tests.** survivalRules: drop the sort and query tests; "favourites first, then A–Z"; "used hidden unless showUsed, then in A–Z place, marked used". useSurvivalLayout: `computeSurvivalLayout(1280,720)` → `{ layout:'table', cols:6, gridCard: ≥190, slot:92 }`; `(844,390)` → `layout:'focus'`, `gridCard` 80–90, `bigCard` unchanged from today (keep the existing big-card test).
- [ ] **Step 2: Implement.** Table: grid width = `w - 2*14` (padding) minus 10 px scrollbar, gap 14; `cols = max(1, floor((W+gap)/(190+gap)))`, `gridCard = min(260, floor((W-(cols-1)*gap)/cols))`. Focus: `gridCard = clamp(round(h*0.22), 70, 110)`, cols computed the same way over the right column (`w - bigCard - bigPad`, padding 10, gap 8). Keep `chooseLayout`, `slot`, `bigCard` rules.
- [ ] **Step 3: Type check** (callers will break until Task 4 — fix only these two files now; note errors in SurvivalTable are expected).
- [ ] **Step 4: Commit** `feat(survival): one sorted hero list and grid sizes`

### Task 3: Drag hook

**Files:**
- Create: `frontend/src/survival/useTeamDrag.ts`

**Interfaces:**
- Consumes: `DragFrom`, `DropOn`, `moveHero` (Task 1).
- Produces: `useTeamDrag(opts: { root: RefObject<HTMLElement>; enabled: boolean; onMove(name: string, from: DragFrom, to: DropOn): void; ghostCard(name: string): ReactNode }): { bind(name: string, from: DragFrom): { onPointerDown(e: React.PointerEvent): void }; dragging: string | null; over: number | null; ghost: ReactNode | null }`.

- [ ] **Step 1: Implement.** Pointer down records start; touch on `kind:'grid'` waits 300 ms (`createLongPress` from `cards/useLongPress.ts`, moveTolerancePx 8 → movement first = no drag); mouse/pen and slots start after 8 px of movement. While dragging: window pointermove updates the ghost position (portal to `document.body`, `position:fixed`, `pointer-events:none`) and `over` from `document.elementFromPoint(...).closest('[data-slot]')`; a non-passive `touchmove` listener on `root` calls `preventDefault` while dragging. Pointer up: drop target = `[data-slot]` → slot index, inside `.sv-grid` → grid, else none; call `onMove`; a pointer up without a drag returns without calling (the card's own onClick handles taps). pointercancel / Escape: clear, no move. After a real drag, swallow the next click (capture listener once) so the drop doesn't also tap.
- [ ] **Step 2: Type check.** **Step 3: Commit** `feat(survival): drag hook for the team spots`

### Task 4: Grid, band, bar, table wiring

**Files:**
- Create: `frontend/src/components/survival/SurvivalGrid.tsx`
- Delete: `frontend/src/components/survival/SurvivalHand.tsx`, `frontend/src/components/survival/SurvivalFilter.tsx`
- Modify: `SurvivalBand.tsx`, `SurvivalFoot.tsx`, `SurvivalTopBar.tsx`, `SurvivalTable.tsx`, `frontend/src/styles/SurvivalTable.css`
- Test: `frontend/src/components/survival/SurvivalTable.test.tsx`

**Interfaces:**
- `SurvivalGrid` props: `{ layout; cards: HandEntry[]; team: string[]; peek: string|null; canPick: boolean; favourites; onTap(hero); drag: ReturnType<typeof useTeamDrag>; error?: string|null }`. Each cell `.sv-gcard` (`--picked`, `--used`, `--peek`, `--dragging`), `data-name`, team number badge `.sv-pick-no`, used banner `.sv-used-band` "Used". Card: `tiny` in focus, full in table.
- `SurvivalBand` in a paid run gets `side: ReactNode` (left: counts with existing `.sv-n-left`/`.sv-n-used` + Abandon) and `act: ReactNode` (right: main button), spots centred; each filled spot gets `data-slot={i}` and `drag.bind`; empty spots get `data-slot={i}`; `over` spot gets `.sv-tslot--over`. Spots are not draggable while `fx` is set.
- `SurvivalFoot` exports `SurvivalAct` (the main button + note + Searching…/wallet, today's `.sv-act-wrap`) and keeps the foot for `mode !== 'run'` only.
- `SurvivalTopBar` prop `filter` becomes `usedToggle: ReactNode`; the toggle is a `button.sv-bar-btn.sv-used-btn` with `aria-pressed`.

- [ ] **Step 1: Update SurvivalTable tests:** remove "pages the hand…"; replace the used-heroes test with "hides used heroes until Show used heroes (N), then shows them in A–Z place with a Used banner, not pickable"; "Abandon run" test finds it in the band; add "moveHero via drag: dropping a grid card on spot 1 puts it there" using `fireEvent.pointerDown/Move/Up` with `elementFromPoint` stubbed to the spot; add "in the big-card layout tapping a card shows it big and adds it".
- [ ] **Step 2: Build SurvivalGrid, change Band/Foot/TopBar, wire SurvivalTable** (view state becomes `showUsed: boolean`; paging state, `SurvivalFilter`, `DEFAULT_VIEW` go; `useTeamDrag({ enabled: paid && !pending, onMove: (n,f,t) => changeTeam(team => moveHero(team, n, f, t)) })`; a used hero dropped/tapped is ignored).
- [ ] **Step 3: CSS.** `.sv-grid` = flex:1, `overflow-y:auto`, `display:grid; grid-template-columns: repeat(var(--sv-cols), var(--sv-grid-w)); justify-content:center; gap`; cells sized `--sv-grid-w` × ·391/260 with `--hero-card-scale`; `touch-action: pan-y` on grid cells, `none` on spots; `user-select:none`, `-webkit-touch-callout:none`, images `-webkit-user-drag:none`. Band in a run: `grid-template-columns: 1fr auto 1fr`. Used: grey like today's `.sv-hcard--used` plus the red diagonal banner from the mockup. Remove hand/pager/arrow/filter-panel rules.
- [ ] **Step 4: Type check, lint, build** (`npx tsc --noEmit -p .`, `npm run lint`, `npm run build`) → clean.
- [ ] **Step 5: Look at it headless** (never a visible browser): `vite` + `/#screens/survival?state=pick` and `state=start`, `won`, `search` at 1280×720, 1366×768, 844×390, 640×360; drag grid→spot, spot↔spot, spot→grid; screenshot each.
- [ ] **Step 6: Commit** `feat(survival): hero grid, centred team, drag to place, Used toggle`

### Task 5: Before going live

- [ ] Ask David which tests to run (suggest: `npx vitest run src/survival src/components/survival` ≈ 20 s; full frontend `npx vitest run` ≈ 1–2 min). Run only what he picks; fix failures.
- [ ] Whole-branch review by a fresh reviewer.
- [ ] Ask David before merging to main and deploying the site.
