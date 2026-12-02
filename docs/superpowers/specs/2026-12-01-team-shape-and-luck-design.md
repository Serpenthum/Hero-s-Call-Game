# Team-shape breakdown and luck section: design

Status: approach approved by David 2026-12-01 ("yes do that"). Details marked *my call* are Claude's and open to correction.

## Why

David's two goals for the arena (2026-12-01):

1. Is the game balanced: which heroes are too strong or too weak as an **overall** stat, not a situational one. His example: a team of all tanks being weak says nothing about the tank.
2. Is the game too random: do misses swing games too much. The better player should win most of the time, not every time. A good drafter should win 60% or more.

The first balance report (8,568 random-team games, code 7163b4e) gives a raw win rate per hero. It has no notion of team shape and says nothing about dice.

## Goals

- Add a **Team shapes** section and a **Luck** section to `bot/out/report/report.html` and `report.json`.
- Team shapes come from the games already played. No new games.
- Luck comes from the games already played plus one new run of 1,000 games that saves every roll.

Non-goals: a run that deals only chosen shapes; a replay study; rule what-ifs; changing the brain, the engine, pass marks or seeds; the strength ladder (already built, run later).

Anti-goal: a hero blamed for the team it was dealt, or a luck number nobody can read. Every figure gets one plain sentence saying what it means.

## Approaches considered

Team shapes: (A) analyse the existing games (chosen: free, and random teams already cover every shape); (B) a new run dealing only "sensible" shapes (firmer per shape, hours of PC time, needs a definition of sensible; only if A is too thin).

Luck: (A) from existing games: replay agreement and first-player effect (chosen, free, but cannot speak about misses: rolls were kept for 1 game in 10 and for abilities only); (B) a new run saving every roll, giving each side a luck score (chosen: the direct answer to "do misses swing games"); (C) replaying 150 matchups 10 times each (dropped: overlaps A).

## Roles

New file `backend/bot/roles.json`: `{ "<hero name>": "<role>" }` for every enabled hero. Roles are David's (2026-12-01):

- **Tank (7):** Barbarian, Champion, Cleric, Dual Defender, Mech, Paladin, Warden
- **Support (6):** Angel, Diplomat, Druid, Medic, Shaman, Timekeeper
- **Burst (9):** Ace, Arcane Archer, Beast Tamer, Blood Hunter, Brawler, Dragon Rider, Ninja, Sorcerer, Swordsman
- **AOE (6):** Bomber, Elementalist, Fighter, Plague Spreader, Pyromancer, Wizard
- **Specialist (7):** Engineer, Hacker, Hoarder, Monk, Piercer, Shroomguard, Silencer
- **DPS (6):** Assassin, Berserker, Cavalier, Ranger, Reaper, Warlock

A test fails if an enabled hero has no role, a role is not one of the six, or the file names a hero that is not enabled. The new-hero skill gets one line: add the hero to `roles.json`. A hero missing from the file must not crash the report: it is listed under role "none" and the report says so.

## Team shapes section

Input: the finished games of a `report` run (random teams, battle only). Win rates and margins use pair units exactly as the hero table does (`margin(units)`), ties 0.5.

1. **Roles.** Per role: win rate of all hero-games in that role, games, margin.
2. **Shapes.** A shape is the three roles of a team, order ignored (56 possible). Per shape: games, win rate, margin, verdict with the hero table's wording. Shown only with at least 200 team-games (*my call*); the rest are counted in one line ("N shapes had too few games").
3. **Hero by teammate role.** For hero h and role R: h's win rate when at least one teammate is R, and when none is. A cell needs at least 150 games on each side (*my call*). The page shows, per hero, the best and worst teammate role and whether the gap is outside the margin; the full grid goes in `report.json`.
4. **Fair rating.** One number per hero after allowing for teammates and opponents: fit `P(side A wins) = sigmoid(sum of strengths on A - sum on B + first-player term)` over all finished games (plain gradient or Newton steps, small ridge penalty, no new dependency, deterministic). The fair rating is the fitted chance that the hero's team wins with average teammates against an average team. Shown beside the raw win rate in the hero table, with the raw margin reused as "about ±" (*my call*: no bootstrap). The verdict column stays on the raw rate; a hero whose fair rating and raw rate fall on different sides of a verdict line is flagged.
5. **Pairs.** The pair tables' threshold drops from 150 to 80 games (*my call*: the highest pair count at 8,568 games is 98, so 150 can never be met).

