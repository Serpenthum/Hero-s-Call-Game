# Self-taught bot: results (2026-12-05)

Project 3 of the Hero's Call bot. Design: `2026-12-03-bot-self-learning-design.md`. Plan:
`../plans/2026-12-03-bot-self-learning.md`. No play is written by hand: the bot learns a "judge" (battle position ->
chance to win) from games against itself and thinks ahead with it. A tool on David's PC only; nothing is live.

## In one paragraph

Six versions were learned in about 14 hours. Each early version clearly beat the one before, then the gains shrank
to a coin flip, and David called the wrap-up ("we don't need the bot to be perfect"). The final bot (generation 6)
crushes random play, but in battle it is still a little weaker than the old hand-built bot (46% against it) and
misses the tutorial mark (59.5% v 65%). Its drafting is the best drafter so far: 55% against the strength list
(the v2 team drafter managed 53%). David's 60% drafting goal is not met. David played an early version and said
the games "went back and forth nicely".

## The learning rounds

Each round: play games against itself, train a new judge on them, keep it only if it beats the last version in a
gate match (1,600 games, 128 look-forwards each side, David approved 128 on 2026-12-04). A candidate that predicted
results no better than the last version was thrown out without a gate; a failed round was retried once with
twice the games.

| Generation | Depth | Games played | Prediction loss (lower is better) | Gate | Kept |
|---|---|---|---|---|---|
| 1 | move | 6,000 | 0.523 | 99.8% v random | yes |
| 2 | move | 6,000 | 0.545 | 56.1% v gen 1 | yes |
| 3 | move | 6,000 | 0.535 | 55.0% v gen 2 | yes |
| 4 | move | 6,000 + 12,000 | 0.535 | first try no better; retry 58.8% v gen 3 | yes |
| 5 | move | 6,000 + 12,000 | 0.535 | first try no better; retry 51.0% over 3,200 | no (run 1 ended) |
| 5 | reply | 6,000 | 0.537 | 51.9% ±1.8 over 3,200 v gen 4 | yes |
| 6 | reply | 6,000 + 12,000 | 0.541 | first try no better; retry 53.4% v gen 5 | yes (learning stopped here) |

The judge has called the winner of an unseen position right about 71-72% of the time since generation 3.

## How far ahead to think (generation 4, 800 games each, equal thinking time)

| Match | Win rate |
|---|---|
| Plan the reply v plan one move | 57.7% ±3.6 |
| Plan the reply v plan the whole turn | 55.9% ±3.7 |
| Plan the whole turn v plan one move | 55.3% ±3.6 |

"Reply" (also think about the enemy's answer) won and was used from generation 5 on.

## End tests (generation 6, reply depth, 512 look-forwards)

Thinking time is fair: under the same full PC load the judge took 385 ms a decision and the old bot 524 ms.

| Match | Win rate | Mark | |
|---|---|---|---|
| v random moves | 100.0% | 90% | passed |
| v tutorial routine | 59.5% ±5.5 | 65% | failed |
| v the old bot (`FULL`) | 46.1% ±3.7 | over 50% | failed |
| v itself, seat 0 | 51.5% ±5.3 | 50% within margin | passed |
| Drafting v strength list | 55.0% ±3.4 (800 games) | over 50% / goal 60% | passed / goal not met |
| Drafting v random | 59.8% ±5.0 (400 games) | | |

## What did not work, and what is left

- Learning flattened after about four versions. More games per round, a bigger judge, or learning from saved human
  matches (project 4) are the next ideas if a stronger bot is ever wanted. David does not want an impossible bot.
- The judge bot is not yet as good in battle as the old hand-built bot, so the balance report should keep using
  the old bot.
- Not run (skipped at the wrap-up): the habit figures from David's practice-match notes (`habits --bot judge` +
  `notes.js`) and a 10,000-game balance report with the judge.
- The queue bot (project 2) is still not started.
