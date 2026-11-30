// Hack and System Failure motion (plan Task 12). The board is already right without it: BattlePhase draws the
// stolen card over Hacker and the dashed "Hacked" outline in its old slot straight from gameState.control, and the
// struck-through special and "No special" badge straight from hero.specialLost. So a reconnect or a spectator
// never needs any of this; it only adds the motion between two boards.
//
// How it plugs in:
// - playHackMotion(event) is called for every battle event (BattleFX subscribes it to battleEventBus), and also
//   for the Hack parts of activate-special (App emits hackOnlyEvent for those).
// - It runs synchronously when the server's reply arrives, BEFORE React draws the new state: the DOM still shows
//   the old board. The old places are measured then; the cards are animated once the new board is in (a
//   MutationObserver catches that moment, so no frame of the finished board shows first).
// - hackSteps(event) lists what happened, in order: steal / miss / return from event.control, then one
//   systemFailure per event.specialLost entry. hackOps(steps) joins a steal and its return in the same event
//   (hacked, but it can't act) into one 'bounce'.
// - Keys are "<playerId>:<slot>", the hero cards' data-anim-key. While a hero is controlled:
//     the stolen card keeps its own key ([data-anim-key="<heroKey>"]) and sits in the Hacker's stack,
//     the stack is [data-hack-stack="<hackerKey>"] (Hacker's card is .hack-under inside it, the stolen card is
//       inside .hack-stolen),
//     the old slot is [data-hack-empty="<heroKey>"] (the dashed outline).
//   A hero's special text on its card is .card-special (with .special-lost once lost).
// - Only transform, opacity, filter and text colour are animated on the game's own cards, with no fill, so every
//   animation ends in exactly the board React drew. Everything drawn on top (the data line, the lock-on frame,
//   the stamp) is a throwaway element on <body>, styled in styles/Hack.css (.hack-fx-*), removed when done.
// - Speed: getAnimSpeed() from battleAnimations ('off' = no motion, as for every other battle animation; 'fast'
//   shortens everything). With prefers-reduced-motion nothing moves: only the System Failure stamp fades in and out.
// - It never locks input and never throws; a missing card or a board that never changes just means no motion.
// - To look at it without a match: the dev screen /#screens/hack (components/ui/DevHack.tsx).
import { getAnimSpeed, speedFactor, type BattleEvent } from '../battleAnimations';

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

export type HackOp =
  | { kind: 'steal' | 'miss' | 'return' | 'bounce'; heroKey: string; hackerKey: string | null; reason?: string }
  | { kind: 'systemFailure'; key: string; special: string | null };

/**
 * The animations to play for a list of steps, in order. A steal followed at once by the same hero's return
 * (hacked, but it can't act: the board never changes) becomes one 'bounce': over to Hacker and straight back.
 */
export function hackOps(steps: HackStep[]): HackOp[] {
  const ops: HackOp[] = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const next = steps[i + 1];
    if (step.kind === 'steal' && next && next.kind === 'return' && next.heroKey === step.heroKey) {
      ops.push({ kind: 'bounce', heroKey: step.heroKey, hackerKey: step.hackerKey ?? next.hackerKey, ...(next.reason ? { reason: next.reason } : {}) });
      i++;
    } else {
      ops.push(step);
    }
  }
  return ops;
}

/** How long each animation runs at normal speed, in ms ('fast' is 0.6 of it). */
export const HACK_MS = {
  steal: 850,
  miss: 460,
  return: 480,
  bounce: 1550,
  systemFailure: 1150,
  // The stolen hero's own last action plays first (its lunge, or its ability's glow), then it goes home
  lastAttack: 420,
  lastAbility: 300,
  // System Failure waits for the killing blow to land
  failureWait: 300,
} as const;

export type HackMotionMode = 'off' | 'reduced' | 'full';

/** off: animations are switched off. reduced: the system asks for less motion (only the stamp shows). */
export function hackMotionMode(): HackMotionMode {
  if (getAnimSpeed() === 'off') return 'off';
  const reduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return reduced ? 'reduced' : 'full';
}

// ---------------------------------------------------------------------------------------------------------------
// DOM helpers. Everything below is best effort: a null anywhere means "skip this piece".

interface Box { left: number; top: number; right: number; bottom: number; width: number; height: number; cx: number; cy: number }

const box = (el: Element | null | undefined): Box | null => {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
};

