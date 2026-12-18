// Swordsman's Colossal Strike: a sword cut across the target's picture.
//   A hit:      one clean steel arc, drawn corner to corner in SLASH_SWEEP_MS, done exactly at the impact.
//   A critical: two fast cuts that cross into an X, longer and gold-edged; the second is done at the impact, where
//               the picture flashes white, a gold ring goes out, sparks fly along both cuts and the X stays lit.
//               (Swordsman crits on 17-20, so this one is seen often: it has to read as a step up at a glance.)
//   A miss:     one dim cut through the place the target has just stepped out of, after the impact.
//
// How it plugs in (the same way as Fireball in battle/areaFx.ts and the Beast's attack in battle/summonFx.ts):
// - slashPlays(ev) says the event is a Colossal Strike. BattleFX then calls playSlash at the event's start in place
//   of the plain ability glow.
// - The impact stays at the ability's usual 300 ms (SLASH_HIT_MS), so the shake, the sparks, the number and the
//   sounds are where they always were; the cuts are timed backwards from it.
// - BattleFX owns the timers and the fixed layer (ctx), so animations off plays nothing, and a press that hurries
//   BattleFX hurries the cuts too. Only throwaway elements in that layer are added, and only transform, opacity
//   and clip-path are animated.
// - Under reduced motion none of this plays: the event falls back to the plain glow and number.
import type { BattleEvent } from '../battleAnimations';
import { motionReduced } from './areaFx';
import type { SummonCtx } from './summonFx';

const SLASH_ABILITY = 'Colossal Strike';

// Timing at Normal speed (ms; BattleFX multiplies by the speed factor).
// The impact: the ability's usual one (BattleFX's plain ability, ABILITY_DELAY in sound/heroSounds.ts)
export const SLASH_HIT_MS = 300;
// How long one cut takes to cross the picture
export const SLASH_SWEEP_MS = 130;
export const SLASH_CRIT_SWEEP_MS = 100;
// A critical's first cut is done this long before the second one (which is done at the impact)
export const SLASH_CRIT_GAP_MS = 110;
// How long a cut stays after it is drawn, thinning out; a critical's X stays longer
const SLASH_FADE_MS = 330;
const SLASH_CRIT_FADE_MS = 560;
// A miss: the cut starts this long after the impact, once the target has stepped aside
const SLASH_MISS_AFTER_MS = 40;
const LUNGE_MS = 420;
// The cut's slope, and its length as a share of the card's width
const SLASH_TILT_DEG = 38;
const SLASH_LENGTH = 1.12;
const SLASH_CRIT_LENGTH = 1.38;

const SVG = 'http://www.w3.org/2000/svg';
// A crescent in a 100 x 100 box, pointed at both ends: the swoosh behind the blade, the blade's edge, its bright core
const SWOOSH = 'M2 58 Q50 22 98 58 Q50 64 2 58 Z';
const EDGE = 'M2 58 Q50 22 98 58 Q50 40 2 58 Z';
const CORE = 'M9 56.6 Q50 27 94 57 Q50 36 9 56.6 Z';

/** The Swordsman's own Colossal Strike. One ordered by Chrono Shift counts once it is his own event (battle/chronoFx.ts). */
export function slashPlays(ev: BattleEvent | null | undefined): boolean {
  return !!ev && ev.kind === 'ability' && ev.abilityName === SLASH_ABILITY && !ev.variant && !ev.commands?.length && !!ev.actor;
}

export interface SlashCut {
  /** When the cut starts, in ms after the event's start at Normal speed. */
  startMs: number;
  sweepMs: number;
  /** 1: from the upper left down to the lower right. -1: from the upper right down to the lower left. */
  dir: 1 | -1;
  look: 'hit' | 'crit' | 'miss';
}

/**
 * The cuts of one Colossal Strike. `dir`: the side the Swordsman stands on (1: left of the target or level with
 * it), so the blade comes from his side. A hit ends at SLASH_HIT_MS; a critical's second cut does, crossing the first.
 */
export function slashCuts(hit: boolean, crit: boolean, dir: 1 | -1 = 1): SlashCut[] {
  if (!hit) return [{ startMs: SLASH_HIT_MS + SLASH_MISS_AFTER_MS, sweepMs: SLASH_SWEEP_MS, dir, look: 'miss' }];
  if (!crit) return [{ startMs: SLASH_HIT_MS - SLASH_SWEEP_MS, sweepMs: SLASH_SWEEP_MS, dir, look: 'hit' }];
  const second = SLASH_HIT_MS - SLASH_CRIT_SWEEP_MS;
  const other = (dir === 1 ? -1 : 1) as 1 | -1;
  return [
    { startMs: second - SLASH_CRIT_GAP_MS, sweepMs: SLASH_CRIT_SWEEP_MS, dir, look: 'crit' },
    { startMs: second, sweepMs: SLASH_CRIT_SWEEP_MS, dir: other, look: 'crit' },
  ];
}

const mid = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
const artBox = (card: HTMLElement) => (card.querySelector<HTMLElement>('.card-art') ?? card).getBoundingClientRect();

