// The three area-damage animations: Plague Spreader's Aura of Death, Pyromancer's Endless Burn and Wizard's
// Fireball. All three roll 1D4 on many cards at once; each has its own shape, so they never read as one effect.
//   Aura of Death: a ring of miasma creeps out from the card. No projectile. Cards are hit as the ring reaches
//                  them, so the nearest (the Plague Spreader's own allies) go first.
//   Endless Burn:  the Pyromancer's own card catches first, then fuses run along the table to each enemy card,
//                  which lights from underneath, left to right. Embers keep rising after the numbers are gone.
//   Fireball:      a wind-up over the Wizard's card, one thrown orb, one blast on the whole enemy row. Everyone is
//                  hit in the same moment; an enemy the roll missed leans out of the blast.
//
// How it plugs in:
// - Aura of Death and Endless Burn happen inside a turn change (a 'tick' event) next to whatever else that turn
//   change did (Poison, a Turret, a heal). The server marks them in event.triggers with `hits`: who was reached and
//   the HP each lost. areaPlan(event) splits every hero's HP change into "the rest" (played at the tick's impact, as
//   before) and one part per area special, each with its own number. Without `hits` (an older server) there is no
//   plan and the tick plays as it always did.
// - Fireball is the Wizard's own ability event: fireballPlays(event). Its impact moves from the ability's usual
//   300 ms to FIREBALL_HIT_MS, when the orb arrives.
// - BattleFX owns the timers, the fixed layer and the numbers; the draw functions here get them through AreaCtx, so
//   a press that hurries BattleFX hurries these too. They only add throwaway elements to that layer and animate
//   transform, opacity and box-shadow on the cards with no fill, so every card ends exactly as React drew it.
// - Under reduced motion none of this plays (motionReduced): the events fall back to the plain glow and numbers.
import type { BattleEvent, BattleEventTarget } from '../battleAnimations';

export type AreaKind = 'burn' | 'aura' | 'turret';

// The specials this module plays, by the name the server sends
// 'Turrets' is the Engineer's volley at its turn's end: one hit per Turret, in firing order, and the same hero may
// be in it more than once. battle/summonFx.ts draws it; it is planned here so every shot has its own number.
const AREA_SPECIALS: Record<string, AreaKind> = { 'Endless Burn': 'burn', 'Aura of Death': 'aura', Turrets: 'turret' };
// The engine's order inside one turn change: the hero ending its turn fires or burns, then the next hero's aura goes out
const ORDER: AreaKind[] = ['turret', 'burn', 'aura'];

// Timing at Normal speed (ms; BattleFX multiplies by the speed factor).
// The orb reaches the enemy row (the ability's impact, in place of the usual 300 ms)
export const FIREBALL_HIT_MS = 780;
// An area special waits this long when the same turn change also did something else (Poison, a heal)
export const AREA_AFTER_REST_MS = 500;
// From one area special's start to the next one's in the same turn change
const NEXT_STEP_MS: Record<'burn' | 'aura', number> = { burn: 1300, aura: 1050 };
// The Turrets' volley: the Turret is up and starts to aim at TURRET_RISE_MS, each next shot starts TURRET_SHOT_GAP_MS
// later; a shot's bolt leaves TURRET_FIRE_AT_MS after its aim starts and arrives TURRET_BOLT_MS after that
export const TURRET_RISE_MS = 300;
export const TURRET_SHOT_GAP_MS = 480;
export const TURRET_FIRE_AT_MS = 230;
export const TURRET_BOLT_MS = 110;
export const TURRET_DOWN_MS = 280;
// With nothing drawn (animations off, reduced motion), the shots still sound one after another, this far apart
const TURRET_PLAIN_GAP_MS = 150;
/** When shot number `i` (from 0) leaves the Turret, in ms after its step's start at Normal speed. */
export const turretShotMs = (i: number) => TURRET_RISE_MS + i * TURRET_SHOT_GAP_MS + TURRET_FIRE_AT_MS;
/** When that shot arrives: its number slams here. */
export const turretHitMs = (i: number) => turretShotMs(i) + TURRET_BOLT_MS;
const stepLengthMs = (kind: AreaKind, shots: number) =>
  kind === 'turret' ? TURRET_RISE_MS + shots * TURRET_SHOT_GAP_MS + TURRET_DOWN_MS : NEXT_STEP_MS[kind];