// Keys hold player ids (socket ids), so they are compared as data, never put into a selector
const byData = (attr: 'animKey' | 'hackEmpty', key: string | null | undefined, where: (el: HTMLElement) => boolean = () => true): HTMLElement | null => {
  if (!key) return null;
  const all = document.querySelectorAll<HTMLElement>(attr === 'animKey' ? '[data-anim-key]' : '[data-hack-empty]');
  for (let i = 0; i < all.length; i++) {
    if (all[i].dataset[attr] === key && where(all[i])) return all[i];
  }
  return null;
};
const cardOf = (key: string | null | undefined) => byData('animKey', key);
const stolenCardOf = (key: string | null) => byData('animKey', key, el => !!el.closest('.hack-stolen'));
const homeCardOf = (key: string | null) => byData('animKey', key, el => !el.closest('.hack-stolen'));

/** One run of playHackMotion: its clock and its speed. */
interface Run {
  t0: number;
  f: number;
}

const elapsed = (run: Run) => performance.now() - run.t0;

/** Runs fn at `at` on the run's clock. */
const later = (run: Run, fn: () => void, at: number) => {
  window.setTimeout(() => { try { fn(); } catch { /* motion is optional */ } }, Math.max(0, at - elapsed(run)));
};

/**
 * Animates el from `at` to `at + dur` (ms on the run's clock, already at speed). Before its start the element
 * shows the first keyframe (fill backwards); after its end it is exactly what the page draws.
 */
const anim = (run: Run, el: Element | null | undefined, keyframes: Keyframe[], at: number, dur: number, easing = 'linear', fill: FillMode = 'backwards'): void => {
  if (!el || typeof el.animate !== 'function') return;
  try {
    el.animate(keyframes, { delay: at - elapsed(run), duration: Math.max(1, dur), easing, fill });
  } catch { /* an unsupported keyframe: skip the motion */ }
};

/** The same for a throwaway piece: it is invisible before `at` as well as after the end. */
const show = (run: Run, el: Element | null | undefined, keyframes: Keyframe[], at: number, dur: number, easing = 'linear'): void =>
  anim(run, el, keyframes, at, dur, easing, 'none');

/** A throwaway element on <body> (position: fixed, invisible unless animated), removed at `until`. */
const overlay = (run: Run, className: string, place: Partial<Record<'left' | 'top' | 'width' | 'height', number>>, unit: number, until: number): HTMLElement => {
  const el = document.createElement('div');
  el.className = className;
  el.setAttribute('aria-hidden', 'true');
  for (const side of ['left', 'top', 'width', 'height'] as const) {
    const value = place[side];
    if (value !== undefined) el.style[side] = `${value}px`;
  }
  el.style.setProperty('--hack-u', `${unit}px`);
  document.body.appendChild(el);
  // Removed a little late, so a slow frame never cuts the fade; invisible by then anyway
  later(run, () => el.remove(), until + 80);
  return el;
};

/** Runs `go` as soon as `find` returns something (now, or when the board next changes), or never after `wait` ms. */
const whenBoard = <F>(run: Run, find: () => F | null, go: (found: F) => void, wait = 600): void => {
  const attempt = (): boolean => {
    let found: F | null = null;
    try { found = find(); } catch { found = null; }
    if (found === null) return false;
    try { go(found); } catch { /* motion is optional */ }
    return true;
  };
  if (attempt()) return;
  if (typeof MutationObserver !== 'function') return;
  const observer = new MutationObserver(() => { if (attempt()) observer.disconnect(); });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  later(run, () => observer.disconnect(), elapsed(run) + wait);
};

/**
 * Keeps a moving card above everything on the board until `until`: above its neighbours, and its row above the
 * other row (on a wide screen each row is a layer of its own, so the card alone can't rise over the other row).
 */
const liftCard = (run: Run, el: HTMLElement | null, until: number) => {
  for (const node of [el, el?.closest<HTMLElement>('.team-display') ?? null]) {
    if (!node) continue;
    const before = node.style.zIndex;
    node.style.zIndex = '60';
    later(run, () => { node.style.zIndex = before; }, until);
  }
};

const T = (x: number, y: number, s = 1) => `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${s.toFixed(4)})`;
const LIT = (b: number, s: number) => `brightness(${b}) saturate(${s})`;
// Hacker's look under a stolen card (styles/Hack.css, .hack-under)
const DIM = LIT(0.55, 0.6);
const CLEAR = LIT(1, 1);
// The stolen card's size over Hacker (styles/Hack.css, .hack-stolen)
const STOLEN_SCALE = 0.88;
// A clip that shows the line between two points along it (0 to 1), with room for its glow above and below
const SHOWN = (from: number, to: number) => `inset(-400% ${((1 - to) * 100).toFixed(1)}% -400% ${(from * 100).toFixed(1)}%)`;
const REACH_EASE = 'cubic-bezier(0.2, 0.7, 0.2, 1)';

/**
 * The data line from one card to another: a beam in pieces with a bright head. It is drawn whole and invisible;
 * the caller reveals it. kind: 'hack' (the takeover) or 'fail' (System Failure's static).
 */
