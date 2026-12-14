# Hacker: Hack and System Failure

Date: 2026-11-29. Branch `hacker` (from main de80f3b). Owner: David.
This is a design only. No code, data or tests were changed while writing it.

Line numbers are for `backend/gameManager.js` (written "GM 1234") unless another file is named. They are from
de80f3b and will drift.

**Updated 29 November, after David's rulings.** His answers to the open calls are now under "Decided by David" (rules
11-25), and the old judgment-call list is gone. Later the same day he confirmed rule 14, accepted C6b, confirmed the
Medic's Med Bots call, and changed the Arcane Archer call: its marks stay (Table 1). No open question is left.

This design also assumes branch `disarm-keyword` (6ad6d41, 29d458c, 2666850, af0171a) is merged first. Names and
keywords below follow that branch:

- **Silence / Silenced:** can't use abilities.
- **Disarm / Disarmed** (`disableAttack`): can't make basic attacks.
- **Stun / Stunned** (`stun`): can't attack or use abilities. It now counts down at the end of the hero's turn.
- Dual Defender's ability "Stun" is now **Shield Bash**, which Disarms the target.
- Warden's special "Shield Bash" is now **Retaliation**.
- Chrono Shift refuses an ally that is another Timekeeper, has no ability, is Silenced or Stunned, is a dismounted
  Dragon Rider (`permanentDisables.abilities`), or is Bribed with the bribing Hoarder as the living focus and no self
  ability to order. One check does it all: `chronoShiftRefusal(ally, focus, abilityIndex, game)`, which returns
  `{ error, label }` or null. It is called in `useAbility`, `useTimekeeperSelectedAbility` and `chronoShiftBlocks`
  (the picker's list, sent as `activeHero.chronoShiftBlocks`). A refused order spends nothing.
- **Bribe:** a bribed hero's abilities never touch the Hoarder that bribed it. `isBribeProtected(caster, enemy)`
  filters area abilities (`useAbility` and `runCommandedAbility`), Incinerate's splash and Charged Fist's neighbour.
  `abilityEnemyTargets(game, caster, ability, focus)` lists who an ability would land on (it finds the opponent with
  the raw `getOwner`), and `isAbilityBribed` turns that into the "Bribed" button state (`activeHero.abilityBribed`).

## Why

Hacker is one of the 17 heroes still switched off in `backend/heros.json` (`"disabled": true`, about line 1673).
It has card text but no rules: nothing in the engine handles `take_turn_as_enemy` (Hack) or `disable_special`
(System Failure). David wants it in play, with two big new ideas the game has never had:

- **Hack:** for part of Hacker's turn, the player controls an enemy hero and uses its attack, ability and
  activated special against its own team.
- **System Failure:** the hero that kills Hacker loses its special for the rest of the battle.

Both touch rules that are spread over the whole engine. Specials have no central switch (about 55 reads of
`.Special` and 69 hero-name checks in GM, plus `hasSpecialEffect` in `backend/utils.js`), and every action assumes
"the hero acting is on the side whose turn it is". So this design is mostly about one clear rule for each, and a
list of every place that must follow it.

Hero's Call is a public game: every hero should be equally strong and equally easy to get. Hacker comes into packs,
the shop, Draft and Survival by itself as soon as `disabled` is removed (see Appendix).

## Goals

1. Hacker is live with HP 14, Defense 4, Accuracy +3, attack 1D4.
2. Hack rolls to hit. On a hit the enemy hero's card is stolen and sits over Hacker. The player uses that hero's
   attack, ability and activated special as if it were theirs. Then control comes back and Hacker can still attack.
3. System Failure takes away the killer's special for the rest of the battle, for every one of the 40 heroes in
   play, with a clear rule for what "lost" means for each.
4. One shared check for "is this hero's special on", used everywhere, so heroes added later follow it by default.
5. Battle log lines, card badges, animations, sound, achievement and quest credit for both.

## Non-goals

- No change to any other hero's numbers or card text.
- No general "mind control" system for future heroes. Build the control state so it can be reused, but do not
  design for heroes that don't exist yet.
- No bots. There is no AI in the game except the tutorial's fixed teams (Druid, Beast Tamer, Wizard vs. Assassin),
  which never include Hacker (`gameServer.js` 942-1018). Survival and Gauntlet opponents are real players.
- Fixing older bugs found on the way (listed under "Found on the way") is not part of this work unless a Hack rule
  needs it.

## Anti-goals (a failure even if it works)

- A stolen hero hurting itself with its own attack or ability (David: "It can't attack itself").
- A player losing because Hacker made their hero kill their last other hero (David's rule 7).
- The stolen hero's stats or buffs changing because it is "on the other side" (David's rule 3).
- A lost special that still does something, silently, somewhere (a hidden advantage, a stack that keeps growing).
- The player getting stuck: no way out of control, or a turn that can't end.
- Kids not understanding what happened. Every steal, return and lost special must be visible on the board and in
  the log.

## Constraints

- **Turn state lives on the player, not the hero.** `hasUsedAttack`, `usedAttacks`, `hasUsedAbility`,
  `usedAbilities`, `twinSpellUsed`, `twinSpellActive`, `oneTwoPunchUsed`, `monkAttacksRemaining`,
  `selectedTarget` (the focus, stored as a **name**), `focusLocked` and `pendingChronoPick` are all on the player
  object. They are reset in `advanceToNextValidTurn` (GM 4807-4838) and `endTurn` (GM 5590-5618).
  `monkAttacksRemaining` is set by the turn hero's **name** (GM 4834, 5597).
- **The focus comes first.** Every action needs a focus chosen with `selectTarget` (GM 4865), locked for the turn.
  Damaging actions need the focus alive (`focusError`, GM 5336).
- **"Whose turn" is read through `getCurrentTurnInfo`** (GM 4686), which returns the turn's player and hero. The
  battle log wrapper (GM 9461-9520), `withBattleEvent` (`gameServer.js` 683), `endTurn`, `hasNoActionsLeft`
  (GM 5300), `getFullGameState` (GM 6309) and the turn timer (`gameServer.js` 793) all use it.
- **Which side a hero is on** is read with `getTeamIndex` / `getOwner` / `findEnemyHeroByName` /
  `findAllyHeroByName` (GM 6709-6729, 22 call sites) or simply with `game.players[1 - playerIndex]` in the action
  handlers.
- **End and start of turn effects are keyed to the turn hero** (`processEndOfTurn` in `utils.js` 363-420: poison,
  stun, silence; Druid, Engineer turrets, Medic, Pyromancer in `endTurn`; `processTurnStartEffects` GM 4497;
  `processCasterDurationEffects` GM 5701).
- **Statuses are wiped by an Angel revive** (`statusEffects` reset at GM 6925), so a "special lost" flag must not
  live in `statusEffects`.
- **The win check** counts living heroes in each team array (`checkWinCondition`, GM 5726).
- **The log and the tally credit by side and slot**, never by name (`backend/tally.js` 9-31, `backend/tallyHeroes.js`).
- **Standing rules from David:** no tests while building, the full suite only just before going live; no visible
  browser windows; art and animation last, by a separate artist.

## Approaches considered

**Chosen: a control state on the game; the stolen hero never moves.** The stolen hero object stays in its own
team's array. The game gets `game.control` (who Hacker is, who is controlled, Hacker's saved turn state). Action
handlers ask for the **acting hero**, which is the stolen hero while control is on, and side lookups for that hero
answer "Hacker's side". This keeps its stats and buffs exact (rule 3) and gives rule 7 for free: the hero is still
alive in its own team, so its owner still has a living hero.

Rejected:

- **(a) Move the hero into Hacker's team for the turn.** Auras and position effects would recompute on it (Bless,
  Totemic Bond, Defend, Dark Pact, Reaper's aura), so its stats would change, breaking rule 3. Its owner could have
  zero heroes in their array mid-turn, so the win check would end the game, breaking rule 7. Every death, revive and
  log snapshot would need to cope with a hero that changed arrays.
- **(b) Reuse Chrono Shift's `runCommandedAbility`** (GM 7177). It fires one ability once, right away, with no
  player choice. Hack needs a real choice of attack, ability and activated special, the focus step, and an "allowed
  twice" count for heroes like Brawler. It would also not give the bar swap or the Return control button.

## The rules

### Decided by David (fixed)

1. Hacker: HP 14, Accuracy +3. Defense 4 and attack 1D4 unchanged. Enabled.
2. Hack's new text: "Take control of the enemy hero. It can't attack itself." It rolls to hit.
3. On a hit, an animation steals the enemy hero's card and places it over Hacker. Hacker's attack and ability on the
   player's action bar are replaced by the stolen hero's, "as if they controlled them". The stolen hero keeps its
   exact stats and buffs/debuffs.
4. When the stolen hero has used its attack and ability, control returns by itself. Hacker's own attack and ability
   come back, with Hack shown as used. Hacker can still make his own attack, even against that hero. The player also
   gets a **Return control** button.