// Endless Burn: the Pyromancer's own number, the first enemy's number, and the gap to each next enemy
export const BURN_SELF_MS = 150;
export const BURN_ENEMY_MS = 900;
export const BURN_ENEMY_GAP_MS = 80;
const BURN_FUSE_AT_MS = 380;
const BURN_SELF_FLAME_MS = 1500;
const BURN_FLAME_MS = 850;
// Aura of Death: how long a ring takes to cross the table, and the second ring's delay
export const AURA_RING_MS = 1350;
const AURA_SECOND_RING_MS = 280;
const AURA_STAIN_MS = 1000;
// Where the ring's thick edge sits, as a share of its radius (styles/BattleFX.css .battle-fx-aura-ring)
const AURA_BAND = 0.85;
const AURA_START_SCALE = 0.06;

export const motionReduced = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The Wizard's own Fireball. One ordered by Chrono Shift counts once it is the Wizard's own event (battle/chronoFx.ts). */
export function fireballPlays(ev: BattleEvent | null | undefined): boolean {
  return !!ev && ev.kind === 'ability' && ev.abilityName === 'Fireball' && !ev.variant && !ev.commands?.length && !!ev.actor;
}

export interface AreaHit {
  key: string;
  /** HP this special took from the hero (0: it was reached but lost nothing). */
  lost: number;
  /** The hero's HP once this number has landed. */
  hpAfter: number;
  /** This loss is the one that defeated the hero. */
  died: boolean;
}

export interface AreaStep {
  kind: AreaKind;
  sourceKey: string;
  /** When it starts, in ms after the tick's impact at Normal speed. */
  startMs: number;
  hits: AreaHit[];
}

export interface AreaPlan {
  /** The event's rows with the area specials' losses taken out: what the tick plays at its impact. */
  rests: BattleEventTarget[];
  steps: AreaStep[];
}

/**
 * Splits a turn change into its area specials and the rest. null when the event has none, or when the numbers do
 * not add up (then the event plays as one plain tick, which is always right).
 */
export function areaPlan(ev: BattleEvent | null | undefined): AreaPlan | null {
  if (!ev || ev.kind !== 'tick' || ev.suddenDeath) return null;
  const triggers = ev.triggers ?? [];
  // A hero brought back in the same turn change has its own two-number sequence (Angel's Resurrect)
  if (triggers.some(t => t.special === 'Resurrect') || ev.targets.some(t => t.revived)) return null;
  const found = triggers
    .filter(t => !!AREA_SPECIALS[t.special] && Array.isArray(t.hits) && t.hits.length > 0)
    .map(t => ({ kind: AREA_SPECIALS[t.special], sourceKey: t.key, hits: t.hits ?? [] }))
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  if (found.length === 0) return null;

  // Each row's HP, walked through the rest and then every special in order
  const rows = new Map(ev.targets.map(t => [t.key, t]));
  const hp = new Map<string, number>();
  const rests: BattleEventTarget[] = [];
  for (const t of ev.targets) {
    let area = 0;
    for (const step of found) {
      for (const hit of step.hits) {
        if (hit.key !== t.key) continue;
        if (!Number.isFinite(hit.lost) || hit.lost < 0) return null;
        area += hit.lost;
      }
    }
    const before = t.hpAfter - t.delta;
    const rest = t.delta + area;
    const afterRest = before + rest;
    if (afterRest < 0 || (area > 0 && afterRest <= 0)) return null;
    hp.set(t.key, afterRest);
    rests.push({ ...t, delta: rest, hpAfter: afterRest, died: before > 0 && afterRest <= 0, poisoned: !!t.poisoned && rest < 0 });
  }

  const hasRest = rests.some(r => r.delta !== 0);
  let startMs = hasRest ? AREA_AFTER_REST_MS : 0;
  const steps: AreaStep[] = [];
  for (const step of found) {
    const hits: AreaHit[] = [];
    for (const hit of step.hits) {
      const row = rows.get(hit.key);
      // No row: the hero's HP ended where it began (or its card is gone). It is still reached, with no number.
      if (!row || hit.lost === 0) { hits.push({ key: hit.key, lost: 0, hpAfter: hp.get(hit.key) ?? 0, died: false }); continue; }
      const now = hp.get(hit.key) ?? 0;
      if (now <= 0) return null; // a hero already down can't be hit again
      const after = now - hit.lost;
      if (after < 0) return null;
      hp.set(hit.key, after);
      hits.push({ key: hit.key, lost: hit.lost, hpAfter: after, died: after <= 0 && row.died });
    }
    steps.push({ kind: step.kind, sourceKey: step.sourceKey, startMs, hits });
    startMs += stepLengthMs(step.kind, hits.length);
  }
  // Every row must end on the HP the server sent
  for (const t of ev.targets) if (hp.get(t.key) !== t.hpAfter) return null;
  return { rests, steps };
}