const drawLine = (run: Run, from: Box, to: Box, unit: number, kind: 'hack' | 'fail', until: number) => {
  const dx = to.cx - from.cx;
  const dy = to.cy - from.cy;
  const length = Math.hypot(dx, dy);
  if (length < 4) return null;
  const line = overlay(run, `hack-fx-line hack-fx-line--${kind}`, { left: from.cx, top: from.cy, width: length }, unit, until);
  line.style.transform = `rotate(${Math.atan2(dy, dx).toFixed(4)}rad)`;
  const beam = document.createElement('div');
  beam.className = 'hack-fx-beam';
  // Pieces, so a failed Hack can break the line up, and System Failure's static can sit unevenly
  const pieces: HTMLElement[] = [];
  for (let i = 0; i < 7; i++) {
    const piece = document.createElement('span');
    piece.className = 'hack-fx-piece';
    if (kind === 'fail') piece.style.transform = `translateY(${((i % 2 ? 1 : -1) * (0.5 + (i % 3) * 0.6) * unit).toFixed(1)}px)`;
    beam.appendChild(piece);
    pieces.push(piece);
  }
  const head = document.createElement('span');
  head.className = 'hack-fx-head';
  line.appendChild(beam);
  line.appendChild(head);
  return { line, beam, head, pieces, length };
};

// ---------------------------------------------------------------------------------------------------------------
// The animations. `at` is when the animation starts on the run's clock (ms, at speed).

interface ControlOp { heroKey: string; hackerKey: string | null; reason?: string }

// The steal's beats, as parts of HACK_MS.steal: the line is out, the card lifts, the card is down
const LINE_OUT = 200;
const PULL_START = 330;
const PULL_END = 780;

/** The reach: Hacker lights up, the line runs from him to the target, and a frame locks on to the target's card. */
function reachOut(run: Run, hackerBox: Box, heroBox: Box, at: number): void {
  const { f } = run;
  const unit = heroBox.width / 100;
  const made = drawLine(run, hackerBox, heroBox, unit, 'hack', at + PULL_END * f);
  if (made) {
    // Out to the target, held while the frame locks, then reeled in as the card is pulled across
    show(run, made.line, [{ opacity: 1 }, { opacity: 1, offset: 0.9 }, { opacity: 0 }], at, (PULL_END - 60) * f);
    anim(run, made.beam, [{ clipPath: SHOWN(0, 0) }, { clipPath: SHOWN(0, 1) }], at, LINE_OUT * f, REACH_EASE);
    anim(run, made.beam, [{ clipPath: SHOWN(0, 1) }, { clipPath: SHOWN(0, 0.04) }], at + PULL_START * f, (PULL_END - PULL_START - 40) * f, 'cubic-bezier(0.5, 0, 0.2, 1)');
    anim(run, made.head, [{ transform: 'translateX(0)', opacity: 1 }, { transform: `translateX(${made.length.toFixed(1)}px)`, opacity: 1 }], at, LINE_OUT * f, REACH_EASE);
  }
  const cast = overlay(run, 'hack-fx-ring', hackerBox, unit, at + 420 * f);
  show(run, cast, [{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 0 }], at, 400 * f);
  // The frame snaps onto the target's card, a scan runs down it, and it is gone as the card lifts
  const lock = overlay(run, 'hack-fx-lock', heroBox, unit, at + (PULL_START + 80) * f);
  lock.innerHTML = '<i></i><i></i><i></i><i></i><b></b>';
  const lockAt = at + (LINE_OUT - 30) * f;
  const lockFor = (PULL_START - LINE_OUT + 90) * f;
  show(run, lock, [
    { opacity: 0, transform: 'scale(1.14)' },
    { opacity: 1, transform: 'scale(1)', offset: 0.3 },
    { opacity: 1, transform: 'scale(1)', offset: 0.8 },
    { opacity: 0, transform: 'scale(1.03)' },
  ], lockAt, lockFor, 'ease-out');
  anim(run, lock.querySelector('b'), [{ transform: 'translateY(0)' }, { transform: `translateY(${(heroBox.height * 0.9).toFixed(1)}px)` }], lockAt, lockFor, 'ease-in-out');
}

/**
 * A card's way from its slot to its place over Hacker, as keyframes on HACK_MS.steal. `place(k, lift)` is the
 * transform at part k of the way (0 = in its slot, 1 = over Hacker), raised by `lift` units; `shift(x)` the slot
 * moved sideways by x units. `p` maps this animation's 0 to 1 into a longer one.
 */
