# Bot v2: results

Date: 2026-12-03. Branch `bot-v2`. All games are bot against bot on David's PC; nothing here touches the live
game. Figures after ± are the margin of error (about 19 in 20 runs land inside it).

What v2 set out to do: a bot that plays more like a strong human (new play options), a new balance report, a
learner that finds combos and counters, and a drafter that uses them. David's goal for the drafter: win 60% or more
against the old drafter.

**In short:** the new play options did not make the bot better and are switched off; the report was played with
the old play, on the game with balance pass 2 and the new Chrono Shift / Hack rule in it. After two fixes to the
learner (fairer Accuracy groups, a stricter and measured bar for "real"), no combo line stands out clearly from
chance; knowing combos still picks winners about one point better than single heroes. The new drafter did not
reach 60%, and is not clearly better than the old one.

## What was run

| Run | Games | Code | Time | Result |
|---|---|---|---|---|
| Keep-or-drop, 8 runs (below; a ninth, the first bind run, was stopped with no result) | 800 or 1,600 each | e19d70a; bind run 090e049 | 15 to 31 min each | no option clearly better |
| Speed check | short | 32c2354 (v2 play) | about 2.5 min | 0.362 games a second (old bot: 0.257) |
| Habits (human-play checks) | 1,000 | eab1ef0 (v2 play, before balance pass 2) | 56.5 min | below |
| Proof run 1 (v2 play) | 2,400 | 090e049 | 117 min | **failed**: tutorial 62.38% ±5.14, mark 65% |
| Proof run 2 (old play) | 1,600 | ca290e8 | 60 min | passed: random 100.00%, tutorial 65.88% ±5.17, quick routine 74.75% ±4.62, self 53.25% ±5.10 |
| Balance report | 10,000, all finished, 0 errors | ca290e8 | 494 min (about 8.2 hours) | `backend/bot/out/report/report.html` |
| Learner, first | reads the 10,000 games, plays none | ca290e8 games | 159 s | 5 combo lines (before the fixes) |
| Learner, again | the same games, fixed Accuracy groups and measured bar | ca290e8 games, code 4b1d4f5 | 443 s | no combo line clears the bar |
| Draft test | 1,200 | 01b7ac4 | 68 min | **missed**: 53.31% ±3.43 v the old drafter (repeat on 2a2d916: 52.94% ±3.42) |
| Full test suite | 1,196 tests | 186c64d | under 1 min | 1,195 pass, 0 fail, 1 left to do on purpose |

Proof run 2 and the report had balance pass 2 (23 heroes changed) and the Chrono Shift / Hack rule merged in
first. Neither is live yet.

## Keep-or-drop: the new play options

Each option was played against the old play, 800 games, both bots looking forward 128 times a move. The rule: keep
an option only if its win rate, less its margin, is above 50%.

| Option | Win rate | Games | Kept? |
|---|---|---|---|
| Focus (hit the most dangerous enemy) | 49.94% ±3.70 | 800 | no |
| Ally (help the ally it helps most) | 53.37% ±3.61 | 800 | not alone |
| Special (use a special when it pays) | 53.06% ±3.76 | 800 | not alone |
| Lines (plan the whole turn) | 48.63% ±3.73 | 800 | dropped |
| Ally + special | 52.53% ±2.69 | 1,600 | missed the rule by 0.16 |
| Focus + ally + special | 50.97% ±2.61 | 1,600 | for David's choice |
| v2 at 128 looks against v2 at 256 | 46.81% ±3.78 | 800 | so 256 stays |
| Bind (special rules bind the real move), against v2 without it | 51.75% ±3.72 | 800 | not worse; left off |

Nothing met the rule. David chose (2026-12-02) to take focus + ally + special as v2 on a "not worse than the old
bot" mark. Then the proof run on that v2 play failed the tutorial mark: 62.38% ±5.14 against 65%. Its other marks:
random 100.00%, quick routine 73.50% ±4.56, self 50.88% ±5.35, v2 against the old bot 46.50% ±3.71. David then
chose the old play for the report. The options stay in the code, switched off. Bind stays off too, on his word:
he wants to see the finished bot before feeding it strategy.

## Does it play like a human? (beside the old bot)

These were measured once, on the v2 play, before balance pass 2. They were not measured again on the old play.

| Check | v2 play (1,000 games) | Old bot, first report | New report (old play) |
|---|---|---|---|
| Diplomat put in the middle | 60.5% of 124 teams | 68.4% of 1,240 | 78.0% of 1,428 |
| Dual Defender's lowest-Defense ally on its right | 66.7% of 168 teams | 70.9% | 69.1% |
| Diplomat's heal-everyone special before its ability and attack | 24.0% of 100 turns | not measured | not measured |
| Mech blows up after its attack and ability | 76.3% of 76 turns | not measured | not measured |
| Mech's health when it blows up | 13.5 on average (76 turns) | not measured | not measured |
| First enemy hit is the most dangerous one | 43.3% of 2,000 teams | not measured | not measured |
| Focus leaves a hero that lost its ability (two turns) | 95.7% of 92 cases | not measured | not measured |

