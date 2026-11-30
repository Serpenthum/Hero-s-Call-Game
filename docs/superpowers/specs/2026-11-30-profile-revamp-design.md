# Profile revamp: profile, picture chooser, settings, rules, and the 7-win achievement

Date: 2026-11-30. Branch `profile-revamp` (from main 298635e). Owner: David.
Approved mockup: https://claude.ai/artifact/9Mo6adoRRyrXL4g61qrnMv (source saved beside this file as
`2026-11-30-profile-revamp-mockup.html`; its hero pictures only load on the published page). Where this document and
the mockup disagree, this document wins.

Where a rule is marked **(my call)**, the builder chose it and the owner has not ruled on it. Everything else is the
owner's decision.

## Why

The next Hero's Call project is seasons and titles. Both need a home on the player's profile, and the profile is the
oldest screen left in the game: it predates the lobby, binder and shop redesign, shows a stat the owner no longer
wants (Perfect Survival Runs), and the screens it opens (picture chooser, Settings, How to play) are in the old frame
too. The rules text is long and partly wrong. This project clears that ground. It does not build seasons or titles.

## Goals

1. The profile matches the mockup on computer (1280×720) and phone sideways (640×360), with two empty, clearly
   reserved spots for the next project: a title under the name and a "This season" box.
2. "Perfect Survival Runs" is gone from everything a player reads.
3. The picture chooser, Settings and How to play use the same window frame as the profile and match the mockup.
4. The rules are short (about 150 words), fit one screen on a computer, and every line is true of the game today.
5. Winning 7 in a Survival run is an achievement with three steps (1, 5 and 10 times) and large shard rewards.

## Non-goals

- Seasons, ranks, leaderboards, titles. Only their empty spots are drawn.
- New settings, or removing any setting.
- Any change to battles, matchmaking, Survival prizes or the rest of the achievements book.
- The lobby's player panel and top bar (Sign out stays where it is).

## Anti-goals (a failure even if it works)

- A rule on the How to play screen that the game does not follow.
- The reserved spots looking like broken or loading content in the live game (see "Reserved spots").
- A player who already has 7-win runs not being paid for them.
- Any scrolling on the computer versions of the four screens at 1280×720.

## Approaches

1. **Restyle in place (chosen).** Keep `ProfileModal`, `SettingsModal`, `HowToPlayModal` and the icon selector as
   they are wired today (opened from the lobby; closing Settings or How to play returns to the profile) and rebuild
   their markup and CSS to the mockup, sharing one window frame. Smallest change, no navigation risk.
2. One profile "book" with tabs (Profile / Settings / Rules) in a single window. Fewer windows, but the mockup the
   owner approved shows four separate windows, and Settings and rules are also reached from the tutorial and dev
   screens on their own.
3. A full-screen profile page like the binder. More room for seasons later, but a bigger build than this step needs,
   and the season content is not designed yet.

The owner approved the mockup, which is approach 1.

## The shared window frame

All four screens use one frame (new shared CSS, built from `tokens.css` only): walnut panel, 2px `--brass-hi`
border, header bar 64px (38px on phones) with the title centred in the display font, the X at top right
(`CloseButton`), and optional buttons at top left. This follows the button placement rule in
`2026-11-29-survival-redesign-design.md` (way out top right). Clicking the dark backdrop closes, as today.

## Profile

Window title "Profile". Top left: two labelled buttons, "How to play" and "Settings" (icon plus words, on phones too).

**Left column**
- The player's picture, large, with a "Change picture" strip across its bottom. Tapping anywhere on the picture opens
  the chooser. The separate "Change icon" button goes.