const stealKeyframes = (place: (k: number, lift?: number) => string, shift: (x: number) => string, landed: string, landedBig: string, landedSmall: string, p: (v: number) => number = v => v): Keyframe[] => [
  { offset: 0, transform: place(0), opacity: 1, filter: CLEAR },
  // It flickers in its slot as the frame locks on
  { offset: p(0.24), transform: place(0), opacity: 1, filter: CLEAR },
  { offset: p(0.27), transform: shift(-3), opacity: 0.55, filter: LIT(1.7, 0.2) },
  { offset: p(0.30), transform: shift(4), opacity: 1, filter: LIT(1.2, 0.6) },
  { offset: p(0.33), transform: shift(-2), opacity: 0.7, filter: LIT(1.6, 0.3) },
  { offset: p(0.36), transform: place(0), opacity: 1, filter: LIT(1.25, 0.6) },
  // Lifts out, skips once on the way (a dropped frame), and is set down over Hacker
  { offset: p(0.41), transform: place(0, 4), opacity: 1, filter: LIT(1.2, 0.8), easing: 'cubic-bezier(0.5, 0, 0.7, 0.6)' },
  { offset: p(0.60), transform: place(0.4, 3), opacity: 1, filter: LIT(1.2, 0.8) },
  { offset: p(0.615), transform: place(0.52, 3), opacity: 0.5, filter: LIT(1.8, 0.2) },
  { offset: p(0.64), transform: place(0.56, 3), opacity: 1, filter: LIT(1.2, 0.8), easing: 'cubic-bezier(0.2, 0.6, 0.3, 1)' },
  { offset: p(0.90), transform: landedBig, opacity: 1, filter: LIT(1.15, 1) },
  { offset: p(0.95), transform: landedSmall, opacity: 1, filter: CLEAR },
  { offset: p(1), transform: landed, opacity: 1, filter: CLEAR },
];

// The dashed outline flickering in as the card leaves its slot (parts of HACK_MS.steal)
const slotKeyframes = (p: (v: number) => number = v => v): Keyframe[] => [
  { opacity: 0, offset: 0 }, { opacity: 0, offset: p(0.4) }, { opacity: 0.7, offset: p(0.44) }, { opacity: 0.15, offset: p(0.5) },
  { opacity: 0.85, offset: p(0.56) }, { opacity: 0.4, offset: p(0.62) }, { opacity: 0.85, offset: p(0.7) },
];

/** Steal: the line, the lock, and the enemy's card pulled out of its slot and set down over Hacker. */
function playSteal(run: Run, op: ControlOp, at: number): void {
  const { f } = run;
  const total = HACK_MS.steal * f;
  const heroBox = box(cardOf(op.heroKey));
  const hackerBox = box(cardOf(op.hackerKey));
  if (heroBox && hackerBox) reachOut(run, hackerBox, heroBox, at);
  // The new board: the card now sits in Hacker's stack. From there it is put back in its slot and flown over.
  whenBoard(run, () => {
    const wrap = stolenCardOf(op.heroKey)?.closest<HTMLElement>('.hack-stolen') ?? null;
    const stack = wrap?.parentElement ?? null;
    return wrap && stack ? { wrap, stack } : null;
  }, ({ wrap, stack }) => {
    const stackBox = box(stack);
    const slot = byData('hackEmpty', op.heroKey);
    const from = box(slot) ?? heroBox;
    if (!stackBox || !from) return;
    const unit = from.width / 100;
    // .hack-stolen fills the stack and is scaled from its bottom-right corner, so those corners are what move
    const tx = from.right - stackBox.right;
    const ty = from.bottom - stackBox.bottom;
    const s0 = from.width / stackBox.width;
    const place = (k: number, lift = 0) => T(tx * (1 - k), ty * (1 - k) - lift * unit, s0 + (STOLEN_SCALE - s0) * k);
    const shift = (x: number) => T(tx + x * unit, ty, s0);
    anim(run, wrap, stealKeyframes(place, shift, T(0, 0, STOLEN_SCALE), T(0, 0, STOLEN_SCALE * 1.025), T(0, 0, STOLEN_SCALE * 0.985)), at, total);
    liftCard(run, stack, at + total);
    // Hacker dims as the card comes down on him; the slot's outline flickers in as the card leaves it
    anim(run, stack.querySelector('.hack-under'), [{ filter: CLEAR }, { filter: CLEAR, offset: 0.55 }, { filter: DIM }], at, total);
    anim(run, slot, [...slotKeyframes(), { opacity: 0.85, offset: 1 }], at, total);
    // A short flash where it lands
    const flash = overlay(run, 'hack-fx-ring', {
      left: stackBox.right - stackBox.width * STOLEN_SCALE, top: stackBox.bottom - stackBox.height * STOLEN_SCALE,
      width: stackBox.width * STOLEN_SCALE, height: stackBox.height * STOLEN_SCALE,
    }, unit, at + total + 160 * f);
    show(run, flash, [{ opacity: 0 }, { opacity: 0.9, offset: 0.35 }, { opacity: 0 }], at + 740 * f, 260 * f);
  });
}

