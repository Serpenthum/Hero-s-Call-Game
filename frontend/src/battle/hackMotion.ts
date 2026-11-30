// Hack and System Failure motion: THE place the animations plug in (plan Task 12, built last by the artist).
//
// Today this is a placeholder: the board is already right without it. BattlePhase draws the stolen card over
// Hacker and the dashed "Hacked" outline in its old slot straight from gameState.control, and the struck-through
// special and "No special" badge straight from hero.specialLost. So a reconnect or a spectator never needs any of
// this, and with animations off (or reduced motion) nothing more has to happen.
//
// What the artist gets:
// - playHackMotion(event) is called for every battle event (BattleFX subscribes it to battleEventBus), and also
//   for the Hack parts of activate-special (App emits hackOnlyEvent for those).
// - It runs synchronously when the server's reply arrives, BEFORE React draws the new state: the DOM still shows
//   the old board. Measure the old places now (FLIP), then animate after the next frame, when the new board is in.
// - hackSteps(event) lists what happened, in order: steal / miss / return from event.control, then one
//   systemFailure per event.specialLost entry.
// - Keys are "<playerId>:<slot>", the hero cards' data-anim-key. While a hero is controlled:
//     the stolen card keeps its own key ([data-anim-key="<heroKey>"]) and sits in the Hacker's stack,
//     the stack is [data-hack-stack="<hackerKey>"] (Hacker's card is .hack-under inside it, the stolen card is
//       inside .hack-stolen),
//     the old slot is [data-hack-empty="<heroKey>"] (the dashed outline).
//   A hero's special text on its card is .card-special (with .special-lost once lost).
// - Speed: getAnimSpeed() from battleAnimations ('off' = no motion, as for every other battle animation).
import type { BattleEvent } from '../battleAnimations';

export type HackStep =
  | { kind: 'steal' | 'miss' | 'return'; heroKey: string; hackerKey: string | null; reason?: string }
  | { kind: 'systemFailure'; key: string; special: string | null };

/** What an event's Hack parts did, in order: control moments first, then the specials lost. */
export function hackSteps(event: BattleEvent | null | undefined): HackStep[] {
  if (!event) return [];
  const steps: HackStep[] = [];
  for (const c of event.control ?? []) {
    if (!c || !c.heroKey) continue;
    steps.push({ kind: c.kind, heroKey: c.heroKey, hackerKey: c.hackerKey ?? null, ...(c.reason ? { reason: c.reason } : {}) });
  }
  for (const s of event.specialLost ?? []) {
    if (s && s.key) steps.push({ kind: 'systemFailure', key: s.key, special: s.special ?? null });
  }
  return steps;
}

/**
 * Plays an event's Hack parts. Placeholder (Task 9): the swap is instant, so there is nothing to play yet.
 * Task 12 animates the steps here (steal ~0.8 s, miss ~0.4 s, return ~0.5 s, System Failure ~1 s; see the
 * "Animations" section of docs/superpowers/specs/2026-11-29-hacker-design.md). Must never throw.
 */
export function playHackMotion(event: BattleEvent): void {
  const steps = hackSteps(event);
  if (steps.length === 0) return;
  // Task 12: animate `steps` here.
}