/**
 * For the defeat sound: about when the number that defeats a hero slams, in ms after the event's usual impact at
 * Normal speed. 0 when no area animation moves it. (The aura's real moment depends on where the cards are; this is
 * its middle.)
 */
export function areaDeathSlamMs(ev: BattleEvent | null | undefined): number {
  if (!ev || motionReduced()) return 0;
  if (fireballPlays(ev)) return 0; // the Fireball moves the whole impact: see impactShiftMs
  const plan = areaPlan(ev);
  if (!plan || plan.rests.some(r => r.died)) return 0;
  for (const step of plan.steps) {
    const index = step.hits.findIndex(h => h.died);
    if (index === -1) continue;
    if (step.kind === 'aura') return step.startMs + AURA_RING_MS * 0.4;
    if (step.kind === 'turret') return step.startMs + turretHitMs(index);
    return step.startMs + (step.hits[index].key === step.sourceKey ? BURN_SELF_MS : BURN_ENEMY_MS + BURN_ENEMY_GAP_MS);
  }
  return 0;
}

/**
 * For the shot sound: when each Turret shot of this turn change fires, in ms after the tick's impact at Normal speed,
 * one entry per shot. `drawn`: the volley is animated (BattleFX plays it); otherwise the shots follow each other
 * closely. Empty when the event has no volley (or comes from an older server, which lists no shots).
 */
export function turretShotTimes(ev: BattleEvent | null | undefined, drawn = true): number[] {
  const shots = (ev?.triggers ?? []).filter(t => t.special === 'Turrets').flatMap(t => t.hits ?? []);
  if (shots.length === 0) return [];
  const step = drawn && !motionReduced() ? areaPlan(ev)?.steps.find(s => s.kind === 'turret') : undefined;
  if (!step) return shots.map((_, i) => i * TURRET_PLAIN_GAP_MS);
  return step.hits.map((_, i) => step.startMs + turretShotMs(i));
}

/** How much later than an ability's usual impact (300 ms) this event's impact is, at Normal speed. */
export function impactShiftMs(ev: BattleEvent | null | undefined, usualMs: number): number {
  return fireballPlays(ev) && !motionReduced() ? FIREBALL_HIT_MS - usualMs : 0;
}

// ---- Drawing ----

/** What BattleFX lends the draw functions. Times given to `later` and `effect` are already multiplied by f. */
export interface AreaCtx {
  /** The speed factor (1 at Normal, 0.6 at Fast). */
  f: number;
  /** A throwaway box in the fixed layer, in viewport px, removed after `ms`. */
  effect: (cls: string, left: number, top: number, width: number, height: number, ms: number) => HTMLElement | null;
  later: (fn: () => void, ms: number) => void;
  burst: (x: number, y: number, colors: string[], count: number, opts?: { speed?: number; gravity?: number; up?: boolean; life?: number; angle?: number; spread?: number }) => void;
  /** A colour token's value (tokens.css). */
  token: (name: string) => string;
}

export interface AreaCard {
  key: string;
  el: HTMLElement;
}

const mid = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

