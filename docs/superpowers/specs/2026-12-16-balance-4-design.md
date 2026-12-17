# Balance 4: design (David, 16 December 2026)

Branch `balance-4`. Built from the bot check of 3 December (4,000 games on balance round 3, every hero 44.6% to
56.6%). Goes live with a server deploy (rules) and a site deploy (picker text, badges, sounds, How to Play).

## Stat changes

| Hero | Old | New |
|---|---|---|
| Hacker | HP 14 | HP 15 |
| Beast Tamer | HP 18 | HP 19 |
| Elementalist | HP 18 | HP 19 |
| Shaman | HP 18 | HP 19 |
| Ninja | Defense 7 | Defense 6 |
| Pyromancer | Defense 6 | Defense 5 |
| Ace | Defense 7 | Defense 6 |
| Cleric | HP 21 | HP 20 |
| Shroomguard | HP 19 | HP 18 |
| Wizard | Accuracy +3 | Accuracy +2 |
| Silencer | HP 18 | HP 17 |
| Ranger | Accuracy +3 | Accuracy +2 |
| Dual Defender | HP 20 | HP 19 |

## Arcane Archer: Volley (replaces Far Shot)

Card: "Deal 1D4 damage to the target and to each enemy Arcane Archer has already damaged. If there are none, deal
1D6 damage to the target instead."

- Hits the Focused target and every living enemy carrying Arcane Archer's mark (the marks Arcane Arrows keeps, by
  hero id: mirror-safe). Each enemy once, in this order: the target, then the marked enemies by slot.
- One Accuracy roll per enemy, like Cleave and the area abilities. A miss on one does not stop the others.
- 1D4 each. Arcane Arrows' +1D4 still applies to every marked enemy (so a marked enemy takes 2D4).
- "None": no living enemy carries the mark. Marks on enemies that have fallen don't count. Then only the target is
  hit, for 1D6.
- Like Cleave, it needs a living Focus (lost with a fallen Focus).
- Chrono Shift can order it: same targets, the Archer's own marks and rolls.
- Hack: a stolen Archer's enemies are its old team (rule 5); it hits the focus and any of its old teammates it has
  marked while controlled (endControl takes those marks away, as before). It never hits itself or Hacker's team.
- Bribe: a bribing Hoarder is left out of the list (abilityEnemyTargets uses the same list).
- System Failure on Arcane Arrows: marks already made stay (David, Hacker rules); no new marks are made, so Volley
  keeps hitting the old marks only.
- Engine: effect `{ type: 'damage', value: '1D4', value_no_marks: '1D6', target: 'target' }` plus
  `{ type: 'damage', value: '1D4', target: 'marked_enemies' }`; GameManager.multiTargets builds the list for
  useAbility, runCommandedAbility and abilityEnemyTargets.

## Medic: Triage (replaces Med Bots)

Card: "Heal an ally for 2D4. If it is below half HP, also Cleanse all its debuffs."

- The player picks any living ally, Medic included (the ally picker Chrono Shift uses). A fallen hero or a hero of
  the other side is refused before anything is spent.
- 2D4, capped at max HP. No roll: it can't miss. Still needs a Focus first, like every action.
- Below half HP means HP x 2 < max HP, read before the heal.
- **Cleanse** (new keyword) removes every debuff (David: "removes all debuffs including taunt"). The card never lists
  them. What the engine removes: Poison, Taunt, Silence (First Pick Disadvantage too), Stun, Disarm, a lowered stat
  (Ranger's Piercing Shot), Guiding Bolt's advantage mark, Ride Down, Health Link, Bribe, and every enemy Arcane
  Archer's mark on the hero. Not removable, because they are not statuses on the hero: auras (Reaper's Aura of
  Dread), Hack control.
- Chrono Shift ordering Triage (my default): no second pick; Medic heals the hurt ally with the fewest HP (Medic
  included), the same rule as Divine Smite. Nobody hurt: no heal.
- Hack (rule: its allies are Hacker's team): a stolen Medic's Triage heals a hero of Hacker's team.
- Log: the Triage entry has a heal row on the ally; a "Cleansed" chip when anything was removed.

## Medic: Last Rites (replaces Emergency Heal)

Card: "When an ally dies, Medic and every other ally heal for 1D6."

- Fires when a hero on Medic's team dies (not Medic itself; summons never die as heroes), while Medic is alive and
  has its special. Every living ally, Medic included, heals 1D6, a separate roll each.
- A death an Angel revives is not a death: no Last Rites.
- Two Medics: each fires once.
- While Hacker controls Medic, Last Rites doesn't fire (my call: its allies then are Hacker's team, and a heal for
  Hacker's side off its old team's death would be odd). A teammate Hacker controls is not healed.
- System Failure: Last Rites does nothing after.
- Log: a "Last Rites" reaction, by Medic, with one heal row per ally and its die.

## Med Bots removed

Summon, end-of-turn Emergency Heal, the "Med Bots" badge, the log summon note, the passive buff and the bot's summon
count are gone. Kept on purpose: the `i-bot` badge drawing (unused), and the learned bot's `med_bot_count` input
(`bot/judgeInputs.js`: removing it would change the trained model's input size; it is now always 0).

## Achievements

- Arcane Archer: "Hit enemies with Volley", 10 / 50 / 200: every enemy row of a Volley that hit.
- Medic: "Heal HP with Triage", 30 / 150 / 600: HP Triage really healed (a heal past full counts up to full).

## Hero news

Release `2026-12-balance-4` (not shipped): the 13 stat changes and both reworks (text 'buff').

## Names

No clash: Volley, Triage, Last Rites are new. Healer (switched off) has a special named "Cleanse": a name, not the
keyword; rename it before Healer is switched on.
