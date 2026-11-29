# Survival redesign: the table and the run economy

Date: 2026-11-29. Branch `survival-redesign` (from main 824e98b). Owner: David.
Approved mockup: `docs/superpowers/specs/2026-11-29-survival-redesign-mockup.html` (also published at
https://claude.ai/artifact/UeNL8rGwy6bJM5gaywLdc2). Where this document and the mockup disagree, this document wins.

## Why

Survival is the only screen the card/lobby redesign never touched. It still has the old three-column layout
(`SurvivalMode.tsx`, `SurvivalTeamBuilder.tsx`, `SurvivalProgress.tsx`, `SurvivalUsedHeroes.tsx`): a sidebar with
progress bars, used heroes and two buttons; a grid of small cards with sort/search dropdowns; a team panel on the
right whose Start button only appears once three heroes are picked. David wants it to feel like Draft ("smooth,
clearly shows cards"), and wants buttons in the same place on every screen.

The Survival payout is also old. Today a Survival battle pays no battle coins and no XP
(`handleRegularGameCompletion` in `backend/gameServer.js` returns early for survival; `gameManager` skips battle coins),
but a Survival win does pay the "first win of the day" (+5) and streak (+2) bonuses. The run end pays a small coin
prize (2 to 27) plus run XP (5 to 80, `database.updateSurvivalStats`). David wants Survival to be a run you buy into,
with XP after every battle and coins and packs only when it ends, and something special for 6 and 7 wins.

## Goals

1. The Survival screen uses Draft's rows: top bar, team band, one row of big readable cards, main button bottom centre.
2. Buttons sit in the same spots across Draft, Survival, Binder and Shop (rules below).
3. After a Survival battle the player goes straight back to the Survival screen, where Victory or Defeat plays out
   with the XP for that battle, and (on a win) the three heroes are visibly used up.
4. New Survival economy: 20-coin entry, no coins during the run, prize by wins at run end, special packs at 6 and 7
   wins, a perfect-run count on the profile.

## Non-goals

- No change to battles themselves, matchmaking, or which heroes can be picked (still "not used in a win this run").
- No new rarities. The special pack is built so more rarities can be added later, but today it only gives holographics.
- No new pack art: the special pack uses the current holographic pack picture as a stand-in.
- The Shop layout does not change (its Buy button stays in its left column).
- Option B from the mockup (two-row grid) is rejected; do not build it.

## Anti-goals (a failure even if it works)

- The main button moving when the player presses Find battle.
- Coins showing up during a run.
- Quest or achievement pop-ups interrupting the Survival screen between battles.
- A player losing their unopened special-pack cards by closing the app.

## Button placement rule (all screens)

| Spot | What goes there |
|---|---|
| Top bar, far right | The way out: "Leave" on Draft, "Return to lobby" on Survival ("Lobby" on phones), the X on Shop and Binder |
| Top bar, just left of it | Filter (Survival, Binder) or the timer (Draft) |
| Bottom centre | The one main button: Ban / Pick / Ready (Draft), Start run / Find battle (Survival) |
| Middle of each side | Page arrows (the Binder's round brass arrows) |
| Bottom left | A risky action, red outline, always asks first: Abandon run |

Pop-ups follow the same idea: main button gold, the other choice to its left.

Draft and Binder already follow this. Only Survival changes.

## The Survival screen (Option A)

Copy Draft's structure and styling (`frontend/src/styles/Draft.css`, `components/draft/*`) rather than inventing new
pieces. Sizes in the mockup are for 1280×720 (computer) and 640×360 / 844×390 (phone sideways).

**Top bar** (Draft's bar, 56px; 44px on phones): "Survival" title left; the run track centred: 7 win marks (done ones
gold with a tick, the next one ringed, the 7th a trophy) and 3 life marks (lost ones red with an X). On computers the
words "Wins" and "Lives" label the two groups. Then the Filter button and "Return to lobby" ("Lobby" on phones) on the
right. It returns to the lobby and keeps the run, as today.

**Team band**: "Your team / Tap a card to add it" on the left, three card-shaped team spots in the centre (numbered,
the next empty one ringed), "N heroes left / N used this run" on the right. A picked hero shows as a small card with an
X badge; tapping it removes it. Before a run is paid for, the band shows the prize ladder instead (below).

**Hand**: one row of five big cards with full rules text on a computer, paged with the Binder's side arrows and page
dots. Tapping a card adds it to the team (gold ring and its team number) or removes it if already picked. Favourites
first, then by the chosen sort. Holographic cards show as holographic.

**Phones**: Draft's big-card layout. The last tapped card shows large on the left (readable text); team spots and a row
of name-and-stats cards to its right; the same top bar and foot.

**Filter panel** (the Binder's filter panel, opened by the Filter button): Sort by Name / HP / Defense / Accuracy /
Damage, a search box, "Show used heroes" (off by default) and "Favourites first". A red dot on the Filter button when
anything is non-default. With "Show used heroes" on, used heroes appear at the end of the hand, greyed and stamped
"Used", and cannot be picked.

**Foot**: main button bottom centre. It reads "Pick N more" (grey, disabled) until three are picked, then
"Find battle". Pressing it turns the same button, in the same place and size, into "Cancel search", with a spinner and
"Searching…" appearing to its right. The button never moves. Changing the team while searching cancels the search
(as today). "Abandon run" sits bottom left.

## Starting a run

With no paid run, the band shows "Prize by wins" as eight steps (0 to 7 wins) with each step's coins; 3 wins is marked
as getting the entry back; 6 and 7 show their special packs. The line reads "Win 7 before you lose 3. You get back
your 20 coins at 3 wins." The main button is "Start run · (coin) 20" with "You have (coin) N" to its right. The hand
can be browsed before paying. If the player has fewer than 20 coins, the button is grey and reads "Need 20 coins";
tapping it shows the shop's short-of-coins message.

Paying is a server action: it checks and takes the 20 coins and marks the run as paid/active. Find battle is refused by
the server unless a paid run is active.

## After a battle

Survival battles no longer show the battle end screen (the one with coins, XP and "Return to Survival"). When the
battle ends, the player goes straight back to the Survival screen and the result plays:

**Win**: a "Victory / Win N of 7" banner over the table with "+10 XP" and the XP bar filling (and a level-up line if
they level). The next win mark fills with a pop. Then each team card is stamped "Used", greys, and flies into the
"used this run" count, which counts up while "heroes left" counts down. The banner fades, the team spots empty, and
those heroes leave the hand. Main button: "Pick 3 more".

**Loss**: a "Defeat / N lives left" banner ("1 life left" when one is left, "2 lives left" otherwise) with "+5 XP" and
the XP bar. The next life mark cracks red with a small shake. The three heroes stay picked (they glow briefly) and
the main button is "Find battle" straight away.

**Tie** (David's ruling): a tie is its own result, not a loss. No win or loss is added, no hero is used, and the team
stays picked. Banner: "Tie" with only "+10 XP" and the XP bar (no other text, David's ruling) (the usual tie XP, my call); no
mark changes. Today the server counts a Survival tie as a loss for both players; that changes.

If that battle ended the run (7th win or 3rd loss), the matching pop-up opens after the animation.

XP: NEW for Survival. Each Survival battle gives battle XP right after it ends, at the same rates as other modes
(`battleXP`: 10 for a win, 5 for a loss, 10 for a tie). Quitting early gives nothing, as elsewhere. Level-up coins (20) are paid when a level is
reached; the banner shows only "Level N!" and not the coins.

Quests and achievements keep counting in Survival battles. Their coins and shards are paid as soon as they are earned
(as today); only their reveals wait for the lobby (as in every mode). Nothing about coins shows on the Survival screen
during a run.

## Pop-ups

All pop-ups: dark backdrop over the table, leather panel, gold main button, the other choice on its left.

**Abandon run?** (red border): the run track and what abandoning now pays, as boxes only: "You get (coin) X" and, at
6 wins, the special pack picture. No explanatory sentence (David's ruling). Buttons: "Abandon run" (red outline, left), "Keep
playing" (gold). Abandoning pays the prize for the wins so far, like the run ending by losses (including special packs
at 6 wins).

**Run complete** (7 wins): trophy, "Run complete!", the full track, "Seven wins! Your Nth perfect run." (plus
"New best run." when it is). Boxes: Run prize (coins), Special packs (two pack pictures, "× 2"). No XP. Button: "Open
packs" (gold).

**Run over** (3 losses): "Run over", the track, "Your lives ran out after N wins." (plus "New best run." when it is).
Boxes: Run prize, Special pack (only at 6 wins). Buttons: "Back to lobby" (left), and "Open pack" when there
is a pack, otherwise "New run · (coin) 20".

Do not explain what a special pack holds in these pop-ups (David removed that line).

## The run economy

Replaces today's Survival payout.

| Wins at run end | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|---|
| Coins | 0 | 5 | 10 | 20 | 30 | 45 | 60 | 80 |
| Special packs | | | | | | | 1 | 2 |

- Entry: 20 coins, paid when starting a run.
- During the run: no battle coins, no "first win of the day" coins, no streak coins. A Survival win does not count
  toward or break the streak or first-win (they belong to Random and Draft). Battle XP (new, see "After a battle")
  and level-up coins are given after every battle.
- The run end pays coins and packs only. The old run XP (5 to 80) is removed (David's ruling).
- The prize is paid once, when the run ends: 7 wins, the 3rd loss, or Abandon.
- New constants live in `backend/economy.js` (`SURVIVAL_ENTRY = 20`, the new `SURVIVAL_PRIZE`, `SURVIVAL_PACKS = {6: 1,
  7: 2}`). Remove the run XP table from `database.updateSurvivalStats` (it still records the best run).
- The economy simulation tests (`backend/test/economy.sim.test.js`) get new Survival targets to match.
- Best run (`highest_survival_run`) is already stored and shown on the profile. Add a perfect-run count (runs ending
  at 7 wins), stored with it and shown on the profile next to "Highest Survival Run".
- Runs already in progress when this goes live finish under the new prize table without paying an entry fee
  (my call; they were started for free).

## Special packs

A special pack holds one card that isn't common. Today the only non-common card is a holographic, so:

- Pick, with equal chance, one enabled hero whose holographic the player does not have. If they don't own the hero,
  they get the hero and its holographic (like the shop's `holo` kind); if they own it, they get the holographic
  (`holo_upgrade`). The second pack of a 7-win run picks from what is left after the first.
- If the player already has every holographic, that pack gives 200 shards instead (the holographic craft price).
- Build it so more rarities can be added later: the pack draws "a non-common card" from a list of possible kinds,
  which today holds only holographics.
- The cards are granted on the server when the run ends, at the same moment as the coins, so nothing is lost if the
  player closes the app. "Open pack(s)" plays the existing pack opening (`components/packs/PackOpening.tsx`) for the
  cards already granted. If the player never sees the opening (closed the app), it plays the next time they open the
  Survival screen or the lobby, whichever comes first (my call, following the stored-reveal pattern of quests).
- After the opening, the player is on the Survival screen with no paid run (the prize ladder and "Start run").

## Approaches considered

1. **Draft rows (chosen, Option A)**: one row of big cards, team band above, main button at the bottom. Readable cards
   on every screen; fewer heroes per page.
2. **Two-row grid (Option B)**: more heroes per page, but cards show only name and stats; rejected by David.
3. **Keep the layout, restyle it**: cheapest, but keeps the side panels and the moving Start button, which are what
   David wants gone.

For the economy: keeping per-battle coins and adding a fee was considered and rejected; David wants Survival to pay
only at the run end.

## Decided by David

Option A. Used heroes hidden, shown with a Filter switch. Run track as marks in the top bar. Find battle never moves;
"Searching…" to its right. No battle end screen in Survival; XP right after each battle. Team stays picked after a
loss. Best run is tracked and shown on the profile. 20-coin entry; prize table above; 6 wins = 1 special pack, 7 wins =
2. Special pack = one non-common card (today a holographic). 200 shards if they already own every holographic.
"1 life left" in the singular; no "your heroes stay on your team" line; no explanation of special packs in pop-ups.

XP after every Survival battle (10 win / 5 loss); no XP at run end. "Return to lobby" ("Lobby" on phones) as the way
out. Abandon pop-up shows only what abandoning pays, no sentence.

## My calls (David can overrule)

- Runs in progress at go-live finish free under the new table.
- A Survival tie gives 10 XP, the same as a tie in other modes.
- Quest coins earned in a Survival battle are paid at once; only the reveal waits for the lobby.
- The level-up line on the banner shows the new level, not the 20 coins.
- Abandon pays packs too, if abandoned at 6 wins.
- A Survival win neither counts toward nor breaks the Random/Draft streak and first-win bonus.
- Unseen special-pack openings play at the next Survival or lobby visit.
- Quest and achievement reveals wait for the lobby.

## Left to the builder

- How the paid/active run is stored (a flag next to `survival_wins` etc. is fine) and the socket/API messages for
  starting a run and for the run result.
- How the client learns the battle result for the Survival animation (the existing `survival-state-update` can carry
  it).
- Removing the old Survival components and CSS once the new screen replaces them.
- Tests: backend economy and run settlement; frontend screen states (start, picking, ready, searching, won, lost,
  pop-ups) with a dev screen at `/#screens/survival?state=…` like the other dev screens.
