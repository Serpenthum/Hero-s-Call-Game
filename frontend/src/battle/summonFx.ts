// Summons, as drawn in the battle (mock-up approved 2026-12-17):
//   A Turret is built      the Engineer's card lights blue, a stone base rises, the Turret drops onto it dark, its
//                          eye lights, and it flies into the Turrets badge.
//   The Turrets fire       at the Engineer's turn's end the badge lifts out of its corner, grows over the card, aims
//                          a dotted line at a hero and shoots, then aims again: one bolt and one number per Turret.
//   A Turret is given up   Protective Gear: the Turret jumps from the badge in front of the Engineer, takes the hit
//                          and breaks in two.
//   The Beast arrives      whistle rings, paw prints run up the card, the Beast's mark bounds in with a roar.
//   The Beast attacks      Beast Tamer points, the Beast badge flares and three claw cuts rake the target.
//   Elemental Strike       a totem pole stands up on the Shaman's card, a new head drops on top, and each head fires
//                          a bolt of its own element, bottom to top; each bolt shows its die and the dice join into
//                          the damage number.
//   The battle starts      every start-of-battle special plays, one hero after another (playOpeners).
// A critical hit is louder everywhere: thicker, brighter bolts with a ring each and a flaring pole for the Shaman; a
// second, crossing rake in gold for the Beast.
//
// Like battle/areaFx.ts, these only add throwaway elements to BattleFX's fixed layer and animate transform, opacity
// and filter with no lasting fill on the cards, so every card ends exactly as React drew it. BattleFX owns the
// timers (SummonCtx), so a press that hurries it hurries these. None of it plays under reduced motion.
import type { BattleEvent, BattleOpener } from '../battleAnimations';
import {
  TURRET_BOLT_MS,
  TURRET_DOWN_MS,
  TURRET_FIRE_AT_MS,
  TURRET_RISE_MS,
  TURRET_SHOT_GAP_MS,
  motionReduced,
  type AreaCtx
} from './areaFx';

export interface SummonCtx extends AreaCtx {
  shake: (el: HTMLElement, strong: boolean) => void;
  /** A glow around a card. `long`: its length, 1 = the usual 600 ms. */
  glow: (el: HTMLElement, rgb: string, long?: number) => void;
  /** A badge's picture as a large round mark with a buff's rim (1em = its width). */
  mark: (symbol: string, count?: string, rim?: 'buff' | 'debuff') => HTMLElement;
  /** The card now under this key (it may have been replaced). */
  live: (el: HTMLElement | null, key: string) => HTMLElement | null;
  /** Two halves of `make()`'s element fall apart (BattleFX shatter). */
  shatter: (make: () => HTMLElement, left: number, top: number, width: number, height: number, drop: number, ms: number) => void;
}

// ---- Timing at Normal speed (ms; times the speed factor) ----
const MARK_FLY_MS = 280;
// A Turret is built: the base is up, the Turret has dropped, its eye lights, it leaves for the badge
const TURRET_BASE_MS = 260;
const TURRET_DROP_AT = 240;
const TURRET_DROP_MS = 260;
const TURRET_EYE_AT = 640;
const TURRET_LEAVE_AT = 1060;
export const TURRET_BUILD_MS = TURRET_LEAVE_AT + MARK_FLY_MS * 0.85;
// The Beast arrives: paw prints from BEAST_PRINTS_AT, the mark bounds in at BEAST_IN_AT and roars when it lands
const BEAST_PRINTS_AT = 250;
const BEAST_PRINT_GAP = 130;
const BEAST_IN_AT = 800;
const BEAST_IN_MS = 320;
const BEAST_LEAVE_AT = 1320;
export const BEAST_ARRIVE_MS = BEAST_LEAVE_AT + MARK_FLY_MS * 0.85;
// The Beast attacks: the claws land here (the ability's impact)
export const BEAST_CLAW_MS = 380;
const BEAST_SECOND_RAKE_MS = 130;
// Elemental Strike: the new head drops, the first bolt leaves, the gap to each next one, a bolt's flight, and from
// the last bolt's arrival to the damage number. On a miss the impact (the dodge) is at SHAMAN_MISS_MS.
const SHAMAN_HEAD_AT = 300;
const SHAMAN_HEAD_MS = 240;
const SHAMAN_FIRST_BOLT_MS = 620;
const SHAMAN_BOLT_GAP_MS = 220;
const SHAMAN_BOLT_MS = 170;
const SHAMAN_JOIN_MS = 260;
const SHAMAN_MISS_MS = 720;
// A plain summon mark (a Totem outside Elemental Strike's own animation)
const PLAIN_HOLD_MS = 420;

const ELEMENTS = ['--totem-fire', '--totem-water', '--totem-bolt'];

const SVG = 'http://www.w3.org/2000/svg';
const mid = (r: { left: number; top: number; width: number; height: number }) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
const rgbOf = (hex: string) => {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16) || 0;
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
};
// The middle of a card's picture, where marks and impacts show
const artPoint = (card: HTMLElement) => {
  const art = (card.querySelector<HTMLElement>('.card-art') ?? card).getBoundingClientRect();
  return { x: art.left + art.width / 2, y: art.top + art.height * 0.42 };
};
// A card's badge of that kind, or the corner where it will be
const badgeBox = (card: HTMLElement, badgeKey: string) => {
  const badge = card.querySelector<HTMLElement>(`[data-badge="${badgeKey}"]`);
  if (badge) return badge.getBoundingClientRect();
  const c = card.getBoundingClientRect();
  const size = c.width * 0.12;
  return { left: c.right - c.width * 0.2, top: c.top + c.width * 0.04, width: size, height: size };
};
const svgUse = (href: string, viewBox: string) => {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', href);
  svg.appendChild(use);
  return svg;
};

// A ring that grows out of a point and fades
function ring(ctx: SummonCtx, cls: string, x: number, y: number, d: number, ms: number, to = 2.2, delay = 0, colour?: string) {
  const el = ctx.effect(`battle-fx-summon-ring ${cls}`, x - d / 2, y - d / 2, d, d, ms + delay + 50);
  if (colour) el?.style.setProperty('--el', colour);
  return el?.animate(
    [{ transform: 'scale(0.35)', opacity: 0 }, { transform: 'scale(0.55)', opacity: 1, offset: 0.12 }, { transform: `scale(${to})`, opacity: 0 }],
    { duration: ms, delay, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }
  );
}