- Username in the display font.
- Title spot (reserved, see below).
- Level medallion, "Level N", "xp / needed XP" and the bar. Uses the existing level data (`XPBar`'s numbers).

**Middle column**
- "Record": four tiles: Wins, Losses, Win rate, Best Survival run. Best Survival run shows the number and 7 dots,
  filled up to the number. Win rate is whole percent, "0%" with no games.
- "Collection": four bars with "N of M": Heroes (owned enabled heroes of all enabled heroes), Holographics (owned
  holographics of all enabled heroes), Enchanted (heroes the player has the Enchanted finish for, of all enabled
  heroes; added by the owner 2026-11-30), Achievements (steps earned of all steps in the book) **(my call: counting
  steps, not whole achievements, so the bar moves more often)**. The profile gets this from the existing
  achievements data, not from `/api/player-stats`. On phones these are four short text chips
  with no bars; Holographics and Enchanted show the count only.
- "This season" box (reserved, see below).

**Right column: "Most played"**
- Replaces "Favorite Hero". The player's three most used heroes from `hero_usage_count`, most used first: the first
  large with a gold border, the next two as rows. Each shows picture, name and "Played N times". Ties break by
  name **(my call)**.
- Fewer than three heroes played: show the ones there are. None: "Play a battle to see your most played heroes."
- The full `HeroCard` no longer appears on the profile.

**Removed**: the "Perfect Survival Runs" tile, the "Quick Stats" heading, the "ranked games" message.

**Phone**: two columns as in the mockup (identity left; tiles, most played row, collection chips, season strip
right). Nothing scrolls at 640×360.

### Reserved spots

In the mockup the title spot and season box are green dashed placeholders so the owner could see where the next
project lands. **In the live game they are not drawn at all** until that project fills them **(my call)**: the
layout must leave their room (the name block and the middle column are laid out so a title line and a season box can
be added without moving anything else), but players see no dashed boxes and no "coming soon" text.

## Change picture

Window title "Choose your picture". A grid of the heroes the player owns, and only those (today unowned heroes are
listed greyed with a padlock). Owned heroes in name order. The current picture has a gold ring and a tick. If the current picture is a
hero the player does not own (new accounts start with Sorcerer whether they own it or not), it is shown first, ringed,
so there is always a ring **(my call)**; once they pick another it is gone from the grid. Tapping a
hero saves it and closes the chooser, as today. Foot line: "Tap a hero you own. New heroes show up here when you get
them."

Pictures keep a readable size with the name under each. When the owned heroes do not fit, the grid pages with the
binder's side arrows and page dots (reuse the binder's arrow button styling; no page-turn animation needed). It does
not shrink pictures until names drop off, which is what the current fitting code does. Page size is whatever fits:
8 × 3 at 1280×720 in the mockup; on a phone, as many columns and rows as keep pictures at least 56px with names
**(my call)**.

## Settings

Window title "Settings". Every current setting is kept with its current behaviour and storage. Two groups side by
side on a computer, stacked and scrolling on a phone:

- **Battle**: Battle animations (Off / Fast / Normal), Auto end turn, Holographic shine (the current "Show
  holographic effects", renamed).
- **Sound**: Sound effects (slider and switch on one row), Music (slider and switch on one row), Connection (the
  ping reading and its hint).

The slider is disabled when its switch is off, as today, and the sound-effects slider still plays a test sound on
release. The percent readout under the old volume rows is dropped **(my call)**. Credits sit in a strip along the
bottom with the existing `CREDITS_TEXT`.

## How to play

Window title "How to play". Six boxes; three columns by two rows on a computer with no scrolling. On a phone, two
pages of three boxes turned with the binder's side arrows, with page dots (page 1: Win + Your turn in one box,
Attacking, Abilities and specials; page 2: Words on cards, Modes, and a third box only if the text needs it).

Text, to be used as written unless the check below finds a line untrue:

- **Win**: Defeat all three enemy heroes.
- **Your turn**: One of your heroes acts. It can attack once and use its ability once, in any order. Then end your
  turn.
- **Attacking**: Roll a 20-sided die and add your Accuracy. Reach the target's Defense and you hit. Then roll your
  damage dice. / Rolling a 20 is a critical hit: full damage, no roll.
- **Abilities and specials**: Every hero has one ability you choose to use and one special that works by itself. Tap
  any card to read them. / If you go first, your first hero can't use its ability on turn 1.