// Where the line from a box's middle toward a point leaves the box
function edgeToward(r: DOMRect, to: { x: number; y: number }) {
  const c = mid(r);
  const dx = to.x - c.x;
  const dy = to.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const t = Math.min(dx === 0 ? Infinity : r.width / 2 / Math.abs(dx), dy === 0 ? Infinity : r.height / 2 / Math.abs(dy));
  return { x: c.x + dx * Math.min(t, 1), y: c.y + dy * Math.min(t, 1) };
}

const rgba = (hex: string, alpha: number) => {
  const n = parseInt(hex.replace('#', ''), 16);
  return Number.isNaN(n) ? `rgba(255, 255, 255, ${alpha})` : `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
};

// A colour laid over a card for a moment (the card's own box and corners), fading in and out
function stain(ctx: AreaCtx, card: HTMLElement, cls: string, ms: number) {
  const r = card.getBoundingClientRect();
  const box = ctx.effect(cls, r.left, r.top, r.width, r.height, ms + 50);
  if (!box) return;
  box.style.borderRadius = getComputedStyle(card).borderRadius;
  box.animate(
    [{ opacity: 0 }, { opacity: 0.95, offset: 0.2 }, { opacity: 0.7, offset: 0.6 }, { opacity: 0 }],
    { duration: ms, easing: 'ease-out', fill: 'both' }
  );
}

/**
 * Aura of Death. Starts now; returns, per card key, when the ring reaches that card (ms from now at Normal speed):
 * its number slams then.
 */
export function playAura(ctx: AreaCtx, source: HTMLElement, cards: AreaCard[]): Map<string, number> {
  const { f } = ctx;
  const s = source.getBoundingClientRect();
  const c = mid(s);
  const bile = ctx.token('--fx-bile');
  const violet = ctx.token('--poison');
  const reach = cards.map(card => {
    const m = mid(card.el.getBoundingClientRect());
    return { card, d: Math.hypot(m.x - c.x, m.y - c.y) };
  });
  const far = Math.max(s.width, ...reach.map(r => r.d));
  // The ring's edge passes the farthest card's middle shortly before the ring is gone
  const radius = (far + s.width * 0.6) / AURA_BAND;

  // The card exhales: it sinks, swells, and its rim turns sick green
  source.animate(
    [
      { transform: 'scale(1)', boxShadow: `0 0 0 0 ${rgba(bile, 0)}` },
      { transform: 'scale(0.95)', boxShadow: `0 0 ${s.width * 0.1}px ${s.width * 0.02}px ${rgba(bile, 0.5)}`, offset: 0.35 },
      { transform: 'scale(1.06)', boxShadow: `0 0 ${s.width * 0.24}px ${s.width * 0.07}px ${rgba(bile, 0.9)}`, offset: 0.7 },
      { transform: 'scale(1)', boxShadow: `0 0 0 0 ${rgba(bile, 0)}` }
    ],
    { duration: 620 * f, easing: 'ease-in-out' }
  );

  // Two rings crawl outward, slowing as they go: scale follows 1 - (1 - t)^2, written out so it can be inverted
  const eased = (t: number) => 1 - (1 - t) * (1 - t);
  const frames = Array.from({ length: 9 }, (_, i) => {
    const t = i / 8;
    const opacity = t === 0 ? 0 : t < 0.2 ? 1 : t < 0.7 ? 0.9 : 0.9 * (1 - (t - 0.7) / 0.3);
    return { transform: `scale(${AURA_START_SCALE + (1 - AURA_START_SCALE) * eased(t)})`, opacity, offset: t };
  });
  [0, AURA_SECOND_RING_MS].forEach(wait => {
    const ring = ctx.effect('battle-fx-aura-ring', c.x - radius, c.y - radius, radius * 2, radius * 2, (AURA_RING_MS + wait) * f + 50);
    ring?.animate(frames, { duration: AURA_RING_MS * f, delay: wait * f, easing: 'linear', fill: 'both' });
  });

  const delays = new Map<string, number>();
  reach.forEach(({ card, d }) => {
    // When the first ring's edge is at the card's middle
    const scale = Math.min(1, d / (AURA_BAND * radius));
    const p = Math.min(1, Math.max(0, (scale - AURA_START_SCALE) / (1 - AURA_START_SCALE)));
    const at = AURA_RING_MS * (1 - Math.sqrt(1 - p));
    delays.set(card.key, at);
    ctx.later(() => {
      if (!card.el.isConnected) return;
      stain(ctx, card.el, 'battle-fx-aura-stain', AURA_STAIN_MS * f);
      card.el.animate(
        [{ transform: 'translateY(0) rotate(0deg)' }, { transform: `translateY(${s.height * 0.018}px) rotate(-1.2deg)`, offset: 0.3 }, { transform: 'translateY(0) rotate(0deg)' }],
        { duration: 420 * f, easing: 'ease-in-out' }
      );
    }, at * f);
    // Spores drift up off the card after the ring has passed
    [200, 480].forEach(wait => {
      ctx.later(() => {
        if (!card.el.isConnected) return;
        const r = card.el.getBoundingClientRect();
        ctx.burst(r.left + r.width / 2, r.top + r.height * 0.6, [bile, violet, ctx.token('--fx-bile-hi')], 7, { speed: 55, gravity: -50, up: true, life: 1.1 });
      }, (at + wait) * f);
    });
  });
  return delays;
}

// Flames along a card's bottom edge, climbing over its lower half
function flames(ctx: AreaCtx, card: HTMLElement, ms: number) {
  const r = card.getBoundingClientRect();
  const w = r.width * 0.22;
  const count = 6;
  for (let i = 0; i < count; i++) {
    const h = r.height * (0.36 + Math.random() * 0.34);
    const left = r.left - r.width * 0.02 + (i * (r.width * 1.04 - w)) / (count - 1);
    const tongue = ctx.effect('battle-fx-flame', left, r.bottom - h, w, h, ms + 28 * count * ctx.f + 50);
    if (tongue) tongue.style.filter = `blur(${Math.max(1, w * 0.07)}px)`;
    tongue?.animate(
      [
        { transform: 'scaleY(0)', opacity: 0, offset: 0 },
        { transform: 'scaleY(1.15) skewX(4deg)', opacity: 0.95, offset: 0.18 },
        { transform: 'scaleY(0.8) skewX(-5deg)', opacity: 0.9, offset: 0.38 },
        { transform: 'scaleY(1.05) skewX(3deg)', opacity: 0.9, offset: 0.58 },
        { transform: 'scaleY(0.5) skewX(-3deg)', opacity: 0.6, offset: 0.82 },
        { transform: 'scaleY(0.1)', opacity: 0, offset: 1 }
      ],
      { duration: ms, delay: i * 28 * ctx.f, easing: 'ease-out', fill: 'both' }
    );
  }
}

// Embers off a card, a few at a time
function embers(ctx: AreaCtx, card: HTMLElement) {
  if (!card.isConnected) return;
  const r = card.getBoundingClientRect();
  ctx.burst(r.left + r.width * (0.25 + Math.random() * 0.5), r.top + r.height * 0.7, [ctx.token('--num-crit'), ctx.token('--fx-flame'), ctx.token('--ember-hi')], 5, { speed: 70, gravity: -90, up: true, life: 1 });
}

/**
 * Endless Burn. Starts now; returns, per card key, when that card's number slams (ms from now at Normal speed).
 * `self`: the Pyromancer is among the burned (always, unless its own card is not in `cards`).
 */
export function playBurn(ctx: AreaCtx, source: HTMLElement, cards: AreaCard[], sourceKey: string): Map<string, number> {
  const { f } = ctx;
  const delays = new Map<string, number>();
  const s = source.getBoundingClientRect();
  const flame = ctx.token('--fx-flame');

  // Its own card catches first, and keeps burning to the end
  if (cards.some(card => card.key === sourceKey)) {
    delays.set(sourceKey, BURN_SELF_MS);
    flames(ctx, source, BURN_SELF_FLAME_MS * f);
    stain(ctx, source, 'battle-fx-burn-stain', BURN_SELF_FLAME_MS * f);
    [BURN_SELF_MS + 250, 700, 1150, 1500].forEach(at => ctx.later(() => embers(ctx, source), at * f));
  }
  source.animate(
    [{ boxShadow: `0 0 0 0 ${rgba(flame, 0)}` }, { boxShadow: `0 0 ${s.width * 0.24}px ${s.width * 0.07}px ${rgba(flame, 0.9)}`, offset: 0.25 }, { boxShadow: `0 0 0 0 ${rgba(flame, 0)}` }],
    { duration: 900 * f }
  );

  // The enemies, left to right as they sit on the table
  const enemies = cards
    .filter(card => card.key !== sourceKey)
    .map(card => ({ card, r: card.el.getBoundingClientRect() }))
    .sort((a, b) => a.r.left - b.r.left || a.r.top - b.r.top);
  enemies.forEach(({ card, r }, i) => {
    const hitAt = BURN_ENEMY_MS + i * BURN_ENEMY_GAP_MS;
    delays.set(card.key, hitAt);

    // A fuse along the felt from the Pyromancer's card to this one, a white spark at its head
    const from = edgeToward(s, mid(r));
    const to = edgeToward(r, mid(s));
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy);
    const startAt = (BURN_FUSE_AT_MS + i * 40) * f;
    // It arrives just before the card lights
    const runMs = Math.max(120, (hitAt - 100) * f - startAt);
    if (len > 4) {
      const thick = Math.max(3, s.width * 0.03);
      const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      const fuse = ctx.effect('battle-fx-fuse', from.x, from.y - thick / 2, len, thick, (hitAt + 700) * f + 50);
      if (fuse) {
        fuse.animate(
          [{ transform: `rotate(${angle}deg) scaleX(0)` }, { transform: `rotate(${angle}deg) scaleX(1)` }],
          { duration: runMs, delay: startAt, easing: 'ease-in', fill: 'both' }
        );
        // It chars and goes dark once the card is alight
        fuse.animate(
          [{ opacity: 1, filter: 'brightness(1)' }, { opacity: 1, filter: 'brightness(1)', offset: 0.55 }, { opacity: 0, filter: 'brightness(0.3)' }],
          { duration: (hitAt + 700) * f, easing: 'linear', fill: 'both' }
        );
      }
      const size = Math.max(8, s.width * 0.1);
      const head = ctx.effect('battle-fx-fuse-head', from.x - size / 2, from.y - size / 2, size, size, startAt + runMs + 50);
      head?.animate(
        [
          { transform: 'translate(0, 0) scale(1)', opacity: 0, offset: 0 },
          { transform: `translate(${dx * 0.1}px, ${dy * 0.1}px) scale(1)`, opacity: 1, offset: 0.1 },
          { transform: `translate(${dx * 0.9}px, ${dy * 0.9}px) scale(1)`, opacity: 1, offset: 0.9 },
          { transform: `translate(${dx}px, ${dy}px) scale(1.6)`, opacity: 0, offset: 1 }
        ],
        { duration: runMs, delay: startAt, easing: 'ease-in', fill: 'both' }
      );
    }

    // The card lights from underneath
    ctx.later(() => {
      if (!card.el.isConnected) return;
      flames(ctx, card.el, BURN_FLAME_MS * f);
      stain(ctx, card.el, 'battle-fx-burn-stain', (BURN_FLAME_MS + 100) * f);
    }, (hitAt - 100) * f);
    ctx.later(() => {
      if (!card.el.isConnected) return;
      card.el.animate(
        [{ transform: 'translate(0, 0)' }, { transform: 'translate(-3px, -2px)' }, { transform: 'translate(3px, 0)' }, { transform: 'translate(-1px, 0)' }, { transform: 'translate(0, 0)' }],
        { duration: 260 * f }
      );
    }, hitAt * f);
    [hitAt + 250, hitAt + 550].forEach(at => ctx.later(() => embers(ctx, card.el), at * f));
  });
  return delays;
}

/**
 * Fireball. Starts now: the wind-up over the Wizard's card and the orb's flight; the blast plays FIREBALL_HIT_MS
 * later, over the cards in `row` (every enemy card still standing, hit or missed). Returns the blast's middle.
 */
export function playFireball(ctx: AreaCtx, source: HTMLElement, row: HTMLElement[]): { x: number; y: number } {
  const { f } = ctx;
  const s = source.getBoundingClientRect();
  const rects = row.map(el => el.getBoundingClientRect());
  const left = Math.min(...rects.map(r => r.left));
  const right = Math.max(...rects.map(r => r.right));
  const top = Math.min(...rects.map(r => r.top));
  const bottom = Math.max(...rects.map(r => r.bottom));
  const to = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const cw = s.width;

  // The orb forms just off the Wizard's card, on the side that faces the enemy row
  const edge = edgeToward(s, to);
  const c = mid(s);
  const span = Math.hypot(to.x - c.x, to.y - c.y) || 1;
  const n = { x: (to.x - c.x) / span, y: (to.y - c.y) / span };
  const from = { x: edge.x + n.x * cw * 0.2, y: edge.y + n.y * cw * 0.2 };
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  // The lob bends to one side of the straight line
  const bend = { x: -n.y * cw * 0.38, y: n.x * cw * 0.38 };

  // The Wizard leans into the throw
  source.animate(
    [
      { transform: 'translate(0, 0) scale(1)', offset: 0 },
      { transform: `translate(${-n.x * cw * 0.03}px, ${-n.y * cw * 0.03}px) scale(1.03)`, offset: 0.55, easing: 'ease-in' },
      { transform: `translate(${n.x * cw * 0.06}px, ${n.y * cw * 0.06}px) scale(1)`, offset: 0.75 },
      { transform: 'translate(0, 0) scale(1)', offset: 1 }
    ],
    { duration: FIREBALL_HIT_MS * f, easing: 'ease-out' }
  );

  const runeSize = cw * 0.8;
  const rune = ctx.effect('battle-fx-rune', from.x - runeSize / 2, from.y - runeSize / 2, runeSize, runeSize, 600 * f + 50);
  rune?.animate(
    [
      { transform: 'scale(0.3) rotate(0deg)', opacity: 0 },
      { transform: 'scale(1) rotate(120deg)', opacity: 1, offset: 0.6 },
      { transform: 'scale(1.35) rotate(200deg)', opacity: 0 }
    ],
    { duration: 600 * f, easing: 'ease-out', fill: 'both' }
  );
  // Motes pull in to the rune
  const moteSize = Math.max(4, cw * 0.05);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const mote = ctx.effect('battle-fx-mote', from.x - moteSize / 2, from.y - moteSize / 2, moteSize, moteSize, (380 + i * 30) * f + 50);
    mote?.animate(
      [
        { transform: `translate(${Math.cos(a) * cw * 0.62}px, ${Math.sin(a) * cw * 0.62}px) scale(1)`, opacity: 0 },
        { opacity: 1, offset: 0.3 },
        { transform: 'translate(0, 0) scale(0.4)', opacity: 0 }
      ],
      { duration: 380 * f, delay: i * 30 * f, easing: 'ease-in', fill: 'both' }
    );
  }

  // The orb: it grows, is drawn back a little, then is thrown in one arc
  const flyAt = 0.6;
  const orbSize = cw * 0.28;
  const orb = ctx.effect('battle-fx-orb', from.x - orbSize / 2, from.y - orbSize / 2, orbSize, orbSize, FIREBALL_HIT_MS * f + 60);
  orb?.animate(
    [
      { transform: 'translate(0, 0) scale(0)', opacity: 0, offset: 0 },
      { transform: 'translate(0, 0) scale(0.6)', opacity: 1, offset: 0.25 },
      { transform: `translate(${-n.x * cw * 0.07}px, ${-n.y * cw * 0.07}px) scale(1.05)`, opacity: 1, offset: flyAt, easing: 'ease-in' },
      { transform: `translate(${dx * 0.5 + bend.x}px, ${dy * 0.5 + bend.y}px) scale(1.2)`, opacity: 1, offset: 0.82, easing: 'linear' },
      { transform: `translate(${dx}px, ${dy}px) scale(1.35)`, opacity: 1, offset: 0.99 },
      { transform: `translate(${dx}px, ${dy}px) scale(2)`, opacity: 0, offset: 1 }
    ],
    { duration: (FIREBALL_HIT_MS + 10) * f, easing: 'ease-out', fill: 'both' }
  );
  const flightMs = (FIREBALL_HIT_MS + 10) * (1 - flyAt);
  [0, 1, 2].forEach(i => {
    const size = orbSize * 0.7;
    const ghost = ctx.effect('battle-fx-orb-trail', from.x - size / 2, from.y - size / 2, size, size, (FIREBALL_HIT_MS + 150) * f);
    ghost?.animate(
      [
        { transform: 'translate(0, 0) scale(1)', opacity: 0 },
        { transform: `translate(${dx * 0.5 + bend.x}px, ${dy * 0.5 + bend.y}px) scale(0.9)`, opacity: 0.6 - i * 0.15, offset: 0.55 },
        { transform: `translate(${dx}px, ${dy}px) scale(0.5)`, opacity: 0 }
      ],
      { duration: flightMs * f, delay: ((FIREBALL_HIT_MS + 10) * flyAt + 30 + i * 45) * f, easing: 'linear', fill: 'both' }
    );
  });

  // The blast: as wide as the row, with an arcane shock ring and rays
  ctx.later(() => {
    const w = (right - left) * 1.22 + cw * 0.3;
    const h = (bottom - top) * 1.5 + cw * 0.2;
    const blast = ctx.effect('battle-fx-blast', to.x - w / 2, to.y - h / 2, w, h, 620 * f + 50);
    blast?.animate(
      [
        { transform: 'scale(0.08)', opacity: 0 },
        { transform: 'scale(0.85)', opacity: 1, offset: 0.3 },
        { transform: 'scale(1)', opacity: 0.8, offset: 0.6 },
        { transform: 'scale(1.1)', opacity: 0 }
      ],
      { duration: 620 * f, easing: 'ease-out', fill: 'both' }
    );
    const shock = ctx.effect('battle-fx-shock', to.x - w / 2, to.y - h / 2, w, h, 700 * f + 50);
    if (shock) {
      shock.style.setProperty('--ring-w', `${Math.max(2, cw * 0.022)}px`);
      shock.animate(
        [{ transform: 'scale(0.08)', opacity: 0 }, { opacity: 1, offset: 0.2 }, { transform: 'scale(1.2)', opacity: 0 }],
        { duration: 680 * f, delay: 20 * f, easing: 'cubic-bezier(.1,.7,.3,1)', fill: 'both' }
      );
    }
    const rayW = Math.max(3, cw * 0.03);
    const rayH = cw * 0.55;
    for (let i = 0; i < 12; i++) {
      const turn = `rotate(${i * 30 + 15}deg)`;
      const ray = ctx.effect('battle-fx-ray', to.x - rayW / 2, to.y - rayH / 2, rayW, rayH, 440 * f + 50);
      ray?.animate(
        [
          { transform: `${turn} translateY(${-cw * 0.25}px) scaleY(0.4)`, opacity: 0 },
          { opacity: 1, offset: 0.2 },
          { transform: `${turn} translateY(${-Math.max(w, h) * 0.5}px) scaleY(0.3)`, opacity: 0 }
        ],
        { duration: 420 * f, delay: 10 * f, easing: 'ease-out', fill: 'both' }
      );
    }
    ctx.burst(to.x, to.y, [ctx.token('--num-crit'), ctx.token('--fx-flame'), '#ffffff', ctx.token('--holo-spark-cool')], 34, { speed: 320, gravity: 80, life: 0.8 });
  }, FIREBALL_HIT_MS * f);
  return to;
}

/** An enemy the Fireball's roll missed: it leans out of the blast, away from its middle. */
export function leanOut(card: HTMLElement, from: { x: number; y: number }, f: number) {
  const r = card.getBoundingClientRect();
  const m = mid(r);
  const side = m.x === from.x ? (Math.random() < 0.5 ? -1 : 1) : Math.sign(m.x - from.x);
  const up = m.y <= from.y ? -1 : 1;
  const lean = `translate(${side * r.width * 0.14}px, ${up * r.width * 0.07}px) rotate(${side * 5}deg)`;
  card.animate(
    [{ transform: 'translate(0, 0) rotate(0deg)' }, { transform: lean, offset: 0.35 }, { transform: lean, offset: 0.7 }, { transform: 'translate(0, 0) rotate(0deg)' }],
    { duration: 700 * f, easing: 'ease-in-out' }
  );
}