Reading: the bot's look-ahead overrides the special rules. Mech blows up at 13.5 health on average, not near the
end, and Diplomat heals first only one turn in four. That is what bind was built to fix; it is off.

## Balance (new report, 10,000 games)

Random teams, old play in both seats, balance pass 2 and the Chrono Shift / Hack rule in, sudden death on.

- Too strong (11): Pyromancer 61.0, Dragon Rider 57.1, Reaper 56.2, Shroomguard 55.8, Assassin 55.4, Champion
  55.3, Fighter 55.0, Wizard 54.9, Ninja 54.8, Ranger 53.8, Brawler 53.2.
- Too weak (11): Beast Tamer 47.2, Hacker 46.6, Arcane Archer 46.6, Shaman 46.2, Medic 45.3, Cleric 44.6, Hoarder
  43.2, Mech 43.0, Blood Hunter 43.0, Druid 40.9, Diplomat 27.7.
- 19 heroes are even (48.0 to 52.6). Each hero's margin is about ±2.4 to ±2.8.
- First player wins 48.8% ±0.9 (first report: 48.1% ±0.9). Average game: 17.5 turns (first report: 17.7).
- Diplomat's 27.7% is not a fair reading of the hero: the bot plays Diplomat poorly (see the checks above). Its team
  won 32.0% with Diplomat in the middle, 9.9% at the left end (100 games) and 13.6% at the right end.

### Moved most since the first report

The first report was 8,547 games on the old play, before balance pass 2 and before sudden death. Its file kept no
margins; each new rate has one of about ±2.4 to ±2.8. So moves of a few points may be chance.

| Hero | First report | Now | Change | Changed in balance pass 2? |
|---|---|---|---|---|
| Silencer | 63.2 | 51.1 | −12.1 | yes |
| Engineer | 41.9 | 52.6 | +10.8 | yes |
| Hacker | 36.1 | 46.6 | +10.4 | yes |
| Wizard | 62.3 | 54.9 | −7.4 | yes |
| Blood Hunter | 35.9 | 43.0 | +7.1 | yes |
| Cavalier | 55.8 | 49.1 | −6.7 | yes |
| Bomber | 45.7 | 52.4 | +6.7 | yes |
| Hoarder | 36.6 | 43.2 | +6.7 | yes |
| Swordsman | 55.2 | 50.3 | −4.9 | yes |
| Beast Tamer | 42.6 | 47.2 | +4.6 | yes |
| Ranger | 58.3 | 53.8 | −4.5 | yes |
| Brawler | 57.6 | 53.2 | −4.5 | yes |

(Changes are worked out from the unrounded rates.) The biggest move by a hero balance pass 2 did not touch: Warden
51.3 to 48.3 (−3.0). Diplomat was changed but hardly moved (27.5 to 27.7). The 23 heroes changed: Engineer,
Assassin, Druid, Cleric, Cavalier, Silencer, Wizard, Fighter, Ranger, Blood Hunter, Shaman, Timekeeper, Bomber,
Beast Tamer, Brawler, Reaper, Swordsman, Mech, Diplomat, Hacker, Arcane Archer, Pyromancer, Hoarder.

## Combos and counters found

The learner read the 10,000 games again, after two fixes: the Accuracy groups are fair again (10 low, 22 middle,
9 high), and the bar a combo must clear to count as real is now measured instead of worked out. One game in five
was kept aside to test it. On those games:

- Knowing the combos picked the winner **58.1%** of the time; knowing each hero's own strength alone, **57.2%**; a
  coin toss, 50%. So the gain over single heroes is small: about one point. (Before the fixes: 57.8% against 57.2%.)
- Its guesses on those games also scored a little better with combos (log loss 0.6703, heroes alone 0.6727, coin
  toss 0.6931; lower is better).
- It looked at 2,522 possible combos and counters. **None stood out clearly from chance.** The five lines of the
  first run are gone.

How the bar was set: the learner made up ten worlds with the same teams, where the winners came from hero strength
alone, so no combo was real there. In each it looked for the combo that seemed strongest by pure chance. Those
chance "best combos" stood 4.0 to 5.7 spreads from zero; the bar is set so that 19 worlds in 20 would show no
false line: **5.28 spreads**. The old worked-out bar was 4.27. The strongest-looking combo now stands 4.73 spreads
from zero, so it does not pass. Under the old bar four lines would have passed: a Burst hero against a team with a
Support hero (4.73), a Burst hero against a team with a hero that heals allies (4.58), a high-Health hero with a
high-damage hero on its right (4.32), and a low-ability hero against a team with a high-Defense hero (4.27). They
may still be real; there are not enough games to tell them from chance.

The team model still uses all its combo weights (they are small): the bar only decides which lines the combos page
lists.

## David's checklist

Read again after the fixes: the same figures and verdicts (none of the ten ideas uses Accuracy).