// A mark in the layer, centred on (x, y)
function markAt(ctx: SummonCtx, mark: HTMLElement, x: number, y: number, size: number, ms: number) {
  const box = ctx.effect('battle-fx-mark-box', x - size / 2, y - size / 2, size, size, ms + 50);
  if (box) {
    box.style.fontSize = `${size}px`;
    box.appendChild(mark);
  }
  return box;
}

// The mark shrinks into the card's badge, which answers when it arrives
function flyToBadge(ctx: SummonCtx, box: HTMLElement, x: number, y: number, size: number, card: HTMLElement, key: string, badgeKey: string) {
  const { f } = ctx;
  const to = badgeBox(card, badgeKey);
  const dx = to.left + to.width / 2 - x;
  const dy = to.top + to.height / 2 - y;
  const end = `translate(${dx}px, ${dy}px) scale(${to.width / size})`;
  box.animate(
    [{ transform: 'translate(0, 0) scale(1)', opacity: 1 }, { transform: end, opacity: 1, offset: 0.85 }, { transform: end, opacity: 0 }],
    { duration: MARK_FLY_MS * f, easing: 'cubic-bezier(.5,0,.3,1)', fill: 'both' }
  );
  ctx.later(() => {
    ctx.live(card, key)?.querySelector<HTMLElement>(`[data-badge="${badgeKey}"]`)?.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.5)', offset: 0.35 }, { transform: 'scale(1)' }],
      { duration: 320 * f, easing: 'ease-out' }
    );
  }, MARK_FLY_MS * 0.85 * f);
}

// ---- A Turret is built ----
export function playTurretBuilt(ctx: SummonCtx, card: HTMLElement, key: string, count: number) {
  const { f } = ctx;
  const core = ctx.token('--badge-core');
  const c = card.getBoundingClientRect();
  const at = artPoint(card);
  const size = c.width * 0.5;
  ctx.glow(card, rgbOf(core), 1.6);
  // The stone base comes up out of the card
  ctx.effect('battle-fx-turret-base', at.x - size * 0.46, at.y + size * 0.36, size * 0.92, size * 0.2, TURRET_LEAVE_AT * f)?.animate(
    [
      { transform: `translateY(${size * 0.5}px) scaleX(0.6)`, opacity: 0, offset: 0 },
      { transform: 'translateY(0) scaleX(1)', opacity: 1, offset: TURRET_BASE_MS / TURRET_LEAVE_AT },
      { transform: 'translateY(0) scaleX(1)', opacity: 1, offset: 0.9 },
      { transform: 'translateY(0) scaleX(0.7)', opacity: 0, offset: 1 }
    ],
    { duration: TURRET_LEAVE_AT * f, easing: 'ease-out', fill: 'both' }
  );
  ctx.burst(at.x, at.y + size * 0.45, [ctx.token('--badge-stone'), ctx.token('--badge-stone-shade')], 8, { speed: 90, gravity: 320, up: true, life: 0.5 });

  const total = (TURRET_LEAVE_AT + MARK_FLY_MS) * f;
  const mark = ctx.mark('i-golem', String(count));
  const box = markAt(ctx, mark, at.x, at.y, size, total);
  if (!box) return;
  // It drops onto the base, dark, and sits
  const dropEnd = (TURRET_DROP_AT + TURRET_DROP_MS) / TURRET_LEAVE_AT;
  box.animate(
    [
      { transform: `translateY(${-size * 1.3}px) scale(0.85)`, opacity: 0, offset: 0 },
      { transform: `translateY(${-size * 1.3}px) scale(0.85)`, opacity: 0, offset: TURRET_DROP_AT / TURRET_LEAVE_AT, easing: 'cubic-bezier(.6,0,.9,.5)' },
      { transform: 'translateY(0) scale(1.08, 0.9)', opacity: 1, offset: dropEnd },
      { transform: 'translateY(0) scale(1)', opacity: 1, offset: dropEnd + 0.07 },
      { transform: 'translateY(0) scale(1)', opacity: 1, offset: 1 }
    ],
    { duration: TURRET_LEAVE_AT * f, fill: 'both' }
  );
  const eye = TURRET_EYE_AT / TURRET_LEAVE_AT;
  mark.animate(
    [
      { filter: 'grayscale(1) brightness(0.55)', offset: 0 },
      { filter: 'grayscale(1) brightness(0.55)', offset: eye },
      { filter: 'grayscale(0) brightness(2.1)', offset: eye + 0.08 },
      { filter: 'grayscale(0) brightness(1)', offset: Math.min(1, eye + 0.24) },
      { filter: 'grayscale(0) brightness(1)', offset: 1 }
    ],
    { duration: TURRET_LEAVE_AT * f, fill: 'both' }
  );
  ctx.later(() => ctx.live(card, key) && ctx.shake(ctx.live(card, key) as HTMLElement, false), (TURRET_DROP_AT + TURRET_DROP_MS) * f);
  // The eye lights
  ctx.later(() => {
    ring(ctx, 'battle-fx-summon-ring--core', at.x, at.y, size * 0.9, 520 * f);
    ctx.burst(at.x, at.y, [core, ctx.token('--badge-core-hot')], 14, { speed: 200, gravity: 0, life: 0.5 });
  }, TURRET_EYE_AT * f);
  ctx.later(() => {
    const now = ctx.live(card, key);
    if (now) flyToBadge(ctx, box, at.x, at.y, size, now, key, 'turrets');
  }, TURRET_LEAVE_AT * f);
}

// ---- The Turrets fire ----
export interface TurretShot {
  /** The card shot at; null when it is no longer on the page (the shot is then skipped, its number still lands). */
  el: HTMLElement | null;
  lost: number;
}
/**
 * The volley, one shot per Turret. Shot `i` leaves at turretShotMs(i) and arrives at turretHitMs(i) (battle/areaFx.ts),
 * where BattleFX slams its number.
 */
