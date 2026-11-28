# Progression revamp, project 2: quests and achievements

Date: 2026-11-28. Brainstormed with the owner the same day. This is the second of four projects that revamp coins,
XP and quests. Project 1 (economy core, `2026-11-23-economy-core-design.md`) is live. It held this project back:
rotating daily quests, the weekly quest, the achievements book, and the first-win and win-streak bonuses.

**Branch.** Economy core, the badges and card wording work (`redesign-badges`) and the leftover fixes were all
merged into main on 2026-11-28 (main d393872, live). The branch `quests-achievements` was cut from that main,
builds on it, and merges back to main. Nothing else is pending.

In code, coins are `victory_points` ("VP"). This document says "coins" everywhere, and "defeat" where the code says
"kill" or "death".

Where a rule is marked **(my call)**, the designer chose it and the owner has not ruled on it. Everything else is
the owner's decision.

**The visual source of truth** is the approved mockup, `2026-11-28-quests-achievements-mockup.html` (first
committed in ac1a704; the stacked phone lobby was added in d2b81bb). Layouts, the reveals and their timings come from
it. Its sample lists (quest texts, achievement names, step numbers) are placeholders: where they differ from the
lists in this document, this document wins.

## Intent

Once a player owns every hero, they log in to enjoy the game, playing Draft or Survival. The owner wants that
play to keep paying off. The more they play, the more holographics they unlock, and later alternate-art card skins
(a later project; no art exists yet). The model is League of Legends: everything can be unlocked for free, but
cosmetics take far longer than heroes. There is no real money now; maybe some day.

Hero's Call is a public game, not a class game. All heroes are equally strong and equally easy to get.

Today there are three fixed placeholder quests, and a new player can finish only one of them: one needs Survival
and one needs Ninja. A finished quest shows a modal that needs an OK tap. There are no achievements, and nothing
to spend shards on once the collection is complete.

## Goals

1. **Daily quests that rotate**: three a day for each player, different players get different ones, and a player
   only gets quests they can do.
2. **One weekly quest**, harder and worth more.
3. **First win of the day and win-streak bonuses** in coins.
4. **An achievements book** with general achievements, one achievement per hero, and rare feats. Achievements pay
   shards.
5. **Holographics can be crafted** for 200 shards, so shards have a use for a player with every hero.
6. **Rewards are shown, not announced**: the quest bars fill and the coins and XP fly to the top bar; achievements
   appear as plaques whose shards fly into the Binder. Nothing needs a tap.
7. **Nothing is lost by leaving.** Every ending is counted, and a reveal the player has not seen waits on the
   server for their next visit to the lobby, on any device.

## Non-goals

These are agreed for later projects and must not be built here:

- Project 3: the level reward road, and titles shown on the VS screen.
- Project 4: ranked ladder with seasons, a public leaderboard, Survival entry fee with a bigger prize.
- Later: alternate-art card skins, card backs to buy, hero mastery.
- New sounds. This project reuses existing sounds (see "Sound").
- Achievements for heroes enabled in future. Each gets its line of data when that hero is enabled.

## Anti-goals

These are the owner's standing rejections. Nothing in this project may bring them in:

- **No battle power from progression.** No reward changes a hero's stats or a battle's rules.
- **No hero gated by level**, and no hero rarer or stronger than another.
- **No set-completion rewards.** (See open question 2: two general achievements come close.)
- **Survival stays gated on "own 21 heroes" only** (`SURVIVAL_UNLOCK_HEROES`).
- **No quest that names a hero.** The player cannot choose their heroes freely (Random gives a random team), so a
  named-hero quest is luck.
- **No "win in a specific mode" quests.**
- Nothing is taken from an existing account.

## Constraints

- The server is a Cloudflare Worker with a Durable Object SQLite database, plus a local SQLite path for
  development. Both build the same `Database` class (`backend/database.js`), so new tables and columns are added
  once there, the way `shards` was. (It is not D1.)
- The server decides everything. The player's device never reports progress; it only shows what the server says.
- All coin, XP and shard payouts go through guarded statements, so a result handled twice never pays twice.
- Server and site go live together, only on the owner's "go live", and the server only when nobody is playing.
- Every new route and socket message acts only on the logged-in account.
- Everything visual works at 844×390 and 640×360 (sideways phones) and on a computer, in the house style from
  `tokens.css`, and respects the animations-off setting.

## Approaches considered

The owner approved approach 1.

1. **One tally at the end of each battle (chosen).** The server already keeps the whole structured battle log for
   each game (`backend/battleLog.js`, `game.log`; only the last 40 entries are sent to players, but the server
   holds all of them). When a battle ends, the server reads the log once and counts events for each side: wins,
   damage, defeats, crits, heals, Poison given, deflects, and so on. Every quest and achievement is a line of data:
   "count this event, up to N". A new quest or achievement is a new line, not new code in the battle engine. A few
   small additions to the log are needed (listed below).
2. **A hand-written check per quest and achievement inside the battle engine.** Rejected: about 100 checks
   scattered through `gameManager.js`, the biggest file in the game, and each new achievement means engine work.
3. **Counting on the player's device.** Rejected: easy to cheat, and lost if the tab closes.

## The design

### Which battles count

| Battle | Quests, bonuses, achievements |
|---|---|
| Random, Draft, Survival matches (matched games) | Count |
| Friend rooms and friend challenges | Never count |
| Tutorial | Does not count (my call) |
| Gauntlet (hidden) | Does not count (my call) |