5. The stolen hero fights for Hacker's side: its damage goes to its old team (never itself), and heals or buffs for
   "allies" go to Hacker's team.
6. A stolen hero's activated special (Mech, Diplomat) is shown on the bar and can be used. A one-time special that
   is already used shows as used. Using it under control uses it up for its owner too.
7. If the stolen hero kills its owner's last other living hero, that player does not lose. Control comes back and
   the game goes on.
8. System Failure: "When Hacker dies, its killer loses its special." Every special must be properly turned off
   (can't be used, or has no effect). It does nothing if Hacker dies to poison.
9. Animations for Hack and System Failure, proper battle log lines, achievements, badges, and quest and XP credit.
10. Every hero equally strong and equally easy to get.

Ruled by David on 29 November. These were our calls or open questions before.

11. **Auto-return.** Control returns by itself only when the stolen hero has **nothing usable left**: no attack, no
    ability and no unused activated special. Having used its attack and ability is not enough on its own.
12. **Dragon Rider.** If it loses its special before it dismounts, it never dismounts. If it has already dismounted,
    it stays dismounted.
13. **What a lost special takes back:**
    - Warlock's allies lose their +1 damage.
    - Hoarder loses the dice it collected.
    - Champion loses its Last Stand Defense and damage.
    - **Cavalier is the exception.** Ride Down marks already on enemies stay and keep working: attacks against them
      have advantage until they are healed to full or Cavalier dies. Cavalier can't mark anyone new.
14. **Assassin and Blood Hunter after losing their special:** one ability use per turn. If the hero has two abilities
    (Blood Hunter), the first one it uses is its use for the turn, and it can't use the other. Both still have no basic
    attack. **Confirmed by David:** it can't use a second ability that turn. This is what the code already does: with
    two abilities, `hasUsedAbility` stays true after the first cast.
15. **Taunts on the stolen hero are ignored** while it is controlled, "since they switched sides". The taunt is still
    there on its own next turn.
16. **Hack may be used on the enemy's last living hero** (it can still heal or buff Hacker's team). If the stolen hero
    has nothing usable, control returns at once. Hack is never greyed out for this.
17. **The killer.** Bomber's Explosion and Plague Spreader's Aura of Death count, with Bomber and Plague Spreader as the
    killer. Only Poison is exempt.
18. **Angel's revive.** If Angel resurrects Hacker on the spot, System Failure does not fire.
19. **Hacker's achievement** is "Defeat heroes with hacked heroes" [3, 15, 60].
20. **Return control** replaces End Turn while a hero is controlled.
21. **A stolen hero that kills itself** while it is its team's last living hero still loses its owner the game.
22. **A lost special stays lost** for the rest of the battle, even after a revive. It clears between Survival battles.
23. **Credit** for what a stolen hero does goes to Hacker's player.
24. **On the card:** a "Hacked" badge and a "No special" badge, and the lost special struck through.
25. **Taunts from a controlled hero.** The Taunt part of its abilities is skipped (Compel Duel, Charged Fist), and
    Paladin does not taunt a controlled attacker.

### Our calls (David can change any of these)

Where one of these became a ruling, it says so. The rest are still ours.

Hack:

- **H1.** Hack rolls d20 + Hacker's Accuracy against the focus's Defense, with the normal advantage and
  disadvantage. For example, Silencer's Anti-Magic Field gives disadvantage, and Guiding Bolt and Haste give
  advantage. A crit does nothing extra. A miss uses up Hack and nothing else happens.
- **H1b (our call).** Hack is not a damaging hit, so Monk's Deflect does not stop it and does not counter
  Hacker, and a missed Hack does not trigger Warden's Retaliation (that only answers basic attacks). David can
  change this.
- **H2.** Hack goes on Hacker's focus, like every single-target ability. A Vanished Ninja can't be focused, so it
  can't be Hacked. A taunted Hacker must Hack its taunter.
- **H3.** Hacker may attack before or after Hacking. If he attacks first, Hack must still go on the same locked
  focus.
- **H4.** Control is part of Hacker's turn, not a new turn. The turn timer keeps running and is not reset by a steal.

While a hero is controlled:

- **C1.** The stolen hero starts with a fresh set of actions, as if its own turn had just started: one attack, one
  ability, and the normal extra uses for heroes that have them (Brawler, Berserker in Frenzy, Assassin, Blood
  Hunter, Sorcerer's Twin Spell, Monk's extra attack). Hacker's own used and unused actions are saved and put back
  when control ends.
- **C2.** It picks a **new focus** among its old team, never itself. Hacker's focus stays as it was, so after
  control ends Hacker can attack the hero he Hacked.
- **C3.** It rolls with its own Accuracy and its own advantage and disadvantage.
- **C4.** Its statuses still bind it:
  - Disarmed: no attack.
  - Silenced: no ability.
  - Stunned: neither.
  - A dismounted Dragon Rider: no ability.

  Those buttons show greyed out with the keyword. If nothing is usable, control returns at once (rule 11).
- **C5.** Its statuses don't count down during Hacker's turn, because end-of-turn work runs only for Hacker. Poison,
  Silence, Disarm and Stun tick on its own next turn as usual.
- **C6.** Now **rule 15**: a Taunt on the stolen hero is ignored while it is controlled.
- **C6b. Nothing to Focus.** Today nothing at all is allowed before a Focus (`hasNoActionsLeft` GM 5307,
  `focusError` GM 5336). So a hero Hacked while it is the last of its team could never act, and rule 16 would mean
  nothing.
  - **Accepted by David:** while it is controlled and has no enemy it can Focus, it may use what needs no enemy:
    - self-only abilities;
    - Diplomat's Peace Treaty, which heals Hacker's team too;
    - Mech's Self Destruct, which ends the game if it kills its owner's last hero (rule 21).
  - Its attack and its targeted abilities show "(No one to Focus)".
  - If even those are not there, control returns at once.
- **C7.** For "where does it stand" rules (adjacent ally, left or right neighbour, Haste, Declare War), it counts as
  standing in **Hacker's slot**. Its old slot counts as empty, like a fallen hero's slot. This matches the picture:
  its card has left its old place and sits over Hacker.
- **C8.** For "which side is it on" rules (reactions, Anti-Magic Field, Vanish, Monk Deflect, Retaliation, Explosion),
  it counts as on **Hacker's side**. So its old team defends against it normally: Monk Deflects it, Warden's
  Retaliation hits it, a Bomber it kills explodes on it.
- **C9.** Its own lasting numbers do not change: stored aura buffs (Bless, Totemic Bond, Dark Pact, Defend), Bloodbath
  stacks, Last Stand, Wind Wall, collected dice. Hacker's team's auras do **not** start applying to it.
- **C10.** Self-only abilities and summons are allowed: they act on the stolen hero itself, and anything summoned stays
  with its real owner. Examples: Druid's Wildshape, Berserker's Bloodbath, Engineer's turret, Medic's Med Bot,
  Beast Tamer's first use. The player chooses, and these are usually poor choices.
- **C11.** Now **rule 25**. The damage still happens; only the Taunt is skipped.
- **C12.** Abilities that order allies use Hacker's team, with Hacker's slot as the position:
  - A stolen Timekeeper's Chrono Shift can order any of Hacker's teammates except Hacker. Every `chronoShiftRefusal`
    reason still applies (Silenced, Stunned, dismounted, Bribed against the focus). `chronoShiftBlocks` already lists
    the turn player's team, which is Hacker's team, so it needs only the Hacker refusal (C13). `abilityEnemyTargets`,
    which the Bribe refusal calls, must find the opponent with the control-aware side (it uses raw `getOwner` today).
  - A stolen Diplomat's Declare War makes Hacker's heroes next to Hacker's slot attack. A Disarmed or Stunned ally
    skips its attack, as today.
- **C13.** No nesting:
  - Chrono Shift can't order Hacker. Add Hacker to `chronoShiftRefusal`, next to its Timekeeper refusal:
    `{ error: "Hacker can't be ordered to Hack", label: "Can't be ordered" }`.
  - A stolen Hacker's Hack is greyed out with "(Can't Hack while hacked)".
