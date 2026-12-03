# Chrono Shift may order Hacker to Hack

Date: 2026-12-02. Branch `chrono-hack` (worktree `Game/.worktrees/chrono-hack`). Approved by David 2026-12-02 ("approved, build it").
Changes rule C13 of `2026-11-29-hacker-design.md`.

## Why

David, playing: "I think there's a bug where Timekeeper can't use Hacker's ability on the enemy they focused." It was the
design's rule C13 ("No nesting: Chrono Shift can't order Hacker"), not a bug. He wants it changed.

## The rule now

Timekeeper's Chrono Shift can order Hacker to Hack the enemy Timekeeper has focused. It works exactly like Hacker's own Hack,
only started on Timekeeper's turn:

- Hacker makes the roll, as every ordered ally does (Chrono Shift rule, 2026-11-29: Timekeeper never rolls). Timekeeper's
  special gives it advantage when they stand next to each other, as for any neighbour's ability.
- On a hit the enemy hero is stolen with a fresh set of actions, picks its own focus among its old team and acts, as today
  (C1 to C12, C14 to C18 unchanged). Position rules still use Hacker's slot.
- "Return control" replaces End Turn while the hero is stolen (rule 20). When control ends, by the button, by auto-return or
  by any C14 reason, **Timekeeper's turn carries on**: it can still attack if it has not.
- Chrono Shift does not use up Hacker's own ability: Hacker can still Hack on its own turn.
- Control inside control stays forbidden: a stolen Timekeeper cannot order a Hack (a hero that is itself under control never
  starts a Hack), and a stolen Hacker's Hack stays greyed ("Can't Hack while hacked").
- Every other Chrono Shift refusal stays (Stunned, Silenced, abilities disabled, Bribe, another Timekeeper).

Accepted consequence (David): a team with Timekeeper and Hacker can steal a hero twice in one round.

## Not in it

No change to Hack's own rules, to any hero's numbers, or to the arena bot's branch (`bot-v2`), whose report is playing on the
old rule. Nothing goes live without David's word, after the full test run.

## Left to the builder

How control records which hero's turn it interrupted (today it assumes Hacker's own turn), as long as: the 40-second turn clock,
auto end-turn, statuses that count down at end of turn (C5: they run for the turn's hero, now Timekeeper), credit (C17) and the
battle log all behave as they do for Hacker's own Hack; and a reconnect in the middle of a Timekeeper-ordered control restores it.
