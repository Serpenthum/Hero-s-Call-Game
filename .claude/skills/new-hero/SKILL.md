---
name: new-hero
description: Use when enabling, implementing, adding or reworking a Hero's Call hero, switching on a disabled hero, or changing any hero's ability, special, stats or card text. The checklist that makes sure nothing a hero touches is forgotten.
---

# New hero checklist (Hero's Call)

Follow this every time a hero is switched on, added, or has its ability or special changed. Work top to bottom and
tick each box. Built from the Hacker build (branch `hacker`, November 2026); the full background is in
`docs/superpowers/specs/2026-11-29-hacker-design.md` ("Appendix: everything a new hero touches", Tables 1 and 2).
Line numbers drift: find code by function name.

David (the owner) is a teacher, not a programmer. Hero's Call is a **public game**: every hero must be equally
strong and equally easy to get. Talk to him in plain words.

## 1. Before building

- [ ] Read the hero's block in `backend/heros.json`. **Edit this file as text only** (Edit with exact strings).
      Never load it and write it back: it has mixed unicode escaping and re-serialising changes every hero.
- [ ] List every effect key the hero uses (run in `backend/`):
      `node -e "const h=require('./heros.json').find(x=>x.name===process.argv[1]);const s=new Set();JSON.stringify(h,(k,v)=>{if(['type','trigger','condition','target','category'].includes(k)&&typeof v==='string')s.add(k+'='+v);return v});console.log([...s].join('\n'))" "Bard"`
- [ ] Search `backend/gameManager.js` and `backend/utils.js` for each value. Anything not found is new engine work.
      The design appendix §0 has a list per disabled hero (Bard `force_reroll`, Pixie `has_ally_alive`, Serpent
      `activated`, Phoenix `revive`, Mime `copy_special`, ...). Also: `activated` specials only get a button for
      categories `activated_aoe` / `activated_aoe_heal` (GM `canHeroActivateSpecial`, `BattlePhase.tsx`), and the
      ally picker only exists for Timekeeper, `requires_ally_target` and `selected_ally`.
- [ ] Write down every rules question (what happens when..., who counts as an ally, once per what) and **ask David
      before coding**. Put his answers in a design doc under `docs/superpowers/specs/`.
- [ ] Check the stats and the power level against the other heroes (equally strong, equally obtainable: no
      special unlock, no pay-only path).

## 2. Wording check (David asked for this)

The standard is `docs/superpowers/specs/2026-11-22-badges-wording-design.md`, section "The style the texts follow".

- [ ] Spelling and word choice of the ability and the special match the style:
  - Keywords with a capital: Focus, Taunt, Poison, Silence, Disarm, Stun, Defense, Accuracy, HP, Turret, Totem,
    Beast, Med Bot.
  - **Silence / Silenced** = can't use abilities. **Disarm / Disarmed** = can't make basic attacks. **Stun /
    Stunned** = both. Taunt is a keyword and stands alone: "Taunt the target.", never "it must Focus Warden on its next turn".
  - Dice with a capital D: "1D4", "2D6". Always "Deal 1D6 damage." / "an extra 1D4 damage".
  - The hero's own name, then "it". No "you", "he", "she". "enemy" and "ally" only; "the target" = the Focused
    enemy. "Can't", never "cannot". "HP", never "health". "Accuracy", never "to hit". No "untargetable". Short
    sentences, a period, no semicolons, digits for numbers.
  - Patterns: "Deal 1D4 damage and Disarm the target on its next turn." / "Once per game: Diplomat can heal allies
    for 2D6 and enemies for 1D6." / "While Cleric is alive, all allies gain +1 Accuracy." / durations "on
    its next turn", "until Ranger's next turn", "once per round", "permanently".
- [ ] Any text change goes in **three places**: `backend/heros.json`, `backend/test/cardtext.test.js`, and the wording
      spec. In the test, move the hero's rows from `SWITCHED_OFF` to `IN_PLAY` and fix the counts in
      `every card text in the spec matches heros.json` (`IN_PLAY.length`, `SWITCHED_OFF.length`). In the spec, move
      the rows from "Switched-off heroes" to "New texts, heroes in play" and fix the counts written there.
- [ ] A new keyword or status also goes in the glossary of the wording spec and in
      `frontend/src/components/HowToPlayModal.tsx` ("Special mechanics").

## 3. Name-clash check (ALL heroes, enabled and disabled)

The battle log, the tally, achievements and sounds match on ability/special **names**. No two may share one.
Past clashes: Dual Defender's "Shield Bash" vs Warden's old special (now "Retaliation").