/** Miss: the line reaches the target, is refused, and breaks up. Nothing moves. */
function playMiss(run: Run, op: ControlOp, at: number): void {
  const { f } = run;
  const total = HACK_MS.miss * f;
  const heroBox = box(cardOf(op.heroKey));
  const hackerBox = box(cardOf(op.hackerKey));
  if (!heroBox || !hackerBox) return;
  const unit = heroBox.width / 100;
  const reach = LINE_OUT * f;
  const made = drawLine(run, hackerBox, heroBox, unit, 'hack', at + total);
  if (made) {
    show(run, made.line, [{ opacity: 1 }, { opacity: 1 }], at, total);
    anim(run, made.beam, [{ clipPath: SHOWN(0, 0) }, { clipPath: SHOWN(0, 0.94) }], at, reach, REACH_EASE);
    anim(run, made.head, [{ transform: 'translateX(0)', opacity: 1 }, { transform: `translateX(${(made.length * 0.94).toFixed(1)}px)`, opacity: 1 }], at, reach, REACH_EASE);
    // Refused: the line turns to the warning colour and its pieces fall apart, the far end first
    later(run, () => made.line.classList.add('hack-fx-line--denied'), at + reach);
    made.pieces.forEach((piece, i) => {
      const side = i % 2 ? 1 : -1;
      const drop = (5 + ((i * 7) % 5) * 2.2) * unit * side;
      const start = at + reach + (30 + (6 - i) * 12) * f;
      const length = Math.max(60 * f, at + total - 20 * f - start);
      anim(run, piece, [
        { transform: 'translate(0, 0) rotate(0deg)', opacity: 1 },
        { transform: `translate(${(-1.5 * unit).toFixed(1)}px, ${(drop * 0.25).toFixed(1)}px) rotate(${side * 4}deg)`, opacity: 1, offset: 0.25 },
        { transform: `translate(${((-4 - i) * unit).toFixed(1)}px, ${drop.toFixed(1)}px) rotate(${side * (10 + i * 3)}deg)`, opacity: 0 },
      ], start, length, 'ease-in');
      later(run, () => { piece.style.opacity = '0'; }, start + length - 16);
    });
  }
  const cast = overlay(run, 'hack-fx-ring', hackerBox, unit, at + 400 * f);
  show(run, cast, [{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 0 }], at, 360 * f);
  // The refusal mark, on the target's card
  const size = 30 * unit;
  const mark = overlay(run, 'hack-fx-denied', { left: heroBox.cx - size / 2, top: heroBox.cy - size / 2, width: size, height: size }, unit, at + total);
  show(run, mark, [
    { opacity: 0, transform: 'scale(0.6)' },
    { opacity: 1, transform: 'scale(1.1)', offset: 0.2 },
    { opacity: 0.25, transform: 'scale(1)', offset: 0.36 },
    { opacity: 1, transform: 'scale(1)', offset: 0.5 },
    { opacity: 1, transform: 'scale(1)', offset: 0.75 },
    { opacity: 0, transform: 'scale(0.94)' },
  ], at + reach - 20 * f, total - reach + 20 * f);
}

/**
 * Return: the card flies from Hacker's stack back into its own slot, and Hacker brightens. With a reduced-motion
 * system setting it is not called at all (the board just changes).
 */
