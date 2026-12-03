# Chrono Shift may order Hacker to Hack: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Timekeeper's Chrono Shift can order Hacker to Hack the focused enemy; control then works as for Hacker's own Hack and Timekeeper's turn carries on when it ends.

**Architecture:** Remove the Hacker refusal from `chronoShiftRefusal` for the non-nested case, let the Chrono Shift path start a control session, and make control remember the turn it interrupted so ending it returns to that turn's hero.

**Tech Stack:** Node (backend/gameManager.js engine, node:test), React + TypeScript frontend (vitest).

**Spec:** `docs/superpowers/specs/2026-12-02-chrono-shift-hack-design.md` (changes rule C13 of `docs/superpowers/specs/2026-11-29-hacker-design.md`; read both).

## Global Constraints

- Work only in `Game/.worktrees/chrono-hack` (branch `chrono-hack`). Never push, merge or deploy. Do not touch other worktrees.
- Read `Game/.claude/skills/new-hero/SKILL.md` before changing hero rules; follow what it says about where hero rules, card texts and tests live.
- Tests are written but NOT run (owner's rule: tests run once before going live). Check with small scratch scripts using `backend/test/support/battle.js`.
- Long arena runs are playing on this PC from another worktree: no heavy processes, no dev servers, no visible browser.
- Every rule of the Hacker design other than C13 stays as it is (C1-C12, C14-C18, rules 1-25).
- Control inside control stays forbidden: a hero under control never starts a Hack; a stolen Hacker's Hack stays greyed "Can't Hack while hacked".

## Review Focus

1. Ending control (Return control, auto-return, the stolen hero or Hacker falling) during a Timekeeper-ordered Hack returns to TIMEKEEPER's turn with its remaining actions intact, never to Hacker's turn and never ends the turn by itself unless Timekeeper has nothing left.
2. A stolen Timekeeper (under an enemy Hacker's control) ordering "its" team's Hacker: still refused.
3. The 40 s turn clock and auto end-turn do not end Timekeeper's turn while control is active, and behave as for Hacker's own Hack.
4. Reconnect / state sent to clients mid-control shows the right acting hero and the Return control button.
5. A missed Hack ordered by Timekeeper: nothing is stolen, Chrono Shift is spent, Timekeeper's turn carries on.

---

### Task 1: Engine, site and tests

**Files:**
- Modify: `backend/gameManager.js` (`chronoShiftRefusal`, `useAbility` Chrono Shift branch, `useTimekeeperSelectedAbility` / `processTimekeeperSelectedAbility`, the Hack / control functions: search `isHackAbility`, `game.control`, `settleControlAfterAction`, `returnControl`, `getActingHero`), `backend/gameServer.js` only if an event needs it.
- Modify: `frontend/src/battle/control.ts`, `frontend/src/battle/actionButtons.ts`, `frontend/src/components/BattlePhase*.tsx` only where the ally picker greys Hacker or the control UI assumes Hacker's own turn.
- Test: `backend/test/` (the existing Hacker / Chrono Shift test files: find them by grepping for `chronoShiftRefusal` and `Can't be ordered`), `frontend/src/components/BattlePhase.hack.test.tsx`.
- Modify: card / rules text if any place says Hacker cannot be ordered (grep the frontend and `heros.json`).

**Interfaces:** none new for other tasks.

- [ ] **Step 1: Read** the two specs, the new-hero skill, and trace how Hacker's own Hack starts and ends control (which fields `game.control` holds, what "the turn's hero" is assumed to be, what `returnControl` and auto-return do next). Write down, in the report, each place that assumes control happens on Hacker's own turn.
- [ ] **Step 2: Write the tests** (not run):
  - Chrono Shift with ally Hacker is accepted (no refusal) when neither Timekeeper nor Hacker is under control; on a hit (`setD20(20)`) `game.control` is set with the focused enemy stolen and `getActingHero` returns it.
  - After `returnControl`, the turn is still Timekeeper's: `getCurrentTurnInfo(game).hero.name === 'Timekeeper'`, `canHeroAttack(player, timekeeper)` is true when the attack was unused, `hasUsedAbility` is true, and End Turn then moves to the next hero normally.
  - On a miss (`setD20(1)`) nothing is stolen and the turn is still Timekeeper's.
  - Hacker's own Hack on its own turn later in the round still works (Chrono Shift did not consume it).
  - Nesting: a Timekeeper that is itself stolen cannot order Hacker (refusal kept, same label); a stolen Hacker's Hack is still refused.
  - The stolen hero falling (recoil) or Hacker falling during a Timekeeper-ordered control ends control and leaves Timekeeper's turn intact.
  - The existing C13 tests that expected "Hacker can't be ordered to Hack" are UPDATED to the new rule (never deleted); list each in the report.
  - Frontend: the ally picker offers Hacker for Chrono Shift (not greyed) outside control, and still greys it when the acting Timekeeper is stolen.
- [ ] **Step 3: Implement** the smallest change that satisfies the spec. Control must record the turn it interrupted; ending control resumes that turn's hero.
- [ ] **Step 4: Scratch-check** each test scenario with a script through the real engine (not the test runner), and one full seeded game containing Timekeeper + Hacker played by random legal moves to the end with no throw.
- [ ] **Step 5: Commit** `feat: Chrono Shift may order Hacker to Hack; control resumes the interrupted turn`.