The check names its modes and does not lean on an existing list (my call): `PVP_MODES` in `gameManager.js`
includes `'gauntlet'`, so it cannot be used as "the modes that count". Counted battles are those whose mode is
`random`, `draft` or `survival` and where `game.isFriendly` is not set. Tutorial and Gauntlet are left out by
name.

**Every ending of a counted battle is tallied the same way**: a win by defeating every enemy, a tie, a surrender,
a quit, a disconnect that ran out of time, a turn-timer timeout. The tally updates both players.

- **Quitting early** (my call, told to the owner, not objected): a player who surrenders or disconnects before
  losing a hero gets no quest or achievement progress from that battle, the same as the coin rule
  (`endingFor` returns `quit_early`). It still ends their win streak. Their opponent gets full credit: the win
  counts as a win, and everything that happened in the battle counts.
- **Wins by surrender count as wins** for quests, the streak, the first-win bonus and the "win" counters. (my call)
- **Feats about how a battle ended need a full win**, meaning every enemy hero was defeated (my call). These are:
  Champion's feat, "Win with one hero left", and the rare feats "all three alive", "exactly 1 HP", "within 8 of
  your turns" and "last hero after the enemy still had all three". Otherwise an opponent who surrenders at once
  would hand them out.
- **A tie** counts as a battle played, not as a win, and ends the streak. (my call)
- **An abandoned battle** (both players gone, nobody came back) counts for nobody, the same as coins today, which
  pay nothing for it. (my call; it is rare)
- **Revived heroes count as alive** (owner), for example for "all three alive". Revived heroes have HP above 0 at
  the end, so the existing "alive" check already does this.
- **A forfeit during the draft** (a player who never came back) is a win by surrender for the other player and
  counts as one; there are no in-battle events to count.

### Daily quests

- **Three a day for each player**, chosen when the player first asks for their quests that UTC day, and stored, so
  they do not change during the day. They reset at midnight UTC, as today.
- **One from each group** (my call; the owner said fine), picked at random among the quests the player can do.
- **A player only gets quests they can do.** A Survival quest needs Survival unlocked (own 21 heroes) when the
  quests are chosen. A player who unlocks Survival during the day keeps that day's quests. (my call)
- **Each pays 10 coins and 15 XP.** Two dailies pay one pack (a pack is 20 coins).

| Group | Quest | Counts | Needs |
|---|---|---|---|
| Play | Play 3 battles | every counted battle, any ending | |
| Play | Play 2 Draft battles | Draft battles | |
| Play | Play 2 Survival matches | Survival matches | Survival unlocked |
| Win | Win 1 battle | wins | |
| Win | Win 2 battles | wins | |
| In battle | Deal 40 damage | damage your heroes deal to enemy heroes | |
| In battle | Defeat 4 enemy heroes | enemy heroes defeated | |
| In battle | Land 2 critical hits | your crits | |
| In battle | Use 5 abilities | your heroes' ability uses | |

Progress carries across battles within the day ("Deal 40 damage" can take several battles).

### Weekly quest

- **One a week for each player**, reset Monday 00:00 UTC (my call). Chosen at random from the pool among the ones
  the player can do, when they first ask that week.
- **Pays 50 coins and 50 XP** (my numbers, shown to the owner, not objected).

| Weekly quest | Needs |
|---|---|
| Win 10 battles | |
| Play 20 battles | |
| Defeat 40 enemy heroes | |
| Complete 10 daily quests | |
| Finish a Survival run with 5 or more wins | Survival unlocked |

"Finish a Survival run" counts when the run is settled (`settleSurvivalRun`): at 7 wins, at the run's last loss,
or when the player gives the run up. (my call)

### Bonuses

My numbers, shown to the owner, not objected.

| Bonus | Pays |
|---|---|
| First win of the day (UTC) | +5 coins |
| Win streak | +2 coins for each win from the third win in a row onward |

- The streak runs across days and across Random, Draft and Survival. A loss, a tie or quitting ends it. Friend
  games do not touch it.
- Both bonuses are paid with the battle's coins and show on the end-of-battle screen as their own gold lines
  ("First win of the day +5", "3 wins in a row +2"), as in the mockup's state 5.
- Survival pays its coins per run, not per match. The bonuses are still paid per Survival match win: they go into
  the account at once when the match is won, and the player sees them in the next rewards display they meet. The
  builder picks the exact place, within the same style. (my call)

### What the tally counts

The tally gives each side its own numbers. **Credit always goes by side and slot, never by hero name**: the same
hero can be on both teams.

| Count | Rule |
|---|---|
| Damage dealt | HP lost by enemy heroes in log rows caused by your heroes (attacks, abilities, specials, Turrets, start- and end-of-turn effects), plus all Poison damage on enemy heroes. Counted as the number the log shows for the hit. (my call) |
| Enemy heroes defeated | An enemy hero that falls counts for you if your side's action dealt the falling blow, or if Poison did. A hero that defeats itself (recoil, Self Destruct) or is defeated by its own side counts for nobody. A revived hero defeated again counts again. (my call) |
| Crits | Rows with the outcome `crit` from your heroes' actions (Ace Up The Sleeve included). |
| HP healed | Healing rows on your own heroes from your side's actions. Revives are not heals; Peace Treaty's heals on enemies do not count. (my call) |
| Ability uses | Each ability entry by one of your heroes. A Twin Spell recast and Assassin's second use count again; the ability an ally uses through Chrono Shift does not count a second time. Specials are not abilities. (my call) |
| One action | All the entries one attack, ability or special writes, with its reactions. Start- and end-of-turn effects are not "one action". (my call) |
| Your turns | Each turn one of your heroes takes. (A hero that attacks twice still takes one turn.) |