- **C14.** **Ending control.**
  - Control returns by itself when nothing is usable (rule 11).
  - It also ends at once when:
    - the player presses **Return control**;
    - the stolen hero dies (recoil, Deflect, Retaliation, Explosion, its own Self Destruct);
    - Hacker dies (for example in a stolen Mech's Self Destruct);
    - the turn timer runs out;
    - the player disconnects past the grace time, or surrenders;
    - the battle ends.
  - Ending control never ends Hacker's turn, unless Hacker died or the timer ran out.
- **C15.** Now **rule 20**: Return control replaces End Turn, so a player can't end the turn by mistake before Hacker
  has attacked. End Turn comes back after control ends.
- **C16.** Now **rule 21**. Rule 7 protects a player from losing to their hero killing its last **other** teammate. If
  the stolen hero kills itself and it was the last one, its owner loses.
- **C17.** Now **rule 23**. Credit for what the stolen hero does goes to Hacker's player: damage, defeats, crits,
  heals, abilities used, quests, XP and Hacker's achievement. None of it counts for the stolen hero's owner, career or
  legacy.
- **C18.** For game rules, the **killer** in a kill made under control is the stolen hero. Example: a stolen hero
  that kills an enemy Bomber takes the Explosion. A stolen hero that kills a mirror-match enemy Hacker loses its own
  special.

System Failure:

- **S1.** It fires when Hacker stays dead with a known killer, and the death was not from Poison. If Angel revives
  Hacker on the spot, nothing fires (rule 18). The revive already runs before the on-death block, GM 2114-2120. If
  Hacker dies again later, it fires again for that killer.
- **S2.** Now **rule 22**. `resetHeroToOriginalState` (GM 92) clears the loss between battles of a Survival run or
  Gauntlet.
- **S3.** **What "lost" means**, as one rule for every hero:
  - From now on the special never triggers, never gives advantage, and can't be activated.
  - Ongoing bonuses from the special stop at once: aura buffs on teammates, stacks it has gained, protection it is
    giving. Rule 13 confirms this for Warlock, Hoarder and Champion.
  - **Marks already on enemies stay and keep working** (David): Cavalier's Ride Down marks (rule 13) and Arcane
    Archer's Arcane Arrows marks. Neither can make new marks.
  - Damage, healing and ordinary statuses the special already caused stay: Poison stacks given, a Taunt that has
    landed.
  - Anything the hero's **ability** made stays: Turrets, Totems, Med Bots, the Beast, a Health Link.

  The per-hero table below spells this out.
- **S4.** Now **rule 24**. The killer shows a "No special" badge for the rest of the battle. Its special line on the
  card is greyed and struck through, with "Lost to System Failure".
- **S5.** Who counts as the killer when the death has no direct attacker. Explosion and Aura of Death are **rule
  17**.
  - Keep today's `killer` argument as it is for those two, because other rules read it (Angel's revive, Bomber
    chains).
  - Pass a separate `blame` hero through `dealDamage` options, and have System Failure read `blame || killer`. This
    means rule 17 changes only System Failure.

  | How Hacker dies | Killer today | System Failure killer |
  |---|---|---|
  | Poison tick (Assassin, Plague Spreader's Poison Touch, Shroomguard's Poison Aura stacks) | none | none: David's exception |
  | Plague Spreader's Aura of Death (start of its turn) | none (GM 4544, cause `aura_damage`) | **Plague Spreader** (rule 17) |
  | Bomber's Explosion (Hacker killed Bomber) | none (GM 2162) | **Bomber** (rule 17). It is already dead, so this only matters if Angel revives it. |
  | Pyromancer's Endless Burn | Pyromancer (GM 5570) | Pyromancer |
  | Mech's Self Destruct | Mech (GM 5122) | Mech (it dies too) |
  | Angel's Health Link reflection | Angel (GM 6844) | Angel |
  | Engineer's turret shot | Engineer (GM 5476) | Engineer |
  | Monk's Deflect counter, Warden's Retaliation | Monk / Warden | same |
  | Diplomat's Declare War | the ally that attacked (GM 7639) | same: the hero that hit |
  | Chrono Shift | the ordered ally | same: the hero that hit |
  | Beast Tamer's Beast | Beast Tamer (GM 7016) | same |
  | A hero stolen by an enemy Hacker (mirror match) | that hero | same (C18) |
  | Hacker's own team (a friendly Mech's Self Destruct) | Mech | Mech: a teammate loses its special. Rare and harmless (it is already used). |

## Server design

### 1. Data (`backend/heros.json`, Hacker)

- `"HP": 14`, `"Accuracy": "+3"`; remove `"disabled": true`. The flag comes off last (plan Task 13, Step 0),
  once the rules, client and credit exist, so an unfinished Hacker is never pickable.
- The Hack description becomes "Take control of the enemy hero. It can't attack itself."
- Keep `take_turn_as_enemy` with `no_self_target`. `abilityTargeting.js:7` already counts it as damaging, so Hack
  needs a living focus. Change `category` from `utility` to `control`, so the cast style and sound can tell it apart
  (`battleEvents.js` `castStyle` would otherwise call it `generic`).
- Keep System Failure as is: `on_death`, `disable_special`, target `killer`.
- Update the card text pins:
  - `backend/test/cardtext.test.js`: move the Hacker rows from `SWITCHED_OFF` (about line 91) to `IN_PLAY` and fix
    the counts at 144-145.
  - `docs/superpowers/specs/2026-11-22-badges-wording-design.md`: move Hacker from "Switched-off heroes" (line 254)
    to "New texts, heroes in play".

### 2. Control state

```
game.control = {
  hackerId, hackerSide, hackerSlot,     // Hacker's id ("<side>-<slot>", GM 6734) and place
  heroId, heroSide, heroSlot,           // the stolen hero
  saved: { hasUsedAttack, usedAttacks, hasUsedAbility, usedAbilities, selectedTarget, focusLocked,
           twinSpellUsed, twinSpellActive, oneTwoPunchUsed, oneTwoPunchAttacksRemaining,
           monkAttacksRemaining, pendingChronoPick }
} | null
```

**Starting control.** This happens in Hack's ability handler, a new `processHackAbility`, called from
`processAbilityEffects` like the other per-hero handlers at GM 3328-3360.

1. Roll as any ability does.
2. On a hit:
   - Mark Hack used on Hacker's player.
   - Copy the player's turn fields into `saved`.
   - Reset those fields to a fresh turn. Set `monkAttacksRemaining = 1` when the stolen hero is a Monk, because the
     reset is otherwise keyed to the turn hero's name.
   - Clear `selectedTarget` and `focusLocked`.
   - Set `game.control`.
3. On a miss, Hack is used and nothing else happens.

**The acting hero.** Add a new `getActingHero(game, info)`. It returns the controlled hero when `game.control` is
set and `info.player` is Hacker's player, and `info.hero` otherwise.

`getCurrentTurnInfo` itself does **not** change. It keeps returning Hacker as the turn hero, so `endTurn`, the
poison tick, turn-start effects, Druid, Engineer, Medic and Pyromancer all keep working on Hacker. This is the key
reason end-of-turn specials never fire for the stolen hero (C5).

Use `getActingHero` in:

| Area | Where |
|---|---|
| Action handlers | `basicAttack` (GM 2499), `useAbility` (2741), `useTimekeeperSelectedAbility` (3014), `activateSpecial` (5042), `selectTarget` (4865) |
| End-of-turn checks | `hasNoActionsLeft` (5300), `canFocusAnyEnemy` (5342) |
| Game state | `getFullGameState`'s `activeHero` (6359), including its `abilityTargeting`, `abilityBribed` (`isAbilityBribed` takes the turn info and reads `turnInfo.hero`) and the Timekeeper check for `chronoShiftBlocks` |
| Battle log wrapper | its `actorKey`, `abilityName` and `specialName` (9466-9480) |
| Battle events | `withBattleEvent`'s actor and `classifyCast` (`gameServer.js` 692-700) |
| Auto end-turn | the "can do nothing" check (`scheduleAutoEndTurn`, `gameServer.js` 909) |

**Ending control.** Add `endControl(game, reason)`. It:

1. puts `saved` back on Hacker's player;
2. clears `game.control`;
3. writes the return log entry;
4. adds a `control: { kind: 'return' }` field to the action's battle event.

Call it:

| When | Reason |
|---|---|
| After every acting action, if `hasNoActionsLeft` is now true for the stolen hero | `done`, in the same server step, so the state sent back already shows Hacker |
| From a new `returnControl(playerId)` handler and socket event `return-control` | `button` |
| In the "current hero died, end the turn" branches of `basicAttack` (GM 2693), `useAbility` (2985) and Mech's Self Destruct (5255-5280), when the hero that died is the stolen one | `hero_fell`, and do **not** end Hacker's turn |
| When Hacker dies during control | `hacker_fell`, then the normal "hero died, end turn" |
| At the top of `endTurn` (timer expiry, auto end-turn) | `turn_end` |
| From `surrenderGame`, the disconnect forfeit and game end | `game_over`, so the final state shows every card at home |

**Side helpers (control-aware).** Add `sideOf(game, hero)`. It returns `control.hackerSide` for the controlled hero
and the real side for everyone else.

Add `standingTeam(game, side)`. It returns the heroes "standing" on a side, in slot order:

- the old side gets the controlled hero's slot as empty;
- Hacker's side gets the controlled hero placed in Hacker's slot. Hacker himself is not listed while control is on:
  the card is on top of him.

Switch these lookups to the control-aware helpers:

- the 22 `getOwner` / `getTeamIndex` / `findEnemyHeroByName` / `findAllyHeroByName` call sites that decide
  reactions and targeting: Silencer 1968, Haste 1992, Monk 2461, Paladin 4944, Vanish 6550, the taunt lookups,
  and Timekeeper 3047 / 7101;
