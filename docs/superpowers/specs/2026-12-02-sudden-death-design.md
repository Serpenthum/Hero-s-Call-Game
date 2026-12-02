# Sudden death: design

Status: David picked this option on 2026-12-02 ("Option 1 is good. Make sure to notify the players this is
happening."). Details marked *my call* are Claude's and open to correction.

## Why

Some matches cannot end: the last heroes alive heal as much as the other side deals (Medic and Druid are in most
of them). The live game has no turn limit, so such a match ends only when a player leaves. In 8,568 bot games
about 1 in 400 never ended; 0.9% ran past 40 turns; the typical game is 17 turns. See finding 2 in
`2026-11-30-bot-arena-engine-findings.md`.

## Approaches considered

1. **Sudden death** (chosen by David): late in the match every living hero loses health each turn, more each time.
   Always ends with a winner, cannot be gamed, leaves normal matches alone.
2. Healing wears out: changes Medic and Druid in every match, and both are already weak.
3. Turn limit with a health count: a healer team can stall on purpose to win it.

## The rule

- A "turn" is one hero turn. The count is the sum of `game.turnsTaken` (turns started by both sides).
- `SUDDEN_DEATH_START = 40`, `SUDDEN_DEATH_WARNING = 35` (*my call*: 5 turns of notice).
- At the end of every turn from turn 40 on, after the normal end-of-turn work, every living hero on both teams
  loses health: 1 at the end of turn 40, 2 at the end of turn 41, and so on (turn - 39).
- The loss is plain health loss (*my call*): Defense, shields, damage reduction, dodges and "when damaged" abilities
  do not apply and are not triggered; it cannot be healed away faster than it grows for long. Heroes only: summoned
  things (beast, turret, totems) are not hit.
- A hero at 0 falls by the engine's normal death path (so death abilities and win checks behave as they do for any
  other death).
- 2026-12-02, David: "More health wins". If a sudden-death loss leaves no hero standing on either team (after every
  death and any Angel raise), the team whose standing heroes had more total health just before that loss wins; only
  equal totals are a tie. Both teams falling together from any other cause stays a tie, as before.
- All modes with a battle (Random, Draft, Survival, friend games, spectated games). No setting to turn it off
  (*my call*).

## Telling the players

- **Warning:** when turn 35 starts, a banner for both players and spectators: "Sudden death in 5 turns".
- **Start:** when turn 40 starts, a banner that stays for the rest of the match: "Sudden death: every hero loses
  health at the end of each turn, more each time".
- **Each loss:** a battle-log line ("Sudden death: every hero loses N health") and the health numbers on the cards
  move the way other health loss does.
- **Rules:** a short "Sudden death" entry in How to Play (and the short rules, if they list match rules).
- No lobby pop-up or news post (*my call*: the site has no news feature; under 1 match in 100 reaches turn 40, and
  those players get 5 turns of notice in the match).

The server sends what the client needs in the game state it already sends (for example `suddenDeath:
{ startsAtTurn, turn, active, nextLoss }`); the client does not count turns itself.

## Constraints

- No other rule changes. A match that ends before turn 40 plays out exactly as before with the same dice
  (a test pins this with a seeded game).
- Reconnect, spectators and the turn timer keep working: an auto end-turn applies the loss like a manual one.
- The bot's quick games run the real engine, so they include the rule with no bot change. The arena's 200-turn
  stop stays as a safety net.
- Plain wording on screen. Tests written with the code (owner's standing rule: the full suites run before go-live).

## Check in the arena

Replay the unfinished and longest games of the balance run with the rule on: every one must end, and within about
10 turns of turn 40. Report how many games in a fresh sample reach turn 35 and turn 40.

## Left to the builder

Where the end-of-turn hook sits, the shape of the state field and log entry, banner look (match the existing
battle banners), exact wording within the sentences above.