### Achievements

Achievements pay **shards, not coins**. Two kinds:

- **Career**: counts up over all battles in steps. Steps 1 to 5 pay **10 / 20 / 40 / 80 / 150 shards**.
- **Feat**: done once, in a single battle. A **hard** feat pays **60 shards**, a **very hard** feat **120**.

#### General (19)

| Achievement | Steps | Shards |
|---|---|---|
| Win battles | 10 / 50 / 200 / 1,000 | 150 |
| Win Draft battles | 10 / 50 / 200 | 70 |
| Win Survival matches | 10 / 50 / 200 | 70 |
| Best Survival run | 3 / 5 / 7 wins | 70 |
| Win with one hero left | 5 / 25 / 100 | 70 |
| Win going second | 10 / 50 | 30 |
| Wins in a row | 3 / 5 / 10 | 70 |
| Win with different heroes on your team | 10 / 20 / 40 heroes | 70 |
| Deal damage | 500 / 5,000 / 25,000 | 70 |
| Defeat enemy heroes | 50 / 500 / 2,500 | 70 |
| Land critical hits | 25 / 250 / 1,000 | 70 |
| Heal HP | 100 / 1,000 / 5,000 | 70 |
| Own heroes | 20 / 30 / 40 | 70 |
| Own holographics | 1 / 5 / 10 / 20 / 40 | 300 |
| Open packs | 10 / 50 / 200 | 70 |
| Craft cards | 1 / 5 / 20 | 70 |
| Complete daily quests | 10 / 50 / 200 | 70 |
| Complete weekly quests | 5 / 20 / 50 | 70 |
| Reach level | 5 / 10 / 20 / 30 / 50 | 300 |

Notes:

- "Win with different heroes on your team" counts the different heroes that were on your team in battles you won.
- "Win with one hero left" needs a full win with exactly one of your heroes standing.
- "Craft cards" counts hero crafts and holographic crafts.
- Own heroes, Own holographics, Open packs, Craft cards and Reach level move outside battles too (shop, Binder,
  XP from quests). They are checked whenever those numbers change.

#### Heroes (40, one each)

| Hero | Achievement | Kind | Steps or pay |
|---|---|---|---|
| Ace | Turn a roll of 1 into a crit with Ace Up The Sleeve | Career | 3 / 10 / 30 |
| Angel | Resurrect an ally that then defeats an enemy | Hard feat | 60 |
| Arcane Archer | Hit with Far Shot at full HP | Career | 5 / 25 / 100 |
| Assassin | Give Poison with Poison Strike | Career | 15 / 75 / 300 |
| Barbarian | Defeat heroes with Reckless Swing | Career | 3 / 15 / 60 |
| Beast Tamer | Deal damage with Command Attack | Career | 40 / 200 / 800 |
| Berserker | Deal 10 damage in one hit | Hard feat | 60 |
| Blood Hunter | Deal damage with Crimson Rite | Career | 40 / 200 / 800 |
| Bomber | Defeat the hero that defeated Bomber, with Explosion | Hard feat | 60 |
| Brawler | Hit with both attacks in one turn | Career | 10 / 40 / 150 |
| Cavalier | Allies hit Ridden Down enemies | Career | 5 / 25 / 100 |
| Champion | Win with Champion as your last hero standing | Hard feat | 60 |
| Cleric | Allies hit thanks to Bless | Career | 5 / 25 / 100 |
| Diplomat | Allies deal damage with Declare War | Career | 30 / 150 / 600 |
| Dragon Rider | Defeat heroes with Fire Breath | Career | 3 / 15 / 60 |
| Druid | Heal HP | Career | 30 / 150 / 600 |
| Dual Defender | Stun enemies | Career | 10 / 40 / 150 |
| Elementalist | Hit 2 enemies with one Thunderclap | Career | 10 / 40 / 150 |
| Engineer | Turrets deal 10 damage in one battle | Hard feat | 60 |
| Fighter | Defeat 2 heroes with one Cleave | Hard feat | 60 |
| Hoarder | Collect Weapons | Career | 10 / 40 / 150 |
| Mech | Defeat 2 enemies with Self Destruct | Hard feat | 60 |
| Medic | Heal HP with Emergency Heal | Career | 30 / 150 / 600 |
| Monk | Deflect 2 attacks in one battle | Hard feat | 60 |
| Ninja | Vanish | Career | 10 / 40 / 150 |
| Paladin | Taunt enemies with Shield of Faith | Career | 5 / 25 / 100 |
| Piercer | Deal Piercing Strike's extra 1D6 | Career | 5 / 25 / 100 |
| Plague Spreader | Give 8 Poison in one battle | Hard feat | 60 |
| Pyromancer | Defeat 2 heroes with one Incinerate | Very hard feat | 120 |
| Ranger | Deal damage with Ranger | Career | 50 / 250 / 1,000 |
| Reaper | Heal to full with Soul Harvest | Career | 3 / 15 / 60 |
| Shaman | Hit with Elemental Strike at 3 Totems | Career | 5 / 25 / 100 |
| Shroomguard | Remove Poison from allies with Cleansing Spores | Career | 5 / 25 / 100 |
| Silencer | Silence enemies | Career | 10 / 40 / 150 |
| Sorcerer | Cast again with Twin Spell | Career | 5 / 25 / 100 |
| Swordsman | Land critical hits | Career | 5 / 25 / 100 |
| Timekeeper | Defeat heroes with Chrono Shift | Career | 3 / 15 / 60 |
| Warden | Shield Bash attackers | Career | 10 / 40 / 150 |
| Warlock | Heal HP with Vitality Drain | Career | 25 / 120 / 500 |
| Wizard | Defeat 2 heroes with one Fireball | Hard feat | 60 |