- [ ] Run in `backend/`:
      `node -e "const m={};for(const h of require('./heros.json'))for(const k of ['Ability','Special'])for(const a of [].concat(h[k]||[]))(m[a.name]=m[a.name]||[]).push(h.name+' '+k);for(const[n,l]of Object.entries(m))if(l.length>1)console.log(n+': '+l.join(', '))"`
      Today it prints two clashes that must be fixed **before** those heroes are enabled:
      `Poison Strike` (Assassin, Serpent) and `System Failure` (Venom, Hacker). Venom's special must be renamed.
- [ ] Also check the new names against `backend/battleLog.js` maps, `backend/tallyHeroes.js` `HERO_RULES` and the
      achievement texts in `backend/progressData.js`. Ask David for the new name.

## 4. Interaction checks (David named these)

For the new hero's **basic attack, ability AND special**, check each case below, write a test for each, and record
the answer in the design doc. **This list grows:** every future hero that acts through, copies, orders or disables
other heroes gets added here.

- [ ] **Hacker's Hack** (the new hero stolen and controlled; `backend/test/hack.test.js`, `hack.targets.test.js`):
  - Sides through `sideOf` / `getOwnerForRules` / `enemiesOf` / `alliesOf`; positions through `standingTeam`;
    area lists through `withoutControlled`; the enemy beside a target through `enemyBeside` (by slot: a fallen
    neighbour is never skipped over). Never `player.team` / `opponent.team` directly.
  - It never hits itself (area, splash, neighbour, random target).
  - Its allies are Hacker's team; its position is Hacker's slot (Haste, Declare War neighbours).
  - A once-per-game special used while stolen is used up for its owner.
  - No end-of-turn or start-of-turn effects fire for it: turn work keys on `getCurrentTurnInfo().hero` (Hacker),
    never on `getActingHero`.
  - Taunts on it are ignored; its own taunts are skipped while controlled.
  - With no one to Focus (it was its team's last hero) only self-only abilities and activated specials work (C6b).
  - Per-turn counters live on the player: a new per-turn player field must be added to `controlTurnFields`
    in `gameManager.js` so it is saved in `game.control.saved` and restored when control returns.
  - Credit: log entries carry `controlledBy`; tally, careers and legacies give the credit to Hacker, never to it.
- [ ] **Hacker's System Failure** (the new hero kills Hacker and loses its special):
  - Every special read goes through `specialsOf` / `isSpecialOn` (`backend/utils.js`, client twin
    `frontend/src/cards/specials.ts`). `backend/test/specialgate.test.js` must stay green; a special found by the
    hero's name needs `isSpecialOn(` in that function (add it to `NAME_KEYED` / `INLINE` there).
  - Decide with David what "lost" means, including effects already gained (Table 1 in the Hacker design).
  - Add a `case '<Special name>':` cleanup to `loseSpecial` in `gameManager.js` if anything lasting must be taken
    back, and a "lost <special> does nothing" test plus the name in the `covered` list in
    `backend/test/speciallost.test.js` (that list test fails for any enabled hero not covered).
  - `resetHeroToOriginalState` clears `specialLost` between Survival battles; clear any new per-battle field there.
- [ ] **Timekeeper's Chrono Shift**: can the ability be ordered? The ordered ally makes every roll itself
      (`runCommandedAbility`). `chronoShiftRefusal` must give the right reason: another Timekeeper, Hacker
      while a hero is already controlled ("can't be ordered"; outside control Chrono Shift may order Hack and the
      control runs on Timekeeper's turn, spec 2026-12-02), no ability, Stunned, Silenced, permanently disabled (dismounted), Bribed. Add a branch
      if the new ability can't be ordered.
- [ ] **Diplomat's Declare War** (`processDiplomatAbility`): ordered basic attacks. Disarmed or Stunned neighbours
      don't attack; a hero with no basic attack (`BasicAttack` "—") doesn't; neighbours are found by object in
      `standingTeam`, never by name. A lone neighbour attacks twice (balance pass 3).
- [ ] **Bribe** (`isBribeProtected`, `abilityEnemyTargets`): abilities and Engineer's Turrets never touch the
      bribing Hoarder; specials and basic attacks do.
- [ ] **Monk's Deflect** (`tryMonkDeflect`), **Warden's Retaliation** (`processCounterAttacks`), **Angel's revive**
      (`processAngelResurrection`), **Bomber's Explosion** (in `updatePassiveEffectsOnDeath`, `killer` null and
      `blame` set).
- [ ] **Mirror match**: the same hero on both teams (`backend/test/mirror.test.js`). Key everything by hero object
      or id, never by name.
- [ ] **Survival**: nothing from one battle survives into the next (`resetHeroToOriginalState`).

## 5. Everything a hero touches

**a = automatic** from `heros.json` once `"disabled": true` is removed. **b = by hand for every hero.**
**c = only for some kinds of hero.** "Fails:" names the existing test that catches it. "Look:" = no automatic
check, a human must look.

Automatic (a), nothing to do but know it happens:
- Draft and Survival pools, Gauntlet, packs, special packs, shop, crafting, binder, collection, profile icons,
  featured hero (all read `!h.disabled`). Card text on the card face (`frontend/src/cards/cardRules.ts`). Database
  (no per-hero columns).
- Exceptions: admin accounts get the hero list only when first created (`database.js`, look); Gauntlet starters
  are a fixed list (`GAUNTLET_STARTER_HEROES`, c).

By hand for every hero (b):
- [ ] Hero news (David, 2026-12-15): add a release at the END of `RELEASES` in `backend/heroNews.js` (a new id;
      the new hero's name in `newHeroes`). Existing players then see the pop-up once at their next login. For a
      changed hero (stats or wording), add a `changes` entry with the WHOLE old card in `before`, copied from
      heros.json BEFORE editing it, and `text: 'buff'|'nerf'` when wording changed. Fails: `heroNews.test.js`.
- [ ] Card text: section 2. Fails: `cardtext.test.js`.
- [ ] Achievement: exactly one hero line in `backend/progressData.js` (David picks text and steps) and a rule in
      `HERO_RULES` in `backend/tallyHeroes.js`, with a test. Fails: `progressData.test.js` ("every enabled hero ...
      has exactly one achievement and no disabled hero has one"), `tallyHeroes.test.js` ("heroTally covers every
      hero achievement").
- [ ] Bump every hero and step count (print the new totals with
      `node -e "const {ACHIEVEMENTS:A,achievementShards:s}=require('./progressData');let c=0,x=0;for(const a of A)(a.kind==='career'?a.steps:[0]).forEach((_,i)=>{c++;x+=a.kind==='career'?s(a,i):s(a)});console.log(A.length,c,x)"` in `backend/`):
  - `backend/test/progressData.test.js`: hero count, `ACHIEVEMENTS.length`, total steps and shards, careers/feats
    count, hero-tab totals (and the test names);
  - `backend/test/progress.achievements.test.js`: `view.tabs.heroes.length`, `view.stepsTotal`, header comment;
  - `backend/test/tallyHeroes.test.js`: `heroes.length`;
  - `backend/test/economy.sim.test.js`: `enabled.length` and the diagnostic text;
  - `backend/test/gameServer.test.js`: `allHeroes.length`, `available_heroes.length` (twice),
    `/api/achievements` heroes length and `stepsTotal`, test names;
  - `backend/test/looks.test.js`: `view.stepsTotal`.
- [ ] Sounds: entry in `HERO_SOUNDS` in `frontend/src/sound/heroSounds.ts` (and triggers / `soundForSpecial` if
      it has reactions), row in `docs/superpowers/specs/2026-11-22-redesign-step6-sound-design.md`. Fails:
      `heroSounds.test.ts` ("every enabled hero in backend/heros.json has an entry or is meant to default").
- [ ] Ability targeting: `backend/test/focus.test.js` "classifyAbility matches the design table" has hand lists
      (`selfAbilities`, `allAbilities`); add the hero if its ability isn't single-enemy. New damaging types or enemy
      targets go in `DAMAGING_TYPES` / `ENEMY_TARGETS` in `backend/abilityTargeting.js` and its mirror in
      `frontend/src/battle/focus.ts`. Fails: `focus.test.js`.
- [ ] Special lost: section 4. Fails: `speciallost.test.js`.
- [ ] Art: `frontend/hero-images/<name lowercase, letters and digits only>.webp` (all disabled heroes have one
      today). Look: no test.
- [ ] Docs: `docs/GAME_ANALYSIS.md` (roster table, enabled/disabled counts), the wording spec, the sound spec,
      `docs/superpowers/specs/2026-11-28-quests-achievements-design.md` (achievement row). Look.
- [ ] Bot: `backend/test/bot.moves.test.js` ("every enabled hero uses each of its kinds of move") passes for the new
      hero; if the hero adds a new kind of choice (a new picker or button), add it to `backend/bot/moves.js`. Fails:
      `bot.moves.test.js`.
- [ ] Bot roles: add the hero to `backend/bot/roles.json` with one of its six roles (ask David which). Fails:
      `bot.roles.test.js`.

Only some kinds of hero (c):
- [ ] New engine effect types, triggers, conditions, targets, categories (section 1). Tests: new scripted battles
      with `backend/test/support/battle.js` (`startBattle`, `setD20`, `setRandom`, `select`).
- [ ] Battle log (`backend/battleLog.js`): `SUMMONS`, status chips, `BONUS_LABEL`, the `AREA` / `TURN_EFFECTS` /
      `DEFENDS` / `OWN` sets, the event-to-action map, state-based reactions. For reactions, turn effects, summons,
      on-death and new statuses. Partly `battlelog.test.js`; look at a real log.
- [ ] Battle events (`backend/battleEvents.js`): cast style comes from effect types; summons and reactions need
      `noteSound` calls in GM. Test: `soundnotes.test.js`, `battleevents.hack.test.js` as a model.
- [ ] Badges for each new lasting status, counter or summon: `frontend/src/battle/badges.ts` (+ `badges.test.ts`),
      the drawing in `frontend/src/components/badges/BadgeSprite.tsx`, `BadgeToken.tsx`, a sample in
      `frontend/src/components/ui/DevScreens.tsx` (the `b(...)` list), and a row in the wording spec's "Every
      badge". Look: no coverage test.
- [ ] Client UI: ally picker or activated-special button (`BattlePhase.tsx`), per-hero card UI (`HeroCard.tsx`).
- [ ] Animations and reduced motion (`frontend/src/battleAnimations.ts`; a hero-specific file like
      `frontend/src/battle/hackMotion.ts` + test; must honour `getAnimSpeed()` 'off' and
      `prefers-reduced-motion`; new frontend files with colours go in `frontend/scripts/check-tokens.mjs`).
      Fails: `npm run check:tokens` for raw colours; look for the motion itself (headless).
- [ ] Legacies: Poison givers and Taunters go in the Venomous / Tank lists in **both** `backend/looks.js` and
      `frontend/src/cards/looks.ts` (keep identical); revive specials in `REVIVES` in `backend/looks.js`.
      Gilded / Enchanted / Holographic looks are CSS, nothing per hero. Look: no test.
- [ ] Tutorial bot (`tutorialBotStep` in `backend/gameServer.js`): fixed heroes, only matters if the hero is
      added to the tutorial. Quests: no hero names (a).
- [ ] How to Play text for a new keyword (section 2).

## 6. Order of work and house rules

- [ ] Work in a git worktree on a branch cut from `main` (`.worktrees/<hero>`), never in the main checkout.
- [ ] Order: rules (server) first, then client, then log / badges / achievements, **animations and drawings
      last**. Model split: animation and drawing on Fable, everything else on Opus.
- [ ] The hero stays `"disabled": true` until the last step, so a half-built hero can't be picked. The
      achievement line and the count bumps ship in the same step as the flip (the tests above assume it).
- [ ] Tests are written alongside the code but **run only once, right before going live**, from the worktree:
  - `cd backend && npm test`
  - `cd frontend && npm test && npm run lint && npx tsc --noEmit && npm run check:tokens && npm run build`
    (tsc had 11 old errors in App.tsx, HeroCard.tsx, CardLayoutTest.tsx; no new ones allowed)
  - smoke: `cd backend && npx wrangler dev` (local, dev config, never prod) in the background, then
    `node scripts/smoke.mjs http://127.0.0.1:8787`; every line `ok`.
  - Fix honestly: a code bug in the code, a wrong expectation in the test. Never skip or weaken a test.
- [ ] Browser checks headless only. **Never open a visible browser window** on David's screen.
- [ ] Prove other matches are unchanged: play the same seeded battles (fixed dice via `test/support/battle.js`,
      teams without the new hero) on `main` and on the branch and diff the battle logs. No ready-made script
      exists; write one in the scratchpad.
- [ ] Hand back to David. Only when he says **"push it live"**: merge, deploy, then poll `/api/heroes` until the
      new card text shows.
- [ ] Tell David plainly what has **not** been checked in a real match or on a phone.

## 7. Lessons from Hacker

- Name-keyed lookups break mirror matches (focus, taunts, Ride Down, Arcane marks, Dual Defender restore, Diplomat
  slot). Use objects or ids.
- `getCurrentTurnInfo` moves on past a hero that just fell; inside a death or mid-action, read the turn fields
  directly.
- `deathTriggerEffects` went stale between actions (reported twice); they are now reset at the start of each
  action. Anything per-action must be reset per action.
- A plan written before parallel branches land goes stale (names changed: Shield Bash -> Retaliation, new Bribe and
  Chrono Shift helpers). Re-read `git log main` before each task.
- Tests written but not run had about 5 wrong expectations in about 180 new tests (e.g. forgetting that every
  action needs a Focus first, counts that assumed the flip). Expect it; fix the expectation, not the code, only
  when the code is right.
- React rebuilds a card when it moves to another parent (the stolen card into Hacker's stack): any animation on the
  old element is cut off. Measure before the new state, animate after it is drawn (see `hackMotion.ts`).
- Turn work must key on the turn hero, not the acting hero, or end-of-turn effects fire for the wrong hero.
- The design appendix itself went stale within a day (line numbers, missed `docs/GAME_ANALYSIS.md`): verify every
  path before trusting it, and update this skill when something here turns out wrong.
