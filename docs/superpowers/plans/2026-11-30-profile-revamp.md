# Profile Revamp Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redraw the profile, picture chooser, Settings and How to play in one shared window frame to the approved mockup, take "Perfect Survival Runs" out of everything a player reads, rewrite the rules short and true, and add the "Win 7 in a Survival run" achievement (1 / 5 / 10 times, 300 / 600 / 1,000 shards).

**Architecture:** Server first: the new achievement is one data line in `backend/progressData.js` with its own reward list and reveal strength (read by `achievementShards` and `achievementReveal`, no special case), and the existing `perfect_runs` counter feeds it through `_checkLive`; `/api/player-stats` and the Survival settlement stop sending perfect runs. Then the site's data: the rules text as one truth-checked data file, the profile's numbers as pure functions plus one hook, and dev screens with canned replies. Last the look: a shared `GameWindow` frame and the four windows' markup and CSS, built to the mockup from `tokens.css` only. The four windows stay wired as today (opened from the lobby; closing Settings or How to play returns to the profile).

**Tech Stack:** Node (Cloudflare Worker + Durable Object, SQLite via `backend/database.js`); React + TypeScript + Vite; unit tests with `node --test` (backend) and vitest + jsdom (frontend), run only in the go-live task.

**Spec:** `docs/superpowers/specs/2026-11-30-profile-revamp-design.md` (read it whole; the owner approved every rule, including those marked "(my call)"). Approved mockup: `docs/superpowers/specs/2026-11-30-profile-revamp-mockup.html` (layout, copy and CSS values come from it; its colours are written as hex and `rgb()`, the build uses `tokens.css` names; the spec wins on conflict).

## Global Constraints