| Idea | With | Without | Verdict |
|---|---|---|---|
| Piercer against one or two tanks | 53.5% ±3.8 | 45.7% ±3.8 | found |
| Diplomat in the middle | 32.0% ±2.9 | 13.1% ±4.0 | found |
| Hoarder with a high-damage teammate, or Champion or Angel | 45.2% ±3.0 | 33.9% ±5.9 | found |
| Hacker against a high-damage or area-damage enemy | 46.1% ±2.8 | 50.8% ±9.1 (132 games) | too few games |
| Dragon Rider against a team with Hacker | 66.4% ±8.8 (122 games) | 56.2% ±2.8 | too few games |
| Dual Defender with a low-Defense ally on its right | 54.7% ±3.6 | 50.6% ±4.2 | not found |
| Monk with a low-Defense ally | 54.1% ±3.1 | 47.4% ±5.9 | not found |
| Timekeeper beside a high-ability ally | 53.9% ±4.2 | 50.0% ±3.6 | not found |
| Three damage heroes (Burst, AOE, DPS) against a high-health team | 58.4% ±3.3 | 54.7% ±2.5 | not found |
| Silencer against a high-ability enemy | 50.3% ±3.4 | 53.1% ±4.9 | not found |

## The draft test against the 60% goal

Both seats play the battles with the same bot; only the drafting differs. The test was run twice: on the first team
model, and again on the new team model (fixed Accuracy groups). Both gave the same answer.

- New drafter against the old strength-list drafter: **53.31% ±3.43** (800 games). The goal was 60%. It did not
  pass even the basic mark (more than 50% after the margin): the low end is 49.88%. So it is **not clearly
  better** than the old drafter.
- New drafter against random drafting: 62.63% ±4.56 (400 games). The old drafter scored 64.9% against random in
  project 1.
- Repeat on the new team model (code 2a2d916): **52.94% ±3.42** against the old drafter (800 games), low end
  49.52%; 62.50% ±4.54 against random drafting (400 games). Fixing the Accuracy groups did not help the drafter.

## Still open

- **Nothing is live.** All of v2 sits on the branch `bot-v2`, not merged.
- **Balance pass 2 and the Chrono Shift / Hack rule wait on David's word** before they go live. The report above
  already includes them. Before balance pass 2 goes live, its branch needs the same two sudden-death test seed
  changes made here (seed 95 for 9, 31 for 36).
- **The learner's bar for "real" is now measured.** The first bar was about 13% too easy (worked out on paper, it
  trusted the measured spreads too much). The bar is now set from ten made-up worlds with no real combos, and it
  came out at 5.28 spreads instead of 4.27. Fixed; with it no combo line passes on these 10,000 games. More games
  would be needed to show the near misses are real.
- **The Accuracy groups are fixed.** After balance pass 2 "low Accuracy" held 32 of 41 heroes and "middle
  Accuracy" none; now 10 low, 22 middle, 9 high. The groups feed only the team model, the team drafter, David's
  checklist and the combos page. Battle play, the 10,000 games, the strength list and the proof run do not use
  them and did not change. The checklist did not move either (none of its ten ideas uses Accuracy).
- The team model and the learner's file now carry a stamp of `heros.json`, and a draft run warns when the hero
  numbers changed since the model was fitted. The strength list (`tables.json`) does not carry it: adding it
  would change that file and with it the stamp of every draft run.
- **The fast bot's random move can be refused and lose its turn.** One move in ten, the fast quick routine picks at
  random, and it can pick an enemy that has Vanished. The game refuses, and that seat loses its turn. This makes
  the proof run's "quick routine" mark a little easy. The full bot (used for the report) is not affected. Not fixed.
- **Diplomat's 27.7% is unreliable.** The bot plays Diplomat poorly (it heals first only one turn in four), so the
  real hero is probably stronger than this.
- **David's practice-match findings are not built.** From his match against the bot (2026-12-02): it never hit
  Arcane Archer (whose bonus one hit switches off); it hit Champion, who heals the damage back; it chose to go
  first when second was better (first player wins 48.8%); it hit Beast Tamer over Angel, who then brought Paladin
  back. These are a checklist for judging the bot, not rules yet.
- **The habits figures are old.** They were measured on the v2 play, before balance pass 2, and were not measured
  again on the old play.
- The new drafter missed its goal. The repeat on the new team model missed it too (52.94% ±3.42); whether to try
  more is David's call.
- Engine findings 3 and 4 (`2026-11-30-bot-arena-engine-findings.md`): the live server sends each player the hand
  they will pick from during the ban; the fast bot's Vanished-target refusal.

## Where things are

- Balance report: `backend/bot/out/report/report.html` (and `report.json`)
- Proof run result: `backend/bot/out/sanity-stamp.json`
- Learner result: `backend/bot/out/learn.json`; team model: `backend/bot/teamModel.json`
- Draft test: `backend/bot/out/draftcheck.json`
- Habits: `backend/bot/out/habits.json`; speed: `backend/bot/out/speed.json`
- Strength list for the old drafter: `backend/bot/tables.json`
- Run logs: `.superpowers/sdd/2026-12-02-bot-v2/runs/`; decisions in order: `.superpowers/sdd/2026-12-02-bot-v2/progress.md`
- How to run it all: `backend/bot/README.md`