export function playTurrets(ctx: SummonCtx, source: HTMLElement, shots: TurretShot[]) {
  const { f } = ctx;
  const core = ctx.token('--badge-core');
  const hot = ctx.token('--badge-core-hot');
  const c = source.getBoundingClientRect();
  const badge = source.querySelector<HTMLElement>('[data-badge="turrets"]');
  const from = badgeBox(source, 'turrets');
  const size = c.width * 0.44;
  const up = { x: c.left + c.width / 2, y: c.top + c.height * 0.3 };
  const fireEnd = TURRET_RISE_MS + shots.length * TURRET_SHOT_GAP_MS;
  const total = (fireEnd + TURRET_DOWN_MS) * f;
  // The badge itself is out of its corner for the volley
  badge?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.96 }, { opacity: 1 }], { duration: total });
  const mark = ctx.mark('i-golem', badge?.querySelector('.badge-count')?.textContent ?? String(shots.length));
  const box = markAt(ctx, mark, up.x, up.y, size, total);
  if (!box) return;
  const home = `translate(${from.left + from.width / 2 - up.x}px, ${from.top + from.height / 2 - up.y}px) scale(${from.width / size})`;
  box.animate(
    [{ transform: home }, { transform: 'translate(0, 0) scale(1.12)', offset: 0.75 }, { transform: 'translate(0, 0) scale(1)' }],
    { duration: TURRET_RISE_MS * 0.9 * f, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }
  );
  let lean = 0;
  shots.forEach((shot, i) => {
    const aimAt = TURRET_RISE_MS + i * TURRET_SHOT_GAP_MS;
    ctx.later(() => {
      const target = shot.el && shot.el.isConnected ? shot.el : null;
      if (!target) return;
      const q = artPoint(target);
      const length = Math.hypot(q.x - up.x, q.y - up.y) || 1;
      const ux = (q.x - up.x) / length;
      const uy = (q.y - up.y) / length;
      const angle = Math.atan2(q.y - up.y, q.x - up.x);
      const turn = `rotate(${angle}rad)`;
      // It leans toward the hero it aims at
      const next = Math.max(-16, Math.min(16, ux * 20));
      mark.animate([{ transform: `rotate(${lean}deg)` }, { transform: `rotate(${next}deg)` }], { duration: 140 * f, easing: 'ease-out', fill: 'forwards' });
      lean = next;
      // The dotted aiming line runs out to the hero
      const aimMs = (TURRET_FIRE_AT_MS + TURRET_BOLT_MS + 120) * f;
      ctx.effect('battle-fx-turret-aim', up.x, up.y - 2, length, 4, aimMs + 50)?.animate(
        [
          { transform: turn, clipPath: 'inset(0 100% 0 0)', opacity: 1, offset: 0 },
          { transform: turn, clipPath: 'inset(0 0% 0 0)', opacity: 1, offset: 0.4 },
          { transform: turn, clipPath: 'inset(0 0% 0 0)', opacity: 1, offset: 0.75 },
          { transform: turn, clipPath: 'inset(0 0% 0 0)', opacity: 0, offset: 1 }
        ],
        { duration: aimMs, easing: 'ease-out', fill: 'both' }
      );
      // The shot: a kick back, a flash at the muzzle, the bolt
      ctx.later(() => {
        const kick = size * 0.16;
        box.animate(
          [
            { transform: 'translate(0, 0) scale(1)' },
            { transform: `translate(${-ux * kick}px, ${-uy * kick}px) scale(1.08)`, offset: 0.25 },
            { transform: 'translate(0, 0) scale(1)' }
          ],
          { duration: 200 * f, easing: 'ease-out' }
        );
        ctx.burst(up.x + ux * size * 0.45, up.y + uy * size * 0.45, [hot, core], 7, { speed: 220, gravity: 0, life: 0.25, angle, spread: 0.7 });
        const bolt = c.width * 0.34;
        const thick = Math.max(5, c.width * 0.045);
        ctx.effect('battle-fx-turret-bolt', up.x, up.y - thick / 2, bolt, thick, TURRET_BOLT_MS * f + 40)?.animate(
          [{ transform: `${turn} translateX(${size * 0.3}px)`, opacity: 1 }, { transform: `${turn} translateX(${Math.max(0, length - bolt)}px)`, opacity: 1 }],
          { duration: TURRET_BOLT_MS * f, easing: 'linear', fill: 'both' }
        );
      }, TURRET_FIRE_AT_MS * f);
      // It lands
      ctx.later(() => {
        const now = target.isConnected ? target : null;
        if (!now) return;
        const p = artPoint(now);
        ring(ctx, 'battle-fx-summon-ring--core', p.x, p.y, c.width * 0.4, 380 * f, 1.9);
        ctx.burst(p.x, p.y, [core, hot], 12, { speed: 230, life: 0.45 });
        if (shot.lost > 0) ctx.shake(now, false);
      }, (TURRET_FIRE_AT_MS + TURRET_BOLT_MS) * f);
    }, aimAt * f);
  });
  // Back into its corner
  ctx.later(() => {
    mark.animate([{ transform: `rotate(${lean}deg)` }, { transform: 'rotate(0deg)' }], { duration: 120 * f, fill: 'forwards' });
    box.animate(
      [{ transform: 'translate(0, 0) scale(1)', opacity: 1 }, { transform: home, opacity: 1, offset: 0.9 }, { transform: home, opacity: 0 }],
      { duration: TURRET_DOWN_MS * f, easing: 'cubic-bezier(.5,0,.3,1)', fill: 'both' }
    );
  }, fireEnd * f);
}

// ---- A Turret is given up (Protective Gear) ----
// The Turret jumps out of the badge in front of the Engineer; `breakMs` from now (already times f) the hit lands on
// it and it breaks in two. No number: the Engineer lost nothing.
export function playTurretSacrifice(ctx: SummonCtx, card: HTMLElement, key: string, breakMs: number) {
  const { f } = ctx;
  const core = ctx.token('--badge-core');
  const c = card.getBoundingClientRect();
  const from = badgeBox(card, 'turrets');
  const at = artPoint(card);
  const size = c.width * 0.46;
  const box = markAt(ctx, ctx.mark('i-golem'), at.x, at.y, size, breakMs);
  const home = `translate(${from.left + from.width / 2 - at.x}px, ${from.top + from.height / 2 - at.y}px) scale(${from.width / size})`;
  box?.animate(
    [{ transform: home }, { transform: `translate(0, ${-size * 0.12}px) scale(1.15)`, offset: 0.7 }, { transform: 'translate(0, 0) scale(1)' }],
    { duration: Math.min(breakMs, 200 * f), easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }
  );
  ctx.later(() => {
    box?.remove();
    const now = ctx.live(card, key);
    if (!now) return;
    ring(ctx, 'battle-fx-summon-ring--core', at.x, at.y, size, 460 * f, 2.2);
    ctx.burst(at.x, at.y, [core, ctx.token('--badge-core-hot'), ctx.token('--badge-stone')], 22, { speed: 250, gravity: 380, life: 0.7 });
    const copy = () => {
      const twin = ctx.mark('i-golem');
      twin.style.fontSize = `${size}px`;
      return twin;
    };
    ctx.shatter(copy, at.x - size / 2, at.y - size / 2, size, size, size * 1.4, 620 * f);
  }, breakMs);
}