Notes from the owner:

- Berserker's feat, Engineer's 10 and Monk's 2 are the owner's numbers.
- Plague Spreader: the wording stays "Give 8 Poison in one battle", but behind the scenes only Poison from Plague
  Spreader's own ability (Poison Touch) counts.
- Reaper is a career; it counts at most once per battle.

What each counts, where it is not obvious (my calls): "Give Poison" counts Poison stacks given; "Stun", "Silence",
"Taunt", "Vanish", "Shield Bash", "Twin Spell" and "Collect Weapons" count each time it happens; "Collect Weapons"
counts each set of dice collected; "Druid: Heal HP" counts Wildshape and Healing Word; "Ranger: Deal damage"
counts all of Ranger's damage; "Cleric: Allies hit thanks to Bless" counts a hit by an ally other than Cleric that
would have missed without Bless's +1; "Cavalier: Allies hit Ridden Down enemies" counts hits by allies other than
Cavalier on a Ridden Down enemy.

#### Rare feats (7, any hero)

| Feat | Kind | Shards |
|---|---|---|
| Win with all three heroes alive | Hard | 60 |
| Win with a hero at exactly 1 HP | Hard | 60 |
| Defeat 2 enemies with one action | Hard | 60 |
| Win within 8 of your turns | Hard | 60 |
| Defeat all 3 enemies with one action | Very hard | 120 |
| Win with your last hero after the enemy still had all three | Very hard | 120 |
| Land a crit that defeats a hero at full HP | Very hard | 120 |

"Exactly 1 HP" means a hero of yours stands at 1 HP when the battle ends. "Last hero after the enemy still had all
three" means at some moment you had one hero standing and the enemy had all three, and you then won.

#### Total

| Part | Steps and feats | Shards |
|---|---|---|
| General | 61 steps | 1,830 |
| Heroes | 29 careers (87 steps) and 11 feats | 2,750 |
| Rare feats | 7 feats | 600 |
| **All achievements** | **166** | **5,180** |

5,180 shards is 25 crafted holographics at 200 (with 180 shards over). This is the exact total of the lists
above.

A hero enabled in future gets its own achievement then, as one more line of data. That is out of scope here.

### What the battle log has, and what it needs

The log entry already gives the acting hero (`actor: { side, slot }`), the action's name, each row's target by side
and slot, the outcome (`hit`, `crit`, `miss`, `blocked`, `deflected`, `heal`), the amount, whether the row
defeated the target (`killed`), who fell (`falls`), the roll (`d20`, `vs` = the target's Defense, `adv`, one
`why`), status chips ("Poison 3", "Silenced", "Stunned", "Ridden Down", "Taunted by …", "Poison cleansed") and the
specials that answered (`reactions`, each with an actor and an action name).

The small additions:

| # | Addition | Needed for |
|---|---|---|
| L1 | Each Poison chip says how many stacks were gained and which hero (side and slot) gave them. Today it shows only the new total. | Assassin, Plague Spreader |
| L2 | Each row records the target's HP and max HP before the action, and each entry the actor's HP before it. | Arcane Archer, rare "crit at full HP" |
| L3 | The roll lists every reason for advantage, not just one. | Cavalier |
| L4 | The roll records Bless's +1 (or its accuracy bonuses), so the tally can tell a hit that needed it. | Cleric |
| L5 | An ordered entry carries who ordered it as side and slot (today only the note "ordered by Timekeeper"). | Timekeeper, Diplomat |
| L6 | Specials and reactions find their heroes by name only (`ledger.find(casterName, {})`), so in a mirror match they can pick the wrong side. They must carry side and slot. | Bomber, Engineer, Monk, Warden, Medic, Druid, Paladin, every "by side" count |
| L7 | Each entry from one action shares an action id. | "one action" feats, Fighter, Wizard, Pyromancer, Mech |
| L8 | After each action, the number of heroes standing on each side. | rare "last hero after the enemy had all three" |
| L9 | The Shaman entry records its Totem count when it struck. Today "Totems 3/3" shows only when the count rose. | Shaman |
| L10 | The Collect Weapons reaction records how many sets of dice it collected (today only text). | Hoarder |
| L11 | The "Poison cleansed" mark always appears on a cleansed ally, even when that ally already has a row. | Shroomguard |
| L12 | A per-side count of turns taken. | rare "within 8 of your turns" |

None of these changes what players see in the log. Hero by hero:

