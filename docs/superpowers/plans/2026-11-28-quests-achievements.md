# Quests and Achievements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three rotating daily quests and a weekly quest, first-win and win-streak coins, an achievements book of 166 steps and feats paying 5,180 shards, holographic crafting at 200 shards, and reveals that play by themselves in the lobby, all counted by the server from each battle's log.

**Architecture:** When a counted battle ends, `gameManager.handleGameCompletion` (after its `rewardsSettled` guard, before Survival's early return, one microtask later so the last action is logged) reads the whole `game.log` once through a pure tally (`backend/tally.js`, `backend/tallyHeroes.js`) that credits each side by side and slot. A `ProgressService` (`backend/progress.js`) turns each side's tally into counters, quest progress, payouts and pending reveals, from data lines in `backend/progressData.js`, through guarded statements, one account at a time. The site asks for pending reveals in the main lobby, plays them (quests, then achievements), and answers "seen"; the achievements book lives in the Binder.

**Tech Stack:** Node backend (`npm test` in `backend/` = `node --test "test/**/*.test.js"`), one `Database` class (`backend/database.js`) for the Durable Object SQLite and local SQLite; React 18 + TypeScript + Vite site (`npm test` = `vitest run src`, `npm run lint`, `npm run check:tokens`, `npx tsc --noEmit`).

**Spec:** `docs/superpowers/specs/2026-11-28-quests-achievements-design.md` (all lists, numbers and the card-wording appendix are there; tasks repeat only the values they test). Visual source of truth: `docs/superpowers/specs/2026-11-28-quests-achievements-mockup.html` (state ids below, e.g. `q-complete`, `a-hard`, `book-heroes`, `battle-end`). Where the mockup's sample texts differ from the spec, the spec wins.

## Global Constraints

- Work in `C:\Users\David\Documents\David's Files\Businesses\Hero's Call\Game\.worktrees\economy-core` on branch `quests-achievements`. At least one commit per task, `git add` with explicit paths, never `git add -A` or `git add .`. Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Tests are written, never run, while building** (owner's standing rule). Each task writes its tests with the exact assertions given, but runs no test. Allowed checks during the build: `node --check <file>` (backend syntax), and in `frontend/` `npx tsc --noEmit`, `npm run lint`, `npm run check:tokens`. The full suites (`npm test` in `backend/` and in `frontend/`) run once, in Task 29, and failures are fixed there.
- **Model per task**, as marked: Fable does all drawing and animation (reveal motion, plaques, the book's look, the stacked phone lobby, the quest panel look, the holographic craft button's look, the day-one plaque, any CSS/SVG art or motion). Opus does everything else (server, data, tally, wiring, plain markup with class names, tests, reviews). An Opus site task builds a working, plain version; the Fable task after it gives the look and motion without changing props, data or behaviour.
- **Headless only.** Any browser check runs headless (Playwright `headless: true`); never open a visible window on the owner's screen. Check screens through the dev screens at `/#screens/<name>` (`frontend/src/components/ui/DevScreens.tsx`); the tasks below add `quest-reveal`, `achievement-reveal`, `reveals`, `day-one`, `achievements`, `battle-end` and a `holo` option on `binder`.
- Never deploy and never push before Task 29, and Task 29 only on the owner's "go live".
- The server decides everything; the site never reports progress. Every new route and socket message acts only on the logged-in account.
- **Counted battles** are `game.mode` of `'random'`, `'draft'` or `'survival'` with `game.isFriendly` not set. Tutorial and Gauntlet are left out by name. Never use `PVP_MODES` for this (it includes `'gauntlet'`). An abandoned battle (both gone) counts for nobody.
- Every coin, XP and shard payout is guarded: quests by `WHERE completed = 0`, achievement steps by a compare-and-set on `steps_paid`, the first-win bonus by date, battles by `rewardsSettled`; and all progress writes for one account run one at a time (`ProgressService.runExclusive`).
- Credit always goes by side and slot, never by hero name.
- Non-goals stay out: no level road, titles, ranked ladder, leaderboard, Survival entry fee, card skins, card backs, mastery, new sounds, achievements for disabled heroes. Anti-goals stay out: no reward changes stats or rules; no hero gated by level; no quest names a hero; no "win in a specific mode" quest; `SURVIVAL_UNLOCK_HEROES` stays 21; nothing is taken from an account.
- **Copy:** plain, consistent words: "coins", "shards", "XP", "defeat" (never "kill", "die" or "VP" in player text), "battle". Card text changes exactly as the spec's appendix, including Champion's "For each defeated ally". Quest and achievement texts exactly as the spec's tables.
- **Look and motion:** colours only from `frontend/src/styles/tokens.css` (`npm run check:tokens` passes); no rainbow borders on hero cards; no sounds on menu buttons (only `quest`, `coin`, `levelup` as the spec's "Sound" says); nothing needs a tap to move on, and a tap skips the running reveal to its end; every reveal has an animations-off still version (`getAnimSpeed() === 'off'`, which also follows `prefers-reduced-motion`); no text under 12px; everything readable at 640×360 and 844×390 landscape and on a computer.
- **Deploy gap:** an old page on the new server and a new page on the old server must not break. `quests-update` keeps `quests` (dailies then weekly) and `completed: []`; the site treats a missing `daily` as today's list from `quests`, no `reveals` answer as nothing to play, a 404 from `/api/achievements` as "Achievements aren't available right now.", and a 404 from `/api/shop/craft-holo` as "Crafting isn't available right now."

## Review Focus

1. **Mirror matches** (the same hero on both teams): every reaction (Deflect, Shield Bash, Explosion, Turret, Emergency Heal, Healing Word, Shield of Faith), every count and every hero achievement goes to the side whose hero did it. Tests in Tasks 4, 5 and 10.
2. **A result handled twice** (win checks on every state read, a reconnect replaying the state, a surrender arriving after the board win, `handleRegularGameCompletion` called twice, the same credit recorded twice): quests, bonuses, steps and coins pay exactly once. Tests in Tasks 9 and 10.
3. **UTC midnight or Monday 00:00 during a battle:** the battle counts toward the day and week in which it ends (their quests are chosen then if needed), the first-win bonus is that day's, and the lobby asks for new quests when the day turns. Tests in Tasks 8 and 10.
4. **Quit and disconnect endings:** a quitter who lost no hero gets no progress but loses the streak; the opponent gets a full win and every event of the battle; a disconnect during the draft is a win with nothing else counted; the action that ended the battle is in the tally. Tests in Task 10.
5. **Two devices on one account:** two simultaneous quest requests choose one set (never six dailies); two tallies at once never pay one step twice; "seen" from one device deletes the reveal for both. Tests in Tasks 8, 9 and 11.

---

## Part 1: server (Opus)

### Task 1: Card wording

**Model:** Opus · **Depends on:** nothing

**Files:** Modify `backend/heros.json` (the six `description`s at lines 768, 1063, 1148, 2042, 2158, 2302), `backend/test/cardtext.test.js` (lines 38, 48, 52, 70, 71, 75), `docs/superpowers/specs/2026-11-22-badges-wording-design.md` (its approved-text table, lines 196 and 206 and the rows for Reaper, Angel, Pyromancer, Hoarder).

- [ ] **Step 1: Update the test** rows in `cardtext.test.js` to the spec appendix's "New" column, word for word (Angel, Bomber, Hoarder, Pyromancer, Reaper, Champion). Leave the disabled heroes' rows (Hacker line 92, Phoenix line 97) unchanged.
- [ ] **Step 2: Change** the six descriptions in `heros.json` to the same texts. No rule, condition or effect name changes (`target_dies_from_damage` at line 1162 stays).
- [ ] **Step 3:** Update the same six rows in the badges-wording design's table so it matches.
- [ ] **Step 4: Commit** `feat(cards): defeat wording on the six enabled cards`

### Task 2: Rule numbers, the data lines, and the pace guard

**Model:** Opus · **Depends on:** nothing

**Files:** Modify `backend/economy.js`, `backend/packs.js`, `backend/gameManager.js` (line 46: import `SURVIVAL_UNLOCK_HEROES` instead of defining it), `backend/test/economy.test.js` (line 13), `backend/test/economy.sim.test.js`; Create `backend/progressData.js`, `backend/test/progressData.test.js`.

**Interfaces (Produces):**
- `economy.js`: `QUEST_COINS = 10`, `QUEST_XP = 15`, `WEEKLY_QUEST_COINS = 50`, `WEEKLY_QUEST_XP = 50`, `FIRST_WIN_COINS = 5`, `STREAK_COINS = 2`, `STREAK_FROM = 3`, `CAREER_SHARDS = [10, 20, 40, 80, 150]`, `FEAT_SHARDS = { hard: 60, very_hard: 120 }`; `streakBonus(streak: number) -> number` (2 when `streak >= 3`, else 0); `SURVIVAL_UNLOCK_HEROES = 21` moves here from `gameManager.js` so `progress.js` can read it.
- `packs.js`: `HOLO_CRAFT_PRICE = 200` (exported with the others).
- `progressData.js` (CommonJS):
  - `Quest = { id: string, scope: 'daily' | 'weekly', group?: 'play' | 'win' | 'battle', text: string, target: number, counts: QuestCount, needsSurvival?: true }`
  - `QuestCount = 'battles' | 'draft_battles' | 'survival_matches' | 'wins' | 'damage' | 'defeats' | 'crits' | 'abilities' | 'dailies' | 'survival_run_5'`
  - `DAILY_QUESTS` ids: `d_play3`, `d_draft2`, `d_survival2` (needsSurvival), `d_win1`, `d_win2`, `d_damage40`, `d_defeat4`, `d_crit2`, `d_ability5`. `WEEKLY_QUESTS` ids: `w_win10`, `w_play20`, `w_defeat40`, `w_dailies10`, `w_survival5` (needsSurvival, counts `survival_run_5`, target 1). Texts, targets and groups from the spec tables.
  - `questReward(scope) -> { coins: number, xp: number }` (daily 10/15, weekly 50/50, from `economy.js`).
  - `Achievement = { id: string, tab: 'general' | 'heroes' | 'rare', text: string, kind: 'career' | 'hard' | 'very_hard', steps?: number[], measure: string, hero?: string }`. `measure` is a counter key, a live measure, or (for a feat) the achievement's own id.
  - `ACHIEVEMENTS`: 19 general (ids and measures: `g_wins`/`wins`, `g_draft_wins`/`draft_wins`, `g_survival_wins`/`survival_wins`, `g_best_survival`/`best_survival`, `g_one_left`/`win_one_left`, `g_second`/`win_second`, `g_streak`/`best_streak`, `g_won_heroes`/`won_heroes`, `g_damage`/`damage`, `g_defeats`/`defeats`, `g_crits`/`crits`, `g_heals`/`heals`, `g_heroes`/`heroes_owned`, `g_holo`/`holo_owned`, `g_packs`/`packs`, `g_crafts`/`crafts`, `g_dailies`/`dailies`, `g_weeklies`/`weeklies`, `g_level`/`level`); 40 hero lines `h_<name in snake case>` (e.g. `h_arcane_archer`), careers measuring `hero:<Hero Name>`; 7 rare: `r_all_alive`, `r_one_hp`, `r_two_one_action`, `r_eight_turns`, `r_three_one_action`, `r_last_vs_three`, `r_full_hp_crit`. Steps and kinds from the spec tables (owner decision: Own heroes keeps 40, Own holographics keeps 40).
  - `LIVE_MEASURES = ['won_heroes', 'heroes_owned', 'holo_owned', 'level']`.
  - `achievementShards(a: Achievement, stepIndex?: number) -> number` (career: `CAREER_SHARDS[stepIndex]`; feat: `FEAT_SHARDS[a.kind]`).

- [ ] **Step 1: Write the tests** in `progressData.test.js`:
  - `there are 19 general, 40 hero and 7 rare achievements`.
  - `the lists total 166 steps and feats and 5,180 shards` (sum of career step counts plus feats; sum of `achievementShards` over every step and feat).
  - `general pays 1,830 over 61 steps, heroes 2,750 over 29 careers and 11 feats, rare 600`.
  - `every enabled hero in heros.json has exactly one achievement and no disabled hero has one`.
  - `ids are unique and careers have rising steps`.
  - `one daily per group can always be offered without Survival` (each group has a quest without `needsSurvival`).
  - `no quest text names a hero or a mode win` (no enabled hero name in any quest text; no quest counts wins in one mode).
  - `quest rewards are 10 coins and 15 XP daily, 50 and 50 weekly`.
  - `streakBonus`: 0, 0, 2, 2 for streaks 1, 2, 3, 10. In `economy.test.js` line 13: `QUEST_COINS` is 10.
- [ ] **Step 2: Rewrite the simulation** `economy.sim.test.js` to the spec's "Pace": the same seeded player (mulberry32, seed `20261123`, 2,000 accounts, Random, wins half, 6 battles a day). Amounts come only from the modules: after every 6th battle 3 dailies (`3 × QUEST_COINS`, `3 × QUEST_XP` through `applyXP`); every 42nd battle the weekly (`WEEKLY_QUEST_COINS`, `WEEKLY_QUEST_XP`); the first win in each block of 6 battles pays `FIRST_WIN_COINS`; a running streak pays `streakBonus(streak)` per win. Import from `economy.js` (not from `quests.js`, which Task 10 deletes). Test name and bounds: `average player reaches Survival in 15-30 battles and the full collection in 100-170` (`assert.ok(mean >= 15 && mean <= 30)`, `assert.ok(mean >= 100 && mean <= 170)`), keep the `t.diagnostic` lines. Expected near 24 and 143 (achievement shards are left out, so slightly slow).
- [ ] **Step 3: Implement** the constants, `streakBonus`, `HOLO_CRAFT_PRICE` and `progressData.js`.
- [ ] **Step 4: Check** `node --check backend/economy.js backend/packs.js backend/progressData.js`.
- [ ] **Step 5: Commit** `feat(progress): quest and achievement lines, new quest and bonus amounts, pace guard`

### Task 3: Battle log additions, part 1 (L1, L2, L3, L4, L5, L9, L10, L11)

**Model:** Opus · **Depends on:** nothing

**Files:** Modify `backend/battleLog.js` (`snapshot` 29-52, `rollOf` 103-118, `statusChips` 121-143, the ability branch 259-313, the state reads 406-457, the cleanse pass 490-499), `backend/utils.js` (`rollNote` 75, `calculateAttackRoll` 77-110), `backend/gameManager.js` (the advantage reasons at 2025-2050, so `rollNote` also carries the list); Test `backend/test/battlelog.test.js`.

**Interfaces (Produces)** (all new fields; no existing field, text, outcome or amount changes, so players' logs look the same):
- L1 Poison chip: `{ text, tone: 'poison', gained: number, by: { side, slot } | null }` (`by` = the hero whose action, reaction or effect gave it).
- L2 Row: `hpBefore: number`, `maxHpBefore: number`. Entry: `actorHpBefore: number | null`, `actorMaxHp: number | null`.
- L3 Roll: `reasons: string[]` (every advantage or disadvantage reason, cleaned as `reasonName` cleans them; `why` stays as is).
- L4 Roll: `accBonuses: { source: string, value: number }[]` (Bless's `{ source: 'Bless', value: 1 }` when it applied; `[]` otherwise).
- L5 Entry: `orderedBy: { side, slot } | null` on entries made on another hero's order (Chrono Shift, Declare War).
- L9 Entry: `totems: number` on Shaman's Elemental Strike entries (the count it struck with, after its own summon).
- L10 Reaction: `sets: number` on Collect Weapons (new dice sets this action).
- L11 The "Poison cleansed" chip appears on every cleansed ally, also when that ally already has a row in the entry.

- [ ] **Step 1: Write the tests** (in `battlelog.test.js`, a new `describe('data for the tally')`):
  - `a Poison chip says how much was gained and who gave it`: Plague Spreader (side 0 slot 0) Poison Touch on Swordsman with 2 Poison, damage dice 3 → chip `{ text: 'Poison 5', tone: 'poison', gained: 3, by: { side: 0, slot: 0 } }`.
  - `rows carry the target's HP before and entries the actor's`: Swordsman at 10 of 12 HP attacked → `row.hpBefore === 10`, `row.maxHpBefore === 12`; `entry.actorHpBefore` and `actorMaxHp` equal the attacker's HP and max HP before.
  - `every advantage reason is listed`: Ranger attacks a Swordsman with `rideDownDebuff` set → `[...roll.reasons].sort()` deep-equals `['Eagle Eye', 'Ride Down']`; `roll.why` is unchanged from today.
  - `a hit records Bless`: Fighter attacks with Cleric on its team → `roll.accBonuses` deep-equals `[{ source: 'Bless', value: 1 }]`; with no Cleric → `[]`.
  - `ordered entries say who ordered them`: Timekeeper's Chrono Shift → the commanded entry's `orderedBy` is Timekeeper's `{ side, slot }`; Diplomat's Declare War → each ally Attack entry's `orderedBy` is Diplomat's; a plain attack has `orderedBy === null`.
  - `Elemental Strike records its Totems`: Shaman with `totem_count` 3 → `entry.totems === 3`; with 0 → 1.
  - `Collect Weapons records the sets collected`: Hoarder's ally defeats an enemy → the Collect Weapons reaction has `sets === 1`.
  - `Poison cleansed shows on an ally that already has a row`: `battleLog.build` with hand-made before/after snapshots where a Poisoned ally is both cleansed and healed in one ability → that ally's row chips include `'Poison cleansed'`.
  - `the new fields change nothing players see`: for the existing `a hit records the roll...` case, `text`, `outcome`, `amount`, `chips[].text`, `roll.why` are exactly today's values.
- [ ] **Step 2: Implement.** L2 and L4 read the before snapshot (add each hero's accuracy bonuses to `snapshot`, the way `damageBuffs` is read); L3 adds `rollNote.reasons` next to `rollNote.why` and copies it onto `advantageInfo`; L1 reads the actor of the entry, reaction or effect that owns the chip's row.
- [ ] **Step 3: Check** `node --check backend/battleLog.js backend/utils.js backend/gameManager.js`.
- [ ] **Step 4: Commit** `feat(log): poison givers, HP before, every advantage reason, Bless, orders, Totems, weapon sets, cleanses`

### Task 4: Battle log additions, part 2 (L6, L7, L8, L12)

**Model:** Opus · **Depends on:** Task 3

**Files:** Modify `backend/battleLog.js` (the reactions loop 332-394, especially `ledger.find(casterName, {})` at 346; `record` 528-546), `backend/gameManager.js` (the logging wrapper 9450-9502; where `game.firstPlayerIndex` is set, lines 929 and 1261); Test `backend/test/battlelog.test.js`, `backend/test/mirror.test.js`.

**Interfaces (Produces):**
- L6: every reaction's and every start/end entry's `actor` is found by side and slot. When both teams field the named hero, the side is: start/end-of-turn effects (Turret, Emergency Heal, Healing Word, Aura of Death, Endless Burn) → the side whose turn ends (`meta.turn.side`) or starts (`meta.turnAfter.side`); Explosion → the side of the hero of that name that fell in this action; reactions that defend (Deflect, Shield Bash, Shield of Faith, Protective Gear, Arcane Shield, Vanish, Poison Aura, Anti-Magic Field) → the side the action struck (`1 - actor.side`); the actor's own specials (Twin Spell, Ace Up The Sleeve) → the actor's side.
- L7 Entry: `actionId: number | null`. All entries of one `record` call of kind `attack`, `ability` or `special` share `actionId = ++game.actionSeq`; entries of kind `turn` (start- and end-of-turn effects) get `null`.
- L8 Entry: `standing: [number, number]`, heroes with HP above 0 on each side after the action (from the after snapshot), on every entry of the call.
- L12 `game.turnsTaken: [number, number]`: turns started by each side, the one in progress included. Set to `[1, 0]` or `[0, 1]` where `game.firstPlayerIndex` is set; the logging wrapper adds 1 to `meta.turnAfter.side` after each successful `endTurn`.

- [ ] **Step 1: Write the tests:**
  - In `mirror.test.js`, one per hero, both teams fielding it, side 0 acting: `in a Monk mirror, Deflect belongs to the defending Monk` (`reaction.actor.side === 1`); the same for Warden (Shield Bash), Paladin (Shield of Faith); `in a Bomber mirror, Explosion belongs to the Bomber that fell` (side 1 Bomber defeated by side 0 → actor side 1); `in an Engineer mirror, Turret damage at the end of side 0's turn belongs to side 0`; the same for Medic (Emergency Heal) and Druid (Healing Word).
  - `all entries of one action share an actionId` (an attack that triggers Shield Bash and a defeat: one id, the next action a higher id); `start- and end-of-turn entries have no actionId`.
  - `each entry says how many heroes stand on each side` (an attack that defeats one enemy → `standing` `[3, 2]`).
  - `turnsTaken counts each side's turns, the one in progress included` (`[1, 0]` at the start with side 0 first; `[1, 1]` after one `endTurn`; `[2, 1]` after two).
  - The existing `in a mirror match the row names the enemy copy` and `Bomber's Explosion names Bomber once` stay as they are.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Check** `node --check backend/battleLog.js backend/gameManager.js`.
- [ ] **Step 4: Commit** `feat(log): reactions by side, action ids, heroes standing, turns per side`

### Task 5: The tally (counts, credit, rare feats)

**Model:** Opus · **Depends on:** Tasks 2, 4

**Files:** Create `backend/tally.js`, `backend/tallyHeroes.js` (a stub `heroTally` returning `{ counters: {}, feats: [] }`; Task 6 fills it), `backend/test/tally.test.js`, `backend/test/support/logFixtures.js`.

**Interfaces:**
- Consumes: entry, row, reaction and chip fields from Tasks 3-4; achievement ids from Task 2.
- Produces:
  - `TallyInput = { log: Entry[], teams: [HeroEnd[], HeroEnd[]], winnerSide: 0 | 1 | null, fullWin: boolean, turnsTaken: [number, number] }`, `HeroEnd = { name: string, hp: number, maxHp: number }` (teams at the end; `winnerSide` null for a tie; `fullWin` = the winner defeated every enemy hero).
  - `SideTally = { counters: Record<string, number>, feats: string[] }`. Counter keys: `damage`, `defeats`, `crits`, `heals`, `abilities`, `win_one_left`, and `hero:<Hero Name>` (Task 6). `feats`: achievement ids done in this battle.
  - `tallyBattle(input: TallyInput) -> [SideTally, SideTally]`.
  - `creditedRows(log: Entry[]) -> Array<{ entry, reaction: Reaction | null, row: Row, side: 0 | 1 | null }>`: `side` is the reaction's actor side for reaction rows, else the entry's actor side; for a Poison entry, the poisoned hero's enemy.
  - `logFixtures.js`: `hero(side, slot, name)`, `row(target, outcome, amount, extra?)`, `entry({ actor, action, kind, rows?, reactions?, actionId?, orderedBy?, standing?, totems?, turn?, when?, actorHpBefore?, actorMaxHp? })`, `reaction(actor, action, rows?, extra?)`.

Rules (from the spec's "What the tally counts"): damage = HP lost by enemy heroes on rows credited to your side, plus all Poison damage on enemy heroes, at the amount the row shows; a defeat (`killed`) counts for the credited side when the target is an enemy, for nobody when the target is on the credited side; crits = `crit` rows credited to you; heals = `heal` rows on your own heroes credited to you, leaving out Resurrect and Rebirth rows and heals on enemies; abilities = `kind: 'ability'` entries by your heroes with `orderedBy === null`; one action = entries sharing a non-null `actionId`.

- [ ] **Step 1: Write the tests** (from fixtures unless named "real"):
  - `damage counts enemy HP lost on your rows plus Poison on enemies` (side 0 attack −5 on an enemy and a Poison tick −2 on an enemy → side 0 damage 7, side 1 damage 0).
  - `damage to your own heroes counts for nobody` (recoil row, Self Destruct's own row).
  - `a defeat counts for the side that dealt the falling blow`; `a Poison defeat counts for the poisoned hero's enemy`; `a hero defeated by its own side counts for nobody`; `a revived hero defeated again counts again` (two `killed` rows on one target → 2).
  - `crits count your crit rows, Ace Up The Sleeve included`.
  - `heals count your heals on your own heroes, not revives and not heals on enemies` (Peace Treaty rows on both sides → only own side).
  - `abilities count each use; Twin Spell's recast counts; Chrono Shift's ordered ability does not`.
  - `r_two_one_action when one action defeats two enemies` (rows in two entries with the same `actionId`, one of them a reaction credited to the same side); `r_three_one_action when it defeats all three`; `turn effects are never one action` (two Poison defeats at the end of a turn → neither feat).
  - `r_full_hp_crit when a crit defeats an enemy that had full HP` (`hpBefore === maxHpBefore`); not when `hpBefore` is lower.
  - `full-win feats`: `r_all_alive` (all three hp > 0, a revived one included), `r_one_hp` (a hero at exactly 1 HP), `r_eight_turns` (`turnsTaken[side] <= 8`; 9 gives none), `r_last_vs_three` (some entry has `standing` `[1, 3]` for the winner, then the winner wins), `win_one_left` counter 1 (exactly one standing).
  - `a win by surrender gives none of the full-win feats` (`fullWin: false` → no `r_all_alive`, `r_one_hp`, `r_eight_turns`, `r_last_vs_three`, `win_one_left`), but `r_full_hp_crit` and the one-action feats still count.
  - `a tie gives no win feats to either side`.
  - `in a mirror match each side gets only its own counts` (both teams field Ranger; each side's damage is its own rows only).
  - `real: the log of a real battle tallies the blow that ended it` (`support/battle.js`: side 0 defeats the last enemy with `basicAttack`; `tallyBattle` over `game.log` gives side 0 `defeats` 3).
- [ ] **Step 2: Implement** `tally.js` (pure, no database, no clock); it merges `heroTally(input, side)` from the stub into each side.
- [ ] **Step 3: Check** `node --check backend/tally.js`.
- [ ] **Step 4: Commit** `feat(tally): count each side's battle from the log`

### Task 6: The tally, one rule per hero

**Model:** Opus · **Depends on:** Task 5

**Files:** Modify `backend/tallyHeroes.js` (Task 5's stub); Create `backend/test/tallyHeroes.test.js`.

**Interfaces:**
- Consumes: `creditedRows`, fixtures (Task 5); achievement ids and `hero:<Name>` measures (Task 2).
- Produces: `heroTally(input: TallyInput, side: 0 | 1) -> { counters: Record<string, number>, feats: string[] }`. A hero's rule applies only to that hero on `side` (found by side and slot from the team). Career rules add to `hero:<Name>`; feat rules push `h_<name>`.

- [ ] **Step 1: Write one test per hero**, `<Hero>: <spec text>`, from fixtures, each asserting the side-0 value and that side 1 (fielding the same hero where it matters) gets 0. The fixture and the expected value:

| Hero | Fixture → expected |
|---|---|
| Ace | an Ace row with `roll.auto === 'Ace Up The Sleeve'` → 1 |
| Angel | `Resurrect` reaction on ally X, then a later `killed` enemy row credited to X → `h_angel` |
| Arcane Archer | Far Shot hit with `actorHpBefore === actorMaxHp` → 1; at lower HP → 0 |
| Assassin | Poison Strike chip `gained: 2, by` Assassin → 2 |
| Barbarian | Reckless Swing with two `killed` enemy rows → 2 |
| Beast Tamer | Command Attack rows −3 and −4 on enemies → 7 |
| Berserker | a Berserker row of −10 → `h_berserker`; −9 → none |
| Blood Hunter | Crimson Rite enemy rows −5 → 5 (its self cost not counted) |
| Bomber | `Explosion` reaction with a `killed` row → `h_bomber` |
| Brawler | two Attack entries by Brawler with the same `turn.n`, both hit or crit → 1; one miss → 0 |
| Cavalier | an ally's hit with `'Ride Down'` in `roll.reasons` → 1; Cavalier's own hit → 0 |
| Champion | full win, Champion the only one standing → `h_champion`; win by surrender → none |
| Cleric | an ally's hit with `total - 1 < vs <= total` and Bless in `accBonuses` → 1; Cleric's own → 0 |
| Diplomat | Attack entries with `orderedBy` = Diplomat, rows −3 and −2 → 5 |
| Dragon Rider | Fire Breath with one `killed` enemy row → 1 |
| Druid | Wildshape self heal 3 and a `Healing Word` row +2 → 5 |
| Dual Defender | Stun entry with one "Stunned" chip → 1 |
| Elementalist | Thunderclap with two enemy hit rows → 1; one → 0 |
| Engineer | Turret entries summing −10 in the battle → `h_engineer`; −9 → none |
| Fighter | Cleave with two `killed` enemy rows → `h_fighter` |
| Hoarder | Collect Weapons reactions with `sets` 1 and 2 → 3 |
| Mech | Self Destruct with two `killed` enemy rows (and Mech's own) → `h_mech` |
| Medic | `Emergency Heal` rows +2 and +4 → 6 |
| Monk | two `Deflect` reactions → `h_monk`; one → none |
| Ninja | a `Vanish` reaction → 1 |
| Paladin | a `Shield of Faith` reaction → 1 |
| Piercer | Piercing Strike hit with `roll.vs` 9 → 1; `vs` 8 → 0 (confirm in the engine that `vs` is the Defense its "more than 8" check reads) |
| Plague Spreader | Poison Touch chips `gained` 3 and 5 by Plague Spreader → `h_plague_spreader`; Poison Aura's chips do not count |
| Pyromancer | Incinerate action (one `actionId`) with two `killed` enemy rows → `h_pyromancer` |
| Ranger | Ranger's enemy rows −4 and −6 (attack and ability) → 10 |
| Reaper | two Soul Harvest self rows "healed to full" in one battle → 1 (at most once a battle) |
| Shaman | Elemental Strike hit with `totems === 3` → 1; `totems === 2` → 0 |
| Shroomguard | Cleansing Spores with one "Poison cleansed" chip → 1 |
| Silencer | Silence entry with a "Silenced" chip → 1 |
| Sorcerer | a `Twin Spell` reaction → 1 |
| Swordsman | two Swordsman `crit` rows → 2 |
| Timekeeper | entries with `orderedBy` = Timekeeper and one `killed` enemy row → 1 |
| Warden | a `Shield Bash` reaction → 1 |
| Warlock | Vitality Drain self heal row +3 → 3 |
| Wizard | Fireball with two `killed` enemy rows → `h_wizard` |

  Plus `heroTally covers every hero achievement` (every `h_*` id in `ACHIEVEMENTS` has a rule).
- [ ] **Step 2: Implement** `heroTally` as a table keyed by hero name.
- [ ] **Step 3: Check** `node --check backend/tallyHeroes.js backend/tally.js`.
- [ ] **Step 4: Commit** `feat(tally): one achievement rule per hero`

### Task 7: Database tables and statements

**Model:** Opus · **Depends on:** Task 2

**Files:** Modify `backend/database.js` (`createTables` 10-167: new tables after `player_quests` at 152; columns as `ALTER TABLE … ADD COLUMN` ignoring "duplicate column", like `shards` at 94; `getQuestRows` 426; new methods after `saveQuestProgress` 437); Create `backend/test/progressdb.test.js`.

**Interfaces (Produces):**
- Tables: `player_counters (user_id, counter TEXT, value INTEGER DEFAULT 0, PRIMARY KEY (user_id, counter))`; `player_won_heroes (user_id, hero TEXT, PRIMARY KEY (user_id, hero))`; `player_achievements (user_id, achievement_id TEXT, steps_paid INTEGER DEFAULT 0, updated_at, PRIMARY KEY (user_id, achievement_id))`; `pending_reveals (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id, kind TEXT, merge_key TEXT, payload TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`.
- Columns: `player_stats.win_streak INTEGER DEFAULT 0`, `player_stats.first_win_date TEXT`, `users.progress_backfilled INTEGER DEFAULT 0`, `player_quests.kind TEXT` (no default: old rows stay `NULL` and are ignored).
- Methods (all `async`):
  - `getCounters(userId) -> Record<string, number>`; `addCounters(userId, deltas: Record<string, number>)` (skips zeros; upsert adding); `raiseCounter(userId, counter, value)` (keeps the larger); `setCounter(userId, counter, value)`.
  - `addWonHeroes(userId, heroes: string[]) -> number` (insert-or-ignore; returns the distinct count after).
  - `getAchievementSteps(userId) -> Record<string, number>`; `markAchievementSteps(userId, achievementId, fromSteps, toSteps) -> boolean` (applies only if the stored `steps_paid` equals `fromSteps`, or no row and `fromSteps === 0`).
  - `addShards(userId, amount) -> number` (new balance).
  - `getQuestRows(userId, questDate, kind: 'daily' | 'weekly') -> [{ quest_id, progress, completed }]` (`WHERE … AND kind = ?`); `insertQuestRows(userId, questDate, kind, questIds: string[])` (insert-or-ignore, progress 0); `saveQuestProgress` unchanged.
  - `addReveal(userId, kind, mergeKey: string | null, payload: object) -> number`; `getReveals(userId) -> [{ id, kind, merge_key, payload: object, created_at }]` (oldest first); `updateRevealPayload(id, payload)`; `deleteReveals(userId, ids: number[]) -> number` (only that user's rows).
  - `setWinStreak(userId, streak)`; `getPlayerStats` returns `win_streak` and `first_win_date`.
  - `claimFirstWin(userId, day: string) -> boolean` (`UPDATE … SET first_win_date = ? WHERE user_id = ? AND (first_win_date IS NULL OR first_win_date <> ?)`, true when one row changed).
  - `claimBackfill(userId) -> boolean` (`… SET progress_backfilled = 1 WHERE id = ? AND progress_backfilled = 0`).

- [ ] **Step 1: Write the tests** (pattern of `test/shards.test.js`, through `createTestDatabase`):
  - `the new tables and columns exist on a fresh database`; `they are added to a database made before them` (old `users`, `player_stats` and `player_quests` tables, as `OLD_USERS_TABLE` in `holo.test.js`); `constructing twice does not fail`.
  - `old quest rows (no kind) are not read as dailies` (insert `survival_win` with `kind` NULL for today → `getQuestRows(…, 'daily')` is `[]`); `a weekly row is not read as a daily on a Monday` (same date, kind `weekly`).
  - `insertQuestRows twice keeps one set`.
  - `addCounters adds; raiseCounter keeps the larger; setCounter replaces`.
  - `addWonHeroes counts each hero once`.
  - `markAchievementSteps pays each step once` (0→1 true; 0→1 again false; 1→2 true).
  - `claimFirstWin once a day` (true, false the same day, true the next day); `claimBackfill once` (true, then false).
  - `deleteReveals only deletes the caller's rows`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Check** `node --check backend/database.js`.
- [ ] **Step 4: Commit** `feat(db): counters, won heroes, achievement steps, pending reveals, streak and first-win columns`

### Task 8: ProgressService: quests

**Model:** Opus · **Depends on:** Tasks 2, 7

**Files:** Create `backend/progress.js`, `backend/test/progress.quests.test.js`, `backend/test/support/quests.js`.

**Interfaces (Produces):**
- `new ProgressService({ database, getHeroes, now = () => new Date() })`; `runExclusive(userId, task) -> Promise` (one account at a time, as `backend/shop.js` does).
- `dayKey(date) -> 'YYYY-MM-DD'` (UTC); `weekKey(date) -> 'YYYY-MM-DD'` (that week's Monday, UTC).
- `chooseQuests(pool: Quest[], canSurvival: boolean, random: () => number) -> Quest[]` (daily: one per group in the order play, win, battle; weekly: one), pure. The service seeds `random` from `userId` and the day or week key (mulberry32 over a string hash), so two choosers pick the same set.
- `ensureQuests(userId, date)` (chooses and inserts the day's dailies and the week's weekly if none exist; `canSurvival` = owns `SURVIVAL_UNLOCK_HEROES` or more enabled heroes at that moment).
- `getQuests(userId) -> QuestsView`, `QuestsView = { daily: QuestView[], weekly: QuestView | null, dailyResetAt: string, weeklyResetAt: string }` (ISO times of the next UTC midnight and next Monday 00:00 UTC), `QuestView = { id, scope, text, progress, target, completed, reward: { coins, xp } }`.
- `support/quests.js`: `presetQuests(database, userId, ids: string[], date = dayKey(new Date()))` inserts that day's dailies so a test controls which quests a battle can finish.
- `applyQuestProgress(userId, amounts: Partial<Record<QuestCount, number>>, date) -> QuestChange[]`, `QuestChange = { quest: Quest, date: string, before: number, after: number, done: boolean }` (progress capped at target; the write is guarded by `WHERE completed = 0`; a daily finished adds 1 to `dailies` and to the weekly `w_dailies10`; a weekly finished adds 1 to `weeklies`). It pays each finished quest's `questReward` (coins via `updateUserVictoryPoints`, XP via `updatePlayerXP`) only when its guarded write changed a row.

- [ ] **Step 1: Write the tests** (fixed clock, real test database):
  - `chooseQuests takes one quest from each group` and `never offers a Survival quest without Survival` (seq random always 0.99 picks the last allowed).
  - `the day's quests are stored and the same on every ask`; `two asks at once give one set of three` (`Promise.all` of two `getQuests` → 3 daily rows in the table).
  - `a player who unlocks Survival keeps the day's quests`.
  - `quests change at UTC midnight and the weekly at Monday 00:00 UTC` (clock 23:59:59 then 00:00:01; Sunday to Monday).
  - `progress carries across battles and stops at the target` (Deal 40 damage: 25 then 25 → 40, done).
  - `a finished daily pays 10 coins and 15 XP once` (the same amounts applied again → no coins, `QuestChange` list empty).
  - `a finished weekly pays 50 coins and 50 XP`; `finishing a daily moves "Complete 10 daily quests"`.
  - `getQuests shows three dailies, then the weekly, with reset times`.
  - `a battle that ends after midnight counts toward the new day's quests`: progress applied with the clock at 00:00:05 → rows for the new date, chosen then; yesterday's rows unchanged.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Check** `node --check backend/progress.js`.
- [ ] **Step 4: Commit** `feat(progress): rotating daily quests and the weekly quest`

### Task 9: ProgressService: achievements, day-one credit, reveals

**Model:** Opus · **Depends on:** Tasks 2, 7, 8

**Files:** Modify `backend/progress.js`; Create `backend/test/progress.achievements.test.js`.

**Interfaces (Produces):**
- `BattleCredit = { userId, mode: 'random' | 'draft' | 'survival', ending: Ending, wentSecond: boolean, team: string[], tally: SideTally }` (`Ending` from `economy.js`).
- `recordBattle(credit) -> Promise<{ bonusCoins: number, lines: CoinLine[] }>`, `CoinLine = { label: string, coins: number, bonus: boolean }`. In this order, inside `runExclusive`: day-one credit if not done; streak (`win`/`win_by_surrender` +1, anything else 0); if `ending === 'quit_early'` stop here with no lines; counters (`wins`, `draft_wins`, `survival_wins`, `win_second` on wins; `best_streak` raised; won heroes on wins; every tally counter); quest progress (`battles` 1, `draft_battles`, `survival_matches`, `wins`, `damage`, `defeats`, `crits`, `abilities`); quest coins and XP; bonus coins on wins (`claimFirstWin` → line `First win of the day`, `FIRST_WIN_COINS`; `streakBonus(streak)` → line `<streak> wins in a row`), paid with `updateUserVictoryPoints`; achievement steps and feats with their shards; then pending reveals.
- `recordSurvivalRun(userId, wins)` (raises `best_survival`; `survival_run_5` progress when `wins >= 5`; checks steps). `afterPack(userId)` (`packs` +1), `afterCraft(userId)` (`crafts` +1). `checkLive(userId)` (pays steps of `won_heroes`, `heroes_owned`, `holo_owned`, `level` and any counter-measured step not yet paid). Each of these runs the day-one credit first and ends with `checkLive`.
- `ensureBackfill(userId)`: `claimBackfill`, then `setCounter('wins', total_wins)` and `setCounter('best_survival', highest_survival_run)`, pays every step already reached of `g_wins`, `g_best_survival`, `g_heroes`, `g_holo`, `g_level`, and writes one `summary` reveal (if any step) instead of one per step.
- `Reveal` (payload shapes, `id` from the row):
  - `{ id, kind: 'quest', questId, scope, text, target, before, after, done, reward: { coins, xp }, totalsBefore: { coins, level, xp } }`, merge key `quest:<scope>:<date>:<questId>`: a later change to the same quest keeps the first `before` and `totalsBefore` and takes the last `after` and `done`.
  - `{ id, kind: 'achievement', achievementId, tab, text, hero?, strength: 'normal' | 'hard' | 'very_hard', step: number | null, stepTarget: number | null, shards, totalsBefore: { shards } }` (a career step is `normal`, 1-based `step`).
  - `{ id, kind: 'summary', steps, shards, totalsBefore: { shards } }`.
- `getReveals(userId) -> Reveal[]` (runs `ensureBackfill` and `checkLive` first); `markSeen(userId, ids: number[])`.
- `getAchievements(userId) -> AchievementsView`, `AchievementsView = { tabs: { general: AchievementView[], heroes: AchievementView[], rare: AchievementView[] }, stepsDone: number, stepsTotal: number, shardsEarned: number }`, `AchievementView = { id, text, kind, hero?: string, owned?: boolean, steps?: number[], value?: number, done: boolean, shards: number }` (career `shards` = the next step's pay, 0 when done; feat `shards` = its pay; `owned` on the heroes tab).

- [ ] **Step 1: Write the tests:**
  - `a step pays its shards once and writes one reveal` (10 wins → `g_wins` step 1, +10 shards, one `normal` reveal; the same credit again → no shards).
  - `two tallies at once never pay one step twice` (`Promise.all` of two credits that each reach step 1 → +10 shards in all).
  - `a feat pays 60 or 120 once` (`h_monk` 60 `hard`; `r_three_one_action` 120 `very_hard`; again → nothing).
  - `quitting early gives no progress but ends the streak` (streak 4, `quit_early` → streak 0, counters, quests and shards unchanged, no lines).
  - `a tie counts as a battle played, not a win, and ends the streak`.
  - `the first win of the day pays 5 once` (two wins the same day → one `First win of the day` line); `the third win in a row pays 2 more` (lines on wins 3 and 4, not 1 and 2); `a loss ends the streak`.
  - `Survival match wins pay the bonuses per match` (mode `survival`: lines returned, coins paid at once).
  - `a pack moves "Open packs" and checks "Own heroes"`; `a craft moves "Craft cards"`; `XP to level 5 pays "Reach level" on the next checkLive`.
  - `a 5-win Survival run moves the weekly Survival quest and "Best Survival run"`.
  - `day-one credit sets wins and best run from the old stats, pays reached steps once and writes one summary` (total_wins 60, highest run 5, 25 heroes, 2 holographics, level 12 → steps `g_wins` 2, `g_best_survival` 2, `g_heroes` 1, `g_holo` 1, `g_level` 2 = 8 steps, 10+20+10+20+10+10+10+20 = 110 shards, one `summary` `{ steps: 8, shards: 110 }`; a second `ensureBackfill` pays nothing; a later win makes `wins` 61).
  - `quest reveals from several battles merge into one per quest` (Play 3 battles 0→1 then 1→2 → one reveal `before 0, after 2`).
  - `seen reveals are deleted, others stay`; `getReveals runs the day-one credit first`.
  - `getAchievements shows each tab, steps done and shards earned`; `a hero not owned shows owned false`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Check** `node --check backend/progress.js`.
- [ ] **Step 4: Commit** `feat(progress): achievements, bonuses, day-one credit and pending reveals`

### Task 10: Count every ending of a counted battle

**Model:** Opus · **Depends on:** Tasks 5, 6, 9

**Files:** Modify `backend/gameManager.js` (`checkWinCondition` 5705-5747, `handleGameCompletion` 8135-8228, `payBattle` 8238-8260, `settleSurvivalRun` 8076-8095), `backend/gameServer.js` (create the service next to `questService` at 646 and set `gameManager.progress`; delete `awardQuestProgress` 654-672 and its calls at 1207 and 1348); Delete `backend/quests.js`; Test `backend/test/progressflow.test.js`; Modify `backend/test/levels.test.js` (replace the `daily quest coins` describe, lines 73-84, with a 10-coin quest through `ProgressService`).

**Interfaces:**
- Consumes: `tallyBattle` (Task 5), `ProgressService.recordBattle` / `recordSurvivalRun` (Task 9), `endingFor` (`economy.js`).
- Produces:
  - `gameManager.progress: ProgressService | null` (set by `gameServer.js`).
  - `countsForProgress(game) -> boolean` (`['random', 'draft', 'survival']` and `!game.isFriendly`).
  - `settleProgress(game, winnerId, reason) -> Promise<Record<playerId, { bonusCoins: number, lines: CoinLine[] }>>`: first `await Promise.resolve()` (the logging wrapper writes the final action synchronously after the action returns, so one microtask later the log is complete); returns `{}` for a battle that does not count; otherwise builds `TallyInput` from the game (`fullWin` = `reason === 'victory'` and a winner; `turnsTaken`), and for each seat with an account calls `recordBattle` with that player's ending (`endingFor` with `ownHeroesDown`, exactly as `payBattle`), side tally, `team` names and `wentSecond` (from `game.firstPlayerIndex`). Never throws (logs and returns `{}`).
  - `handleGameCompletion`: right after `game.rewardsSettled = true` and **before** the Survival return, `game.progressSettled = this.settleProgress(game, winnerId, reason)`.
  - `getProgressSettled(gameId) -> Promise | null`.
  - `checkWinCondition` also calls `handleGameCompletion(game.id, null, 'tie')` for a Survival tie (Survival returns before paying coins, so only the tally runs).
  - `settleSurvivalRun` calls `this.progress.recordSurvivalRun(userId, wins)` after the payout.

- [ ] **Step 1: Write the tests** in `progressflow.test.js` (real engine from `support/battle.js`, real test database, two mapped accounts, `gm.progress` set to a `ProgressService` with a fixed clock):
  - `the tally sees the attack that ended the battle` (side 0 defeats the last enemy with `basicAttack` → side 0 account `defeats` counter 3).
  - `a win on the board counts both players` (winner `wins` 1, loser `wins` 0; both `Play 3 battles` 1).
  - `a surrender win counts as a win, and every event counts for the winner`; `the quitter who lost no hero gets nothing but loses the streak` (via `surrenderGame`).
  - `a disconnect forfeit counts like a surrender` (`finishDisconnectedGame`); `a disconnect during the draft is a win with nothing else` (phase `draft`, empty log → winner `wins` 1, `damage` 0).
  - `an abandoned battle counts for nobody`.
  - `a Survival match counts per match, a tie included`; `a Survival run of 5 wins moves the weekly`.
  - `friend rooms, the tutorial and Gauntlet never count` (`isFriendly`, mode `tutorial`, mode `gauntlet` → no counters, no quest rows with progress, no reveals).
  - `repeated win checks and a late surrender count once` (4 × `checkWinCondition`, then `handleGameCompletion(…, 'surrender')` → `wins` 1, one first-win payment).
  - `in a Monk mirror the defending side gets Deflect` (both teams Monk; side 1's Monk deflects twice → side 1 account has `h_monk`, side 0 none).
  - `a battle that ends after midnight counts for the new day` (clock moved past 00:00 UTC between start and end → quest rows and first-win date are the new day's).
  - In `levels.test.js`: `a finished daily quest pays 10 coins and 15 XP` (`applyQuestProgress` with `wins: 1` on a fresh account whose dailies are preset to include `d_win1`).
- [ ] **Step 2: Implement**, then delete `backend/quests.js` and every require of it (`gameServer.js` line 4).
- [ ] **Step 3: Check** `node --check backend/gameManager.js backend/gameServer.js backend/progress.js`; `grep -rn "require('./quests')\|require('../quests')" backend` finds nothing.
- [ ] **Step 4: Commit** `feat(progress): tally every ending of a counted battle`

### Task 11: Bonus coin lines on the end screen

**Model:** Opus · **Depends on:** Task 10

**Files:** Modify `backend/economy.js` (`battleLine`), `backend/gameManager.js` (`payBattle`), `backend/gameServer.js` (`handleRegularGameCompletion` 1128-1213, `checkSurvivalGameCompletion` 1240-1440); Test `backend/test/gameServer.test.js` (the tests at 199-224 and 226-260, and 407-416), `backend/test/rewards.test.js`.

**Interfaces:**
- Produces: `battleLine(ending, heroesAlive, coins) -> CoinLine | null` in `economy.js`: `win` → `Win, N heroes alive` (`1 hero alive` for one), `win_by_surrender` → `Win by surrender`, `loss` → `Good fight`, `tie` → `Tie`, `quit_early` → `null`.
- `payBattle`'s coins promise awaits `game.progressSettled`, then pays the battle coins and returns per player `{ coins: battle + bonus, battleCoins: battle, total, lines: CoinLine[] }` (battle line first, then the bonus lines).
- `victory-points-update` (random, draft, friend rooms) gains `lines: CoinLine[]`; `pointsAwarded` stays the battle coins only; `victoryPointsGained` = battle + bonus + level-up coins; `oldVictoryPoints` = the balance before the battle paid anything.
- Survival: after a match, `checkSurvivalGameCompletion` awaits `gameManager.getProgressSettled(gameId)` and sends each player with bonus coins `victory-points-update` `{ type: 'survival_bonus', gameMode: 'survival', pointsAwarded: 0, victoryPointsGained, oldVictoryPoints, newVictoryPoints, totalVictoryPoints, lines }`.
- Consumes: `presetQuests` (Task 8).

- [ ] **Step 1: Write and update the tests:**
  - `battleLine` cases: `('win', 2, 4)` → `{ label: 'Win, 2 heroes alive', coins: 4, bonus: false }`; `('win', 1, 3)` → `'Win, 1 hero alive'`; `('quit_early', 0, 0)` → `null`.
  - Update `a player who surrenders at once…` (line 199): preset the winner's dailies to `d_draft2`, `d_win2`, `d_crit2` (none finishes); `won.pointsAwarded` 3, `won.victoryPointsGained` 8, `won.lines` deep-equals `[{ label: 'Win by surrender', coins: 3, bonus: false }, { label: 'First win of the day', coins: 5, bonus: true }]`; the quitter's `lines` `[]` and +0.
  - Update `a winner who levels up…` (line 226): same preset; `victoryPointsGained` = 3 + 5 + level-up coins; drop the `quests-update` `vpGained` arithmetic (lines 255-258): the balance equals `coins.newVictoryPoints`.
  - Update `friendly wins still do not count toward quests` (line 407): no row in `player_quests` with progress above 0 and no `pending_reveals` row for the host.
  - `the third win in a row shows "3 wins in a row +2"` (three random wins for one account).
  - `a Survival match win sends its bonus lines` (`type: 'survival_bonus'`, `First win of the day` 5).
  - In `rewards.test.js`, `getPayout's coins include the bonus once` (repeated `checkWinCondition` → the winner's balance is battle + 5, once).
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Check** `node --check backend/economy.js backend/gameManager.js backend/gameServer.js`.
- [ ] **Step 4: Commit** `feat(rewards): first-win and streak coins as their own end-screen lines`

### Task 12: Socket messages, the achievements route, and the shop hooks

**Model:** Opus · **Depends on:** Tasks 9, 10

**Files:** Modify `backend/gameServer.js` (`get-quests` 2502-2510, `authenticate` 1599-1660, new `get-reveals` and `reveals-seen` beside `get-quests`, new `GET /api/achievements` near `/api/player-stats` at 503, `createShopRouter` at 601, tutorial completion), `backend/shop.js`; Test `backend/test/gameServer.test.js`, `backend/test/trust.test.js`.

**Interfaces (Produces):**
- `quests-update` → `{ daily: QuestView[], weekly: QuestView | null, dailyResetAt, weeklyResetAt, quests: [...daily, weekly], completed: [] }` (`quests` and `completed` only for old pages); sent on `get-quests` and, after a counted battle is settled (`getProgressSettled`), to each of its players.
- C→S `get-reveals` (no data) → S→C `reveals` `{ reveals: Reveal[], totals: { coins, level, xp, shards } }` (`totals` = the account now).
- C→S `reveals-seen` `{ ids: number[] }` (non-numbers ignored; only the sender's rows deleted).
- `GET /api/achievements` (`auth.requireUser`) → `{ success: true, ...AchievementsView }`; 401 without a token.
- On `authenticate` success: `progress.ensureBackfill(userId)` (not awaited by the reply; errors logged).
- `createShopRouter({ database, getHeroes, auth, random, progress })`: after a pack is saved, `progress.afterPack(userId)`; after a craft, `progress.afterCraft(userId)`; a progress failure never fails the purchase. The tutorial's completion calls `progress.checkLive(userId)`.

- [ ] **Step 1: Write the tests:**
  - `get-quests answers three dailies, the weekly, reset times, and the old fields` (`quests.length` 4, `completed` `[]`); `a finished battle sends both players a fresh quest list`.
  - `get-reveals sends pending reveals and the account totals`; `reveals-seen deletes them`; `reveals-seen cannot delete another account's reveals`.
  - `two devices get the same reveals and one "seen" clears both` (two `loggedInClient`s for one account).
  - `the first login after go-live credits old progress once` (an account with `total_wins` 12 set directly → after `authenticate`, `get-reveals` has one `summary` with `g_wins` step 1; a second login adds none).
  - `/api/achievements needs a login and answers 19, 40 and 7 entries`.
  - In `trust.test.js` (`describe('shop')`): `a pack moves "Open packs"` (counter `packs` 1); `a craft moves "Craft cards"`; `a pack still opens when progress fails` (`progress.afterPack` throws).
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Check** `node --check backend/gameServer.js backend/shop.js`.
- [ ] **Step 4: Commit** `feat(server): quest list, pending reveals and achievements over the wire`

### Task 13: Holographic crafting on the server

**Model:** Opus · **Depends on:** Tasks 7, 12

**Files:** Modify `backend/database.js` (`craftHolo` beside `craftHero` at 1015), `backend/shop.js` (`POST /craft-holo`, header comment); Test `backend/test/trust.test.js`, `backend/test/shards.test.js`.

**Interfaces (Produces):**
- `craftHolo(userId, heroName, price) -> { success: true, shards, holo_heroes } | { success: false, error: 'Not enough shards.' }` (guarded `WHERE id = ? AND shards >= ?`; adds to `holo_heroes` only).
- `POST /api/shop/craft-holo` body `{ heroName }` → `{ success, heroName, hero, shards, holo_heroes, available_heroes }`; refusals 400: `Hero name is required`, `Hero not available` (unknown or disabled), `You don't have this hero yet.`, `You already have this holographic.`, `Not enough shards.` Inside `runExclusive`; then `progress.afterCraft(userId)` (which also checks "Own holographics"). `POST /craft` is unchanged and still ignores a holo flag.

- [ ] **Step 1: Write the tests:** `craftHolo spends 200 shards and adds the holographic`; `craftHolo refuses with 199 shards`; route: `crafting a holographic needs a login`; `it spends 200 and the holographic is owned`; one test per refusal above; `two holographic crafts at once with 200 shards make exactly one` (different heroes); `a holographic craft moves "Craft cards" and "Own holographics"`; `a pack still treats a crafted holographic as a repeat` (owned holo drawn → `kind 'repeat'`, 10 shards).
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Check** `node --check backend/database.js backend/shop.js`.
- [ ] **Step 4: Commit** `feat(shop): craft a holographic for 200 shards`

### Task 14: Server review

**Model:** Opus · **Depends on:** Tasks 1-13

- [ ] **Step 1:** A fresh reviewer reads the spec and `git diff main...quests-achievements -- backend`; checks every number and text against the spec tables, every payout for a guard and for `runExclusive`, every counted/not-counted mode, the tally's microtask against the logging wrapper (`gameManager.js` end), and that no field players see in the log changed. No test runs.
- [ ] **Step 2:** Fix findings, each with a written test; commit `fix: server review findings`.

## Part 2: site, working and plain (Opus)

### Task 15: Site data: types, socket, reveal order

**Model:** Opus · **Depends on:** Task 12

**Files:** Modify `frontend/src/types.ts` (replace `Quest`, `QuestsUpdate`, `PendingQuestReward` at 242-275; the socket maps at 349 and 397), `frontend/src/socketService.ts` (beside `getQuests` at 233), `frontend/src/App.tsx` (state at 143-144, the `quests-update` listener at 1099-1131, the `GameLobby` props at 1860-1862, both `victory-points-update` listeners at 998 and 1064), `frontend/src/useQuestReveal.ts` (imports the two XP helpers back); Create `frontend/src/lobby/revealOrder.ts`, `frontend/src/lobby/revealOrder.test.ts`.

**Interfaces (Produces):**
- Types mirroring the server: `QuestView`, `QuestsUpdate` (`daily?`, `weekly?`, `dailyResetAt?`, `weeklyResetAt?`, `quests`, `completed`), `Reveal` (the three kinds of Task 9), `RevealsMessage = { reveals: Reveal[], totals: { coins, level, xp, shards } }`, `CoinLine`, `AchievementView`, `AchievementsView`.
- `socketService.getReveals()`, `socketService.markRevealsSeen(ids: number[])`.
- `revealOrder.ts`: `orderReveals(reveals: Reveal[]) -> Reveal[]` (quests that only moved, then finished quests, each in server order; then the `summary`; then achievements `normal`, `hard`, `very_hard`); `questKey(scope: 'daily' | 'weekly', id: string) -> string` (`'<scope>:<id>'`); `xpForLevel` and `fromAbsoluteXP` move here from `useQuestReveal.ts` (which imports them back until Task 16 deletes it); `displayTotals(live: { coins, level, xp }, unplayed: Reveal[]) -> { coins, level, xp }` (live minus the unplayed quests' coins and XP, through `fromAbsoluteXP` and absolute XP, minus 20 coins per level the unplayed XP crosses; never below 0); `questsOf(update: QuestsUpdate) -> { daily: QuestView[], weekly: QuestView | null }` (falls back to `quests` when `daily` is missing).
- App state: `quests: { daily, weekly, dailyResetAt, weeklyResetAt }`, `reveals: Reveal[]`; on `reveals`, the user's coins, level, XP and shards are set from `totals`; `rewardsData` gains `coinLines?: CoinLine[]` from `victory-points-update.lines` (including `survival_bonus`).

- [ ] **Step 1: Write the tests** in `revealOrder.test.ts`: `quests come first, forward-only before finished`; `the day-one summary comes first of the achievements`; `achievements go normal, hard, very hard`; `displayTotals takes off unplayed quest coins and XP` (live 130 coins, level 4, 10 XP; one unplayed quest +10 coins +15 XP that crossed level 3→4 → `{ coins: 100, level: 3, xp: 70 }` with `xpForLevel(3) = 75`); `displayTotals never goes below zero`; `questsOf reads an old server's list`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Check** `npx tsc --noEmit`, `npm run lint` in `frontend/`.
- [ ] **Step 4: Commit** `feat(site): quest, reveal and achievement types; reveal order`

### Task 16: The reveal sequence (plain)

**Model:** Opus · **Depends on:** Task 15

**Files:** Create `frontend/src/lobby/useLobbyReveals.ts`, `frontend/src/lobby/useLobbyReveals.test.ts`, `frontend/src/lobby/revealTimings.ts`, `frontend/src/components/lobby/AchievementReveal.tsx`, `frontend/src/components/lobby/AchievementReveal.test.tsx`; Modify `frontend/src/components/GameLobby.tsx` (13-16, 57-59, 81-108, 398-414, 487-489; ask `getReveals()` on mount and after the Shop or Binder closes), `frontend/src/components/ui/DevScreens.tsx`; Delete `frontend/src/useQuestReveal.ts`, `frontend/src/useQuestReveal.test.ts` (move its `xpForLevel`/`fromAbsoluteXP` tests to `revealOrder.test.ts`), `frontend/src/components/QuestRewardModal.tsx`, `QuestRewardModal.test.tsx`, `frontend/src/styles/QuestRewardModal.css`.

**Interfaces:**
- Consumes: `orderReveals`, `displayTotals`, `questKey` (Task 15).
- Produces:
  - `revealTimings.ts`: `QUEST_MS = { glow, fill, stamp, hold: 1460, fly }`, `ACHIEVEMENT_MS = { normal: 3000, hard: 4000, very_hard: 5800 }`, `STILL_PLAQUE_MS = 2000` (Fable tunes the values inside the mockup in Tasks 23-24; the names stay).
  - `useLobbyReveals({ reveals: Reveal[], live: { coins, level, xp }, onSeen(ids: number[]): void }) -> { current: { reveal: Reveal, phase: RevealPhase } | null, display: { coins, level, xp }, shownProgress: Record<string, number>, skip(): void, still: boolean }`. `RevealPhase` = quest `'glow' | 'fill' | 'stamp' | 'amounts' | 'fly'`; achievement and summary `'drop' | 'stamp' | 'shards'`. Each reveal is marked seen (`onSeen([id])`) when it ends or is skipped; a reveal not yet seen plays again next visit. `still` = `getAnimSpeed() === 'off'`: quest values land at once; a plaque shows `STILL_PLAQUE_MS` and goes. Sounds: `quest` when a quest is stamped done and when a plaque lands, `coin` as coins land and as shards reach the Binder, `levelup` on a level up.
  - `AchievementReveal` props `{ reveal: Reveal, phase: RevealPhase, still: boolean, onSkip(): void }`: a plain plaque (class `ach-plaque ach-plaque--<strength>`) with the text, "Hard feat"/"Very hard feat" or "Step N", and `+N shards`; the day-one `summary` reads `Past play earned N achievement steps` and `+N shards` (wording is the builder's within the mockup gate of Task 21).
  - The whole lobby is the skip target: a tap or click during a reveal calls `skip()`; nothing needs a tap.
  - Dev screens: `/#screens/quest-reveal?kind=progress|done|level|weekly`, `/#screens/achievement-reveal?strength=normal|hard|very_hard`, `/#screens/reveals` (the mockup's `all` state: three quests, one finished, then a normal step and a hard feat), `/#screens/day-one`. Remove `quest-reward`.

- [ ] **Step 1: Write the tests** (fake timers):
  - `reveals play in order and each is marked seen once`; `a tap skips the running reveal to its end and marks it seen`; `a reveal not finished is not marked seen` (unmount mid-way).
  - `while reveals are pending the top bar shows the totals before them, then the live totals`.
  - `amounts wait 1.46 s before they fly`; `a normal plaque lasts about 3 s, a hard one 4 s, a very hard one about 6 s` (phases reach their end within `ACHIEVEMENT_MS` + 100 ms).
  - `animations off: values land at once and a plaque shows for 2 s`.
  - `no modal and no OK button` (`queryByRole('button', { name: /ok/i })` is null in the lobby).
  - `quest done plays the quest sound, coins the coin sound, a level up the levelup sound` (mock `playSound`).
  - `AchievementReveal shows the step, the strength and the shards`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Check** `npx tsc --noEmit`, `npm run lint`.
- [ ] **Step 4: Commit** `feat(lobby): reveals play by themselves, a tap skips; the OK modal goes`

### Task 17: The lobby quest box (plain)

**Model:** Opus · **Depends on:** Tasks 15, 16

**Files:** Modify `frontend/src/components/lobby/PlayerPanel.tsx`, `frontend/src/components/GameLobby.tsx` (the reset countdown at 146-160 also asks again at Monday 00:00 UTC); Create `frontend/src/components/lobby/PlayerPanel.test.tsx`.

**Interfaces:**
- `PlayerPanel` props: replace `quests`, `pendingQuestIds`, `revealStage` with `daily: QuestView[]`, `weekly: QuestView | null`, `weeklyResetAt: string | null`, `shownProgress: Record<string, number>`, `revealing: { key: string, phase: RevealPhase } | null`.
- Markup (Fable styles it in Task 23): each row `li.lobby-quest[data-quest=<questKey>]` with `.lobby-quest-text`, `.lobby-quest-progress` ("1/3", or a tick when done), and `.lobby-quest-foot` holding the bar and `.lobby-quest-reward` on the same line; a finished row has `.completed` and `.lobby-quest-reward.is-paid`; the weekly row is last, `.lobby-quest--weekly`, with the label `This week · N days left` (`N` = whole days to `weeklyResetAt`, rounded up; `1 day left` for one). The heading note keeps the daily countdown.

- [ ] **Step 1: Write the tests:** `three dailies, then the weekly with "This week · 3 days left"`; `a row shows "1/3" and its reward on the bar's line` (`10` coins, `15 XP`; weekly `50` and `50 XP`); `a finished quest shows a tick and its reward greyed`; `a row with a pending reveal shows its progress before the reveal`; `"1 day left" on Sunday`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Check** `npx tsc --noEmit`, `npm run lint`.
- [ ] **Step 4: Commit** `feat(lobby): three daily quests and the weekly in the quest box`

### Task 18: End-of-battle coin lines (plain)

**Model:** Opus · **Depends on:** Tasks 11, 15

**Files:** Modify `frontend/src/components/RewardsDisplay.tsx`, `frontend/src/components/BattlePhase.tsx` (1010), `frontend/src/components/SurvivalMode.tsx` (261), `frontend/src/components/ui/DevScreens.tsx`; Test `frontend/src/components/RewardsDisplay.test.tsx`.

**Interfaces:** `RewardsDisplay` gains `coinLines?: CoinLine[]`; each line renders `li.reward-line` (`.reward-line--bonus` when `bonus`) with its label and `+N`; no lines → today's single amount. Dev screen `/#screens/battle-end` (the mockup's `battle-end`: win 2 heroes alive +4, first win +5, 3 in a row +2).

- [ ] **Step 1: Write the tests:** `one line per payout, the bonus lines marked` (`Win, 2 heroes alive +4`, `First win of the day +5`, `3 wins in a row +2`); `the total is the sum of the lines plus level-up coins`; `no lines shows the old single amount`; `a Survival bonus shows on the Survival end screen`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Check** `npx tsc --noEmit`, `npm run lint`.
- [ ] **Step 4: Commit** `feat(rewards): a line for each coin payout`

### Task 19: The achievements book in the Binder (plain)

**Model:** Opus · **Depends on:** Tasks 12, 15

**Files:** Create `frontend/src/components/binder/AchievementsBook.tsx`, `frontend/src/components/binder/useAchievements.ts`, `frontend/src/components/binder/AchievementsBook.test.tsx`; Modify `frontend/src/components/HeroCollection.tsx` (the `binder-top` at 205-217), `frontend/src/components/binder/BinderStatus.tsx` (unchanged API), `frontend/src/components/ui/DevScreens.tsx`.

**Interfaces:**
- `useAchievements(signedIn: boolean) -> { view: AchievementsView | null, loading: boolean, error: string | null, retry(): void }` (GET `/api/achievements` with `authHeaders()`; 404 or network → `"Achievements aren't available right now."`; loads when the Achievements side first opens).
- `HeroCollection`: two buttons beside `BinderFilter`, `Cards` and `Achievements` (`aria-pressed`), shown only signed in; the shard balance stays at the top on both sides.
- `AchievementsBook` props `{ view: AchievementsView, tab: 'general' | 'heroes' | 'rare', onTab(tab): void }`: tabs `General 19`, `Heroes 40`, `Rare feats 7`; pages of 4 entries a side on phones and 6 on a computer, rare feats 2 a side, arrows to turn; a career shows its step pips (reached ones `.on` with a tick), `value / next step` or `Done`, and the next step's shards; a feat shows `Hard feat` or `Very hard feat`, `Done · N shards earned` or `Not done yet`; rare feats a `.ae.rare` plate with a medal dark until done; a hero not owned greyed with `Not owned`. Status line: `Page X of Y · N steps done · N shards earned from achievements`.
- Dev screen `/#screens/achievements?tab=general|heroes|rare` with canned data (the mockup's `book-*` states).

- [ ] **Step 1: Write the tests:** `Cards and Achievements switch the Binder's side`; `tabs show their counts`; `a career shows its reached steps and the next step's shards` (`g_wins` value 63: pips 10 and 50 on, `63 / 200`, `40` shards); `a done career says Done`; `a feat says Hard feat and Not done yet, or Done · 60 shards earned`; `a very hard hero feat says Very hard feat` (Pyromancer); `a hero not owned is greyed and says Not owned`; `the status line counts steps and shards earned`; `a 404 shows "Achievements aren't available right now."`; `signed out, there is no Achievements button`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Check** `npx tsc --noEmit`, `npm run lint`.
- [ ] **Step 4: Commit** `feat(binder): the achievements book`

### Task 20: Craft holographic in the Binder (plain)

**Model:** Opus · **Depends on:** Task 13

**Files:** Modify `frontend/src/components/binder/craftRules.ts`, `useBinderData.ts`, `BinderLargeView.tsx` (the craft block at 141-180), `frontend/src/components/HeroCollection.tsx` (forge start), `frontend/src/components/ui/DevScreens.tsx` (`DevBinder` gains `?craft-holo=yes|short`); Test `craftRules.test.ts`, `useBinderData.test.tsx`, `Binder.test.tsx`.

**Interfaces:**
- `HOLO_CRAFT_PRICE = 200`; `holoCraftState(shards: number, owned: boolean, holo: boolean) -> { show: boolean, canCraft: boolean, shortfall: number }` (`show` only for an owned hero without its holographic).
- `useBinderData` adds `craftHolo(name: string): Promise<CraftResult>` (POST `/api/shop/craft-holo` `{ heroName }`; on success sets `holo` and `shards` from the reply; 404 or no answer → `CRAFT_UNAVAILABLE`; the same timeout and refresh rules as `craft`).
- `BinderLargeView`: for an owned card without its holographic, a `Craft holographic` button with `200 shards` (class `binder-craft-btn binder-craft-btn--holo`), disabled with `N more shards needed` when short; the same confirm, `Craft the holographic <Hero> for 200 shards?`, `Yes, craft`/`Cancel`; on success the existing forge plays (Task 27 makes it end on the holographic finish).

- [ ] **Step 1: Write the tests:** `holoCraftState(200, true, false)` can craft; `(150, true, false)` shortfall 50; `(500, false, false)` and `(500, true, true)` not shown; `an owned card without its holographic shows Craft holographic for 200 shards`; `with 150 shards it is disabled and says 50 more shards needed`; `the confirm names the holographic hero and the price`; `crafting makes the card holographic and lowers the balance`; `a refusal shows the server's message`; `a 404 shows "Crafting isn't available right now."`; `a locked card still shows the 100-shard Craft only`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Check** `npx tsc --noEmit`, `npm run lint`.
- [ ] **Step 4: Commit** `feat(binder): craft a holographic for 200 shards`

## Part 3: look and motion (Fable)

### Task 21: Mockup gate: day-one plaque and Craft holographic button

**Model:** Fable · **Depends on:** nothing (may run any time; dispatch it at the start so the owner's answer is in before Tasks 26-27)

**Files:** Modify `docs/superpowers/specs/2026-11-28-quests-achievements-mockup.html` (new group `6 · Not yet approved` in the `states` list near line 1229).

- [ ] **Step 1:** Add two states in the mockup's own style, at 640×360, 844×390 and the computer size, each with its animations-off still: (a) `day-one`: the one summary plaque saying how many achievement steps past play earned and the shards, whose shards fly into the Binder tile, played before other achievements; (b) `holo-craft`: the Binder's large view of an owned card without its holographic, with `Craft holographic` and `200 shards` in a can-afford state and a can't-afford state (disabled, `50 more shards needed`), then the confirm. Colours from the mockup's token names.
- [ ] **Step 2:** Check each state headless at the three sizes and with animations off.
- [ ] **Step 3: Commit** `docs: mockup, day-one plaque and Craft holographic button`, then show the owner.
- [ ] **Step 4:** **Stop until the owner approves.** Record his rulings at the top of the mockup file and commit `docs: mockup rulings`. Tasks 26 and 27 follow them.

### Task 22: Phone lobby: mode cards in one column

**Model:** Fable · **Depends on:** Task 17

**Files:** Modify `frontend/src/styles/Lobby.css`, `frontend/src/components/lobby/ModeCards.tsx` (class hooks only, if needed); Test `frontend/src/components/lobby/ModeCards.test.tsx`.

- [ ] **Step 1: Write the test** `on a phone the mode cards stack in one column` (the stacked class or attribute the layout keys on is present for 1, 2 and 3 modes).
- [ ] **Step 2: Implement** per the mockup (d2b81bb): on phones Random, Draft and Survival stack in one column; the hero card stays as wide as it is live; the mode column and the panel share the rest 1 to 2, the mode column never under 136px; quest rows 13px; at 640×360 four quest rows plus the tile row fill the panel's height exactly.
- [ ] **Step 3: Check** `/#screens/lobby` headless at 640×360, 844×390 and 1280×720, with two and three modes; `npm run check:tokens`, `npm run lint`.
- [ ] **Step 4: Commit** `style(lobby): mode cards stack on phones`

### Task 23: Quest box look and quest reveal motion

**Model:** Fable · **Depends on:** Tasks 16, 17

**Files:** Modify `frontend/src/styles/Lobby.css` (quest rows), `frontend/src/components/lobby/PlayerPanel.tsx` (motion classes and pieces only), `frontend/src/lobby/revealTimings.ts` (values only); Create `frontend/src/styles/QuestReveal.css`, `frontend/src/lobby/questFlight.ts` (coins and XP flying to the top bar); Test `frontend/src/components/lobby/PlayerPanel.test.tsx`.

- [ ] **Step 1: Write the tests:** `the revealing row carries its phase class` (`is-glow`, `is-fill`, `is-stamp`); `"+10 coins" and "+15 XP" appear beside a finished row in the amounts phase`; `animations off: no flight pieces are made`.
- [ ] **Step 2: Implement** per the mockup states `panel`, `panel-done`, `q-progress`, `q-complete`, `q-two`, `q-level`, `q-weekly`: the row glows, the bar fills (partial progress with a small tick and a few sparks); a finished quest is stamped done, light crosses the bar, the amounts pop up beside the row, hold, and fly to the coin counter and the XP bar; the coin number counts up as each coin lands; a level up bursts the bar and its 20 coins fly too; the weekly's 50 coins fly as more coins.
- [ ] **Step 3: Check** `/#screens/quest-reveal?kind=progress|done|level|weekly` and `/#screens/reveals` headless at the three sizes and animations off; `npm run check:tokens`, `npm run lint`.
- [ ] **Step 4: Commit** `feat(lobby): quest box look and quest reveal motion`

### Task 24: Achievement plaques and the shard stream

**Model:** Fable · **Depends on:** Task 16

**Files:** Modify `frontend/src/components/lobby/AchievementReveal.tsx` (look and pieces only), `frontend/src/lobby/revealTimings.ts` (values only), `frontend/src/components/lobby/PlayerPanel.tsx` (the Binder tile's answer); Create `frontend/src/styles/AchievementReveal.css`, `frontend/src/lobby/shardFlight.ts`; Test `frontend/src/components/lobby/AchievementReveal.test.tsx`.

- [ ] **Step 1: Write the tests:** `each strength carries its class and lasts its time` (normal ≈ 3 s, hard ≈ 4 s, very hard 5.5-6 s); `the Binder tile glows and shows the amount when the shards land`; `animations off: the plaque shows still for 2 s, no shards fly`.
- [ ] **Step 2: Implement** per the mockup states `a-normal`, `a-hard`, `a-vhard`, `a-queue`, `all`: normal, a brass plaque drops in under the top bar, the medal is stamped, a glint; hard, the lobby dims, the plaque is stamped down with an ember ring, light turns behind it; very hard, dark, a point of light opens into a flare, the plate slams down with two rings, embers rise. The shards burst out, hang, and stream into the Binder tile, which answers with a glow (rings for the bigger ones) and the amount rising out of it.
- [ ] **Step 3: Check** `/#screens/achievement-reveal?strength=normal|hard|very_hard` and `/#screens/reveals` headless at the three sizes and animations off; `npm run check:tokens`, `npm run lint`.
- [ ] **Step 4: Commit** `feat(lobby): achievement plaques in three strengths`

### Task 25: The achievements book's look

**Model:** Fable · **Depends on:** Task 19

**Files:** Modify `frontend/src/styles/BinderBook.css` or Create `frontend/src/styles/AchievementsBook.css`, `frontend/src/components/binder/AchievementsBook.tsx` (look only), the Cards/Achievements buttons' styles; Test `frontend/src/components/binder/AchievementsBook.test.tsx`.

- [ ] **Step 1: Write the test** `a rare feat not done has a dark medal; done, a lit one` (class on the medal).
- [ ] **Step 2: Implement** per the mockup states `book-general`, `book-heroes`, `book-rare`, `binder-cards`: brass Cards and Achievements buttons beside the filter, the step track (reached steps in brass with a tick, the link between pips filling), the framed rare-feat plates with medals, the status line; the Binder's page-turn feel kept.
- [ ] **Step 3: Check** `/#screens/achievements?tab=…` and `/#screens/binder` headless at the three sizes; `npm run check:tokens`, `npm run lint`.
- [ ] **Step 4: Commit** `style(binder): achievements book look`

### Task 26: End-of-battle lines motion, and the day-one plaque

**Model:** Fable · **Depends on:** Tasks 18, 21 (approved), 24

**Files:** Modify `frontend/src/styles/RewardsDisplay.css`, `frontend/src/components/RewardsDisplay.tsx` (motion only), `frontend/src/components/lobby/AchievementReveal.tsx` (the `summary` look), `frontend/src/styles/AchievementReveal.css`; Test `RewardsDisplay.test.tsx`, `AchievementReveal.test.tsx`.

- [ ] **Step 1: Write the tests:** `the coin lines come in one after another and the total climbs` (line N visible after N steps of the fake clock); `animations off: every line and the final total show at once`; `the day-one plaque shows the steps and the shards`.
- [ ] **Step 2: Implement** the lines per mockup state `battle-end` (bonus lines in gold), and the day-one plaque per the owner's approved Task 21 state.
- [ ] **Step 3: Check** `/#screens/battle-end` and `/#screens/day-one` headless at the three sizes and animations off; `npm run check:tokens`, `npm run lint`.
- [ ] **Step 4: Commit** `feat(rewards): coin lines arrive one by one; day-one plaque`

### Task 27: Craft holographic button look and forge ending

**Model:** Fable · **Depends on:** Tasks 20, 21 (approved)

**Files:** Modify `frontend/src/styles/Binder.css` (the `--holo` button states), `frontend/src/components/binder/craftForge.ts` and `BinderLargeView.tsx` (motion only); Test `frontend/src/components/binder/Binder.test.tsx`.

- [ ] **Step 1: Write the tests:** `a holographic craft's forge ends on the holographic finish`; `animations off: the card is holographic at once`; `a failed holographic craft plays no forge`.
- [ ] **Step 2: Implement** the button's can-afford and can't-afford looks per the owner's approved Task 21 state, and the forge (`craftForge.ts`, unchanged for a hero craft) ending on the holographic finish, without a rainbow border.
- [ ] **Step 3: Check** `/#screens/binder?owned=all&holo=2&hero=Ninja&craft-holo=yes|short` headless at the three sizes and animations off; `npm run check:tokens`, `npm run lint`.
- [ ] **Step 4: Commit** `feat(binder): holographic craft button and forge ending`

## Part 4: review and going live (Opus)

### Task 28: Whole-branch review and the owner's local check

**Model:** Opus · **Depends on:** Tasks 1-27

- [ ] **Step 1:** A fresh reviewer reads the spec and `git diff main...quests-achievements`: spec coverage (every list line, L1-L12, every hero rule), the Review Focus list has its tests, Global Constraints (copy, 12px, tokens, animations off, no tap needed, deploy-gap fields), no non-goal built. No test runs.
- [ ] **Step 2:** Fix findings, each with a written test; commit `fix: final review findings`.
- [ ] **Step 3:** Run the backend (`npm run dev` in `backend/`) and the site (`npm run dev` in `frontend/`) locally. Give the owner the local URL and a short check list: the quest box and a quest reveal, an achievement plaque of each strength, the book's three tabs, a holographic craft, the end-screen lines, the lobby at 640×360; all at once in the dev screens.

### Task 29: Go live — only on the owner's word

**Model:** Opus · **Depends on:** Task 28 and the owner saying "go live". DO NOT START WITHOUT IT.

- [ ] **Step 1: Run the full suites:** `npm test` in `backend/`; `npm test`, `npm run lint`, `npm run check:tokens`, `npm run build` in `frontend/`. Expected: all pass.
- [ ] **Step 2:** Fix every failure (find the cause; a test is changed only when the spec says the old expectation is wrong), re-run until green, commit `fix: failures found before going live`. If `economy.sim.test.js` misses its bounds (15-30, 100-170), **stop**: change no number, report the means and percentiles to the owner.
- [ ] **Step 3:** Confirm nobody is playing (no active battles). From the repo root: `npm run deploy:server`.
- [ ] **Step 4:** Wait until the new server answers: repeat every 30 s `curl -s -o /dev/null -w "%{http_code}" https://heroscall-server.heros-call-backend.workers.dev/api/achievements` until it prints `401` (the old server answers `404`), then wait until 4 minutes have passed since the deploy.
- [ ] **Step 5:** At once: `npm run deploy:site`.
- [ ] **Step 6:** Verify the live site serves the new build: the script name in `curl -s https://heroscall.pages.dev/` (`/assets/index-*.js`) equals the one in `frontend/dist/index.html`.
- [ ] **Step 7:** Merge to main and push: `git switch main`, `git merge --no-ff quests-achievements`, `git push origin main`; report to the owner the commit, the deploy times, and that no phone check has been made yet.