// ---- The Beast arrives ----
export function playBeastArrives(ctx: SummonCtx, card: HTMLElement, key: string) {
  const { f } = ctx;
  const claw = ctx.token('--beast-claw');
  const c = card.getBoundingClientRect();
  const at = artPoint(card);
  const size = c.width * 0.54;
  ctx.glow(card, rgbOf(claw), 1.6);
  // The whistle: three rings from the top of the card
  [0, 120, 240].forEach(delay => ring(ctx, 'battle-fx-summon-ring--beast', c.left + c.width / 2, c.top + c.height * 0.18, c.width * 0.36, 520 * f, 2.6, delay * f));
  // Paw prints run up the card
  const print = c.width * 0.2;
  [0.84, 0.68, 0.52, 0.36].forEach((share, i) => {
    const side = i % 2 === 0 ? -1 : 1;
    const x = c.left + c.width / 2 + side * c.width * 0.15;
    const y = c.top + c.height * share;
    const el = ctx.effect('battle-fx-pawprint', x - print / 2, y - print / 2, print, print, (BEAST_PRINTS_AT + i * BEAST_PRINT_GAP + 720) * f);
    if (!el) return;
    el.appendChild(svgUse('#i-paw', '0 0 32 32'));
    const turn = `rotate(${side * 14}deg)`;
    el.animate(
      [
        { transform: `${turn} scale(1.7)`, opacity: 0 },
        { transform: `${turn} scale(0.92)`, opacity: 1, offset: 0.14 },
        { transform: `${turn} scale(1)`, opacity: 1, offset: 0.6 },
        { transform: `${turn} scale(1)`, opacity: 0 }
      ],
      { duration: 700 * f, delay: (BEAST_PRINTS_AT + i * BEAST_PRINT_GAP) * f, easing: 'ease-out', fill: 'both' }
    );
  });
  // The Beast bounds in from the side and lands with a roar
  const total = (BEAST_LEAVE_AT + MARK_FLY_MS) * f;
  const box = markAt(ctx, ctx.mark('i-paw'), at.x, at.y, size, total);
  if (!box) return;
  const inFrom = BEAST_IN_AT / BEAST_LEAVE_AT;
  const inTo = (BEAST_IN_AT + BEAST_IN_MS) / BEAST_LEAVE_AT;
  box.animate(
    [
      { transform: `translate(${-c.width}px, ${size * 0.2}px) scale(0.5) rotate(-24deg)`, opacity: 0, offset: 0 },
      { transform: `translate(${-c.width}px, ${size * 0.2}px) scale(0.5) rotate(-24deg)`, opacity: 0, offset: inFrom },
      { transform: `translate(${-c.width * 0.4}px, ${-size * 0.55}px) scale(0.9) rotate(-10deg)`, opacity: 1, offset: inFrom + (inTo - inFrom) * 0.55 },
      { transform: 'translate(0, 0) scale(1.28) rotate(4deg)', opacity: 1, offset: inTo },
      { transform: 'translate(0, 0) scale(1) rotate(0deg)', opacity: 1, offset: Math.min(1, inTo + 0.09) },
      { transform: 'translate(0, 0) scale(1) rotate(0deg)', opacity: 1, offset: 1 }
    ],
    { duration: BEAST_LEAVE_AT * f, fill: 'both' }
  );
  ctx.later(() => {
    const now = ctx.live(card, key);
    if (!now) return;
    ctx.shake(now, false);
    ring(ctx, 'battle-fx-summon-ring--beast battle-fx-summon-ring--thick', at.x, at.y, size, 520 * f, 2.6);
    ring(ctx, 'battle-fx-summon-ring--beast', at.x, at.y, size, 520 * f, 3.2, 90 * f);
    ctx.burst(at.x, at.y, [claw, ctx.token('--beast-claw-hi')], 18, { speed: 240, life: 0.6 });
  }, (BEAST_IN_AT + BEAST_IN_MS) * f);
  ctx.later(() => {
    const now = ctx.live(card, key);
    if (now) flyToBadge(ctx, box, at.x, at.y, size, now, key, 'beast');
  }, BEAST_LEAVE_AT * f);
}

// ---- The Beast attacks ----
// One rake: three cuts across the card, drawn from one end to the other
function rake(ctx: SummonCtx, target: HTMLElement, degrees: number, cls: string, long: number) {
  const { f } = ctx;
  const c = target.getBoundingClientRect();
  const at = artPoint(target);
  const length = c.width * long;
  const group = ctx.effect(`battle-fx-claws ${cls}`, at.x - length / 2, at.y - length / 2, length, length, 560 * f);
  if (!group) return;
  group.style.transform = `rotate(${degrees}deg)`;
  [-1, 0, 1].forEach((row, i) => {
    const cut = document.createElement('i');
    cut.style.top = `${50 + row * 17}%`;
    cut.style.height = `${Math.max(5, c.width * (row === 0 ? 0.075 : 0.06))}px`;
    group.appendChild(cut);
    cut.animate(
      [
        { clipPath: 'inset(-60% 100% -60% 0)', opacity: 1, offset: 0 },
        { clipPath: 'inset(-60% 0% -60% 0)', opacity: 1, offset: 0.22 },
        { clipPath: 'inset(-60% 0% -60% 0)', opacity: 1, offset: 0.55 },
        { clipPath: 'inset(-60% 0% -60% 0)', opacity: 0, offset: 1 }
      ],
      { duration: 480 * f, delay: i * 35 * f, easing: 'ease-out', fill: 'both' }
    );
  });
}