| Hero | Read from | Ready? |
|---|---|---|
| Ace | row `roll.auto = 'Ace Up The Sleeve'` | Ready |
| Angel | `Resurrect` reaction, then a later `killed` row by that ally | Ready |
| Arcane Archer | Far Shot entry, actor HP before = max | Needs L2 |
| Assassin | Poison Strike entry, Poison gained | Needs L1 |
| Barbarian | Reckless Swing entry, `killed` enemy rows | Ready |
| Beast Tamer | `Command Attack` entry, damage rows | Ready |
| Berserker | Berserker's row with 10 or more damage | Ready |
| Blood Hunter | Crimson Rite entry, enemy damage rows | Ready |
| Bomber | `Explosion` reaction with a `killed` row | Needs L6 |
| Brawler | two `Attack` entries by Brawler in one turn, both hit or crit | Ready |
| Cavalier | ally hit with Ride Down among the advantage reasons | Needs L3 |
| Champion | end of battle: Champion the only hero standing | Ready |
| Cleric | ally hit that needed Bless | Needs L4 |
| Diplomat | ordered `Attack` entries, damage | Needs L5 |
| Dragon Rider | Fire Breath entry, `killed` enemy rows | Ready |
| Druid | Wildshape heal row, `Healing Word` reaction rows | Needs L6 |
| Dual Defender | Stun entry, "Stunned" chips | Ready |
| Elementalist | Thunderclap entry with 2 enemy hit rows | Ready |
| Engineer | `Turret` entries' damage, summed for the battle | Needs L6 |
| Fighter | Cleave entry with 2 `killed` enemy rows | Ready |
| Hoarder | `Collect Weapons` reactions | Needs L10 |
| Mech | Self Destruct entry with 2 `killed` enemy rows | Ready |
| Medic | `Emergency Heal` reaction rows | Needs L6 |
| Monk | `Deflect` reactions and `deflected` rows | Needs L6 |
| Ninja | `Vanish` reactions | Ready |
| Paladin | `Shield of Faith` reactions | Needs L6 |
| Piercer | Piercing Strike hit rows with `roll.vs` above 8 | Ready (check `vs` is the Defense the engine tests) |
| Plague Spreader | Poison Touch entries, Poison gained, summed | Needs L1 |
| Pyromancer | Incinerate action with 2 `killed` enemy rows | Needs L7 |
| Ranger | Ranger's damage rows | Ready |
| Reaper | Soul Harvest self row "healed to full" | Ready |
| Shaman | Elemental Strike hit with 3 Totems | Needs L9 |
| Shroomguard | Cleansing Spores entry, "Poison cleansed" | Needs L11 |
| Silencer | Silence entry, "Silenced" chips | Ready |
| Sorcerer | `Twin Spell` reactions | Ready |
| Swordsman | Swordsman's `crit` rows | Ready |
| Timekeeper | ordered entries with `killed` rows | Needs L5 |
| Warden | `Shield Bash` reactions | Needs L6 |
| Warlock | Vitality Drain self heal row | Ready |
| Wizard | Fireball entry with 2 `killed` enemy rows | Ready |

Rare feats:

| Feat | Read from | Ready? |
|---|---|---|
| All three alive | end of battle, full win | Ready |
| A hero at exactly 1 HP | end of battle, full win | Ready |
| Defeat 2 enemies with one action | one action's `killed` enemy rows | Needs L7 |
| Within 8 of your turns | turns taken by the winner | Needs L12 |
| Defeat all 3 with one action | one action's `killed` enemy rows | Needs L7 |
| Last hero after the enemy had all three | heroes standing after each action | Needs L8 |
| Crit that defeats a hero at full HP | `crit` + `killed` row, target HP before = max | Needs L2 |

Everything outside battles (wins by mode, going second via `firstPlayerIndex`, streak, best Survival run, owned
heroes, holographics, packs, crafts, quests, level) comes from the game result and the account, not the log.

### Holographic crafting

This reverses the economy-core rule "a holographic can never be crafted". Crafting a hero stays 100 shards.

- **Any hero's holographic can be crafted for 200 shards.**
- **The player must own the plain hero first** (my call). A holographic is a finish on a card the player has; it
  also keeps the two crafts apart (a hero for 100, then its finish for 200).
- In the Binder, the large view of an owned card without its holographic shows a "Craft holographic" button with
  the price, disabled with the shortfall shown when the player has too few shards (my call).
- It uses the same confirm step as crafting a hero ("Craft the holographic Ninja for 200 shards?") and the same
  forge animation (`craftForge.ts`), ending on the holographic finish (my call).
- The server checks the balance, that the hero is enabled and owned, and that its holographic is not, and spends
  through a guarded statement, the way `craftHero` does.
- Packs need no change. `rollPack` in `backend/packs.js` already treats a holographic the player owns as a
  repeat worth 10 shards, crafted or not.

### Old progress (day one)

- **Credited on day one**, from what the server already knows: heroes owned, holographics owned, level, total
  wins (`player_stats.total_wins`) and best Survival run (`highest_survival_run`).
- **The credit sets the counters** from those stored values, so later wins and levels carry on from them, and it
  pays every step already reached, once for each account. (my call)
- **Everything else starts counting at go-live**: wins by mode, damage, defeats, hero achievements, streaks, packs,
  crafts and quests. "Complete daily quests" and "Complete weekly quests" count from go-live too. (my call)
- `total_wins` today includes friend-room wins and leaves out Survival match wins. It cannot be split, so day-one
  credit uses it as it is. (my call)
- The credit runs once for each account, the first time it logs in after go-live, guarded so it never runs twice
  (my call). It needs no batch job on the day and works for accounts that come back months later.
- **The shards are paid, and shown as one combined summary reveal** rather than a long queue of plaques (my call):
  one plaque saying how many achievement steps past play earned and the shards, which fly into the Binder. It is
  not in the mockup yet (see "Mockups first").

