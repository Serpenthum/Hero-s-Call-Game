// A heal on a hero: motes of life rise off the card.
//   A heal:      a soft green glow wells up from the card's foot, and green motes and small plus signs drift up
//                over the picture. At the impact the card's rim lights green and the "+N" slams.
//   A critical:  more motes, gold and green, with four-point stars among them. At the impact the card flashes, a
//                gold ring and a green ring go out, sparks fountain up and big gold crosses and stars float up.
//
// Which heals: every hero whose health went up in an event (healsOf), whatever healed it: an ability, a special, a
// lifesteal, a turn change. Keyed on the heal itself, never on a hero's name. Two heals have their own pictures and
// get none of this (their numbers still read "+N"): Angel's Resurrect (BattleFX pillarOfLight) and Diplomat's Peace Treaty (battle/decreeFx.ts).
//
// A critical heal (healCritKeys): every die the heal rolled shows its highest face. A lifesteal (Vitality Drain,
// Sanguine Renewal) heals by the damage it drained, so its dice are that damage's dice. A heal to full on a kill
// (Reaper's Soul Harvest: the log row marked 'healed to full', with no dice) is always a critical. Any other heal
// that rolled nothing (a flat heal) never is. The dice come with the battle log (LogRow.dice
// and .sides, on the reply the event came with); App notes the cards on the event (BattleEvent.healCrits).
//
// How it plugs in (the same way as battle/slashFx.ts):
// - The impact is where the event's numbers slam (300 ms into an ability: HEAL_HIT_MS). BattleFX calls playHealRise
//   up to HEAL_HIT_MS before it, so most motes are in the air by then, and playHealImpact at it.
// - BattleFX owns the timers and the fixed layer (ctx), so animations off plays nothing, and a press that hurries
//   BattleFX hurries the motes too. Only throwaway elements in that layer are added, and only transform and opacity
//   are animated.
// - Under reduced motion none of this plays: the heal falls back to the plain green glow and the number.
import type { BattleEvent } from '../battleAnimations';
import { motionReduced } from './areaFx';
import { ownPicture } from './decreeFx';
import { keyOf, type DicePlayer } from './dice/specs';
import type { LogEntry, LogRow } from './log';
import type { SummonCtx } from './summonFx';

// Timing at Normal speed (ms; BattleFX multiplies by the speed factor).
// The impact: an ability's usual one (the same as SLASH_HIT_MS and ABILITY_DELAY in sound/heroSounds.ts)
export const HEAL_HIT_MS = 300;
// The motes leave the card's foot over this long from the start
export const HEAL_SPAWN_MS = 380;
export const HEAL_CRIT_SPAWN_MS = 330;
const GLOW_MS = 1050;
const GLOW_CRIT_MS = 1450;
const RIM_MS = 600;
const RIM_CRIT_MS = 900;
const LIFT_MS = 380;
const LIFT_CRIT_MS = 520;
// A critical's big crosses and stars leave one after another from the impact
const BIG_FIRST_MS = 40;
const BIG_STEP_MS = 45;

export const HEAL_MOTES = 18;
export const HEAL_CRIT_MOTES = 26;
export const HEAL_CRIT_BIG_MOTES = 9;

export interface HealPlay {
  /** The healed hero's card. */
  key: string;
  /** The HP it gained. */
  amount: number;
  crit: boolean;
}

// The log's mark on a hero that defeated its target and was healed to full for it (backend/battleLog.js)
const TO_FULL = 'healed to full';

// A heal's verdict: its dice all at their highest face; or, with no dice at all, a heal to full on a kill
const critRow = (row: LogRow) => {
  const { dice, sides } = row;
  if (!dice || dice.length === 0) return (row.chips ?? []).some(chip => chip.text === TO_FULL);
  return !!sides && sides.length === dice.length && dice.every((d, i) => d === sides[i]);
};

/**
 * The cards whose heal in these log entries was a critical: every heal on the card rolled its dice's highest faces,
 * or was a heal to full on a kill (Soul Harvest). `entries`: the entries one reply brought; `players`: the game's, by side.
 */