/** Beast Tamer's command: it points, the Beast badge flares, and the claws land at BEAST_CLAW_MS. */
export function playBeastAttack(ctx: SummonCtx, tamer: HTMLElement, target: HTMLElement, targetKey: string, hit: boolean, crit: boolean) {
  const { f } = ctx;
  const claw = ctx.token('--beast-claw');
  const hi = ctx.token('--beast-claw-hi');
  const a = mid(tamer.getBoundingClientRect());
  const b = mid(target.getBoundingClientRect());
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  tamer.animate(
    [
      { transform: 'translate(0, 0) scale(1)' },
      { transform: `translate(${dx * 0.13}px, ${dy * 0.13}px) scale(1.05)`, offset: 0.4 },
      { transform: `translate(${dx * 0.1}px, ${dy * 0.1}px) scale(1.04)`, offset: 0.7 },
      { transform: 'translate(0, 0) scale(1)' }
    ],
    { duration: 420 * f, easing: 'ease-out' }
  );
  const badge = tamer.querySelector<HTMLElement>('[data-badge="beast"]');
  if (badge) {
    const r = mid(badge.getBoundingClientRect());
    badge.animate(
      [{ transform: 'scale(1)' }, { transform: `scale(${crit ? 2.3 : 1.8})`, offset: 0.4 }, { transform: 'scale(1)' }],
      { duration: 380 * f, delay: 60 * f, easing: 'ease-out' }
    );
    ring(ctx, 'battle-fx-summon-ring--beast', r.x, r.y, badge.getBoundingClientRect().width * 1.3, 420 * f, crit ? 3.4 : 2.6, 60 * f);
  }
  // The Beast is a streak from the tamer to its prey
  const length = Math.hypot(dx, dy) || 1;
  const thick = Math.max(6, tamer.getBoundingClientRect().width * (crit ? 0.1 : 0.06));
  const turn = `rotate(${Math.atan2(dy, dx)}rad)`;
  ctx.effect(`battle-fx-beast-streak${crit ? ' crit' : ''}`, a.x, a.y - thick / 2, length, thick, BEAST_CLAW_MS * f + 200 * f)?.animate(
    [
      { transform: turn, clipPath: 'inset(0 100% 0 0)', opacity: 0, offset: 0 },
      { transform: turn, clipPath: 'inset(0 100% 0 0)', opacity: 1, offset: 0.4 },
      { transform: turn, clipPath: 'inset(0 0% 0 60%)', opacity: 1, offset: 0.72 },
      { transform: turn, clipPath: 'inset(0 0% 0 100%)', opacity: 0, offset: 1 }
    ],
    { duration: (BEAST_CLAW_MS + 150) * f, easing: 'ease-in', fill: 'both' }
  );
  ctx.later(() => {
    const now = ctx.live(target, targetKey);
    if (!now) return;
    const p = artPoint(now);
    rake(ctx, now, -38, hit ? '' : 'miss', crit ? 1.15 : 0.9);
    if (!hit) return;
    ctx.burst(p.x, p.y, [claw, hi], crit ? 26 : 14, { speed: crit ? 320 : 240, life: 0.5 });
    if (!crit) return;
    // A critical: the Beast rakes again across the first cuts, in gold
    ring(ctx, 'battle-fx-summon-ring--crit battle-fx-summon-ring--thick', p.x, p.y, now.getBoundingClientRect().width * 0.6, 560 * f, 2.8);
    ctx.later(() => {
      const again = ctx.live(now, targetKey);
      if (!again) return;
      rake(ctx, again, 38, 'crit', 1.15);
      ctx.shake(again, true);
      const q = artPoint(again);
      ctx.burst(q.x, q.y, [ctx.token('--num-crit'), hi], 26, { speed: 340, life: 0.6 });
    }, BEAST_SECOND_RAKE_MS * f);
  }, BEAST_CLAW_MS * f);
}

// ---- Shaman's Elemental Strike ----
export interface ShamanStrike {
  /** Totems on the pole once the new one is on it. */
  heads: number;
  /** A new Totem was added by this strike (none when Shaman already has all three). */
  added: boolean;
}
/** The Shaman's own Elemental Strike (one ordered by Chrono Shift too, as the Shaman's own event: battle/chronoFx.ts), when its Totems are known. */
export function shamanStrike(ev: BattleEvent | null | undefined): ShamanStrike | null {
  if (!ev || ev.kind !== 'ability' || ev.abilityName !== 'Elemental Strike' || ev.variant || ev.commands?.length || !ev.actor) return null;
  const totem = (ev.summons ?? []).find(s => s.kind === 'totem' && s.key === ev.actor?.key);
  const heads = totem?.count ?? ev.totemDice?.length ?? 0;
  if (heads < 1) return null;
  return { heads: Math.min(heads, 3), added: !!totem };
}

/**
 * When this ability's impact is (the numbers, the dodge, the sound), in ms at Normal speed, for the two abilities
 * this module times itself: Elemental Strike (when the last bolt has landed and the dice have joined) and the
 * Beast's attack (when the claws land). null for every other event, and when nothing is drawn.
 */
export function summonImpactMs(ev: BattleEvent | null | undefined, drawn = true): number | null {
  if (!ev || !drawn || motionReduced()) return null;
  const strike = shamanStrike(ev);
  if (strike) return ev.hit ? SHAMAN_FIRST_BOLT_MS + (strike.heads - 1) * SHAMAN_BOLT_GAP_MS + SHAMAN_BOLT_MS + SHAMAN_JOIN_MS : SHAMAN_MISS_MS;
  if (ev.kind === 'ability' && ev.variant === 'beast_attack') return BEAST_CLAW_MS;
  return null;
}

/**
 * The pole stands up on the Shaman's card, the new head drops on, and on a hit every head fires at `target`. `dice`:
 * what each Totem rolled, bottom first. Ends at summonImpactMs, where BattleFX slams the total.
 */