- `abilityEnemyTargets` (from `disarm-keyword`): its `getOwner` must become the control-aware side, and its target
  list must leave out the controlled hero, or the Bribe check and the Chrono Shift Bribe refusal look at the wrong
  team;
- the action handlers' `opponent = game.players[1 - playerIndex]`, which must exclude the controlled hero. This
  covers:
  - area abilities, GM 2880;
  - adjacent targets, GM 4237-4296;
  - Incinerate's splash, GM 3453;
  - "lowest-HP ally" and "random poisoned ally", GM 4179-4228;
  - Declare War's neighbours, GM 7552.

Keep the raw arrays for:

- the win check (rule 7);
- log and event snapshots;
- stored auras;
- death bookkeeping (Champion and Hoarder count real teammates);
- `resetHeroToOriginalState`.

**Per-hero fixes that only show up under control** are in the second table below. The real bugs are: Bomber, Wizard
and Pyromancer hitting themselves; Fighter, Elementalist and Mech's neighbour being themselves; Diplomat's
`casterPlayer.team.findIndex` by name giving −1 and ordering Hacker's first hero; a Monk with 0 attacks; and Warden
and Mech taunts stored by name.

**Turn timer and disconnects.** No change to the clock (H4). On expiry, `processEndTurn` → `endTurn` → `endControl`
first. A disconnect pauses the clock as today, and the control state is kept for the reconnect.

### 3. "Special is on": one shared check

- **Flag.** `hero.specialLost = { by: <Hacker id>, special: <name> }`, a top-level field on the hero, not inside
  `statusEffects` (the revive wipes those). `resetHeroToOriginalState` (GM 92-148) clears it, next to
  `permanentDisables` (GM 134).
- **One helper in `backend/utils.js`**, used by both files:
  - `specialsOf(hero)` returns the hero's specials as an array, or `[]` if lost.
  - `isSpecialOn(hero)` returns `specialsOf(hero).length > 0`.
- **Data-keyed sites.** Every read of `.Special` in `gameManager.js` and `utils.js` (about 59) goes through
  `specialsOf`. That alone turns off the 16+ specials that are found from their data.
  - Delete the two dead copies of `hasSpecialEffect` (GM 1827 and 4472; only GM 4486 is live, because a later
    method with the same name wins) and make the live one and `utils.js:450` use `specialsOf`.
- **Name-keyed sites must add `isSpecialOn`:**
  - Monk 2464, Cavalier 2630 / 3511 / 7647, Ace 2580 / 3393 / 3413, Pack Tactics 1953, Medic 5508, Angel 6897;
  - Warden's Retaliation inside Declare War (7720 on main);
  - Wizard's flag 1446, Sorcerer 2815 / 2832 / 2946 / 2963 / 5372;
  - Silencer 1965, Paladin 4961, Druid 5418, Hoarder 2250 / 2312, Swordsman's crit range `utils.js:117`.
- **`loseSpecial(game, hero, hacker)`**, in one place:
  1. sets the flag;
  2. runs the cleanup for that hero from the table below;
  3. calls `applyPassiveEffects(game)` and `updateHeroDisplayStats` on every hero (auras only recount at battle
     start and on HP changes today, GM 942 / 1275 / 4681);
  4. clears `conditionalEffects` entries for the special;
  5. notes a sound trigger and the log reaction.
- **Hook.** In `updatePassiveEffectsOnDeath` (GM 2141-2197), add a `disable_special` → `killer` branch next to
  Bomber's `damage` → `killer`.
  - Remove the `break` after the first on-death special, or make sure it can't skip this one.
  - For Explosion and Aura of Death, read the new `blame` hero (S5, rule 17).
  - Run `loseSpecial` **before** the Hoarder and Last Stand loops (GM 2207-2360): a Hoarder that kills Hacker
    loses Collect Weapons before it would collect Hacker's 1D4.
- **A guard against new code going round the check.** Add a test that fails if `gameManager.js` or `utils.js` reads
  `.Special` anywhere except inside `specialsOf`. The same test also checks a short allow-list of name-keyed sites
  that must call `isSpecialOn`.
- **Activated specials.** `canHeroActivateSpecial` (GM 5380) and `activateSpecial` (GM 5058) use `specialsOf`, so
  a lost Self Destruct or Peace Treaty can't be pressed. Today `permanentDisables.special` means "used", and it
  stays that way. "Lost" is the new flag, so the button can say "(Lost)" instead of "(Used)".
- **Frontend twin.** Add `frontend/src/cards/specials.ts` with the same `specialsOf(hero)`, reading
  `hero.specialLost`. Use it in:
  - `BattlePhase.tsx`: `canUseMultipleAttacks`, `canUseMultipleAbilities` (244-281) and the special button (895);
  - `cards/cardRules.ts` (69-76), for the struck-through line;
  - `battle/badges.ts`: hide the turret "one is given up" wording when lost. The Arcane mark stays (David).

### 4. Credit (`battleLog.js`, `tally.js`, `tallyHeroes.js`, `looks.js`)

- **Controlled action entries.** Each entry for an action made under control gets
  `controlledBy: { side, slot }`, Hacker's place. This works like `orderedBy` today (`battleLog.js` 308, 323).