function playReturn(run: Run, op: ControlOp, at: number, hold: number, event: BattleEvent): void {
  const { f } = run;
  const fromBox = box(stolenCardOf(op.heroKey));
  if (!fromBox) return;
  // hold: the stolen hero's own last action (the one that used it up) plays from Hacker's place before it goes home
  const attackTarget = hold > 0 && event.kind === 'attack' ? box(cardOf(event.targetKey)) : null;
  const total = hold + HACK_MS.return * f;
  whenBoard(run, () => homeCardOf(op.heroKey), card => {
    const home = box(card);
    if (!home) return;
    const unit = home.width / 100;
    const x = fromBox.cx - home.cx;
    const y = fromBox.cy - home.cy;
    const s = fromBox.width / home.width;
    const h = hold / total;
    const k = (part: number) => h + (1 - h) * part;
    const keyframes: Keyframe[] = [{ offset: 0, transform: T(x, y, s), opacity: 1 }];
    if (attackTarget) {
      // The same lunge every attack makes, toward the hero it hit
      const lx = (attackTarget.cx - fromBox.cx) * 0.5;
      const ly = (attackTarget.cy - fromBox.cy) * 0.5;
      keyframes.push(
        { offset: h * 0.2, transform: T(x - lx * 0.08, y - ly * 0.08, s * 1.02), opacity: 1, easing: 'ease-in' },
        { offset: h * 0.5, transform: T(x + lx, y + ly, s * 1.08), opacity: 1, easing: 'ease-out' },
      );
    }
    if (h > 0) keyframes.push({ offset: h, transform: T(x, y, s), opacity: 1 });
    keyframes.push(
      { offset: k(0.08), transform: T(x + 2 * unit, y, s), opacity: 0.6 },
      { offset: k(0.16), transform: T(x, y - 3 * unit, s), opacity: 1, easing: 'cubic-bezier(0.45, 0, 0.2, 1)' },
      { offset: k(0.9), transform: T(0, 0, 1.02), opacity: 1 },
      { offset: 1, transform: T(0, 0, 1), opacity: 1 },
    );
    anim(run, card, keyframes, at, total);
    liftCard(run, card, at + total);
    // The slot's outline fades as the card comes home
    const slot = overlay(run, 'hack-fx-slot', home, unit, at + total);
    show(run, slot, [{ opacity: 0.85 }, { opacity: 0.85, offset: k(0.2) }, { opacity: 0 }], at, total);
    // Hacker brightens as it leaves him (not when he fell: his card is already down)
    if (op.reason !== 'hacker_fell') {
      anim(run, cardOf(op.hackerKey), [{ filter: DIM }, { filter: DIM, offset: k(0.1) }, { filter: CLEAR }], at, total * 0.85);
    }
  });
}

/** Hacked, but it can't act: the card is pulled over Hacker, held a moment, and sent straight back. */
function playBounce(run: Run, op: ControlOp, at: number): void {
  const { f } = run;
  const total = HACK_MS.bounce * f;
  const card = homeCardOf(op.heroKey) ?? cardOf(op.heroKey);
  const hacker = cardOf(op.hackerKey);
  const heroBox = box(card);
  const hackerBox = box(hacker);
  if (!card || !heroBox || !hackerBox) return;
  const unit = heroBox.width / 100;
  reachOut(run, hackerBox, heroBox, at);
  // Where it would sit over Hacker: in his bottom-right corner. This card scales about its own centre.
  const sEnd = (hackerBox.width * STOLEN_SCALE) / heroBox.width;
  const x = hackerBox.right - (hackerBox.width * STOLEN_SCALE) / 2 - heroBox.cx;
  const y = hackerBox.bottom - (hackerBox.height * STOLEN_SCALE) / 2 - heroBox.cy;
  const place = (k: number, lift = 0) => T(x * k, y * k - lift * unit, 1 + (sEnd - 1) * k);
  const there = T(x, y, sEnd);
  // The steal, a held beat, the way back
  const stolen = HACK_MS.steal / HACK_MS.bounce;
  const p = (v: number) => v * stolen;
  const back = 1 - HACK_MS.return / HACK_MS.bounce;
  anim(run, card, [
    ...stealKeyframes(place, shift => T(shift * unit, 0), there, T(x, y, sEnd * 1.025), T(x, y, sEnd * 0.985), p),
    // It can't act: it greys for a moment, then goes home
    { offset: stolen + (back - stolen) * 0.25, transform: there, opacity: 1, filter: LIT(0.7, 0.2) },
    { offset: stolen + (back - stolen) * 0.8, transform: there, opacity: 1, filter: LIT(0.7, 0.2) },
    { offset: back, transform: there, opacity: 0.7, filter: CLEAR, easing: 'cubic-bezier(0.45, 0, 0.2, 1)' },
    { offset: 0.985, transform: T(0, 0, 1.02), opacity: 1, filter: CLEAR },
    { offset: 1, transform: T(0, 0, 1), opacity: 1, filter: CLEAR },
  ], at, total);
  liftCard(run, card, at + total);
  anim(run, hacker, [
    { filter: CLEAR }, { filter: CLEAR, offset: p(0.55) }, { filter: DIM, offset: p(1) },
    { filter: DIM, offset: back + 0.05 }, { filter: CLEAR },
  ], at, total);
  // Its slot shows the "Hacked" outline while it is away
  const slot = overlay(run, 'hack-fx-slot', heroBox, unit, at + total);
  show(run, slot, [...slotKeyframes(p), { opacity: 0.85, offset: back + 0.1 }, { opacity: 0, offset: 1 }], at, total);
}

/** The Hacker whose fall set System Failure off: the one that died in this event, on the other side from the killer. */
function fallenHacker(event: BattleEvent, killerKey: string): string | null {
  const killerSide = killerKey.split(':')[0];
  const fell = (event.targets ?? []).filter(t => t && t.died && t.key !== killerKey);
  const hit = fell.find(t => t.name === 'Hacker' && t.playerId !== killerSide) ?? fell.find(t => t.name === 'Hacker');
  if (hit) return hit.key;
  const left = (event.control ?? []).find(c => c && c.kind === 'return' && c.reason === 'hacker_fell' && c.hackerKey);
  if (left) return left.hackerKey;
  return fell.length === 1 ? fell[0].key : null;
}