export function playShamanStrike(
  ctx: SummonCtx, shaman: HTMLElement, target: HTMLElement | null, targetKey: string | null,
  strike: ShamanStrike, dice: number[], hit: boolean, crit: boolean
) {
  const { f } = ctx;
  const brass = ctx.token('--brass-hi');
  const gold = ctx.token('--num-crit');
  const c = shaman.getBoundingClientRect();
  const n = strike.heads;
  const headW = c.width * 0.34;
  const headH = headW * 0.76;
  // Beside the Shaman, on the picture's right half, clear of the stat gems
  const x = c.left + c.width * 0.68 - headW / 2;
  const foot = c.top + c.height * 0.58;
  const impact = hit ? SHAMAN_FIRST_BOLT_MS + (n - 1) * SHAMAN_BOLT_GAP_MS + SHAMAN_BOLT_MS + SHAMAN_JOIN_MS : SHAMAN_MISS_MS;
  const total = (impact + 420) * f;
  ctx.glow(shaman, rgbOf(crit ? gold : brass), 1.6);
  if (crit) {
    shaman.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.07)', offset: 0.2 }, { transform: 'scale(1.05)', offset: 0.85 }, { transform: 'scale(1)' }],
      { duration: impact * f, easing: 'ease-out' }
    );
  }

  // The pole: the heads it already had come up together, the new one drops on top
  const heads: (HTMLElement | null)[] = [];
  for (let i = 0; i < n; i++) {
    const fresh = strike.added && i === n - 1;
    const head = ctx.effect('battle-fx-totem-head', x, foot - (i + 1) * headH, headW, headH, total);
    heads.push(head);
    if (!head) continue;
    head.appendChild(svgUse('#badge-totem-head', '0 0 11 8.2'));
    if (fresh) {
      const land = (SHAMAN_HEAD_AT + SHAMAN_HEAD_MS) * f;
      head.animate(
        [
          { transform: `translateY(${-headH * 3.2}px) rotate(-8deg)`, opacity: 0, offset: 0 },
          { transform: `translateY(${-headH * 3.2}px) rotate(-8deg)`, opacity: 0, offset: SHAMAN_HEAD_AT / (SHAMAN_HEAD_AT + SHAMAN_HEAD_MS + 90), easing: 'cubic-bezier(.6,0,.9,.5)' },
          { transform: 'translateY(0) scale(1.12, 0.8)', opacity: 1, offset: (SHAMAN_HEAD_AT + SHAMAN_HEAD_MS) / (SHAMAN_HEAD_AT + SHAMAN_HEAD_MS + 90) },
          { transform: 'translateY(0) scale(1)', opacity: 1, offset: 1 }
        ],
        { duration: land + 90 * f, fill: 'both' }
      );
      ctx.later(() => {
        ctx.burst(x + headW / 2, foot - (n - 1) * headH, [brass, ctx.token('--brass')], 10, { speed: 150, gravity: 300, life: 0.4 });
        const now = shaman.isConnected ? shaman : null;
        if (now) ctx.shake(now, false);
      }, land);
    } else {
      head.animate(
        [{ transform: `translateY(${headH * 1.4}px) scale(0.8)`, opacity: 0 }, { transform: 'translateY(0) scale(1)', opacity: 1 }],
        { duration: 240 * f, delay: i * 50 * f, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }
      );
    }
  }
  // The pole goes back into the card once the strike is over
  ctx.later(() => {
    heads.forEach((head, i) => head?.animate(
      [{ transform: 'translateY(0) scale(1)', opacity: 1 }, { transform: `translateY(${headH * 0.8}px) scale(0.85)`, opacity: 0 }],
      { duration: 260 * f, delay: (n - 1 - i) * 40 * f, easing: 'ease-in', fill: 'both' }
    ));
  }, (impact + 100) * f);

  if (!hit || !target || !targetKey) return;
  const t = target.getBoundingClientRect();
  const aim = artPoint(target);
  const chip = t.width * 0.2;
  // Each die shows in a row over the target's picture, in its Totem's colour
  const chips: { el: HTMLElement; dx: number; dy: number }[] = [];
  heads.forEach((head, i) => {
    const colour = ctx.token(ELEMENTS[i % ELEMENTS.length]);
    const leave = (SHAMAN_FIRST_BOLT_MS + i * SHAMAN_BOLT_GAP_MS) * f;
    const cx = aim.x + t.width * 0.09 + (i - (n - 1) / 2) * chip * 1.15;
    const cy = aim.y - t.width * 0.3;
    ctx.later(() => {
      // The head lights and fires
      const from = { x: x + headW / 2, y: foot - (i + 0.5) * headH };
      head?.animate(
        [
          { filter: 'brightness(1)' },
          { filter: `brightness(${crit ? 3 : 2.2}) drop-shadow(0 0 ${headW * 0.3}px ${colour})`, offset: 0.25 },
          { filter: `brightness(1.25) drop-shadow(0 0 ${headW * 0.12}px ${colour})` }
        ],
        { duration: 380 * f, easing: 'ease-out', fill: 'forwards' }
      );
      const glow = headW * 1.5;
      const halo = ctx.effect('battle-fx-totem-halo', from.x - glow / 2, from.y - glow / 2, glow, glow, 420 * f);
      halo?.style.setProperty('--el', colour);
      halo?.animate([{ transform: 'scale(0.4)', opacity: 1 }, { transform: `scale(${crit ? 1.9 : 1.3})`, opacity: 0 }], { duration: 400 * f, easing: 'ease-out', fill: 'both' });
      const length = Math.hypot(cx - from.x, cy - from.y) || 1;
      const thick = Math.max(5, c.width * (crit ? 0.085 : 0.045));
      const turn = `rotate(${Math.atan2(cy - from.y, cx - from.x)}rad)`;
      const bolt = ctx.effect(`battle-fx-totem-bolt${crit ? ' crit' : ''}`, from.x, from.y - thick / 2, length, thick, (SHAMAN_BOLT_MS + 280) * f);
      bolt?.style.setProperty('--el', colour);
      const reach = SHAMAN_BOLT_MS / (SHAMAN_BOLT_MS + 260);
      bolt?.animate(
        [
          { transform: `${turn} scaleX(0)`, opacity: 1, offset: 0 },
          { transform: `${turn} scaleX(1)`, opacity: 1, offset: reach },
          { transform: `${turn} scaleX(1) scaleY(0.2)`, opacity: 0, offset: 1 }
        ],
        { duration: (SHAMAN_BOLT_MS + 260) * f, easing: 'ease-out', fill: 'both' }
      );
    }, leave);
    // It lands: a spark of its colour, a jolt, and its die
    ctx.later(() => {
      const now = ctx.live(target, targetKey);
      if (!now) return;
      ctx.burst(cx, cy, [colour, ctx.token('--card-white')], crit ? 18 : 10, { speed: crit ? 280 : 190, life: 0.45 });
      if (crit) {
        ring(ctx, 'battle-fx-summon-ring--element', cx, cy, chip * 1.6, 420 * f, 2.6, 0, colour);
      }
      now.animate(
        [{ transform: 'translate(0, 0)' }, { transform: `translate(${(i % 2 ? -1 : 1) * (crit ? 6 : 3)}px, ${crit ? 3 : 2}px)`, offset: 0.4 }, { transform: 'translate(0, 0)' }],
        { duration: 150 * f }
      );
      if (dice[i] === undefined) return;
      const el = ctx.effect('battle-fx-totem-die', cx - chip / 2, cy - chip / 2, chip, chip, (impact - SHAMAN_FIRST_BOLT_MS) * f + 300 * f);
      if (!el) return;
      el.textContent = String(dice[i]);
      el.style.fontSize = `${chip * 0.66}px`;
      el.style.setProperty('--el', colour);
      el.animate(
        [{ transform: 'scale(0.2) rotate(-30deg)', opacity: 0 }, { transform: `scale(${crit ? 1.5 : 1.3}) rotate(6deg)`, opacity: 1, offset: 0.6 }, { transform: 'scale(1) rotate(0deg)', opacity: 1 }],
        { duration: 160 * f, easing: 'ease-out', fill: 'both' }
      );
      chips.push({ el, dx: aim.x - cx, dy: aim.y - cy });
    }, leave + SHAMAN_BOLT_MS * f);
  });
  // The dice run together into the place where the total slams
  const joinAt = (impact - SHAMAN_JOIN_MS + 90) * f;
  ctx.later(() => {
    chips.forEach(({ el, dx, dy }) => el.animate(
      [{ transform: 'translate(0, 0) scale(1)', opacity: 1 }, { transform: `translate(${dx}px, ${dy}px) scale(0.5)`, opacity: 1, offset: 0.85 }, { transform: `translate(${dx}px, ${dy}px) scale(0.3)`, opacity: 0 }],
      { duration: (SHAMAN_JOIN_MS - 90) * f, easing: 'cubic-bezier(.5,0,.8,.4)', fill: 'forwards' }
    ));
  }, joinAt);
  if (crit) {
    ctx.later(() => {
      const now = ctx.live(target, targetKey);
      if (!now) return;
      const p = artPoint(now);
      ring(ctx, 'battle-fx-summon-ring--crit battle-fx-summon-ring--thick', p.x, p.y, t.width * 0.7, 620 * f, 3);
      ELEMENTS.slice(0, n).forEach(name => ctx.burst(p.x, p.y, [ctx.token(name), gold], 14, { speed: 340, life: 0.7 }));
    }, impact * f);
  }
}