- **Side credit.** `tally.creditedRows` (`tally.js` 27) credits a row to `holder.controlledBy.side` when it is
  present. This covers damage, defeats, crits and heals (on Hacker's team), and the abilities count (`tally.js` 60).
- **Hero careers and legacies.** `tallyHeroes` and the legacy tally in `looks.js` (defeats at 178, Poison at
  156-162, Taunt at 139) skip entries that have `controlledBy`. Hacker's own achievement reads them (proposal below).
- **Reactions.** `battleLog.js` labels which side reacted by `actor.side` (`casterSideFor`, 372-398; Twin Spell at
  537). For a controlled actor, use `controlledBy.side` as the actor's side in those helpers.

## Client design

- **State.**
  - `getFullGameState` sends `control: { by: { side, slot, name }, hero: { side, slot, name } } | null`.
  - `activeHero` is the stolen hero with `playerIndex` = its owner's side, plus `controlled: true`.
  - Add these to `frontend/src/types.ts`.
  - Reconnect and spectators get the same state, so the board is drawn from `control`, not from the animation.
- **Finding the active hero.** `getCurrentActiveHero` (`BattlePhase.tsx` 286) already looks in
  `players[activeHero.playerIndex]`, so it finds the stolen hero. Switch it from name to `heroIndex`, which is safer
  for mirror matches. `isMyTurn` (282) is unchanged: it is still Hacker's player's turn.
- **The board.**
  - While control is on, the stolen card is drawn over Hacker's card on the controller's row, slightly offset so
    Hacker's edge shows.
  - Its old slot on the other row shows an empty outline marked "Hacked".
  - On the owner's screen it is the same, mirrored: their hero sits over the enemy Hacker.
  - The stolen card gets a "Hacked" badge.
- **The action bar.**
  - The header reads "Paladin · hacked by Hacker", with the stolen hero's HP, Defense and attack.
  - Buttons come from the stolen hero, exactly as they would on its own turn, reading the same player fields that
    the server reset (C1). The used, (1/2), (Disarmed), (Stunned), (Silenced) and (Disabled) labels all work
    unchanged. With nothing to Focus (C6b), the attack and targeted abilities say "(No one to Focus)".
  - The activated special button shows when the hero has one: "(Used)" when already used, "(Lost)" when System
    Failure took it.
  - **Return control** replaces End Turn (rule 20).
  - After return, Hacker's bar comes back: Attack as it was, "Hack (Used)", and End Turn.
- **Focus.** The stolen hero picks its focus on the opponent row. Its own slot is empty there, so it can't pick
  itself. The prompt reads "Tap an enemy to focus" as usual.
- **Ally pickers.** Chrono Shift's picker shows the viewer's own team minus Hacker (C12). Silenced and Stunned allies
  show "can't be ordered" (`chronoShiftBlock`, from `disarm-keyword`); Hacker gets the same treatment. That already matches the
  current picker, which is inferred to show the viewer's team (not checked).
- **New badges.** Add the texts to the badges spec and symbols to `BadgeSprite.tsx`.

  | Badge | Rim | Short | Full |
  |---|---|---|---|
  | Hacked | debuff | Hacked | Controlled by Hacker until it has used its actions. |
  | Special lost | debuff | No special | System Failure: this hero lost its special for the rest of the battle. |

  "Special lost" is read from `hero.specialLost`, not `statusEffects`, so it stays after a revive.
- **Card face.** The special's section is greyed and struck through, with "Lost to System Failure" under it.

## Battle log lines

These follow the current log: an entry has an actor, an action name, rows with chips, and a short lowercase note or
reaction text, like "ordered by Timekeeper" or "can't be Focused until its next turn".

| Moment | Entry |
|---|---|
| Hack hits | Actor Hacker, action **Hack**, kind ability. One row on the target with the roll, outcome hit, chip **Hacked** (bad). |
| Hack misses | The same, row outcome miss, no chip. |
| An action under control | Actor = the stolen hero at its real side and slot, its normal action name (Attack, Divine Smite, Self Destruct...), note **hacked by Hacker**, `controlledBy` set. Rows as usual. |
| Control returns (used up or button) | Actor = the stolen hero, action **Hack**, kind effect, note **back with its team**. |
| Hacked but can't act | Note **hacked, but can't act**, then the return line. |
| Stolen hero falls | No extra line: the action's fall already shows it. Then **back with its team** is left out. |
| Hacker falls with a killer | A reaction on the killing entry: actor Hacker, action **System Failure**, text **Paladin lost Shield of Faith**, one row on the killer with chip **Special lost** (bad). |
| Hacker falls to Poison | Nothing extra. |

Add `'Hack'` and `'System Failure'` to the event-to-action map (`battleLog.js` 404-410). Add `'System Failure'` to
the reaction handling: it is not a DEFENDS or OWN special. Its side is the dead Hacker's.

Watch out: switched-off Venom also has a special named "System Failure", with different text. Because the log and
tally match on action names, rename Venom's special before Venom is ever enabled, or key on hero and action
together.

## Achievements and quests

- **Quests.** No new quest: quests never name heroes (`progressData.js` 8-31). Hack credit flows into the existing
  counts through rule 23: a controlled hero's damage, defeats, crits and abilities count for Hacker's player. That
  means two abilities in one turn: Hack, plus the stolen hero's.
- **Achievements.** Each hero has exactly one line in `progressData.js` HEROES, and `progressData.test.js` 50-60
  checks it. **David chose line 1 (rule 19).** Lines 2-4 are kept only as a record of what was considered; do not build
  them.

  | # | Line | Kind and steps | Matches |
  |---|---|---|---|
  | 1 (**chosen**) | `career('Hacker', 'Defeat heroes with hacked heroes', [3, 15, 60])` | career | Barbarian, Dragon Rider, Timekeeper (defeats) |
  | 2 | `career('Hacker', 'Deal damage with hacked heroes', [40, 200, 800])` | career | Beast Tamer, Blood Hunter (damage) |
  | 3 | `feat('Hacker', "Take an enemy's special with System Failure, then win", 'hard')` | feat | Bomber, Angel |
  | 4 (Rare tab, optional extra) | `rare('r_hack_last', 'Make a hacked hero defeat its last teammate', 'very_hard')` | rare | `r_three_one_action` |

- **What it needs.** A rule in `tallyHeroes.js` `HERO_RULES` that counts `defeatedBy` rows on entries whose
  `controlledBy` is at Hacker.
- **Counts to bump.** Hard-coded hero counts in `progressData.test.js` (30-32, 45-46), `progress.achievements.test.js`
  (425), `tallyHeroes.test.js` (436) and `economy.sim.test.js` (106) go from 40 to 41.

## Animations (brief for the artist, built last)

Built by the separate artist after the rules are live. The server only sends what happened. The battle event gains:

- `control: { kind: 'steal' | 'return' | 'miss', heroKey, hackerKey }`;
- `specialLost: [{ key, special }]`.

1. **Steal (Hack hits).**
   - A thin glitch or scan line runs from Hacker to the target.
   - The target's card flickers, lifts out of its slot and flies across the board.
   - It lands on top of Hacker's card, slightly offset so Hacker's edge shows. Hacker's card dims under it.
   - The empty slot it left shows a faint dashed outline with a small glitch.
   - About 0.8 s. The same on both screens, mirrored.
2. **Hack misses.** The glitch line reaches the target and breaks up ("access denied" feel). Nothing moves. About
   0.4 s.
3. **Return.** The card lifts off Hacker and flies back into its slot, and Hacker's card brightens. About 0.5 s.
   When the stolen hero dies, its normal fall plays in its old slot. That means it flies home first, then falls.
4. **System Failure.**
   - As Hacker falls, a red line of static runs from Hacker to the killer.
   - The killer's special line on its card flickers and goes grey, with a short "SYSTEM FAILURE" stamp.
   - The "No special" badge pops in.
   - About 1 s. If the killer is already down (Bomber, Mech), only the stamp plays on its card.
5. **Reduced motion.** Swap the cards instantly and show the stamp without movement.
6. **Phone width.** The same moves at card scale. The offset must still show Hacker under the stolen card.
7. **Sound.**
   - Hack and its return need cues in `frontend/src/sound/heroSounds.ts`, as a trigger and a command note.
   - The `heroSounds.test.ts` "unaccounted heroes" check needs a Hacker entry.
   - System Failure needs a `noteSound` trigger call in `loseSpecial`.

Note: `activate-special` is not wrapped in `withBattleEvent` today (`gameServer.js` 2368), so a stolen Mech's Self
Destruct sends no battle event. Wrap it, or the steal/return and System Failure animations can't play after it.

## Table 1: what "special lost" means, hero by hero

Kind:

- **P** passive rule
- **A** aura
- **R** reaction
- **X** activated button
- **S** stacking
- **B** start of battle
- **D** on death
- **T** turn start or end
- **F** permanent change

Most sites are found from the special's data and switch off through `specialsOf`. "Name" means the site is keyed
by hero name and needs `isSpecialOn` added. "Rule n" marks a cell David ruled on.

| Hero | Special | Kind | Where (GM unless noted) | When lost | Effects already gained |
|---|---|---|---|---|---|
| Barbarian | Break the Line | P | `hasPassiveModifier` 4454 → 4892, 5027, 5347, 2467 | Taunts and Deflect apply to it again from its next action. | Nothing to undo. |
| Engineer | Protective Gear | R | 6500 (`processDamageReductionSpecials`); log `battleLog.js` 518; badge `badges.ts` 49 | No turret is given up to block. | Turrets stay and still shoot (that is the ability). The badge text drops "One is given up to block damage". The log must not call a lost turret "Protective Gear". |
| Assassin | Twin Daggers | P | `hasSpecialEffect` 2539, 2814, 2945, 5356, 5371, 7603; `BattlePhase.tsx` 244 | One Poison Strike per turn. **Still no basic attack**: it has no dice (`BasicAttack` "—"). | Mid-turn: if it kills Hacker with its first strike, set `hasUsedAbility = true` (2955-2959 would otherwise allow a second). Rule 14. |
| Paladin | Shield of Faith | R | Name and data 4961; queued taunts 5624-5690 | No new taunts. | Drop taunts still queued this turn (filter `appliedById`). Taunts already landed stay. |
| Sorcerer | Twin Spell | R | 3975-3993; name 2815, 2832, 2946, 2963, 5372 | No second cast. | Clear `twinSpellActive` on the player if it is on. |
| Druid | Healing Word | T | Name and data 5418 | No end-of-turn heal. | Nothing. |
| Cleric | Bless | A | `applyPassiveEffects` 1338 | Allies lose +1 Accuracy at once. | Recount auras. |
| Monk | Deflect | R | **Name only** 2464 (`tryMonkDeflect`) | No Deflect. With two Monks, find a Monk whose special is on. | Nothing. |
| Cavalier | Ride Down | R | **Name only** 2630, 3511, 7647; read 2038 | No new Ride Down marks. | **Rule 13: marks already on enemies stay and keep working.** The advantage at 2038 has no special check, so this needs nothing. They still go when the hero is healed to full or Cavalier dies. |
| Piercer | Armor Breaker | P | 1936-1948 | No advantage against Defense over 8. Piercing Strike's extra 1D6 stays (ability). | Nothing. |
| Silencer | Anti-Magic Field | P | Name and data 1965-1987 | Abilities against it lose disadvantage. | Nothing. |
| Berserker | Frenzy | P | `checkHPConditions` 4598 → `conditionalEffects.Frenzy`; 2528, 2666, 5360; `BattlePhase.tsx` 256 | One attack per turn even below 10 HP. | Clear `conditionalEffects.Frenzy`. Bloodbath stacks stay (ability). |
| Wizard | Arcane Shield | R, once | 6458; **name** 1446 re-arms the flag on every recount | No block. | Set `arcaneShieldAvailable = false` and gate 1446, or the badge comes back. |
| Fighter | Desperate Blows | P | 1913-1922; badge from `checkHPConditions` | No advantage below 10 HP. | Clear its `conditionalEffects` entry (badge). |
| Warlock | Dark Pact | B | `applyBattleStartBuff` 1520; `game.battleStartBuffs` re-pushed 1312 | No more +1. | **Rule 13: remove the +1** from the adjacent allies: drop its entries from `game.battleStartBuffs` and `passiveBuffs` (filter by `sourceHeroId`), then recount. A Warlock's death still keeps it ("permanently"); only a lost special takes it. |
| Warden | Retaliation | R | `processCounterAttacks` 6387; **name** 7720 (in Declare War) | No counter. | Nothing. |
| Champion | Last Stand | S | 2208-2240 → `scalingBuffs.defense` / `.damage` | No more gains. | Set both to 0 and update stats. (A Hoarder copying a dead Champion's dice gets nothing.) |
| Ranger | Eagle Eye | P | 1866-1883 | No advantage. | Nothing. |
| Blood Hunter | Blood Price | P | Same sites as Assassin | Rule 14: the first ability it uses is its one use for the turn. **Still no basic attack.** | Mid-turn is safe: with two abilities, `hasUsedAbility` stays true. |
| Shaman | Totemic Bond | A | `applyPassiveEffects` | Allies lose +1 Defense at once. | Recount. Totems stay (ability). |
| Timekeeper | Haste | A (roll time) | 1990-2030 | Neighbours lose ability advantage. | Nothing. |
| Ninja | Vanish | R | `processAfterDamageEffects` 6537-6603 | No new Vanish. | Clear an active Vanish now. The expiry at 4376 is not keyed to the special, so it would also end on its own at its next turn. |
| Dragon Rider | Dismount (a downside) | F | `checkHPConditions` 4603, 4638-4654; `HeroCard.tsx` 161-183 | **Rule 12:** if not yet dismounted, it never dismounts. `checkHPConditions` already returns early without a Special (4586). | If already dismounted, it stays dismounted: leave `permanentBuffs.Dismount` and `permanentDisables.abilities` alone. |
| Bomber | Explosion | D | 2141-2197 | No explosion when it falls. | Nothing. |
| Beast Tamer | Pack Tactics | P | **Name only** 1953 | No attack advantage. | The Beast stays and still attacks (ability). |
| Brawler | Iron Fists | P | `hasSpecialEffect` 2529, 2667, 5360; `BattlePhase.tsx` 270 | One attack per turn. **Still no ability**: it has none in its data. | Nothing. |
| Reaper | Aura of Dread | A (on enemies) | `applyAuraDebuff` 1563 | Enemies lose −1 Defense at once. | Remove the buffs (filter at 2391) and recount. |
| Plague Spreader | Aura of Death | T | `processTurnStartEffects` 4518-4581 | No start-of-turn damage. Keep the name-keyed cleanups at 4499-4516 running. | Poison already given stays. |
| Dual Defender | Defend | A | 1360-1377, 1471-1500 (overwrites the ally's `Defense`); restore on death keyed by **name** 2428-2448 | The right ally goes back to its own Defense. | Move the 2428 restore into a helper, key it by id, call it on loss. Gating alone leaves the ally with the shared Defense for good. |
| Swordsman | Critical Strikes | P | `utils.js` 115-128 | Crits on 20 only. | Nothing. `utils.js` has no game, so it reads `hero.specialLost`. |
| Ace | Ace Up The Sleeve | R | **Name only** 2580, 3393, 3413; `battleLog.js` 235 | A 1 is a miss. | Nothing. |
| Elementalist | Wind Wall | S | `processHitConfirmedTriggers` 4304-4372 | No more gains. | Clear `windWallAC` now. Expiry at 4499 is name-keyed and would also clear it at its next turn. |
| Mech | Self Destruct | X, once | `activateSpecial` 5042, `canHeroActivateSpecial` 5380; `BattlePhase.tsx` 893-930 | The button shows "(Lost)" and the server refuses it. | Nothing. |
| Diplomat | Peace Treaty | X, once | Same as Mech, heal branch 5196-5245 | The same: "(Lost)". | Nothing. |
| Arcane Archer | Arcane Arrows | S | `getArcaneArrowsSpecial` 6681-6702; badge `badges.ts` 188 | No new marks. | **Ruled by David: marks already made stay and keep working**, like Cavalier's Ride Down marks: attacks and abilities on a marked enemy still get the Arcane Arrows bonus, and the "Arcane mark" badge stays. So the bonus roll reads the special's data even when lost (`specialsOf(hero, { includeLost: true })`), and only the recording of new marks is gated. `damagedEnemies` holds enemy **names**, so in a mirror match a mark can point at the wrong hero; key it by hero id (with Cavalier's Ride Down fix). Far Shot's full-HP bonus stays (ability). |
| Shroomguard | Poison Aura | R | 6605-6678 (name and data) | No Poison when hit. | Poison already given stays. |
| Angel | Resurrect | R, once | **Name** 6897 (`processAngelResurrection`) | No revive, used or not. | An existing Health Link stays: that is its ability. |
| Pyromancer | Endless Burn | T | 5556-5587 (already checks `permanentDisables.special` at 5558) | No end-of-turn burn. | Nothing. |
| Medic | Emergency Heal | T | **Name only** 5507-5554 | No end-of-turn heal. | **Confirmed by David:** the Med Bots stay on the board but do nothing. Med Bots becomes a useless ability. |
| Hoarder | Collect Weapons | S | Name and special name 2246-2360; `utils.js` 182-200; display 1762 | No more dice. | **Rule 13: remove the collected dice.** Clear `scalingBuffs.collectedDice`, then update stats. |

## Table 2: things that need care when a hero is controlled

This table lists only the heroes where something differs. For every hero not listed, its attack and ability work
unchanged under control, given the general rules C1-C18.

| Hero | What happens under control | Fix needed |
|---|---|---|
| Monk | `monkAttacksRemaining` is 0 on a Hacker turn, so its attack is refused (2520). | Set it to 1 at control start (C1). |
| Brawler, Berserker (Frenzy), Assassin, Blood Hunter, Sorcerer | Counters live on the player object, so they work. | They only need the reset at control start (C1). |
| Bomber, Wizard | Bomb Toss and Fireball hit `opponent.team`, which includes the stolen hero itself. | Exclude it (C7). |
| Pyromancer | Incinerate's splash list includes itself (3453). Endless Burn would burn its own team if `endTurn` ran for it. | Exclude it from the splash. Keep Hacker as the turn hero. |
| Fighter, Elementalist, Mech | The left or right neighbour of the target can be the stolen hero itself (4237-4296, found by name). | Use `standingTeam`, where its old slot is empty. Since 2026-12-13 an empty or fallen slot means no neighbour is hit (`enemyBeside`); it is never skipped. |
| Mech | Charged Fist's Taunt would point its own teammates at it, via name lookups on the wrong side. Self Destruct hits everyone, including Hacker's team and itself. | Skip the taunt (rule 25). After Self Destruct: end control, do not advance the turn (GM 5255-5280). The kill credit and the used-up special follow rules 6 and 23. |
| Warden | Compel Duel's Taunt stores "Warden" by name. The teammate it hit would be unable to act on its own next turn. | Skip the taunt (rule 25). |
| Paladin | Divine Smite heals the lowest-HP hero on `casterPlayer.team`, which is Hacker's team. | Matches rule 5. No change. |
| Shroomguard | Cleansing Spores cleans a poisoned hero on Hacker's team (4210-4228). | Matches rule 5. |
| Diplomat | Declare War finds its own slot by name in `casterPlayer.team` (7552). That gives −1, so it orders Hacker's first hero, or the wrong neighbours. Peace Treaty heals everyone and uses up its once-per-game. | Use `standingTeam`: Hacker's neighbours attack (C12). Peace Treaty is allowed (rule 6). Sound keys at 7679/7710 use `casterPlayer.id`; fix them. |
| Timekeeper | Chrono Shift looks up the ordered ally on its real team (3047, 7101), but the picker shows the viewer's team. | Control-aware ally lookup. Hacker is not offered (C12, C13). Every other `chronoShiftRefusal` reason still applies; its Bribe branch calls `abilityEnemyTargets`, which must use the control-aware side. |
| Hacker (mirror) | A stolen Hacker's Hack. | Greyed (C13). |
| Cavalier | Ride Down marks its own teammates. Hacker's team then attacks them with advantage, which fits rule 5. Cleanup on Cavalier's death only clears the opposing side (2421). | Clear its marks on both sides when it dies. |
| Arcane Archer | Marks its teammates' names in `damagedEnemies`. A mirror-named enemy would get the bonus later. | **Changed by David, 2026-12-13:** it does mark its teammates while controlled, its next hit that turn gets the bonus, and the marks go when control ends (`control.marks`). Key the marks by hero id (needed anyway, since lost-special marks now stay). |
| Angel | Health Link on its own teammate: when Angel is next hit, that teammate is hurt. | Allowed. |
| Beast Tamer, Engineer, Medic, Shaman | Summons go onto the stolen hero and stay with its owner. Shaman's Elemental Strike also deals damage, so it is not a pure waste. | Allowed (C10). |
| Druid, Champion, Berserker (Bloodbath), Warlock, Reaper, Blood Hunter | Self heals and self buffs help the stolen hero (its owner). Reaper heals to full if it kills a teammate. | Allowed (C10). |
| Barbarian, Blood Hunter | Recoil hurts the stolen hero. It can die, and control ends. If it was its team's last hero, its owner loses (rule 21). | — |
| Dragon Rider | If dismounted, it has no ability. | Greyed (C4). |
| Hoarder | Bribe on its own teammate does nothing useful: that teammate's abilities then skip the Hoarder, which they never aim at anyway. Its collected dice apply to its attacks. | Allowed. |
| Any hero Bribed by Hacker's Hoarder | Its abilities skip that Hoarder (`isBribeProtected`), as on its own turn. Under control the Hoarder is its ally, so this filter matters only where the target list is wrong. | `abilityEnemyTargets` and the area lists use the control-aware enemies (C8). |
| Silencer, Dual Defender, Cleric, Ranger, Assassin, Plague Spreader | Silence, Disarm (Dual Defender's Shield Bash), Guiding Bolt, −1 Defense and Poison land on its own teammates and help Hacker. | — |
| Engineer, Druid, Medic, Pyromancer, Plague Spreader | Their end-of-turn and start-of-turn specials **don't fire** on a Hacker turn. | Keep Hacker as the turn hero. |
| Ninja, Silencer, Monk, Warden, Bomber (the old team) | They react to the stolen hero as an enemy. | Side helper (C8). |

## Open questions

None. David's rulings (rules 11-25) settled the old judgment calls J1-J12, and on 29 November he settled the last
four:

1. **Rule 14.** Confirmed: after Assassin or Blood Hunter uses one ability, it can't use another that turn.
2. **C6b.** Accepted: a stolen last hero with no one to Focus may use only abilities and specials that need no enemy.
3. **Medic's Med Bots** after Medic loses Emergency Heal. Confirmed: they stay on the board and do nothing.
4. **Arcane Archer's marks** after it loses Arcane Arrows. **Changed:** existing marks stay and keep their bonus,
   like Cavalier's; it can't make new ones. Key the marks by hero id so a mirror match can't misattribute them.

## Where the code disagrees with the rulings

- **Rule 16 vs the Focus rule.** Today a hero can do nothing at all until it has a Focus: not even a self-only
  ability or an activated special. A stolen last hero has no one to Focus, so it could never help Hacker's team, and
  control would always come back at once. C6b is the proposed fix.
- **Rule 17 vs today's `killer`.** Explosion passes `killer: null` on purpose (GM 2162), and Aura of Death passes
  null too. Other rules read `killer`: Angel's revive receives it, and an Explosion that kills another Bomber would
  chain through it. Setting `killer` here would change more than System Failure. The design therefore adds a
  separate `blame` hero that only System Failure reads.
- **Rule 13 (Cavalier) vs the death cleanup.** Ride Down marks are stored by the source's **name**, and they are
  cleared when "a Cavalier" of that name dies (GM 2421-2424). In a mirror match the wrong Cavalier's death can clear
  them. This bug is old, but rule 13 now depends on these marks lasting, so key them by id.
- **Rule 12 needs no extra gate.** `checkHPConditions` returns early when the hero has no Special (GM 4586), so
  `specialsOf` already stops a later Dismount. An earlier Dismount lives in `permanentBuffs` / `permanentDisables`,
  and leaving those alone gives "stays dismounted". Noted so a builder doesn't "fix" it.
- **Rule 14 and the mid-turn edge.** Assassin has a single ability. If it loses Twin Daggers between its first and
  second Poison Strike, it could still make the second, because GM 2955-2959 resets `hasUsedAbility` after the
  first. `loseSpecial` must set it back to true.

## Test plan (written while building, run only just before going live)

Backend (`node --test`), with scripted battles and fixed dice:

- **Hack rolls.** Hit and miss. Advantage from Guiding Bolt, disadvantage from Anti-Magic Field. Miss leaves Hack
  used.
- **Steal state.**
  - `game.control` is set.
  - The acting hero is the stolen one, and `getCurrentTurnInfo` still returns Hacker.
  - Fresh counters; the Monk has 1 attack; the focus is cleared.
- **Can't hit itself.** For Bomber, Wizard, Fighter, Elementalist, Mech, Pyromancer: no row ever targets the
  stolen hero.
- **Allies.** Divine Smite, Cleansing Spores, Chrono Shift and Declare War all go to Hacker's team.
- **Rule 7.** The stolen hero kills its owner's last other hero, the game goes on, and control returns. Also C16:
  recoil kills the last hero and its owner loses (rule 21).
- **Last enemy (rule 16, C6b).** Hack on the last enemy works. Only no-enemy abilities and specials are usable, and
  control returns at once if there are none.
- **Return control.** Auto-return only once nothing usable is left, activated special included (rule 11). The button. Stolen hero dies. Hacker dies.
  Timer expiry. Surrender. In every case Hacker's saved state comes back, with Hack used and the attack as before.
- **Rule 6.** A stolen Mech's Self Destruct is used up for good. Peace Treaty "(Used)" stays used.
- **Statuses.** Disarm, Silence and Stun on the stolen hero grey the right buttons. Its durations don't tick on Hacker's
  turn.
- **No nesting.** Chrono Shift refuses Hacker. A stolen Hacker can't Hack. A stolen Timekeeper can't order a
  Silenced or Stunned ally on Hacker's team.
- **System Failure.**
  - Fires for each killer type in the S5 table, including `blame` for Explosion and Aura of Death. Today's `killer`
    is unchanged for those two.
  - Not for Poison, and not on an Angel revive.
  - Survives a revive of the killer. Cleared between Survival battles.
- **Every hero.** Loop all 40: give each hero `specialLost`, then run the action or trigger that would fire its
  special, and assert that nothing happens. Also assert the cleanups in Table 1.
- **Guard test.** No `.Special` reads outside `specialsOf`, and the name-keyed allow-list calls `isSpecialOn`.
- **Log and tally.**
  - Hack, return and System Failure entries are shaped as above.
  - `controlledBy` is set.
  - Credit goes to Hacker's side, and none goes to the stolen hero's career or legacy.
  - The chosen Hacker achievement rule passes.
- **Existing tests to update.** `cardtext.test.js`, `progressData.test.js`, `tallyHeroes.test.js`,
  `progress.achievements.test.js`, `economy.sim.test.js` (40 → 41) and `heroSounds.test.ts` (Hacker entry).

Frontend (vitest):

- The bar shows the stolen hero's buttons with the right used labels.
- Return control replaces End Turn.
- Hacker's bar comes back with "Hack (Used)".
- The "(Lost)" special label.
- The "Hacked" and "No special" badges.
- The struck-through special line in `cardRules`.
- The board draws from `control` after a reconnect.

## Left to the builder

- Exact names of the helpers and socket event, and where `processHackAbility` sits.
- Whether `standingTeam` is built per call or cached per action.
- How the "Hacked" outline and the offset card are laid out on the battle board (before the artist's pass).
- Checking the inferred items marked below, before building on them.

## Found on the way (not part of this work unless a Hack rule needs it)

- Names used as keys:
  - the focus (`selectedTarget`);
  - taunt targets;
  - Ride Down source;
  - Arcane Archer marks;
  - Dual Defender restore (2428);
  - Diplomat's own slot (7552);
  - adjacent target lookups (4240, 4257, 4276).

  All of these are unsafe in mirror matches.
- `player.hasUsedSpecial` (GM 5250) is never reset and never sent to the client, so the frontend read at
  `BattlePhase.tsx:909` is always undefined.
- `twinSpellActive` is not in `getFullGameState`, so the Sorcerer branch at `BattlePhase.tsx:805` never runs.
- `resolveEffectTarget` case `'adjacent_enemy'` (about GM 4233) uses undefined variables. No hero uses it today.
- Monk Deflect and Warden's Retaliation have no "attacker is an enemy" check (GM 2459, 6387).
- Diplomat-ordered attacks skip Ace Up The Sleeve and Hoarder's dice (GM 7605-7634).
- `activate-special` is not wrapped in `withBattleEvent` (`gameServer.js` 2368).
- Admin accounts get the hero list only when they are first made (`database.js` 1785), so existing admin
  accounts won't get Hacker.
- Hacker (HP 14, Defense 4) is one of the most fragile heroes in the game. Rule 10 says heroes should be equally
  strong, so watch Hacker in real matches once he is live. The stats are David's, not changed here.

## Inferred, not checked in code

- The Chrono Shift ally picker shows the viewer's own team.
- The legacy tally in `looks.js` credits a controlled hero's kills to that hero. This was read from the code
  around line 178; no battle was traced through it.
- Stun and silence count down only in `processEndOfTurn` for the turn hero. The `disableAttack` branch was read;
  the stun and silence branches were not.
- Gilded, Enchanted and Holographic looks have no per-hero files (they appear to be CSS effects).

## Appendix: everything a new hero touches

Use this when any switched-off hero goes live.

Kind:

- **a** comes from `heros.json` by itself
- **b** an entry someone must add by hand for every hero
- **c** only for some kinds of hero

"Check?" says whether a script or test could spot it missing, and names any check that already exists.

**0. Engine code.** None of the 17 switched-off heroes' ability or special names appear in the engine
(`gameManager.js`). For most of them the real work is new rules, not lists. Effect types with no engine code today:

| Hero | Missing |
|---|---|
| Bard | `force_reroll`, trigger `on_ally_miss` |
| Witch Doctor | end-of-turn specials only run by name (Healing Word) |
| Pixie | condition `has_ally_alive`; `single_ally` / `chosen_ally` have no ally picker |
| Serpent | category `activated` has no button or server path |
| Venom | Poisonous Plant summon; `owner_turn_start` Poison on a random enemy; the "System Failure" name clash |
| Knight | conditions `no_allies_alive`, `target_defense_higher` |
| Hacker | this document |
| Shadow | conditions `first_time_hitting_target`, `not_damaged_by_owner`; target `enemies_targeting_owner` |
| Guardian | trigger `on_enemy_targets_adjacent_ally`; condition `target_attacked_owner_this_round` |
| Phoenix | `revive` on death |
| Blacksmith | `stat_modifier` / `damage_modifier` as ally ability effects (inferred); no ally picker |
| Healer | `remove_debuffs`; activated special; no ally picker |
| Sniper | `next_attack_bonus`, `skip_current_attack`; activated special |
| Agent | `set_stat`, `dismiss_summons`, Spy summon; activated special |
| Mime | `copy_and_use_ability`, `copy_special`, trigger `match_start` |
| Gambler | `conditional_buff`, condition `attack_roll_gt_14` |
| Arcanist | `perform_basic_attack`, trigger `on_ally_hit`; targets `left_ally`, `right_ally`, `same_as_ally_target` |

**1. Hero data and who reads `disabled`.**

| Place | What | Kind | Check? |
|---|---|---|---|
| `backend/heros.json` | remove `"disabled": true` | a | — |
| Readers of `!h.disabled`: GM 66, 767 (owned heroes for Draft and Survival), 8588, 8665, 8717, 8999 (Gauntlet); `packs.js` 20, 49; `shop.js` 89, 120, 151; `progress.js` 107; `gameServer.js` 299, 642-659; `database.js` 1785; frontend binder (`binderRules.ts` 36-40, 95, `BinderPage.tsx`, `BinderLargeView.tsx`, `BinderCustomize.tsx`), `HeroCollection.tsx` 232, `SurvivalTable.tsx` 207, `survivalRules.ts` 81, `lobbyRules.ts` 48, 67, `DevScreens.tsx` | Draft pools, Survival, Gauntlet, packs, special packs, shop and crafting, binder, featured hero, profile icons (no allowed-icon list; `ProfileModal.tsx` 144 lists every hero) | a | — |
| `database.js` 1837 `GAUNTLET_STARTER_HEROES` | the fixed 10 starters | c (only if it should be a starter) | — |
| Admin accounts (`database.js` 1785) | get the enabled list only when first made | c | — |
| Tutorial teams (GM 481, `gameServer.js` 942-1017) | fixed heroes | not affected | — |

**2. Card text and wording.**

| Place | What | Kind | Check? |
|---|---|---|---|
| `backend/test/cardtext.test.js` | move rows from `SWITCHED_OFF` (79) to `IN_PLAY` (11); counts at 144-145 | b | Yes. The test pins the wording and style today, but does not check that `SWITCHED_OFF` heroes are really disabled; add that. |
| `docs/superpowers/specs/2026-11-22-badges-wording-design.md` | move rows from "Switched-off heroes" (235) to "heroes in play" (161) | b (docs) | No |
| `frontend/src/cards/cardRules.ts` | reads Ability and Special from data (Bomber renamed by name) | a | — |

**3. Art and looks.**

| Place | What | Kind | Check? |
|---|---|---|---|
| `frontend/hero-images/<name, lowercase, letters and digits>.webp` | card art. All 17 switched-off heroes already have art. `frontend/cards/README.md` wrongly says .png. | b | Yes (file exists); none today |
| Gilded / Enchanted / Holographic | no per-hero files (inferred: CSS effects) | a | — |
| `backend/looks.js` 18-25 and `frontend/src/cards/looks.ts` 41-46 | heroes that can earn the Venomous (Poison) and Tank (Taunt) legacies; two copies kept by hand. Already include Serpent, Venom, Guardian. | c (Poison givers, Taunters) | Yes (each enabled hero whose data gives Poison or Taunt is listed, and the two copies match); none today |
| `docs/.../2026-11-29-hero-looks-design.md` 65, 67 | "(Serpent, Venom when enabled)" | c (docs) | No |

**4. In battle.**

| Place | What | Kind | Check? |
|---|---|---|---|
| `frontend/src/battle/badges.ts`, `components/badges/BadgeSprite.tsx`, badge spec | new badge for each new lasting status, counter or summon | c | Partly (a scripted battle per hero, comparing status keys produced with keys handled); none today |
| `backend/battleLog.js` | `SUMMONS` (28-32), status chips (141-167), `BONUS_LABEL` (173), `AREA` / `TURN_EFFECTS` / `DEFENDS` / `OWN` (363-371), event-to-action map (404-410), state-based reactions (495-537) | c (reactions, turn effects, summons, on-death, new statuses) | Partly (scripted battles); `battlelog.test.js` has 46 cases, no coverage check |
| `frontend/src/battle/log.ts` | draws what the server sends | a | — |
| `backend/battleEvents.js` | cast style from effect types; Beast Tamer special case (42); `noteSound` calls in GM for triggered specials | a; c for summons and reactions | — |
| `frontend/src/battleAnimations.ts`, `attackDisplay.ts` | generic | a | — |
| `backend/abilityTargeting.js`, `frontend/src/battle/focus.ts` 62 | `DAMAGING_TYPES` (5), `ENEMY_TARGETS` (10) | c (new effect types) | Yes: `backend/test/focus.test.js` 31-50 loops every enabled hero against hand-kept lists, so it fails for a new self-only or ally-only ability |
| `BattlePhase.tsx` 842-849 (ally picker), 898-924 and GM 5064, 5383 (activated specials) | ally picker only for Timekeeper, `requires_ally_target`, `selected_ally`; activated button only for `activated_aoe` / `activated_aoe_heal` | c (ally abilities, `activated` specials) | Yes (target and category strings against known lists); none today |
| Per-hero UI | Timekeeper, Monk, Sorcerer, Bomber (`BattlePhase.tsx`), Dragon Rider (`HeroCard.tsx` 349) | c | — |

**5. Sounds.**

| Place | What | Kind | Check? |
|---|---|---|---|
| `frontend/src/sound/heroSounds.ts` | `HERO_SOUNDS` (31-60), triggers, `soundForSpecial` (180) | b | Yes: `heroSounds.test.ts` 195-216 fails for an enabled hero not in its spec map or `weaponOnly` list |
| `backend/test/soundnotes.test.js` | server-side notes | c | Existing |
| `docs/.../2026-11-22-redesign-step6-sound-design.md` | hero sound table | b (docs) | No |

**6. Achievements and quests.**

| Place | What | Kind | Check? |
|---|---|---|---|
| `backend/progressData.js` 77-118 | exactly one hero line per enabled hero | b | Yes: `progressData.test.js` 50-60; counts at 30-32, 45-46 and `progress.achievements.test.js` 425 |
| `backend/tallyHeroes.js` 69-189 `HERO_RULES` | one rule per hero line | b | Yes: `tallyHeroes.test.js` 427-436 (count asserted) |
| `backend/tally.js`, quests, quest UI, achievements book | no hero names | a | — |
| `backend/looks.js` `REVIVES` (114) | revive specials | c | — |
| `backend/economy.js` 18 `SURVIVAL_UNLOCK_HEROES = 21`; general achievement steps sized for about 40 heroes (`progressData.js` 53-59) | design question as the collection grows | c | `economy.sim.test.js` 106 asserts 40 enabled |

**7. Packs, shop, binder, database.** All a. There are no per-hero tables or columns. Hero names live in JSON or
rows (`available_heroes`, `hero_usage_count`, `player_won_heroes`, `hero_legacy`, `database.js` 51-269). There is no
migrations folder and no leaderboard code in this repo.

**8. Dev screens and tests with hero lists.**

| Place | What | Kind |
|---|---|---|
| `frontend/src/components/ui/DevScreens.tsx`, `CardLayoutTest.tsx` | enabled lists are a; demo scenes use fixed names | a |
| `backend/test/trust.test.js` 98 | needs at least one disabled hero, so it breaks only when all 17 are enabled | c |
| `holo.test.js` 158, `rewards.test.js` 40, `gameServer.test.js` 474+, `draft.test.js` | read the enabled list | a |
| No e2e or Playwright tests in this repo; only `node --test` and vitest | — | — |

**9. A future "is this hero complete?" check.**

- Already caught by a failing test today: achievements, tally rule, sounds, ability targeting.
- Easy to add:
  - an art file exists;
  - the cardtext rows are in `IN_PLAY` when the hero is live;
  - the legacy lists match the hero's data, and the two copies match;
  - every enabled hero's effect `type`, `trigger`, `condition`, `target` and `category` is one the engine knows,
    checked against a hand-kept list.
- Hard: badges and battle log coverage need a scripted battle per hero.