export function healCritKeys(entries: LogEntry[] | null | undefined, players: DicePlayer[]): string[] {
  const byKey = new Map<string, boolean>();
  (entries ?? []).forEach(entry => {
    const rows = [...(entry.rows ?? []), ...(entry.reactions ?? []).flatMap(r => r.rows ?? [])];
    rows.forEach(row => {
      if (row.outcome !== 'heal' || !row.amount || row.amount <= 0) return;
      const key = keyOf(row.target, players);
      if (!key) return;
      byKey.set(key, (byKey.get(key) ?? true) && critRow(row));
    });
  });
  return Array.from(byKey.entries()).filter(([, crit]) => crit).map(([key]) => key);
}

/**
 * The heals of one event that play this effect: every hero whose health went up, except the ally Angel's Resurrect
 * brings back and everything in a Peace Treaty. `critKeys`: the cards whose heal was a critical (healCritKeys).
 */
export function healsOf(ev: BattleEvent | null | undefined, critKeys: string[] | null | undefined = ev?.healCrits): HealPlay[] {
  if (!ev || ownPicture(ev) === 'peace') return [];
  const raised = new Set((ev.triggers ?? []).filter(t => t.special === 'Resurrect' && t.targetKey).map(t => t.targetKey));
  return ev.targets
    .filter(t => t.delta > 0 && !t.revived && !raised.has(t.key))
    .map(t => ({ key: t.key, amount: t.delta, crit: !!critKeys && critKeys.includes(t.key) }));
}

export interface HealMote {
  kind: 'dot' | 'plus' | 'star';
  gold: boolean;
  /** Where it starts: shares of the card's width and height, from its top left corner. */
  x: number;
  y: number;
  /** Its size and its sway to the sides, as shares of the card's width; its rise, as a share of the height. */
  size: number;
  sway: number;
  rise: number;
  /** How long it lives, and when it leaves (ms after the start at Normal speed). */
  lifeMs: number;
  atMs: number;
}

const between = (rand: () => number, a: number, b: number) => a + rand() * (b - a);

/** The motes that rise before and through the impact: spread along the card's foot, most in the air by HEAL_HIT_MS. */
export function healMotes(crit: boolean, rand: () => number = Math.random): HealMote[] {
  const n = crit ? HEAL_CRIT_MOTES : HEAL_MOTES;
  return Array.from({ length: n }, (_, i) => {
    const kind: HealMote['kind'] = i % 3 === 0 ? 'plus' : crit && i % 3 === 1 ? 'star' : 'dot';
    return {
      kind,
      gold: crit && i % 2 === 1,
      size: (kind === 'dot' ? between(rand, 0.07, 0.12) : between(rand, 0.11, 0.17)) * (crit ? 1.12 : 1),
      x: 0.08 + 0.84 * ((i + between(rand, 0.1, 0.9)) / n),
      y: between(rand, 0.6, 0.98),
      rise: between(rand, 0.42, 0.68) * (crit ? 1.3 : 1),
      lifeMs: between(rand, 700, 980) * (crit ? 1.1 : 1),
      sway: between(rand, -0.07, 0.07),
      atMs: between(rand, 0, crit ? HEAL_CRIT_SPAWN_MS : HEAL_SPAWN_MS),
    };
  });
}

/** A critical's big gold crosses and stars, leaving one after another from the impact (atMs: after the impact). */
export function healCritMotes(rand: () => number = Math.random): HealMote[] {
  return Array.from({ length: HEAL_CRIT_BIG_MOTES }, (_, i) => ({
    kind: i % 2 ? 'star' as const : 'plus' as const,
    gold: i % 3 !== 2,
    x: 0.1 + 0.8 * ((i * 4) % 9) / 8,
    y: between(rand, 0.55, 0.9),
    size: between(rand, 0.16, 0.24),
    rise: between(rand, 0.6, 0.85),
    lifeMs: between(rand, 800, 1000),
    sway: between(rand, -0.08, 0.08),
    atMs: BIG_FIRST_MS + i * BIG_STEP_MS,
  }));
}