// ---- A summon with no animation of its own (a Totem added outside Elemental Strike's own picture) ----
export function playSummonMark(ctx: SummonCtx, card: HTMLElement, key: string, symbol: string, badgeKey: string) {
  const { f } = ctx;
  const c = card.getBoundingClientRect();
  const at = artPoint(card);
  const size = c.width * 0.5;
  const box = markAt(ctx, ctx.mark(symbol), at.x, at.y, size, (PLAIN_HOLD_MS + MARK_FLY_MS) * f);
  if (!box) return;
  box.animate(
    [{ transform: 'scale(0.3)', opacity: 0 }, { transform: 'scale(1.14)', opacity: 1, offset: 0.6 }, { transform: 'scale(1)', opacity: 1 }],
    { duration: 180 * f, easing: 'ease-out', fill: 'both' }
  );
  ctx.later(() => {
    const now = ctx.live(card, key);
    if (now) flyToBadge(ctx, box, at.x, at.y, size, now, key, badgeKey);
  }, PLAIN_HOLD_MS * f);
}
export const PLAIN_SUMMON_MS = PLAIN_HOLD_MS + MARK_FLY_MS * 0.85;

// ---- The battle starts ----
/** How long each start-of-battle special takes when `count` of them play (ms at Normal): quicker when there are many. */
export const openerStepMs = (count: number) => (count <= 2 ? 1200 : count <= 4 ? 800 : 500);

const GEM_MARK: Record<string, string> = { defense: 'i-ashield', accuracy: 'i-mark', attack: 'i-blows' };

/**
 * Plays the start-of-battle specials in the order given, one hero at a time. Each: its hero's card flares and a wave
 * goes out, the changed stat's mark pops on every card it touches and shrinks into that stat's gem, which bumps and
 * shows the change. The gems count up as each lands: until its turn a gem shows the value it had before (a cover in
 * the layer over the real number, only where that number is plain). Returns the whole length in ms (times f).
 */