### Data

All tables are made with `CREATE TABLE IF NOT EXISTS` and all columns with `ALTER TABLE … ADD COLUMN` (a
"duplicate column" error is ignored), in `createTables`, exactly as `shards` was added. Names are the builder's;
this is the shape:

| Table / column | Holds |
|---|---|
| `player_quests` (exists) | Reused for the assignment. The day's three quests are written as rows with progress 0 when chosen; the weekly one as a row whose date is that week's Monday. Daily and weekly rows must be told apart explicitly, by a kind column or an id prefix (my call; builder picks). Otherwise today's read (`WHERE quest_date = ?`) would show the weekly as a fourth daily on Mondays. The guarded write (`WHERE completed = 0`) stays. Old rows with old quest ids are ignored. |
| `player_counters` (new): user, key, value | Every career count: wins, Draft wins, Survival wins, damage, defeats, crits, heals, packs opened, crafts, dailies and weeklies done, and one key per hero achievement. One row per counter. |
| `player_won_heroes` (new): user, hero | The different heroes a player has won with. |
| `player_achievements` (new): user, achievement, steps paid, when | Which steps or feats have been paid, so each pays exactly once (guarded). |
| `pending_reveals` (new): id, user, kind, payload, created | Reveals the player has not seen yet (see below). |
| `player_stats.win_streak` (new column) | The current streak. |
| `player_stats.first_win_date` (new column) | The UTC day of the last first-win bonus. |
| `users.progress_backfilled` (new column) | Day-one credit done. |

Stats not stored today, all new: wins by mode, Survival match wins, the streak, packs opened, crafts, quests done,
damage, defeats, crits, heals, the heroes won with, and every hero count. Per-hero wins are not needed by any
achievement and are not added. Storage stays small: about a hundred short rows for a player who has played a lot.

### Server

- **The quest and achievement lists are data** in one module (it replaces `backend/quests.js`): each line says what
  it counts, its target or steps, its pay, and what it needs (Survival unlocked).
- **The tally runs in one place.** Every ending, whichever of the eight routing sites in `gameServer.js` it comes
  from (end turn, attack, ability, special, Timekeeper pick, surrender, disconnect timeout, tutorial bot), goes
  through `gameManager.handleGameCompletion`, which already settles each game once (`rewardsSettled`). The tally
  is called there, after that guard, and **before** Survival's early return (Survival pays coins per run, but
  quests and achievements count per match).
- **Timing:** `handleGameCompletion` is started from `checkWinCondition`, which can run inside the action that
  ended the battle, before the logging wrapper (the end of `gameManager.js`) has written that action's entries.
  The tally must read the log only after the final action is recorded. How (a deferred call, or a hook in the
  logging wrapper) is the builder's.