- Owner rules: no tests while working and no test runs inside tasks; the full backend and frontend suites run once, in Task 11. Tasks only update or delete existing tests that name removed things. Go live only on David's "go live": server first when nobody is playing, wait until the new server answers, then the site, then merge to main.
- Models: drawing and animation (the four windows' markup and CSS) on **Fable**; everything else (server, data, wiring, truth check, reviews) on **Opus**.
- Headless only: every browser check and screenshot runs headless (Playwright `chromium.launch({ headless: true })`, as `frontend/scripts/audit-binder.mjs` does). Never open a visible browser window on the owner's screen.
- Colours only from `frontend/src/styles/tokens.css` (`npm run check:tokens` must pass). Mockup `rgb()` values map to tokens with `color-mix`, e.g. `rgb(0 0 0 / .4)` → `color-mix(in srgb, var(--card-black) 40%, transparent)`, `rgb(11 19 17 / .78)` → `color-mix(in srgb, var(--felt-deep) 78%, transparent)`, `rgb(246 207 87 / .25)` → `color-mix(in srgb, var(--fav-gold) 25%, transparent)`.
- Sizes: computer 1280×720 (no scrolling on any of the four windows); phone sideways 640×360 and 844×390 (nothing clipped; only Settings may scroll on a phone). Phone rule in CSS and JS: `(max-height: 500px)` (the binder's, `frontend/src/styles/BinderBook.css:1532`).
- Window frame: walnut panel (`--walnut`), 2px `--brass-hi` border, radius 18px (12px phone); header 64px (38px phone), grid `1fr auto 1fr`, title centred in `--font-display` 32px (20px phone) `--brass-hi`; optional buttons top left; `CloseButton` top right; clicking the backdrop closes (all four windows).
- Copy (exact): window titles "Profile", "Choose your picture", "Settings", "How to play"; profile buttons "How to play", "Settings" (icon plus words, on phones too); "Change picture"; labels "Record", "Collection", "Most played"; tiles "Wins", "Losses", "Win rate", "Best Survival run" (phone "Best Survival"); collection rows "Heroes", "Holographics", "Enchanted", "Achievements" with "N of M"; "Played N times" (phone "N times"); empty most played "Play a battle to see your most played heroes."; chooser foot "Tap a hero you own. New heroes show up here when you get them."; Settings groups "Battle", "Sound", rows "Battle animations", "Auto end turn", "Holographic shine", "Sound effects", "Music", "Connection", strip "Credits"; Survival pop-up "Seven wins!".
- Reserved spots (title under the name, "This season" box) are **not drawn** in the live game: the layout leaves their room, but no dashed box and no "coming soon" text appear.
- Achievement: id `g_seven_wins`, text "Win 7 in a Survival run", steps `[1, 5, 10]`, measure `perfect_runs`, shards `[300, 600, 1000]`, strength `'hard'`, placed straight after `g_best_survival`.

## Review Focus

1. **A player who already has 7-win runs** is paid every reached step, once each, the next time they finish a battle, open a pack or craft (via `_checkLive`), with the hard reveal in the lobby; nothing at login. (Task 1 note; Task 10 reviewer checks `markAchievementSteps` compare-and-set covers it.)
2. **A first 7-win run** pays "Best Survival run" step 3 (40) and the new step 1 (300) in the same settlement, because `addCounters({ perfect_runs: 1 })` (`backend/gameManager.js:8747`) runs before `progress.recordSurvivalRun` (`:8752`), whose `_checkLive` pays both; the reveal waits for the lobby and never interrupts the Survival screen. (Task 2 keeps the order; Task 10 checks.)
3. **The achievements request fails or 404s** (an old server during the deploy gap, no network): the profile still opens with Record and Most played; Collection rows show "–" and empty bars. (Task 4 rule; dev screen `profile?case=offline`, Task 5.)
4. **A new player:** no games → "0%", Best Survival run 0 with seven empty dots, the empty most-played line; one hero played → just that hero, large. (Dev screens `profile?case=new` and `case=one`.)
5. **Long names and many heroes:** a 20-character username fits the name line on both sizes without pushing the layout; 40+ owned heroes page in the chooser with arrows and dots and the page holding the current picture opens first. (Dev screens `profile?name=long`, `picture?owned=all`.)

---

## Part 1: server and data (Opus)

### Task 1: The 7-win achievement as data

**Model:** Opus

**Files:**
- Modify: `backend/progressData.js` — the `general` helper (L41-42) takes an optional fifth-argument options object; new line after `g_best_survival` (L49); `achievementShards` (L139-141).
- Modify: `backend/progress.js` — `achievementReveal` (L553-567): reveal strength.
- Update tests (counts only): `backend/test/progressData.test.js` L30-42, `backend/test/gameServer.test.js` L1094-1097, `backend/test/progress.achievements.test.js` L424-427, `backend/test/looks.test.js` L331.
- Modify: `frontend/src/components/ui/DevScreens.tsx` — dev book line after `g_best_survival` (L122).

**Interfaces:**
- Produces: `general(id, text, steps, measure, unit = null, { shards, strength } = {})`; a career achievement may carry `shards: number[]` (one per step) and `strength: 'normal' | 'hard' | 'very_hard'`.
- Produces: `achievementShards(a, stepIndex)` → `a.kind === 'career' ? (a.shards || CAREER_SHARDS)[stepIndex] : FEAT_SHARDS[a.kind]`.
- Produces: in `achievementReveal`, `strength: career ? (a.strength || 'normal') : a.kind`. The site already draws `'hard'` with the "Hard feat" kicker (`frontend/src/components/lobby/AchievementReveal.tsx:189`); no site change.

- [ ] **Step 1:** Extend `general` and add the line, with no unit (a unit would make the step label read "1 times"):

```js
general('g_seven_wins', 'Win 7 in a Survival run', [1, 5, 10], 'perfect_runs', null,
  { shards: [300, 600, 1000], strength: 'hard' }),
```

  `perfect_runs` is already a `player_counters` row (written by `settleSurvivalRun`), so `_measures` (`backend/progress.js:365`) reads it through `...counters` and `_payReachedSteps` (L395) pays it with every other career. Do **not** add it to `BACKFILL_IDS` (L66): existing players are paid by `_checkLive` after their next battle, pack, craft or run, never at login (spec, "Existing players").
- [ ] **Step 2:** Change `achievementShards` and `achievementReveal` as in Interfaces. `getAchievements` (L417) already uses `achievementShards`, so the book shows 300 / 600 / 1,000 as the next step's pay.
- [ ] **Step 3:** Update the count expectations: general 22 → 23, `ACHIEVEMENTS.length` 70 → 71, `stepsTotal` 179 → 182, all shards 5,540 → 7,440, general 71 steps / 2,120 shards → 74 / 4,020 (rename the test titles to match).
- [ ] **Step 4:** In the dev book (`devAchievementBook`, DevScreens L117), add the line after `g_best_survival` with its own pay: give `devCareer` an optional last parameter `pay = DEV_CAREER_PAY` and pass `[300, 600, 1000]`, value 2.
- [ ] **Step 5:** Commit `feat: Win 7 in a Survival run achievement (300 / 600 / 1,000 shards)`.

### Task 2: Perfect runs leave what players read

**Model:** Opus

**Files:**
- Modify: `backend/gameManager.js` `settleSurvivalRun` (L8683-8758): drop `perfectRuns` from the settlement (L8685) and the "perfect runs" read step (L8748-8750); **keep** the counter step at L8747 and keep it before `recordSurvivalRun` (L8752). Update the JSDoc lines L8676-8682.
- Modify: `backend/gameServer.js` `/api/player-stats/:userId` (L517-534): answer `stats` only (drop the `getCounters` call and `perfect_runs`).
- Modify: `frontend/src/types.ts` `SurvivalSettlement` (L451-461): remove `perfectRuns` and "the perfect-run count" from its comment.
- Modify: `frontend/src/components/survival/SurvivalPopups.tsx` — L102 and L110: the 7-win line is exactly `Seven wins!`; delete `ordinal` (L80) if nothing else uses it.
- Modify: `frontend/src/components/ui/DevScreens.tsx` L595-596: `settled(...)` loses its `perfectRuns` parameter (and every call).
- Modify: `frontend/src/components/ProfileModal.tsx`: remove `perfect_runs?` (L32) and the tile (L263-266). (Task 6 rebuilds the rest.)
- Update tests: `backend/test/survivalStore.test.js` L83-108 (the describe becomes "`/api/player-stats` no longer sends perfect runs": one case, `body.stats.perfect_runs === undefined`; keep L75-80, the counter still counts); `backend/test/rewards.test.js` L96 and L128 (delete the `perfectRuns` assertions; keep L109 and L298, the counter); `backend/test/gameServer.test.js` L750 stays; `frontend/src/components/survival/SurvivalPopups.test.tsx` L15 and L68 (expect `'Seven wins!'`); `SurvivalResult.test.tsx` L26, L431 and `frontend/src/survival/useSurvivalRun.test.tsx` L85, L98 (drop `perfectRuns` from the canned settlements); `frontend/src/components/ProfileModal.test.tsx` — delete the two "Perfect Survival Runs" cases (Task 6 replaces the file).

**Interfaces:**
- Produces: `settleSurvivalRun` resolves `{ wins, coins, packs, shards, newBalance, bestRun, newBest }`.
- Deploy gap: an old page on the new server reads `perfectRuns ?? 0` and `perfect_runs || 0`, so it shows "Seven wins!" and a 0 tile for the few minutes until the site deploys. A new page on the old server ignores the extra fields.

- [ ] **Step 1:** Server changes as listed.
- [ ] **Step 2:** Site changes as listed; `cd frontend && npx tsc --noEmit` clean.
- [ ] **Step 3:** Test file updates as listed (edit only; no runs).
- [ ] **Step 4:** Commit `feat: perfect runs feed the achievement only`.

### Task 3: Rules text, truth-checked

**Model:** Opus

**Files:**
- Create: `frontend/src/rules/howToPlayText.ts` — the rules as data, the only source the How to play window reads.
- Read (do not change): `backend/gameManager.js`, `backend/utils.js`, `backend/economy.js`, `backend/gameServer.js`, and the card texts the rules name.

**Interfaces:**
- Produces:
  ```ts
  export interface RuleBox { id: 'win' | 'turn' | 'attack' | 'abilities' | 'words' | 'modes'; title: string;
    paragraphs?: RichText[]; terms?: { term: string; text: string }[] }
  export type RichText = (string | { bold: string })[];   // the mockup's <b> words
  export const RULE_BOXES: RuleBox[];                     // six boxes, in the spec's order
  export const PHONE_PAGES: RuleBox['id'][][];            // [['win','turn','attack','abilities'], ['words','modes']]
  ```
  Page 1 shows Win and Your turn in one box (the mockup's phone board), so it is four ids drawn as three boxes; page 2 is two boxes unless a correction needs a third.

- [ ] **Step 1:** Copy the spec's text (section "How to play") into `RULE_BOXES`, with the mockup's bold words.
- [ ] **Step 2: The truth check.** For every sentence, find the server code that makes it true and note file:line. Fix the sentence, never the game, where they differ; a correction adds a sentence only if the line would otherwise be false. Settle at least the spec's open points:
  - "Reach the target's Defense": `backend/gameManager.js:2732` is `attackRoll.total >= calculateEffectiveDefense(target)` (equal hits). Check abilities that roll to hit use the same comparison.
  - "attack once and use its ability once, in any order": the `hasUsedAttack` / `hasUsedAbility` flags (e.g. L2670, L2807) and the ability path; check nothing blocks an attack after the ability or the reverse, and how Monk's own tracking (L2804) fits "once".
  - "Rolling a 20 … full damage, no roll": `calculateDamage` crit branch (`backend/utils.js:146-153`) is max dice plus modifier; check the ability crit paths and any hero whose crit differs; check Ace's roll-of-1 crit (L2723) does not make the sentence false (the sentence says what a 20 does, not that only a 20 crits).
  - "If you go first, your first hero can't use its ability on turn 1": find the check.
  - Each "Words on cards" line against its status handling (Taunt targeting, Poison timing "end of its turn", Silence, Disarm, Stun).
  - Modes: Random teams; Draft "Ban one hero, then pick three"; Survival `SURVIVAL_ENTRY` 20 (`backend/economy.js`), 7 wins before 3 losses, winning heroes used up for the run; Friends "Draft battle" (`backend/gameServer.js:1133` says challenges are draft games).
- [ ] **Step 3:** Write the result into the task report for the owner: a list of every sentence changed (old → new, with the file:line that decided it), and "no change" for the rest. If nothing changed, say so. This list goes to the owner before go-live (Task 10).
- [ ] **Step 4:** Commit `feat: How to play text, checked against the server`.

## Part 2: wiring (Opus)

### Task 4: Profile numbers and the chooser's pages

**Model:** Opus

**Files:**
- Create: `frontend/src/profile/profileRules.ts` (pure functions)
- Create: `frontend/src/profile/useProfileData.ts` (the one hook the profile reads)

**Interfaces (Produces, used by Tasks 5-7):**
- `winRate(wins: number, losses: number) -> string` — whole percent, `"0%"` with no games.
- `mostPlayed(usage: Record<string, number>, heroes: Hero[], n = 3) -> { hero: Hero; times: number }[]` — most used first, ties by name (`localeCompare`), only names found in `heroes` and with `times > 0`.
- `CollectionRow = { key: 'heroes' | 'holo' | 'enchanted' | 'achievements'; label: string; have: number | null; of: number | null }`.
- `collectionRows(view: AchievementsView | null, heroes: Hero[]) -> CollectionRow[]` — four rows in the spec's order. `of` for the first three = enabled heroes (`heroes.filter(h => !h.disabled).length`); `have` = the `value` of `g_heroes`, `g_holo`, `g_enchanted` in `view.tabs.general`; Achievements = `view.stepsDone` of `view.stepsTotal` (steps, the owner's call). With `view` null every `have` and `of` is null (drawn "–", empty bar).
- `pictureChoices(heroes: Hero[], owned: string[], current: string) -> Hero[]` — owned, not disabled, name order; the current picture is always included (Sorcerer is owned by everyone, but an old account's icon may be a hero no longer owned or enabled).
- `chooserGrid(width: number, height: number, cell: { pic: number; label: number; gapX: number; gapY: number }, maxCols = 8) -> { cols: number; rows: number; perPage: number }` — `cols = min(maxCols, floor((width + gapX) / (pic + gapX)))`, `rows = floor((height + gapY) / (pic + label + gapY))`, each at least 1. Computer cell: `pic 92`, gapX 12, gapY 14 (gives 8 × 3 in the mockup's 960×620 window); phone: `pic 56` (the owner's floor, names kept).
- `startPage(choices: Hero[], current: string, perPage: number) -> number` — the page holding the current picture.
- `useProfileData(user: { id: number }, heroes: Hero[], isOpen: boolean) -> { stats: PlayerStats | null; loading: boolean; collection: CollectionRow[]; mostPlayed: { hero: Hero; times: number }[]; level: { level: number; xp: number; needed: number } | null; saveIcon(name: string): Promise<boolean> }` — fetches `/api/player-stats/:id` on open (as ProfileModal L94-115 does today) and the book with `useAchievements(isOpen)` (`frontend/src/components/binder/useAchievements.ts`; a 404 or failure leaves `view` null). `needed` = `xpNeededForLevel(level)` from `frontend/src/components/XPBar.tsx:14`. `PlayerStats` moves here from `ProfileModal.tsx` L22-34, without `perfect_runs` and `favorite_hero` stays optional and unused.

- [ ] **Step 1:** Write `profileRules.ts` as specified.
- [ ] **Step 2:** Write `useProfileData.ts`; the icon save (`/api/update-profile-icon`, ProfileModal L117-139) moves into the hook as `saveIcon` and only accepts names in `pictureChoices`.
- [ ] **Step 3:** `npx tsc --noEmit` clean. Commit `feat: profile numbers, most played and chooser paging`.

### Task 5: Dev screens for the four windows

**Model:** Opus

**Files:**
- Modify: `frontend/src/components/ui/DevScreens.tsx` — new `DevProfile` component and cases `profile`, `picture`; `settings` and `how-to-play` (L766-769) gain the `vp` frame; add all to the default list (L807).
- Modify: `frontend/src/components/ProfileModal.tsx` — optional prop `startWithChooser?: boolean` (dev only, opens the chooser at once).

**Interfaces:**
- `/#screens/profile?case=full|new|one|offline&name=long&vp=pc|ph` and `/#screens/picture?owned=12|40|all&vp=pc|ph`; `/#screens/settings?vp=pc|ph`; `/#screens/how-to-play?vp=pc|ph&page=1|2`.
- Frame: reuse `DEV_SURVIVAL_VP` (L565) — a fixed 1280×720 or 640×360 box; without `vp` the window fills the browser.
- Canned replies (override `window.fetch` and restore it on unmount, as `DevSurvival` L579-624 does): `/api/heroes` from `backend/heros.json` (enabled only); `/api/player-stats/1` — full: 128 wins, 97 losses, level 14 at 340 XP, best run 5, usage Monk 86 / Reaper 71 / Ranger 64 / five others lower; new: all zero, empty usage; one: 1 win, usage `{ Monk: 1 }`; `/api/achievements` — `devAchievementBook()` (L117) with `g_heroes`, `g_holo`, `g_enchanted` values set to the mockup's 61 / 12 / 3, or a 404 for `offline`; `/api/update-profile-icon` → `{ success: true }`. `owned`: 12 heroes, 40, or every enabled hero; current picture Sorcerer. `name=long`: username `Thunderclapperoo1234` (20 characters).

- [ ] **Step 1:** Implement the cases; `how-to-play` with `page=2` opens the phone pages on page 2 (pass an `initialPage` prop, added in Task 9; until then ignore it).
- [ ] **Step 2:** `npx tsc --noEmit` clean. Commit `feat: dev screens for profile, picture chooser, settings and rules`.

## Part 3: the look (Fable)

Each Fable task builds markup and CSS to the mockup at 1280×720, 640×360 and 844×390 using the Opus tasks' data, checks its dev screens with headless screenshots (never a visible window), and runs `npx tsc --noEmit` and `npm run check:tokens` in `frontend/`. No test runs.

### Task 6: The shared window frame and the profile

**Model:** Fable

**Files:**
- Create: `frontend/src/components/ui/GameWindow.tsx`, `frontend/src/styles/GameWindow.css`
- Rewrite: `frontend/src/components/ProfileModal.tsx` markup (keep its props; drop `HeroCard`, `useCardGrid`, the `ResizeObserver` icon fitter L51-92, "Quick Stats", "Favorite Hero", the "ranked games" line and the "Change icon" button), `frontend/src/styles/ProfileModal.css` (replace its contents)
- Modify: `frontend/src/components/GameLobby.tsx` L584-595 only if a prop name changes (the open/close wiring stays as is).
- Replace: `frontend/src/components/ProfileModal.test.tsx` — the old file tests `.stat-item` markup and perfect runs; rewrite it for the new markup with the same harness (`stubBrowserApis`, `render`, `settle`): Record tiles read 4 / 2 / "67%" / 5 for its canned stats; no text "Perfect"; no `.hero-card`. Write only; it runs in Task 11.

**Interfaces:**
- `GameWindow` props: `{ title: string; onClose(): void; tools?: React.ReactNode; className?: string; children: React.ReactNode }` — renders backdrop (click closes) → panel (`role="dialog"`, `aria-modal`, `aria-label={title}`, click does not bubble) → header (`tools` left, `<h2>` title centre, `CloseButton` right) → body. Frame values from Global Constraints and the mockup's `.pn`, `.hd`, `.btn`, `.x` (L43-54). Tools buttons: class `gw-tool` (mockup `.btn`, 38px / 26px phone, icon `--brass-hi`).
- Profile tools: "How to play" (question icon, mockup `#i-q`) and "Settings" (the gear path already in ProfileModal L173-178).

- [ ] **Step 1: Frame.** Build `GameWindow` and its CSS. Panel sizes per window via `className`: profile 1100×640 (mockup `.prof`), chooser 960×620, Settings 940×480, rules 1100×632; on phones every window is the viewport minus 6px each side (mockup `.ph .pn`). Keep it within `100dvh` / `100vw` at any size.
- [ ] **Step 2: Profile, computer** (mockup L59-103 and board L224-266): body grid `270px 1fr 290px`, gap 30px, padding 26px 30px.
  - Left: the 220px picture (3px `--brass-hi` border, radius 16px) is one button (`aria-label="Change picture"`) with the "Change picture" strip (36px, pen icon); tapping it opens the chooser. Username in the display font 42px, one line, `text-overflow: ellipsis` and a smaller size for long names. **Title spot:** an empty block of the `.ttl` height reserved under the name (`visibility: hidden`, no text, no border). Level row pinned to the bottom (`margin-top: auto`): 58px medallion with the level, "Level N" and "xp / needed XP", 10px brass bar.
  - Middle: "Record" four tiles (36px numbers); Best Survival run shows the number and seven 8px dots, filled up to it. "Collection" four rows (`130px 1fr 78px`), Achievements bar in `--verdigris`; "–" for a null count. **Season box:** its room kept at the bottom of the column (`margin-top: auto` block of the mockup's height), drawn empty and invisible.
  - Right: "Most played" — the first hero in the large card (150px picture, `--fav-gold` 2px border, name 26px, "Played N times"), the next two as rows (60px picture). Fewer heroes: only those; none: the empty line in `--bone-dim`.
- [ ] **Step 3: Profile, phone** (mockup L105-142, board L280-313): two columns `138px 1fr`; identity left (112px picture, 22px strip, name 23px, title room, level row); right: tiles (Best Survival), the three most played in a row (40px pictures, the first with the gold border, "N times"), the collection chips (`Heroes 61 of 74`, `Holographics 12`, `Enchanted 3`, `Achievements 34 of 118`), season room. Nothing scrolls at 640×360; check 844×390.
- [ ] **Step 4:** Loading: the frame and header show at once; the body shows a quiet "Loading profile…" until `stats` arrive (no spinner jump in size).
- [ ] **Step 5:** Headless screenshots of `profile?case=full|new|one|offline` and `name=long` at both `vp`; fix until they match the mockup. Commit `feat: shared window frame and the new profile`.

### Task 7: The picture chooser

**Model:** Fable

**Files:**
- Create: `frontend/src/components/profile/PictureChooser.tsx` (CSS in `ProfileModal.css`)
- Modify: `frontend/src/components/ProfileModal.tsx` — renders `PictureChooser` over the profile when open.

**Interfaces:**
- Props: `{ heroes: Hero[]; owned: string[]; current: string; onPick(name: string): Promise<boolean>; onClose(): void }`. Uses `pictureChoices`, `chooserGrid`, `startPage` (Task 4). A pick that saves closes the chooser (as today); a failed save keeps it open.
- Arrows: the binder's side-arrow buttons — `PrevIcon` / `NextIcon` from `frontend/src/components/binder/BinderIcons.tsx` in round brass buttons styled like `.sv-side-arrow` (`frontend/src/styles/SurvivalTable.css:444-469`), `aria-label` "Previous page" / "Next page". Dots: the `.sv-pager` pattern (`frontend/src/components/survival/SurvivalHand.tsx:74-76`, CSS `SurvivalTable.css:470-472`). (The binder itself has arrows but no dots; Survival's hand is where the two are built together.) No page-turn animation. Arrows and dots only when there is more than one page.

- [ ] **Step 1:** Window "Choose your picture" in `GameWindow` (no tools). Grid from the mockup `.grid` / `.ic` (L145-153): 92px squares on a computer, radius 12px, 2px `--brass-dim` border, name under each (15px); on phones 56px squares, smaller name. Measure the grid box with a `ResizeObserver` and feed `chooserGrid`. The current picture: 3px `--fav-gold` ring, glow, 22px gold tick at top right, name in `--fav-gold` bold. Foot line in `--font-label` italic. Only owned heroes; no padlocks.
- [ ] **Step 2:** Pager: arrows at the grid's sides, dots under it; opens on `startPage`.
- [ ] **Step 3:** Headless screenshots of `picture?owned=12|40|all` at both `vp`. Commit `feat: picture chooser shows owned heroes, paged`.

### Task 8: Settings

**Model:** Fable

**Files:**
- Rewrite markup: `frontend/src/components/SettingsModal.tsx` (keep every handler, getter and setter L37-103 unchanged); replace `frontend/src/styles/SettingsModal.css`; stop importing `RulesModal.css` (L5).
- Update: `frontend/src/components/SettingsModal.test.tsx` — its selectors `.settings-label span` (L36), `.settings-row` (L60) and the text "Background music in menus and battles" (L45) follow the new markup and copy; the aria-labels it uses stay (`Music`, `Music volume`).

**Interfaces:**
- Keep aria-labels: "Animation speed", "Auto end turn", "Sound effects", "Sound effects volume", "Music", "Music volume". The holo switch's label becomes "Holographic shine".
- Rows (title / small line, from the mockup L340-351): Battle — "Battle animations" / "Speed of attacks and abilities" (Off / Fast / Normal); "Auto end turn" / "Ends your turn when nothing is left to do"; "Holographic shine" / "Rainbow shine on holographic cards". Sound — "Sound effects" / "Battle and menu sounds" (slider then switch on one row; slider plays `sfx.hit(false)` on release as L204-205); "Music" / "In menus and battles" (slider then switch); "Connection" / the existing `pingHint` with the ping reading. The slider is disabled when its switch is off. No percent readout.

- [ ] **Step 1:** Window "Settings" in `GameWindow`. Computer: two groups side by side (mockup `.sbd`, `.srow` 56px rows, `.seg`, `.sw` 50×28 switch, 120px slider; L156-177); credits strip along the bottom with `CREDITS_TEXT`. Phone: the groups stack and the body scrolls; the credits strip scrolls with them.
- [ ] **Step 2:** Headless screenshots at both `vp`. Commit `feat: Settings in the shared window, Battle and Sound groups`.

### Task 9: How to play

**Model:** Fable

**Files:**
- Rewrite: `frontend/src/components/HowToPlayModal.tsx` (reads `RULE_BOXES` and `PHONE_PAGES` from Task 3; adds optional `initialPage?: number` for the dev screen); new CSS `frontend/src/styles/HowToPlay.css`. Delete `frontend/src/styles/RulesModal.css`: only `HowToPlayModal.tsx` and `SettingsModal.tsx` import it today, and Task 8 drops the second.

**Interfaces:**
- Computer: three columns by two rows (mockup `.rbd`, `.rb`, L180-190): boxes on `--leather`, titles 25px display `--brass-hi`, text 17px; the two term lists as `<dl>` grids. No scrolling at 1280×720.
- Phone: the pages from `PHONE_PAGES` as three boxes side by side; Win and Your turn share one box. Turned with the same arrows and dots as the chooser (Task 7's buttons and `.sv-pager` pattern; mockup `.arr`, `.dots` L196-201); swipe not required.
- The backdrop now closes this window too (it did not before; the spec asks for the shared behaviour).

- [ ] **Step 1:** Build both layouts.
- [ ] **Step 2:** Headless screenshots of `how-to-play?vp=pc`, `?vp=ph&page=1`, `?vp=ph&page=2`. Commit `feat: How to play, six boxes, two phone pages`.

## Part 4: review and going live (Opus)

### Task 10: Whole-branch review and the owner's review

**Model:** Opus · **Depends on:** Tasks 1-9

- [ ] **Step 1:** A fresh reviewer reads the spec and `git diff main...profile-revamp`: every goal and anti-goal, the Review Focus list, Global Constraints (copy, tokens, reserved spots invisible, no scrolling on computer), no non-goal built, no remaining "Perfect Survival Runs" text (`grep -rn "erfect" frontend/src` finds only code comments). No test runs.
- [ ] **Step 2:** Fix findings; commit `fix: final review findings`.
- [ ] **Step 3:** Headless screenshots (Playwright `headless: true`, against `npm run dev` in `frontend/`) of every dev-screen case from Task 5 at 1280×720, 640×360 and 844×390, saved under the session scratchpad. Never open a visible browser.
- [ ] **Step 4:** Put in front of the owner: the screenshots, the truth-check list of changed rule sentences from Task 3, and the payout note (a player with existing 7-win runs is paid at their next battle, pack or craft). Fix what he asks for and re-shoot. Nothing deploys until he says "go live".

### Task 11: Go live — only on the owner's word

**Model:** Opus · **Depends on:** Task 10 and the owner saying "go live". DO NOT START WITHOUT IT.

- [ ] **Step 1: Run the full suites:** `npm test` in `backend/`; `npm test`, `npm run lint`, `npm run check:tokens`, `npm run build` in `frontend/`. Expected: all pass. This repo has no Playwright suite; the browser-level check is the smoke script: start `cd backend && npx wrangler dev` in the background (dev configuration, never prod) and run `node scripts/smoke.mjs http://127.0.0.1:8787`; every line `ok`.
- [ ] **Step 2:** Fix every failure (find the cause; a test changes only when the spec says the old expectation is wrong), re-run until green, commit `fix: failures found before going live`.
- [ ] **Step 3:** Confirm nobody is playing (no active battles). From the repo root: `npm run deploy:server`.
- [ ] **Step 4:** Wait until the new server answers: repeat every 30 s `curl -s https://heroscall-server.heros-call-backend.workers.dev/api/player-stats/<id>` for a real account id (the owner's; ask him if it is not known) until the body no longer contains `perfect_runs` (the old server sends it), then wait until 4 minutes have passed since the deploy.
- [ ] **Step 5:** At once: `npm run deploy:site`.
- [ ] **Step 6:** Verify the live site serves the new build: the script name in `curl -s https://heroscall.pages.dev/` (`/assets/index-*.js`) equals the one in `frontend/dist/index.html`.
- [ ] **Step 7:** Merge to main and push: `git switch main`, `git merge --no-ff profile-revamp`, `git push origin main`; report to the owner the commit, the deploy times, the site script name, and that no phone check and no live 7-win run have been made yet.
