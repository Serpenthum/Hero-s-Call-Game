# Bot arena: results of project 1

Date: 2026-12-02. Branch `bot-arena`. All games are bot against bot on David's PC; nothing here touches the live
game. Figures after ± are the margin (about 19 in 20 runs land inside it).

David's goals (2026-12-01): which heroes are too strong or too weak overall, not by situation; whether dice decide
too much. The better player should win most of the time, not every time, and a good drafter should win 60% or more.

## What was run

| Run | Games | Code | Result |
|---|---|---|---|
| Proof run (`sanity`) | 1,600 | 7163b4e | passed: random 99.75%, tutorial 66.96%, quick routine 77.00%, self 51.38% |
| Balance report (`report`) | 8,568 of 10,000 (stopped by David), 8,547 finished | 7163b4e | `backend/bot/out/report/report.html` |
| Draft check (`draftcheck`) | 400 | 7163b4e | table drafter beat random drafter 64.88% ±4.65 |
| Luck run (`luck`) | 1,000 (996 finished) | 1e14801 | below |
| Strength ladder (`dial`) | 3,600 | 1e14801 | below |

The bot's choices (`bot/brain.js`, `bot/policies.js`) are the same in 7163b4e, 1e14801 and the branch head.

## Balance (random teams, full bot in both seats)

- Too strong (15): Silencer 63.2, Pyromancer 62.4, Wizard 62.3, Ranger 58.3, Assassin 58.2, Fighter 57.8, Brawler
  57.6, Reaper 56.4, Cavalier 55.8, Timekeeper 55.8, Swordsman 55.2, Dragon Rider 54.8, Shroomguard 53.8, Dual
  Defender 53.4, Ninja 53.3.
- Too weak (11): Bomber 45.7, Cleric 43.6, Arcane Archer 42.7, Beast Tamer 42.6, Mech 42.2, Engineer 41.9, Druid
  39.3, Hoarder 36.6, Hacker 36.1, Blood Hunter 35.9, Diplomat 27.5.
- 15 heroes are even (47.5 to 52.8). First player wins 48.1% ±0.9. Average game: 17.7 turns.
- Fair rating (allowing for teammates and opponents) moves no hero more than 1.7 points from its raw rate.
- **Caveat:** the bot plans one move at a time and undervalues support and tricky heroes, so Diplomat, Druid,
  Medic, Hacker and Hoarder are likely better in human hands than these numbers say.

## Team shapes (David's six roles, `bot/roles.json`)

- By role: AOE 54.9, DPS 54.7, Tank 49.2, Burst 49.1, Specialist 47.5, Support 44.5.
- Strongest shapes: Burst+DPS+DPS 64.6, Burst+AOE+DPS 59.3, Tank+AOE+DPS 58.4.
- Weakest shapes: Support+Burst+Specialist 36.1, Tank+Support+Specialist 42.4, Tank+Tank+Support 43.9.
- Teammate effects: Monk with an AOE ally 64.4 v 48.7 without; Blood Hunter with a DPS ally 47.3 v 31.8; Cavalier
  with a DPS ally 67.1 v 52.2; Timekeeper with another Support 44.1 v 59.2.
- Pairs with 80+ games: best Swordsman+Timekeeper 75.6, worst Arcane Archer+Hacker 19.8.

## Best spot (left, middle, right)

Position clearly matters for four heroes: Diplomat 18.5 / 32.9 / 14.2, Bomber 39.3 / 50.6 / 43.1, Cleric
39.7 / 35.3 / 48.3, Mech 34.4 / 40.4 / 47.5. Timekeeper is nearly flat (54.7 / 56.7 / 54.1). Dual Defender's team
won 54.3% with its lower-Defense ally on its right and 51.4% otherwise; that gap may be chance.

## Luck

- 21.08% of 32,416 to-hit rolls missed (the odds said 20.91%).
- The side that hit more often than its odds won 69.44% ±2.84; by size of the luck gap, in quarters: 57.6, 62.0,
  74.9, 84.4.
- The weaker team (by fair rating) won 34.6% ±3.1; in 75% of those games it was also the luckier side.
- Same two teams replayed with fresh dice: the same side won both games 60.2% ±1.5 of the time.
- Reading: the better team wins about 65 games in 100; misses are what produce most upsets.

## Skill

Win rate against the full bot, 400 drafted games per level: level 1 1.9, 2 2.3, 3 5.6, 4 7.5, 5 16.1, 6 24.5,
7 30.4, 8 37.8, 9 46.8. Skill decides far more than dice. With equal play, drafting from the balance table beat
random drafting 64.9%; a good drafter against a decent one was not tested.

## Tried and taken out: two-pass order search

A sharper choice of attack order (commit 9ad20b4) passed review and an offline measurement, then failed the proof
run. Seat 0's win rate in full-bot v full-bot games with it: 56.63% ±5.11 (400 games, seed 1), 52.4% (800 games,
seed 777), 54.63% ±5.07 (400 games, seed 2). With the one-pass search: 49.7%, 51.4%, 50.1%. No cause was found;
the search reads as the same for both seats. It was reverted on David's word (2026-12-02). The second proof run
also missed the tutorial mark (63.88% ±5.31 v 65%), which is probably chance: the bot's rate there is 66 to 68%.

## Open

- Why the two-pass search leans to seat 0, and whether the one-pass search hides a smaller lean.
- Engine findings 1 and 2 (`2026-11-30-bot-arena-engine-findings.md`).
- The bot plans one move at a time; the drafter ignores team shape. Both are for the next design.
- 1,432 report games were not played. `arena.js` is long. `copyGame` would throw on live tutorial games (matters
  for the queue bot).