// One cut across the card's picture: drawn from its upper end to its lower end, then it thins out and fades
function drawCut(ctx: SummonCtx, card: HTMLElement, cut: SlashCut, fadeMs: number, length: number, shift = 0) {
  const { f } = ctx;
  const at = mid(artBox(card));
  const size = card.getBoundingClientRect().width * length;
  const total = cut.sweepMs + fadeMs;
  const box = ctx.effect(`battle-fx-slash ${cut.look}`, at.x - size / 2 + shift, at.y - size / 2, size, size, total * f + 60);
  if (!box) return;
  box.style.transform = `rotate(${cut.dir * SLASH_TILT_DEG}deg) scaleX(${cut.dir})`;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('aria-hidden', 'true');
  [['swoosh', SWOOSH], ['edge', EDGE], ['core', CORE]].forEach(([cls, d]) => {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('class', cls);
    path.setAttribute('d', d);
    svg.appendChild(path);
  });
  box.appendChild(svg);
  const drawn = cut.sweepMs / total;
  svg.animate(
    [
      { clipPath: 'inset(0 100% 0 0)', opacity: 1, transform: 'scaleY(1.15)', offset: 0 },
      { clipPath: 'inset(0 0% 0 0)', opacity: 1, transform: 'scaleY(1)', offset: drawn },
      { clipPath: 'inset(0 0% 0 0)', opacity: 0.95, transform: 'scaleY(0.7)', offset: drawn + (1 - drawn) * 0.35 },
      { clipPath: 'inset(0 0% 0 0)', opacity: 0, transform: 'scaleY(0.18)', offset: 1 }
    ],
    { duration: total * f, easing: 'linear', fill: 'both' }
  );
}

// Sparks thrown off the lower end of a cut, the way the blade was going
function cutSparks(ctx: SummonCtx, card: HTMLElement, cut: SlashCut, colors: string[], count: number, speed: number) {
  const at = mid(artBox(card));
  const angle = (cut.dir === 1 ? SLASH_TILT_DEG : 180 - SLASH_TILT_DEG) * Math.PI / 180;
  ctx.burst(at.x, at.y, colors, count, { speed, gravity: 260, life: 0.45, angle, spread: 0.55 });
}

/**
 * The Swordsman leans into the swing and the cuts land on `target`'s picture (see the top of this file). Called at
 * the event's start; BattleFX plays the impact itself (shake, number) at SLASH_HIT_MS.
 */
export function playSlash(ctx: SummonCtx, swordsman: HTMLElement, target: HTMLElement, targetKey: string, hit: boolean, crit: boolean) {
  const { f } = ctx;
  const a = mid(swordsman.getBoundingClientRect());
  const b = mid(target.getBoundingClientRect());
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dir: 1 | -1 = dx >= 0 ? 1 : -1;
  const steel = ctx.token('--slash-steel');
  const gold = ctx.token('--num-crit');
  const white = ctx.token('--card-white');

  // The swing: a short step toward the target with a turn of the wrist, back by the time the number hangs
  const reach = crit ? 0.2 : 0.15;
  swordsman.animate(
    [
      { transform: 'translate(0, 0) rotate(0deg) scale(1)' },
      { transform: `translate(${-dx * 0.04}px, ${-dy * 0.04}px) rotate(${-dir * 5}deg) scale(1.03)`, offset: 0.25 },
      { transform: `translate(${dx * reach}px, ${dy * reach}px) rotate(${dir * 7}deg) scale(1.07)`, offset: 0.62 },
      { transform: 'translate(0, 0) rotate(0deg) scale(1)' }
    ],
    { duration: LUNGE_MS * f, easing: 'ease-in-out' }
  );

  const cuts = slashCuts(hit, crit, dir);
  const length = crit ? SLASH_CRIT_LENGTH : SLASH_LENGTH;
  cuts.forEach((cut, i) => {
    ctx.later(() => {
      const now = ctx.live(target, targetKey);
      if (!now) return;
      // A miss is drawn where the target stood (it has stepped aside by now)
      const stood = hit ? 0 : b.x - mid(now.getBoundingClientRect()).x;
      // A critical's first cut stays as long as the second, so the X is whole while it is lit
      drawCut(ctx, now, cut, crit ? SLASH_CRIT_FADE_MS + (i === 0 ? SLASH_CRIT_GAP_MS : 0) : SLASH_FADE_MS, length, stood);
      // The first of a critical's two cuts throws its own sparks as it is done
      if (crit && i === 0) ctx.later(() => {
        const then = ctx.live(now, targetKey);
        if (then) cutSparks(ctx, then, cut, [white, steel], 10, 300);
      }, cut.sweepMs * f);
    }, cut.startMs * f);
  });
  if (!hit) return;

  ctx.later(() => {
    const now = ctx.live(target, targetKey);
    if (!now) return;
    const last = cuts[cuts.length - 1];
    if (!crit) {
      cutSparks(ctx, now, last, [white, steel], 12, 320);
      return;
    }
    cutSparks(ctx, now, last, [gold, white], 22, 440);
    cutSparks(ctx, now, cuts[0], [gold, white, steel], 12, 380);
    // The picture flashes white and a gold ring goes out from where the cuts cross
    const art = artBox(now);
    const flash = ctx.effect('battle-fx-slash-flash', art.left, art.top, art.width, art.height, 260 * f + 50);
    if (flash) {
      flash.style.borderRadius = getComputedStyle(now.querySelector<HTMLElement>('.card-art') ?? now).borderRadius;
      flash.animate(
        [{ opacity: 0.9 }, { opacity: 0.55, offset: 0.3 }, { opacity: 0 }],
        { duration: 260 * f, easing: 'ease-out', fill: 'both' }
      );
    }
    const at = mid(art);
    const d = now.getBoundingClientRect().width * 0.55;
    ctx.effect('battle-fx-slash-ring', at.x - d / 2, at.y - d / 2, d, d, 520 * f + 50)?.animate(
      [
        { transform: 'scale(0.35)', opacity: 0 },
        { transform: 'scale(0.8)', opacity: 1, offset: 0.15 },
        { transform: 'scale(2.7)', opacity: 0 }
      ],
      { duration: 520 * f, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }
    );
  }, SLASH_HIT_MS * f);
}

/** Whether BattleFX draws the cuts for this event (not under reduced motion). */
export const slashDrawn = (ev: BattleEvent | null | undefined) => slashPlays(ev) && !motionReduced();
