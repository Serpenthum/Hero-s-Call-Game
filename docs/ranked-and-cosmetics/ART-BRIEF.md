# Art brief: rank borders and emotes

Read [README.md](README.md) first for how ranked works.

## The look of the game

Dark green felt, dark wood, leather and old brass, with painted anime-style fantasy heroes. New art should look like it was crafted in that world.

| Use | Colour |
|---|---|
| Felt background | `#101b18`, darker `#0b1311` |
| Dark wood panels | `#241a14` |
| Leather | `#33261d`, lighter `#40322a` |
| Brass | `#b08a45`, bright `#cfa95f`, dim `#6e5629` |
| Text | `#e6dfcf`, dim `#a89f8c` |
| Green accent | `#5fa08a` |
| Red accent | `#c4482f` |

Titles use the font Grenze Gotisch. Small labels use IM Fell English, and other text uses Alegreya Sans.

The hero pictures are in [frontend/hero-images](../../frontend/hero-images). Use them to match the painting style.

## Rank borders

Seven frames go around a square hero portrait: Wood, Stone, Iron, Steel, Mithril, Adamant and Mythic.

### What the owner asked for

- High quality. The first set was rejected because it "looked cheap".
- In line with the game's theme.
- Mythic doesn't need to be very flashy, but it should shine as the best one.

### Guidance

- Make all seven feel like one family: the same opening, the same light from the top left, and finer craftsmanship at each tier.
- Each tier should look better than the one before, even at a glance.
- They must still read at about 28 pixels wide, which is the leaderboard size. Stone, Iron and Steel are the hardest to tell apart because all three are grey.
- Iron must be easy to see on a dark background. In the first set it almost disappeared.
- Avoid neon glows, rainbow colours, light rays and big wings.
- Only Mythic moves. One slow shine is enough, and it can be added in code, so a still picture is fine.

### File format

- One square PNG per tier, 1024×1024 or larger.
- Transparent outside the frame **and** inside the opening. No hero, text or background in the picture.
- The frame's outer square takes up 80% of the picture and the opening takes up 56%, both centred. Corners and gems can stick out into the space around it.
- Names: `wood.png`, `stone.png`, `iron.png`, `steel.png`, `mithril.png`, `adamant.png`, `mythic.png`.

A **Beta border** is also needed for the trial season. Its look hasn't been discussed.

### Earlier tries

First set, rejected:

![First set of borders](images/borders-round-1-rejected.png)

Second set. The owner hasn't approved it and plans to make new ones, so use it for size and layout, not as the target look:

![Second set of borders](images/borders-round-2.png)

The second set's files are in [borders-round-2](borders-round-2).

## Emotes

The style isn't decided yet, so ask the owner before drawing a full set. The choices are in the README.

Whatever the style:

- Each one must be clear in a split second on a phone.
- Deliver square PNGs, 512×512 or larger, with a transparent background.
- The suggested basic six are happy, confused, angry, good luck, good game and wow.