One sentence under the section: with random teams the raw rate already averages over every shape, so fair and raw will be close; the shape and teammate tables are where team effects show.

## Luck section

### From existing games

- **Replay agreement.** Share of pairs (same two teams, fresh dice, other side first) where the same side won both, with its margin. 50% would be pure dice, 100% pure matchup. Also shown as "in a typical matchup the favoured side wins about p", from `agreement = p² + (1-p)²`, labelled as rough.
- **First player** (already measured) repeated here.
- **Skill edges measured so far**, from the sanity stamp and `out/draftcheck.json` when present: full bot v quick routine, v tutorial routine, table drafter v random drafter.

### New run: `node bot/arena.js luck`

- 1,000 games by default (`--games` allowed), battle only, random teams, FULL brain both seats, brain orders, paired like `report`, resumable like every long run, default base seed 100001 (*my call*: fresh games, not a replay of the report's first 1,000). Results in `bot/out/luck/`.
- Gate: refuses a dirty tree like the other long runs; does not need a sanity stamp (*my call*: it measures dice, and the brain is unchanged).
- Every game records, per side: to-hit rolls made, hits, and **expected hits** (sum over those rolls of the chance to hit at the moment of the roll, including advantage and disadvantage); damage rolled and expected damage of the dice rolled. How these are captured is the builder's choice (the structured battle log with the log on for every game, or a hook), under two rules: the engine's rules do not change, and a game plays out identically with or without the recording (same seed, same winner; a test pins this).
- **Luck score** of a side = hits minus expected hits (*my call*: hit luck leads because David asked about misses; damage luck is reported second).

Shown:

1. Overall miss rate: share of to-hit rolls that miss.
2. How often the luckier side won.
3. Win rate by size of the luck gap, in four equal bands.
4. Upsets: using the fair ratings, the side with the stronger team is the favourite. How often the underdog won, and in what share of those upsets the underdog was also the luckier side.
5. One plain verdict sentence built from 2 and 4.

If `bot/out/luck/` is absent the Luck section shows only the existing-games part and says how to run the rest.

## Best placement (added 2026-12-01, after the first report)

Asked for by the owner: Diplomat, Timekeeper, Warlock, Paladin and Dual Defender only have value in the right spot. From the report games (no new games), `bot/placement.js`:

- Per hero: win rate, margin and games at left, middle and right (each record's `teams[side]` is the order the brain chose; position 0 is the left end), pair units as the hero table.
- The hero table gains "Best spot" (the best of the spots with 150+ games, its rate and games) and "Bot put it there" (the share of the hero's games in that spot). "Position matters" when the best and worst spots each have 150+ games and their rates differ by more than their two margins added together. One sentence on the page: the best of three spots flatters every hero a little, so it reads as "where it belongs", not a new overall rate. Full grid in `report.json` (`placement`).
- Dual Defender: its team's rate when its lowest-Defense ally (base Defense; on a tie either counts) stands on its right, against every other game (other ally on its right, or Dual Defender at the right end, also shown on its own).

## Constraints

- No change to `gameManager.js` rules, `utils.js`, `gameServer.js`, the brain's choices, pass marks or existing seeds. A logging-only hook in the engine is allowed only if the builder shows the battle log cannot give the numbers, and it must be inert when off.
- `node bot/report.js` rebuilds the report from saved results with no gate, and labels it with the code version the games were played on (from `meta.json`), not the current one.
- CommonJS, no new dependency, existing code style, tests written with the code (run before going live, per the owner's standing rule; the builder may run the bot tests).
- Plain words in the page. No jargon: "fair rating", not "logistic regression".

## Left to the builder

File layout inside `backend/bot/` (a new `shapes.js` / `luck.js` rather than growing `report.js` is preferred), table layout, fit details, and the README lines for the new run.