/**
 * System Failure: a line of static from Hacker's fallen card to its killer, the killer flickers, its special
 * goes grey and struck through under a "SYSTEM FAILURE" stamp, and the "No special" badge pops in.
 * `still`: reduced motion, only the stamp, fading in and out.
 */
function playSystemFailure(run: Run, key: string, at: number, event: BattleEvent, still: boolean): void {
  const { f } = run;
  const total = HACK_MS.systemFailure * f;
  const killer = homeCardOf(key) ?? cardOf(key);
  const killerBox = box(killer);
  if (!killer || !killerBox) return;
  const unit = killerBox.width / 100;
  // A killer that died of it (Bomber, Mech) only gets the stamp
  const killerDown = (event.targets ?? []).some(t => t && t.key === key && t.died);
  const quiet = still || killerDown;
  const hit = quiet ? at : at + 320 * f;

  // The colours the special is printed in now, to hold until the static arrives
  const special = killer.querySelector<HTMLElement>('.card-special');
  const inkOf = (selector: string): string | null => {
    const el = special?.querySelector(selector);
    return el ? getComputedStyle(el).color : null;
  };
  const inks: [string, string | null][] = special && !special.classList.contains('special-lost')
    ? [['h4', inkOf('h4')], ['p:not(.special-lost-line)', inkOf('p')], ['.card-type-label', inkOf('.card-type-label')]]
    : [];

  if (!quiet) {
    const hackerBox = box(cardOf(fallenHacker(event, key)));
    if (hackerBox) {
      const made = drawLine(run, hackerBox, killerBox, unit, 'fail', at + 620 * f);
      if (made) {
        show(run, made.line, [{ opacity: 1 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], at, 560 * f);
        anim(run, made.beam, [{ clipPath: SHOWN(0, 0) }, { clipPath: SHOWN(0, 1) }], at, 300 * f, 'cubic-bezier(0.3, 0, 0.3, 1)');
        anim(run, made.beam, [{ clipPath: SHOWN(0, 1) }, { clipPath: SHOWN(0.96, 1) }], at + 320 * f, 260 * f, 'ease-in');
        anim(run, made.head, [{ transform: 'translateX(0)', opacity: 1 }, { transform: `translateX(${made.length.toFixed(1)}px)`, opacity: 1 }], at, 300 * f, 'cubic-bezier(0.3, 0, 0.3, 1)');
      }
    }
    // The killer's card flickers as its special is shut down
    anim(run, killer, [
      { transform: T(0, 0), filter: 'grayscale(0) brightness(1)' },
      { transform: T(-2.5 * unit, 0), filter: 'grayscale(1) brightness(1.7)', offset: 0.12 },
      { transform: T(2 * unit, 0), filter: 'grayscale(0.2) brightness(0.8)', offset: 0.26 },
      { transform: T(-1.5 * unit, 0), filter: 'grayscale(1) brightness(1.4)', offset: 0.42 },
      { transform: T(1 * unit, 0), filter: 'grayscale(0.4) brightness(0.9)', offset: 0.6 },
      { transform: T(0, 0), filter: 'grayscale(0.8) brightness(1.2)', offset: 0.78 },
      { transform: T(0, 0), filter: 'grayscale(0) brightness(1)' },
    ], hit, 380 * f, 'steps(7, end)');
    const noise = overlay(run, 'hack-fx-static', killerBox, unit, hit + 420 * f);
    show(run, noise, [{ opacity: 0.9 }, { opacity: 0.2 }, { opacity: 0.75 }, { opacity: 0.1 }, { opacity: 0.5 }, { opacity: 0 }], hit, 400 * f, 'steps(6, end)');
  }

  // The stamp, over the special's text (over the foot of the card where the text is not printed, as on a phone)
  const textBox = box(special);
  const stampAt = quiet ? hit : hit + 90 * f;
  const stampFor = Math.max(300 * f, at + total - stampAt);
  const onText = !!textBox && textBox.height > 6 * unit;
  const centre = onText && textBox
    ? { x: killerBox.cx, y: Math.min(textBox.cy, killerBox.bottom - 16 * unit) }
    : { x: killerBox.cx, y: killerBox.top + killerBox.height * 0.68 };
  const stamp = overlay(run, `hack-fx-stamp${onText ? '' : ' hack-fx-stamp--art'}`, { left: centre.x, top: centre.y }, unit, stampAt + stampFor);
  stamp.innerHTML = '<span>System<br>Failure</span>';
  const SET = 'translate(-50%, -50%) rotate(-7deg)';
  show(run, stamp, still
    ? [{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }]
    : [
        { opacity: 0, transform: `${SET} scale(1.9)` },
        { opacity: 1, transform: `${SET} scale(0.94)`, offset: 0.14 },
        { opacity: 1, transform: `${SET} scale(1)`, offset: 0.2 },
        { opacity: 1, transform: `${SET} scale(1)`, offset: 0.78 },
        { opacity: 0, transform: `${SET} scale(1.04)` },
      ], stampAt, stampFor, 'ease-out');
  if (still) return;

  // The new board: the special is already grey and struck through, and the badge is on. They are held back
  // until the static arrives; then the text flickers out and the badge pops.
  whenBoard(run, () => {
    const now = homeCardOf(key) ?? cardOf(key);
    const lost = now?.querySelector<HTMLElement>('.card-special.special-lost') ?? null;
    const badge = now?.querySelector<HTMLElement>('[data-badge="specialLost"]') ?? null;
    return lost || badge ? { lost, badge } : null;
  }, ({ lost, badge }) => {
    const wait = Math.max(1, hit - at);
    const textFor = wait + 260 * f;
    const w = wait / textFor;
    if (lost) {
      for (const [selector, ink] of inks) {
        if (!ink) continue;
        lost.querySelectorAll(selector).forEach(el => anim(run, el, [
          { color: ink, textDecorationColor: 'transparent', opacity: 1 },
          { color: ink, textDecorationColor: 'transparent', opacity: 1, offset: w },
          { color: ink, textDecorationColor: 'transparent', opacity: 0.3, offset: w + (1 - w) * 0.3 },
          { opacity: 1, offset: w + (1 - w) * 0.5 },
          { opacity: 0.5, offset: w + (1 - w) * 0.7 },
          { opacity: 1 },
        ], at, textFor));
      }
      anim(run, lost.querySelector('.special-lost-line'), [{ opacity: 0 }, { opacity: 0, offset: 0.75 }, { opacity: 1 }], at, wait + 420 * f);
    }
    const badgeFor = wait + 520 * f;
    anim(run, badge, [
      { opacity: 0, transform: 'scale(0)' },
      { opacity: 0, transform: 'scale(0)', offset: (wait + 160 * f) / badgeFor },
      { opacity: 1, transform: 'scale(1.35)', offset: (wait + 360 * f) / badgeFor },
      { opacity: 1, transform: 'scale(1)' },
    ], at, badgeFor, 'ease-out');
  });
}

/**
 * Plays an event's Hack parts: steal, miss and return in the order they happened, then System Failure.
 * Never throws and never locks input; with animations off it does nothing.
 */
export function playHackMotion(event: BattleEvent): void {
  try {
    const ops = hackOps(hackSteps(event));
    if (ops.length === 0) return;
    const mode = hackMotionMode();
    if (mode === 'off' || typeof document === 'undefined' || typeof performance === 'undefined') return;
    const f = speedFactor(getAnimSpeed());
    const run: Run = { t0: performance.now(), f };
    let at = 0;
    let failures = 0;
    // Cards on their way home in this event, and when each is back
    const home = new Map<string, number>();
    for (const op of ops) {
      try {
        if (op.kind === 'systemFailure') {
          const { key } = op;
          const still = mode === 'reduced';
          // After the killing blow has landed; a second one in the same event follows a beat later
          const start = (still ? 0 : HACK_MS.failureWait * f) + failures * 200 * f;
          failures++;
          const back = home.get(key);
          if (back !== undefined && !still) {
            // The killer is the stolen card, flying home: it is stamped once it is back in its slot
            const when = Math.max(start, back);
            later(run, () => playSystemFailure(run, key, when, event, false), when);
          } else {
            playSystemFailure(run, key, start, event, still);
          }
        } else if (mode === 'full') {
          if (op.kind === 'steal') { playSteal(run, op, at); at += HACK_MS.steal * f; }
          else if (op.kind === 'miss') { playMiss(run, op, at); at += HACK_MS.miss * f; }
          else if (op.kind === 'bounce') { playBounce(run, op, at); at += HACK_MS.bounce * f; home.set(op.heroKey, at); }
          else {
            const acted = op.reason === 'done' && event.actor?.key === op.heroKey;
            const hold = !acted ? 0 : (event.kind === 'attack' ? HACK_MS.lastAttack : HACK_MS.lastAbility) * f;
            playReturn(run, op, at, hold, event);
            at += hold + HACK_MS.return * f;
            home.set(op.heroKey, at);
          }
        }
      } catch { /* one piece failing must not stop the rest */ }
    }
  } catch { /* the board is right without the motion */ }
}
