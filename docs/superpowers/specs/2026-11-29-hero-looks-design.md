# Hero looks: border, rarity and legacy

Date: 2026-11-29. Branch `hero-looks` (from main 7ba6ab8). Owner: David.
Approved mockup: `docs/superpowers/specs/2026-11-29-hero-looks-mockup.html` (also published at
https://claude.ai/artifact/Y8am96UU3Xppkwqa4Cu9wh). Where this document and the mockup disagree, this document wins.

Where a rule is marked **(my call)**, the builder chose it and the owner has not ruled on it. Everything else is the
owner's decision.

## Intent

Players can make each hero they own their own. A hero has three slots, each filled or left empty, chosen in the
Binder when the player taps an owned hero:

- **Border**: the frame. Standard (brass), or **Gilded**, crafted per hero for 300 shards. Season borders, given at
  the end of each 3-month season, come later and are not built here.
- **Rarity**: the finish on the face. Plain, **Holographic** (as today) or **Enchanted** (new).
- **Legacy**: one stat the player earned with this hero through an achievement, shown on a plaque at the bottom of the
  card. One at a time.

Everything is cosmetic. Opponents and spectators see the looks in matches; AI heroes are always plain.

## Non-goals

- Season borders and seasons themselves.
- Alternate art.
- Any change to battle rules, stats or matchmaking.

## Anti-goals

- No battle power from looks or legacies.
- No hero rarer than another: every enabled hero can be pulled Enchanted at the same chance.
- The window never lists a look the player has not got for that hero (owner: "keeps clutter down and makes
  unlocking new things cool when you find it in this screen").
- Nothing is taken from an existing account: a holographic hero keeps showing holographic.

## The rules

### Rarity

- **Enchanted** comes from packs only: its own roll at **1 in 15** on every regular pack, separate from the 1 in 10
  holographic roll. Both can hit on the same card; the player then gets both finishes.
- A pack card that gives nothing new (hero, holographic or Enchanted all already owned, or not rolled) is a repeat
  worth 10 shards, as today.
- The Survival special pack is unchanged (holographic only).
- Enchanted glows **silver-white**. With a legacy equipped, it glows in that **legacy's plaque colour**.
- The device setting "Show holographic effects: off" also draws Enchanted cards plain. (Agreed by the owner, 2026-11-29.)
- "Battle animations: off" and reduced motion keep the glow but stop the rising motes and breathing. **(my call)**

### Border

- **Gilded**: gold-leaf frame, filigree corners, gold name and stat gems, a slow glint. Crafted per hero for
  **300 shards** from the Binder, through a pop-up ("Craft Gilded"), then a crafting animation: shards fly from the
  wallet to the card, gold traces the frame clockwise, a flash and sparks, the corners pop in.
- Gilded does not move the "Craft cards" achievement; it has its own ("Gild heroes"). **(my call)**

### Legacy

Each legacy shows only a plaque at the bottom of the card with its stat, in one style, coloured per legacy.
Nothing else on the card. A legacy unlocks for a hero when its stat reaches the threshold; it keeps counting after.

| Legacy | Plaque | Counts, for this hero | Unlocks at | Heroes |
|---|---|---|---|---|
| Veteran | brass | wins with the hero on your team | 20 | every hero |
| Venomous | green | Poison stacks the hero gave | 50 | heroes that give Poison: Assassin, Plague Spreader, Shroomguard (Serpent, Venom when enabled) |
| Executioner | red | enemy heroes the hero defeated | 20 | every hero |
| Tank | steel blue | damage the hero took from enemies it had taunted (only the taunted enemy's own action) | 100 | heroes that Taunt: Paladin, Warden, Mech (Guardian when enabled) |
| Last Stand | amber | full wins where it was your only hero standing | 10 | every hero |

- Counting follows the achievements tally (`2026-11-28-quests-achievements-design.md`): only matched Random, Draft
  and Survival battles count, never friend games, the tutorial or Gauntlet; quitting early counts nothing; credit
  goes by side and slot. Wins by surrender count as wins for Veteran; Last Stand needs a full win, like "Win with one
  hero left". A defeat by Poison credits no hero. **(my calls, following the tally)**
- Counting starts when this ships; there is no per-hero history to credit from. (Agreed by the owner, 2026-11-29.)
- The thresholds are the owner's (2026-11-29). Tank counts only taunted damage (owner): the battle log records, on each entry
  whose actor was taunted, the hero it was taunted to Focus (`tauntedBy`).
- The plaque shows on every card face wider than 129px (the tiny face: binder pockets, the smallest battle cards). **(my call)**

### Defaults and newly gained looks (agreed by the owner, 2026-11-29)

- A hero with no saved choice shows its best finish (Enchanted, else Holographic, else Plain), the Standard border
  and no legacy. So holographic heroes keep showing holographic.
- A newly gained finish or border is equipped at once (a pack's Enchanted or holographic, a crafted holographic, a
  crafted Gilded). A newly unlocked legacy is not equipped by itself.

### Legacy achievements

Each legacy is an achievement (owner, 2026-11-29): its reward is the legacy itself, for the hero that reaches it, and
it pays no shards. The Achievements book has a **Legacies** tab with one line per legacy (owner's choice: one per
legacy, not one per hero): the legacy's plaque, what it asks ("Win 10 battles with one hero"), its reward, how many
heroes have it, and each owned hero that can earn it with its progress (unlocked first, then the closest; 4 named on
a phone, 10 on a computer). Legacies take two lines a page, as rare feats do, and are not counted in the book's steps
or shards. When a battle takes a hero over a threshold, a "Legacy unlocked" reveal plays in the lobby (as strong as a
hard feat) with the legacy's plaque where the shards would be.

### Achievements

Three new general career achievements, on the existing steps (10 / 20 / 40 / 80 / 150 shards). "Unlock legacies" stays alongside the legacy achievements (owner, 2026-11-29):

| Achievement | Steps | Measure |
|---|---|---|
| Unlock legacies | 1 / 5 / 20 / 50 | hero-legacy pairs unlocked |
| Own Enchanted cards | 1 / 3 / 10 | enabled heroes owned Enchanted |
| Gild heroes | 1 / 5 / 20 | enabled heroes with Gilded |

They are live measures, checked after battles, packs and crafts.

## The Binder window

Replaces the owned-hero large view. Locked (unowned) heroes keep today's craft view.

- Header: hero name, "Owned", the favourite star button, the shard wallet, close.
- Left: the card, live, as equipped. Right: three rows of option tiles (Border, Rarity, Legacy), each listing only
  what this hero has. Tapping a tile equips it straight away and saves it.
- Next to the Border heading, on a hero without Gilded: "Craft Gilded · 300". Next to the Rarity heading, on a hero
  without a holographic: "Craft Holographic · 200" (the existing holographic craft). Each opens a pop-up; the card
  shows the result as a preview behind it.
- Legacy tiles show the stat ("47 wins").
- On a phone the card shrinks, the favourite button is an icon in the header, and tiles go three across.

## Storage and server

- `users.enchanted_heroes TEXT '[]'`, `users.gilded_heroes TEXT '[]'` (like `holo_heroes`).
- `users.hero_looks TEXT '{}'`: `{ [hero]: { border, rarity, legacy } }`, only for heroes the player has changed.
- Table `hero_legacy (user_id, hero, stat, value)`, stats `wins`, `poison`, `defeats`, `taken`, `lone_wins`.
- `/api/user/:id` and login return `enchanted_heroes`, `gilded_heroes`, `hero_looks`, `hero_legacy`
  (`{ [hero]: { [stat]: n } }`).
- `POST /api/shop/craft-gilded { heroName }`: owned enabled hero without Gilded, 300 shards, guarded statement.
- `POST /api/shop/look { heroName, border, rarity, legacy }`: each value must be one the player has for that
  hero; acts on the token's own account.
- Match heroes are stamped once when the match is built (where `holo` is stamped today) with `holo`, `enchanted`,
  `gilded` and `legacy: { key, value }` from the owner's equipped looks. The server ignores looks sent by a client.

- "Last Stand" shares its name with Champion's special; the owner keeps it (2026-11-29).