export function playOpeners(ctx: SummonCtx, openers: BattleOpener[], find: (key: string) => HTMLElement | null): number {
  const { f } = ctx;
  const step = openerStepMs(openers.length) * f;
  const total = openers.length * step;
  // The covers: each gem a later special changes shows its earlier value until then
  interface Cover { el: HTMLElement; value: number; left: number; hide: Animation | null }
  const covers = new Map<string, Cover>();
  openers.forEach(opener => {
    if (!opener.gem || !opener.delta) return;
    opener.targets.forEach(key => {
      const id = `${key}|${opener.gem}`;
      const known = covers.get(id);
      if (known) { known.value -= opener.delta as number; known.left += 1; return; }
      const value = find(key)?.querySelector<HTMLElement>(`.card-gem-${opener.gem} .card-gem-value`);
      const text = value?.textContent?.trim() ?? '';
      if (!value || !/^\d+$/.test(text)) return;
      const r = value.getBoundingClientRect();
      const el = ctx.effect('battle-fx-gem-cover', r.left, r.top, r.width, r.height, total + 400);
      if (!el) return;
      const look = getComputedStyle(value);
      el.style.font = look.font;
      el.style.color = look.color;
      el.style.textShadow = look.textShadow;
      el.style.letterSpacing = look.letterSpacing;
      const hide = typeof value.animate === 'function'
        ? value.animate([{ opacity: 0 }, { opacity: 0 }], { duration: total + 400 }) : null;
      covers.set(id, { el, value: Number(text) - (opener.delta ?? 0), left: 1, hide });
    });
  });
  covers.forEach(cover => {
    if (cover.value < 0) { cover.el.remove(); cover.hide?.cancel(); return; }
    cover.el.textContent = String(cover.value);
  });

  openers.forEach((opener, index) => {
    const debuff = opener.tone === 'debuff';
    const colour = ctx.token(debuff ? '--opener-debuff' : '--brass-hi');
    const symbol = debuff && opener.gem === 'defense' ? 'i-defdown' : (opener.gem && GEM_MARK[opener.gem]) || 'i-wind';
    const rim = debuff ? 'debuff' : 'buff';
    ctx.later(() => {
      const source = find(opener.key);
      if (source) {
        const s = source.getBoundingClientRect();
        const at = artPoint(source);
        ctx.glow(source, rgbOf(colour), step / (600 * f));
        source.animate(
          [{ transform: 'scale(1)' }, { transform: 'scale(1.08)', offset: 0.25 }, { transform: 'scale(1.04)', offset: 0.6 }, { transform: 'scale(1)' }],
          { duration: step * 0.7, easing: 'ease-out' }
        );
        // What the hero does: the Shaman plants a totem, the others show the stat they change
        const size = s.width * 0.46;
        const own = markAt(ctx, ctx.mark(opener.name === 'Shaman' ? 'i-totem1' : symbol, undefined, rim), at.x, at.y, size, step * 0.62);
        own?.animate(
          [
            { transform: `translateY(${size * 0.5}px) scale(0.4)`, opacity: 0 },
            { transform: 'translateY(0) scale(1.15)', opacity: 1, offset: 0.3 },
            { transform: 'translateY(0) scale(1)', opacity: 1, offset: 0.75 },
            { transform: 'translateY(0) scale(1.3)', opacity: 0 }
          ],
          { duration: step * 0.6, easing: 'ease-out', fill: 'both' }
        );
        const mid2 = mid(s);
        ring(ctx, `battle-fx-summon-ring--${debuff ? 'debuff' : 'brass'} battle-fx-summon-ring--thick`, mid2.x, mid2.y, s.width * 1.1, step * 0.75, 3.4, step * 0.12);
        ctx.burst(at.x, at.y, [colour, ctx.token('--card-white')], 12, { speed: 130, gravity: -80, up: true, life: 0.7 });
      }
      opener.targets.forEach(key => {
        const popAt = step * 0.3;
        const flyAt = step * 0.58;
        const fly = step * 0.24;
        ctx.later(() => {
          const card = find(key);
          if (!card) return;
          const c = card.getBoundingClientRect();
          const at = artPoint(card);
          const size = c.width * 0.42;
          const box = markAt(ctx, ctx.mark(symbol, undefined, rim), at.x, at.y, size, step * 0.7 - popAt + 60);
          if (!box) return;
          const gem = opener.gem ? card.querySelector<HTMLElement>(`.card-gem-${opener.gem}`) : null;
          const to = gem ? gem.getBoundingClientRect() : null;
          const end = to
            ? `translate(${to.left + to.width / 2 - at.x}px, ${to.top + to.height / 2 - at.y}px) scale(${(to.width * 0.8) / size})`
            : 'translate(0, 0) scale(1.4)';
          const span = flyAt + fly - popAt;
          box.animate(
            [
              { transform: 'scale(0.3)', opacity: 0, offset: 0 },
              { transform: 'scale(1.15)', opacity: 1, offset: 0.22 },
              { transform: 'scale(1)', opacity: 1, offset: (flyAt - popAt) / span, easing: 'cubic-bezier(.5,0,.3,1)' },
              { transform: end, opacity: to ? 1 : 0, offset: 0.96 },
              { transform: end, opacity: 0, offset: 1 }
            ],
            { duration: span, fill: 'both' }
          );
        }, popAt);
        // It reaches the gem: the gem bumps, counts and shows the change
        ctx.later(() => {
          const card = find(key);
          const gem = opener.gem ? card?.querySelector<HTMLElement>(`.card-gem-${opener.gem}`) : null;
          const cover = covers.get(`${key}|${opener.gem}`);
          if (cover && opener.delta) {
            cover.value += opener.delta;
            cover.left -= 1;
            cover.el.textContent = String(cover.value);
            cover.el.animate([{ transform: 'scale(1.7)' }, { transform: 'scale(1)' }], { duration: 260 * f, easing: 'ease-out' });
            if (cover.left <= 0) {
              covers.delete(`${key}|${opener.gem}`);
              ctx.later(() => { cover.hide?.cancel(); cover.el.remove(); }, 270 * f);
            }
          }
          if (!card || !gem) { if (card) ctx.glow(card, rgbOf(colour)); return; }
          const g = gem.getBoundingClientRect();
          gem.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.45)', offset: 0.35 }, { transform: 'scale(1)' }], { duration: 320 * f, easing: 'ease-out' });
          ring(ctx, `battle-fx-summon-ring--${debuff ? 'debuff' : 'brass'}`, g.left + g.width / 2, g.top + g.height / 2, g.width * 1.2, 420 * f, 2.2);
          if (!opener.delta) return;
          const note = ctx.effect(`battle-fx-opener-delta${debuff ? ' debuff' : ''}`, g.right + g.width * 0.05, g.top + g.height * 0.15, g.width * 1.3, g.height * 0.7, 760 * f);
          if (!note) return;
          note.textContent = `${opener.delta > 0 ? '+' : '\u2212'}${Math.abs(opener.delta)}`;
          note.style.fontSize = `${g.height * 0.62}px`;
          note.animate(
            [
              { transform: 'translateY(40%) scale(0.4)', opacity: 0 },
              { transform: 'translateY(0) scale(1.3)', opacity: 1, offset: 0.15 },
              { transform: 'translateY(0) scale(1)', opacity: 1, offset: 0.3 },
              { transform: 'translateY(-15%)', opacity: 1, offset: 0.7 },
              { transform: 'translateY(-60%)', opacity: 0 }
            ],
            { duration: 740 * f, easing: 'ease-out', fill: 'both' }
          );
        }, flyAt + fly);
      });
    }, index * step);
  });
  return total;
}