const SVG = 'http://www.w3.org/2000/svg';
// In a 10 x 10 box: a rounded plus and a four-point star, each an outer shape (o) and a lighter inner one (i)
const SHAPES: Record<'plus' | 'star', [string, string]> = {
  plus: [
    'M3.4 .6Q3.4 0 4 0h2q.6 0 .6 .6v2.8h2.8q.6 0 .6 .6v2q0 .6-.6 .6H6.6v2.8q0 .6-.6 .6H4q-.6 0-.6-.6V6.6H.6Q0 6.6 0 6V4q0-.6 .6-.6h2.8z',
    'M4.3 1.5h1.4v2.8h2.8v1.4H5.7v2.8H4.3V5.7H1.5V4.3h2.8z',
  ],
  star: [
    'M5 0Q5.7 4.3 10 5Q5.7 5.7 5 10Q4.3 5.7 0 5Q4.3 4.3 5 0Z',
    'M5 2.6Q5.3 4.7 7.4 5Q5.3 5.3 5 7.4Q4.7 5.3 2.6 5Q4.7 4.7 5 2.6Z',
  ],
};

// One mote: it swells out of the card's foot, drifts up with a sway and thins out
function drawMote(ctx: SummonCtx, box: DOMRect, mote: HealMote, rand: () => number) {
  const { f } = ctx;
  const size = mote.size * box.width;
  const el = ctx.effect(
    `battle-fx-heal-mote ${mote.kind}${mote.gold ? ' gold' : ''}`,
    box.left + mote.x * box.width - size / 2, box.top + mote.y * box.height - size / 2, size, size, mote.lifeMs * f + 60
  );
  if (!el) return;
  if (mote.kind !== 'dot') {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 10 10');
    svg.setAttribute('aria-hidden', 'true');
    SHAPES[mote.kind].forEach((d, i) => {
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('class', i === 0 ? 'o' : 'i');
      path.setAttribute('d', d);
      svg.appendChild(path);
    });
    el.appendChild(svg);
  }
  const spin = mote.kind === 'star' ? between(rand, 60, 140) : mote.kind === 'plus' ? between(rand, -14, 14) : 0;
  const sway = mote.sway * box.width;
  const rise = mote.rise * box.height;
  el.animate(
    [
      { transform: 'translate(0, 0) scale(0.2) rotate(0deg)', opacity: 0 },
      { transform: `translate(${sway * 0.6}px, ${-rise * 0.22}px) scale(1.1) rotate(${spin * 0.2}deg)`, opacity: 1, offset: 0.18 },
      { transform: `translate(${-sway * 0.5}px, ${-rise * 0.6}px) scale(1) rotate(${spin * 0.6}deg)`, opacity: 1, offset: 0.6 },
      { transform: `translate(${sway * 0.3}px, ${-rise}px) scale(0.35) rotate(${spin}deg)`, opacity: 0 }
    ],
    { duration: mote.lifeMs * f, easing: 'cubic-bezier(.25,.6,.4,1)', fill: 'both' }
  );
}

// A mote leaves when its time comes, from where the card is then
function sendMotes(ctx: SummonCtx, card: HTMLElement, key: string, motes: HealMote[], rand: () => number) {
  motes.forEach(mote => ctx.later(() => {
    const now = ctx.live(card, key);
    if (now) drawMote(ctx, now.getBoundingClientRect(), mote, rand);
  }, mote.atMs * ctx.f));
}

/**
 * The glow wells up under the hero and the motes start to rise. Called up to HEAL_HIT_MS (times f) before the impact.
 */