- **Words on cards**: Advantage: Roll twice, keep the higher. Disadvantage: Roll twice, keep the lower. Taunt:
  Enemies must target this hero. Poison: Damage at the end of its turn. Silence: No abilities. Disarm: No attacks.
  Stun: No attacks or abilities.
- **Modes**: Random: You both get a random team. Draft: Ban one hero, then pick three. Survival: Costs 20 coins. Win
  7 battles before you lose 3. Heroes that win are used up for the run. Friends: Challenge a friend to a Draft
  battle.

**Truth check (required, part of the build).** Before the text ships, check each sentence against the server
(`backend/gameManager.js`, `backend/utils.js`, `backend/economy.js`) and fix the sentence, not the game, where they
differ. Known open points: whether a roll equal to Defense hits ("Reach" assumes it does); whether "in any order" is
true for attack and ability; whether a hit of 20 is always "full damage" for every hero; that friend challenges are
Draft battles. Report every sentence changed so the owner can see the final wording before go-live. Keep it short:
a correction must not add a sentence unless the line would otherwise be false.

The Tips section and the old "Hero abilities" and "Game objective" sections are cut.

## Perfect runs and the 7-win achievement

**Removed from what players read**
- The profile tile (above).
- The Survival 7-win pop-up line becomes "Seven wins!" with no count (`SurvivalPopups.tsx`).
- `perfectRuns` can leave the settlement the site receives if nothing else reads it.

**Kept on the server**: the `perfect_runs` counter keeps counting every 7-win run (it already does, in
`settleSurvivalRun`). It now feeds the achievement and nothing else. `/api/player-stats` stops sending it.

**New achievement** in the General tab of the achievements book, placed straight after "Best Survival run":

| Step | Text | Reward |
|---|---|---|
| 1 | Win 7 in a Survival run | 300 shards |
| 5 | Win 7 in a Survival run 5 times | 600 shards |
| 10 | Win 7 in a Survival run 10 times | 1,000 shards |

The owner approved these reward sizes on 2026-11-30. For scale: the largest
step in the book today pays 150, a holographic craft costs 200 and a Gilded border 300. The owner asked for
"significant rewards since they are hard to obtain".

- It is a career achievement measured on `perfect_runs`, but its steps pay their own amounts, not the usual
  10/20/40/80/150 ladder. Add that as data (a per-achievement reward list), not a special case in code.
- It is revealed like any other achievement: in the lobby after the run, as a hard one (the bigger pop), shards
  flying to the Binder. It must not interrupt the Survival screen (existing anti-goal).
- **Existing players** are paid with no new catch-up and no database change **(my call)**. `ensureBackfill` cannot
  do it: it runs once per account and every current account has already used it. Instead rely on `_checkLive`
  (`backend/progress.js`), which pays every reached career step after any battle, Survival run, pack, craft or
  tutorial. A player who already has 7-win runs is therefore paid for every step they have reached the next time
  they finish a battle, open a pack or craft, with the normal reveal for each step. Not at login.
- The bigger pop is not automatic: career achievements are always revealed at normal strength today, and rewards
  come from the fixed career ladder. Add both as data on the achievement (its own reward list, its own reveal
  strength). The bigger pop's "Hard feat" heading is fine for this achievement **(my call)**.
- "Best Survival run" (3 / 5 / 7) stays as it is. A first 7-win run therefore pays both its last step (40) and the
  new first step (300).

## What is left to the builder

- Component and CSS file layout, and whether the icon selector becomes its own component.
- Exact phone sizes, provided text stays readable and nothing is clipped at 640×360 and 844×390.
- Dev screens for the four windows (`/#screens/...`, as the other redesigned screens have), including a profile
  with no games played and one with a single hero played.
- Updating or replacing tests that mention perfect runs (`ProfileModal.test.tsx`, `SurvivalPopups.test.tsx`,
  `survivalStore.test.js`, `rewards.test.js`, `gameServer.test.js`).

## Process

Drawing and animation work (the four windows' look) is done on Fable; everything else on Opus. No tests while
working; the full unit and browser suites run once before go-live. Go-live only on the owner's word: server first
when nobody is playing, then the site.
