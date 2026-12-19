# Ranked, seasons, emotes and titles: design notes

Status on 19 December 2026: ideas and decisions only. **None of this is built.** These notes are for whoever makes the art or continues the design. Each item is marked as decided, suggested or open, so please don't treat a suggestion as a decision.

Some matchmaking details are left out on purpose because this repository is public. Ask the owner for them.

## The game in short

Hero's Call is a free hero card battler played in the browser, on computers and on phones held **sideways**. Players collect heroes, then fight in Random, Draft or Survival. The plan is to launch with 50 heroes.

All heroes are meant to be equally strong and equally easy to get. Everything can be earned for free, and cosmetic items take the longest. Coins buy packs (20 each). Shards craft a hero (100) or a holographic hero (200).

## Ranked

### Decided

- **Draft is the ranked mode.** Random stays casual.
- **Seven tiers:** Wood → Stone → Iron → Steel → Mithril → Adamant → Mythic. Tier names must not sound like hero names.
- **Your border shows your rank.** The frame around your portrait is made of your tier's material.
- **Each tier has a bar.** Wins fill it and losses drain it.
- **A tier is safe once reached.** You can't drop out of it that season, but its bar can fall to empty.
- **Mythic has no bar.** Players there have a leaderboard number instead.
- **Seasons last about two months.** When a new one starts, everyone drops 2 tiers, never below Wood.
- **New players start in Wood** with an empty bar.
- **The ten best Mythic players** also get a special title at the end of the season.
- **Season rewards** depend on the highest tier reached:

| Tier | Coins | Shards | Border |
|---|---|---|---|
| Wood | 40 | 20 | Wood, marked with the season |
| Stone | 80 | 40 | Stone, marked with the season |
| Iron | 120 | 60 | Iron, marked with the season |
| Steel | 180 | 100 | Steel, marked with the season |
| Mithril | 250 | 150 | Mithril, marked with the season |
| Adamant | 350 | 200 | Adamant, marked with the season |
| Mythic | 500 | 300 | Mythic, marked with the season, animated |

### The trial season (decided)

Ranked first goes live as a trial season with no countdown. It runs until the owner ends it, when the game is ready to launch. Tiers, borders and the leaderboard all work during it.

When it ends, players get the normal rewards plus a **Beta border** that can never be earned again. Then everyone goes back to Wood for Season 1.

### Suggested, not confirmed

- Survival and friend games don't count towards rank.
- The bar moves more for beating a stronger opponent and less for beating a weaker one.
- There are no placement matches.

## Lobby

### Decided

- **Phone:** keep the hero picture, make the quests box smaller, put the rank panel beside it, and put the three mode buttons in one row along the bottom. The leaderboard shows the **top 3 plus your own row**.

![Chosen phone layout. It is drawn with a top 4; the decision is top 3.](images/lobby-phone-chosen-layout.png)

### Liked so far

- **Computer:** a rank card with a short leaderboard under it, to the right of the hero. The owner said it "looks not bad" and asked for no changes.

![Computer layout](images/lobby-computer-chosen.png)

### To watch when building

- The live game marks Survival as "Ranked". That label has to move to Draft.
- The phone layout was drawn at 844×390 and 667×375. It must also fit 750×369 (an iPhone with the bar at the bottom) and 640×360. At those sizes the quests box was still about 13 pixels too tall.
- The borders in both lobby pictures are the rejected first set.

## Emotes

- **Decided:** each player has 6 emotes ready to use. Everyone starts with 6 basic ones and earns the rest.
- **Decided:** in a battle, you tap your own name or picture, the emotes appear, and the one you pick shows to your opponent.
- **Suggested:** the basic six are happy, confused, angry, good luck, good game and wow.
- **Suggested:** a short wait between emotes, and a button to mute your opponent's.
- **Open:** where players swap their six. The suggestion is an Emotes section in the Binder, which is the collection screen.
- **Open:** what emotes look like. The choices were heroes making faces, simple gold faces or one mascot. The suggestion is gold faces for the basic six and heroes for the earned ones.

## Titles, level rewards and new heroes

All of this is still open.

- **Titles:** probably tied to achievements, plus the season title for the Mythic top 10. The profile design keeps a spot for a title under the player's name.
- **Level rewards:** reaching a level should give something. Suggested rewards are emotes, titles, borders and card backs.
- **Heroes after the first 50:** one idea was to unlock new sets by rank. That clashes with the rule that no hero is harder to get than another. The suggestion is that rank unlocks a special look for a hero instead.

## Launch

The game hasn't been advertised yet. Suggested first steps are short gameplay clips, Reddit, itch.io and web game sites, a Discord server and small streamers. Ads would come later, once players are known to come back.

## Art

Read [ART-BRIEF.md](ART-BRIEF.md) before making borders or emotes.

The full mockups are in [mockups](mockups). Download the folder and open the HTML files in a browser. In `lobby-rank-panel.html`, ignore the upright phones, because the game is played sideways.