export function playHealRise(ctx: SummonCtx, card: HTMLElement, key: string, crit: boolean, rand: () => number = Math.random) {
  const { f } = ctx;
  const box = card.getBoundingClientRect();
  const ms = crit ? GLOW_CRIT_MS : GLOW_MS;
  ctx.effect(
    `battle-fx-heal-glow${crit ? ' crit' : ''}`,
    box.left - box.width * 0.1, box.top + box.height * 0.42, box.width * 1.2, box.height * 0.58, ms * f + 60
  )?.animate(
    [
      { opacity: 0, transform: 'scale(0.7, 0.4)' },
      { opacity: crit ? 1 : 0.85, transform: 'scale(1, 1)', offset: 0.28 },
      { opacity: 0, transform: 'scale(1.05, 1.2)' }
    ],
    { duration: ms * f, easing: 'ease-out', fill: 'both' }
  );
  sendMotes(ctx, card, key, healMotes(crit, rand), rand);
}

/**
 * The impact, where the "+N" slams (BattleFX flies the number itself): the card's rim lights and the card lifts.
 * A critical bursts: a flash, a gold ring and a green one, a fountain of sparks, then big gold crosses and stars.
 */
export function playHealImpact(ctx: SummonCtx, card: HTMLElement, key: string, crit: boolean, rand: () => number = Math.random) {
  const { f } = ctx;
  const box = card.getBoundingClientRect();
  const radius = getComputedStyle(card).borderRadius;
  const over = (cls: string, ms: number) => {
    const el = ctx.effect(cls, box.left, box.top, box.width, box.height, ms * f + 60);
    if (el) {
      el.style.borderRadius = radius;
      el.style.fontSize = `${box.width / 20}px`;
    }
    return el;
  };
  const rimMs = crit ? RIM_CRIT_MS : RIM_MS;
  over(`battle-fx-heal-rim${crit ? ' crit' : ''}`, rimMs)?.animate(
    [{ opacity: 0 }, { opacity: 1, offset: 0.14 }, { opacity: crit ? 0.7 : 0.45, offset: 0.5 }, { opacity: 0 }],
    { duration: rimMs * f, easing: 'ease-out', fill: 'both' }
  );
  card.animate(
    [{ transform: 'scale(1)' }, { transform: `scale(${crit ? 1.07 : 1.025})`, offset: 0.3 }, { transform: 'scale(1)' }],
    { duration: (crit ? LIFT_CRIT_MS : LIFT_MS) * f, easing: 'cubic-bezier(.3,.7,.3,1)' }
  );
  if (!crit) return;

  over('battle-fx-heal-flash', 300)?.animate(
    [{ opacity: 0.8 }, { opacity: 0.48, offset: 0.3 }, { opacity: 0 }],
    { duration: 300 * f, easing: 'ease-out', fill: 'both' }
  );
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  const d = box.width * 0.55;
  const ring = (cls: string, from: number, to: number, ms: number, width: number) => {
    const el = ctx.effect(`battle-fx-heal-ring${cls}`, cx - d / 2, cy - d / 2, d, d, ms * f + 60);
    if (!el) return;
    el.style.setProperty('--ring-w', `${box.width * width}px`);
    el.animate(
      [
        { transform: `scale(${from})`, opacity: 0 },
        { transform: `scale(${from + (to - from) * 0.18})`, opacity: 1, offset: 0.15 },
        { transform: `scale(${to})`, opacity: 0 }
      ],
      { duration: ms * f, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }
    );
  };
  ring(' gold', 0.35, 2.7, 560, 0.03);
  ring('', 0.3, 1.9, 700, 0.018);
  // The fountain: sparks thrown up from the hero's middle, falling back (speeds from a 220 px wide card)
  const k = box.width / 220;
  ctx.burst(
    cx, box.top + box.height * 0.62,
    [ctx.token('--num-crit'), ctx.token('--card-white'), ctx.token('--num-heal'), ctx.token('--gild-1')],
    26, { speed: 520 * k, gravity: 500 * k, life: 0.75, angle: -Math.PI / 2, spread: 1.7 }
  );
  sendMotes(ctx, card, key, healCritMotes(rand), rand);
}

/** Whether BattleFX draws the motes (not under reduced motion: the plain glow plays then). */
export const healDrawn = () => !motionReduced();
