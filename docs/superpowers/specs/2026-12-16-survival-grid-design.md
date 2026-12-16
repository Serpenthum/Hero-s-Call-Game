# Survival team picker: hero grid + drag to place (design)

Approved by David 2026-12-16 from the clickable mockup (claude.ai artifact "Survival team picker mockup",
https://claude.ai/artifact/7Qsam7DL2iUXJ8VFq1ovSe, versions 1–4; v4 is the approved one).

## Why

- With ~45 heroes (more coming), the Survival hand shows only 3–5 cards per page; finding a team means flipping
  many pages. David: "scrolling through 50 heroes is a burden when you only see 3-5 per page."
- Reordering the team means taking heroes off and re-adding them. Team order is battle position (neighbours, taunt,
  cleave), so moving heroes must be easy: drag to place, drag onto another to swap.

## Goals

- The heroes fill the rest of the screen as a scrolling grid (no pages, no side arrows).
- Cards look the same as everywhere else in the game: the game's own HeroCard (gems down the left of the art, name,
  ability, special). No new card design.
- Drag a hero onto a team spot; drag one team hero onto another to swap; drag a team hero back to the grid to take it
  off. Works with a mouse and a finger.
- Tap/click still adds a hero (or takes it off), as today.

## Non-goals

- Draft is unchanged (it only shows 5 heroes).
- No change to the run rules, the server, prizes or the result animations.

## Anti-goals

- A card that looks different on phone and computer beyond size (David: "The cards should always look the same on all
  screens").
- A pop-up to read a card, or Add / Remove buttons.
- Helper sentences on screen (standing rule: screens explain themselves).

## Approaches considered

1. **Pop-up big card** (mockup v1–v3, "Phone A" / "Computer A"): small cards everywhere, tap opens the full card over
   the grid with Add to team. More heroes visible; the card covers the grid. Rejected.
2. **Full cards in the grid on computer, big card kept on the left on phones** (mockup v4, "Computer B" + "Phone B").
   **Picked.** Computer reads every card in place; the phone keeps today's big card on the left.
3. Paging kept with smaller cards: still paging. Not pursued.

## The design

**Computer (layout 'table')**
- Top bar: "Survival", the run track, a **Show used heroes (N)** toggle (replaces the Filter button and panel), Return
  to lobby.
- Band (in a run): heroes left / used this run + **Abandon run** on the left, the 3 team spots **centred**, the main
  button (Pick N more / Find battle / Cancel search, with Searching…) on the right. No foot row in a run.
- Grid: full HeroCards (readable text, min 12px), as many columns as fit (6 at 1280 wide), scrolling down.
- Click a card: adds it to the first free spot, or takes it off if it is on the team.

**Phone (layout 'focus')**
- The full card stays on the left, full height, as today. Right column: top bar, band, grid.
- Band: counts + **Abandon** on the left, team spots centred, main button on the right.
- Grid: the game's tiny HeroCard (gems + name, no rules text), scrolling down.
- Tap a card: it shows on the left and is added (or taken off), as today. A used hero only shows on the left.

**Both**
- Before a run is paid for (and while loading), the band shows the prize ladder and the foot keeps Start run and the
  wallet, as today.
- Drag: from the grid to a spot (an occupied spot is replaced; the hero that was there goes back), team spot onto team
  spot swaps, team spot onto the grid takes it off. A finger on a grid card must hold ~0.3 s before it lifts so a swipe
  still scrolls; team spots lift straight away. The card under the finger follows it; the spot under it glows.
- Used heroes are hidden unless **Show used heroes** is on; then they sit among the others in their normal place,
  grey, with a red **USED** banner across them, and cannot be picked or dragged.
- Order: favourites first, then A–Z (as today's default; sorting and search go away with the Filter).
- Searching for a battle and changing the team cancels the search, as today.

## Calls made by Claude (David can overrule)

- The toggle says "Used", the game's existing word for heroes spent in this run (David said "banned").
- A hero dropped on an empty spot past the last picked one goes to the next free spot (the team has no gaps), so the
  team order stays 1-2-3 with no holes.
- Favourites stay first in the grid (today's default) now that the Filter that turned it off is gone.
- Phone grid cards are sized from the screen height (about 86px wide at 844x390).

## Left to the builder

Sizes in useSurvivalLayout, the drag code, CSS, updating the Survival tests (run only with David's OK).