- **The tally pays and records**, in this order: counters; quest progress; quest coins and XP; bonus coins (with
  the battle's coins, so the end screen can show them); achievement steps and their shards; then the pending
  reveals. Each payout is guarded so a repeat call pays nothing.
- **The bonus coins** are worked out in `payBattle` (Random, Draft) and per match in Survival, and travel with the
  battle's coin message as separate lines.
- **Outside battles**: the pack route adds to "Open packs" and checks "Own heroes" and "Own holographics"; the craft
  route adds to "Craft cards" and accepts a holographic craft; every XP gain checks "Reach level"; a settled
  Survival run checks "Best Survival run" and the weekly Survival quest. Any step reached writes a pending reveal.
- **Messages**: `quests-update` carries the three dailies and the weekly, each with its progress, target and
  reward, and the reset times. The old `completed`, `oldXP` and `oldVictoryPoints` fields are replaced by the
  pending reveals. A new message sends the pending reveals when the player reaches the lobby, and the site answers
  "seen".

### Unseen reveals

- The server pays at once and **stores each reveal** in `pending_reveals`. When the player next reaches the main
  lobby, on any device, the site asks for them, plays them, and tells the server they were seen; the server then
  deletes them. Partly played reveals (the tab closed) play again next time; the reward was already paid, so a
  repeat is only a picture. (my call)
- A quest reveal stores the quest, its progress before and after, whether it finished, and its reward. Several
  battles before the next lobby visit merge into one reveal per quest (first "before", last "after").
- A reveal also stores the coins, level and XP from before it, so the top bar can show the old totals until the
  amounts land, as `useQuestReveal.ts` does today.
- Achievements reached outside a battle (a pack, a craft) are shown the same way, the next time the player is in
  the lobby: after closing the shop or the Binder. (my call)
- Between Survival matches the reveals wait until the player is back in the main lobby. (my call)
- If two devices are in the lobby at once, both may play the same reveal. That is accepted. (my call)

### Site

The mockup shows every layout and motion named here.

- **Lobby quest box** (`PlayerPanel.tsx`): three daily rows and the weekly row last, with its "This week · N days
  left" label. Each row has the quest, how far along ("1/3"), a bar, and the reward on the same line as the bar. A
  finished quest turns green with a tick; its reward greys because it has been paid. The note beside the heading
  keeps the countdown to new quests.
- **Quest reveal**, on returning to the lobby: the row glows, the bar fills (partial progress too: "1 of 2" fills
  to half with a small tick and a few sparks). A finished quest is stamped done, light crosses the bar, then
  "+10 coins" and "+15 XP" pop up beside the row, wait about a second (the mockup holds them 1.46 s), and fly to the
  coin counter and the XP bar. The coin number counts up as each coin lands and the bar fills. A level up bursts
  the bar, the level goes up and its 20 coins fly too.
- **Achievement reveal**, on returning to the lobby only. Three strengths: a normal step about 3 s (a brass plaque
  drops in under the top bar, the medal is stamped, a glint); a hard feat about 4 s (the lobby dims, the plaque is
  stamped down with an ember ring, light turns behind it); a very hard feat about 5.5 to 6 s (dark, a point of light
  opens into a flare, the plate slams down with two rings, embers rise). The shards burst out, hang, and stream
  into the Binder tile, which answers with a glow (and rings for the bigger ones) and the amount rising out of it.
- **Order**: quests first (ones that only move forward, then finished ones, as in the mockup), then achievements,
  smallest first (normal steps, then hard, then very hard). The day-one summary, if any, comes first of the
  achievements.
- **Nothing needs a tap. A tap skips** the running reveal to its end. **Animations off** shows stills: values simply
  land; a plaque shows for about 2 s and goes.
- `QuestRewardModal.tsx` and its OK button go. `useQuestReveal.ts` is replaced by the new reveal sequence.
- **End of battle** (`RewardsDisplay.tsx`): one line for each thing that paid coins ("Win, 2 heroes alive +4"),
  with the bonus lines in gold; the lines come in one after another and the total climbs.
- **The achievements book lives inside the Binder** (placement B; see open question 1). Two brass buttons beside the
  filter button, "Cards" and "Achievements". The Achievements side has tabs General, Heroes and Rare feats, with
  counts. Each career shows its steps as a track (reached steps in brass with a tick), how far to the next step and
  the shards it pays. A feat shows "Hard feat" or "Very hard feat", "Done" or "Not done yet", and its shards. Rare
  feats get a framed plate with a medal that stays dark until done. The status line says the page, the steps done
  and the shards earned from achievements. The shard balance shows at the top, as it does today.
- **Heroes the player does not own** still show on the Heroes tab, greyed, with "Not owned". A hero not owned can
  never be on the player's team, so it never counts. (my call)
- **Phone lobby** (owner): on phones, the Random, Draft and Survival mode cards stack in one column, giving the
  right-hand panel (quests) more room. As the mockup shows (d2b81bb): the hero card stays as wide as it is live;
  the mode column and the panel share the rest 1 to 2, and the mode column is never narrower than 136px; quest
  rows use 13px text. At 640×360, four quest rows plus the tile row fill the panel's height exactly, so there is
  no room for a fifth row.
- **Holographic craft button** in the Binder's large view (see "Holographic crafting").

### Sound

The existing sounds stand in (my call), unless the owner picks new ones: `quest` (U12) when a quest is stamped
done, `coin` (U2) as coins land, `levelup` (U9) on a level up. Achievements reuse the reward sounds as a stand-in:
`quest` when the plaque lands and `coin` as the shards reach the Binder.

## Economy numbers

### What changes

| Item | Today | New |
|---|---|---|
| Daily quests | 3 fixed, 5 coins + 15 XP each, mostly not doable by new players | 3 rotating and doable, 10 coins + 15 XP each |
| Weekly quest | none | 50 coins + 50 XP |
| First win of the day | none | +5 coins |
| Win streak | none | +2 coins per win from the third in a row |
| Achievements | none | 5,180 shards in all |
| Craft a holographic | not possible | 200 shards, hero owned first |

Unchanged: battle coins and XP, packs (20 coins), repeat shards (10), crafting a hero (100), level-up coins (20).

### Pace

Economy-core's targets were Survival (21 heroes) after about 40 battles and the full collection (40 heroes)
after about 300. The guard is `backend/test/economy.sim.test.js` (bounds 35 to 50 and 250 to 350). Its player
plays Random, wins half, plays 6 battles a day and finishes 2 quests every 6 battles.

The new numbers come from a scratch simulation outside the repo (2,000 players, the real pack and economy rule
modules, the same player). It adds: three daily quests at 10 coins a day of 6 battles (the new quests are made to
be done at that rate), the weekly every 42 battles, the first-win bonus, the streak bonus, and the general
achievements' shards at rough rates per battle (about 40 damage, 2.25 defeats, 0.6 crits and 5 HP healed). Hero
achievements and the Draft and Survival ones are left out, so it is slightly slow, if anything.

| Milestone, average player | Before | After (3 dailies a day) | After (2 dailies a day) |
|---|---|---|---|
| Survival, 21 heroes | 41 battles (most 30 to 54) | 21 battles (17 to 25) | 25 battles (18 to 30) |
| Full collection, 40 heroes | 295 battles (240 to 348) | 123 battles (102 to 145) | 147 battles (123 to 174) |
| In days, at 6 battles a day | about 7 and 49 days | about 4 and 21 days | about 4 and 25 days |
| One crafted holographic, collection complete | not possible | about 40 battles of shards | about 48 battles |
| All 40 holographics, after the full collection | about 6,100 battles (packs only) | about 630 battles (packs and crafting) | about 760 battles |

Most of the speed-up comes from the doubled daily quests, the third daily, the weekly and the bonuses; the
achievements' shards (about 400 for a new player by the full collection) take off only about 3 battles to
Survival and 20 to the full collection.

**This is something the owner should look at** (open question 3). The new quests and bonuses roughly halve both
economy-core milestones, which the owner chose on 2026-11-23. The economy-core rule was "if the real rules miss,
raise it with the owner before changing any number". The holographic goal, by contrast, looks right for the
League of Legends model: about five times as long as the heroes.

**The simulation test must be updated** to the numbers the owner accepts: its quest amounts, the weekly and
bonuses, and its bounds. With the numbers in this document, bounds of about 15 to 30 for Survival and 100 to 170
for the full collection would hold.

## Mockups first

The mockup is approved ("everything looks great"). Its "Things to decide" box asked about the quest rows (reward on
the bar's line, weekly last), the pause before the amounts fly (about a second), the three achievement strengths
(3, 4 and about 6 s), the placement (A or B), the step track and the end-of-battle lines. All are taken as
approved except the placement (open question 1).

The stacked phone lobby is now in the mockup (d2b81bb).

Two pictures are not mocked yet:

1. The day-one summary plaque.
2. The "Craft holographic" button and its can-afford and cannot-afford states (the forge itself is approved).

The plan must put a small mockup of these two, shown to the owner, as a gate before their visual tasks.
Everything else can be built first. (my call)

## Testing

The owner's standing rule: tests are written while building, but only **run** once, just before going live (unit
and browser tests together). Tests to write:

- The tally, from recorded battle logs: each count, credit by side and slot in a mirror match, quitting early,
  surrender wins, ties, full-win feats, one per hero achievement and rare feat.
- Quest choosing (one per group, only doable ones, stable for the day and the week, resets) and payouts (each
  pays once).
- Bonuses: first win once a day, the streak and what ends it, friend games untouched.
- Achievements: each step pays once, the day-one credit runs once, steps reached in the shop and the Binder.
- Holographic crafting, and every refusal.
- Unseen reveals: stored, sent on the next lobby visit, deleted when seen.
- The site: the reveal order, a tap skips, animations off shows stills, the quest box and the book.
- `backend/test/cardtext.test.js` updated to the new wording (appendix), and the simulation test to the new pace.

Browser tests use the dev database, as always.

## Going live

- Server first, at a time nobody is playing; the server takes several minutes to switch over. Then the site at
  once.
- At go-live, players get new quests for the day in the middle of it; any old quest already finished that day was
  already paid.
- Day-one credit runs as each player logs in.

## Building it

- Drawing and animation work (the reveals, the book's look, the lobby layout, the day-one plaque, the holographic
  craft button) is done by Fable agents. Everything else (server, data, the tally, site logic, tests, plan,
  reviews) by Opus.

## Left to the builder

- Names of tables, columns, routes, socket messages, modules and components.
- How the tally is deferred until the last action is logged.
- How the log additions L1 to L12 are made, as long as players' logs look the same.
- How pending reveals are merged and when the site asks for them.
- How Survival's end screen shows the bonus lines.
- Layout and motion details inside what the mockup shows.
- Wording of buttons and messages, in plain words and the existing voice.

## Open questions

Only the owner can answer these.

1. **Where the achievements book lives.** This design uses B: inside the Binder, with Cards and Achievements
   buttons beside the filter button. The owner said "everything looks great" without choosing between A (its own
   lobby tile) and B. Please confirm B.
2. **Own heroes 40 and Own holographics 40.** The owner has ruled out set-completion rewards. These two steps pay
   for completing the collection (80 and 150 shards). Keep them, or stop "Own heroes" at 30 and "Own holographics"
   at 20?
3. **The new pace.** With these quests and bonuses an average player reaches Survival in about 21 battles (was 41)
   and the full collection in about 123 (was 295). Accept the faster pace, or keep the economy-core targets by
   changing a number (for example the daily quest back to 5 coins)?
4. **The card wording** in the appendix: approve each new text, and say whether Champion's "fallen ally" changes
   too.

## Appendix: card wording

The owner asked for "defeat" wording on the cards instead of "dies" and "kills". These are every enabled hero's
texts in `backend/heros.json` that say "dies" or "kills". Disabled heroes are not shown to players and are left as
they are. Effect names (Plague Spreader's "Aura of Death") do not change.

| Hero | Card line | Today | Proposed |
|---|---|---|---|
| Angel | Special: Resurrect | Once per game: when an ally dies, revive it at half HP. | Once per game: when an ally is defeated, revive it at half HP. |
| Bomber | Special: Explosion | When Bomber dies, deal 1D6 damage to its killer. | When Bomber is defeated, deal 1D6 damage to the hero that defeated it. |
| Hoarder | Special: Collect Weapons | When any hero dies, Hoarder adds its basic attack dice to its own. | When any hero is defeated, Hoarder adds its basic attack dice to its own. |
| Pyromancer | Ability: Incinerate | Deal 1D6 damage. If this kills the target, deal 1D6 damage to enemies adjacent to it. | Deal 1D6 damage. If this defeats the target, deal 1D6 damage to enemies adjacent to it. |
| Reaper | Ability: Soul Harvest | Deal 1D8 damage. If this kills the target, heal Reaper to full HP. | Deal 1D8 damage. If this defeats the target, heal Reaper to full HP. |

Optional, not "dies" or "kills", for the owner to choose:

| Hero | Card line | Today | Possible |
|---|---|---|---|
| Champion | Special: Last Stand | For each fallen ally, Champion gains +1 Defense and deals an extra 1D6 damage. | For each defeated ally, Champion gains +1 Defense and deals an extra 1D6 damage. |

Only the text changes; no rule changes. The approved wording in `2026-11-22-badges-wording-design.md` and
`backend/test/cardtext.test.js` are updated to match.
