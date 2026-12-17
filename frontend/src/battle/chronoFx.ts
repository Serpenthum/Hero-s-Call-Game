// Timekeeper's Chrono Shift, as drawn in the battle. A small brass clock winds up over Timekeeper's card, flies to
// the ally it orders and rings on that card; then the ally's own ability plays as if the ally had used it (its own
// picture when it has one: Fireball, Elemental Strike, the Beast's attack, Declare War...). This module decides
// when it plays and what the ally's part is; BattleFX plays that part CHRONO_LEAD_MS later and battleSound times
// the sounds from the same constant.
import type { BattleEvent } from '../battleAnimations';
import { motionReduced, type AreaCtx } from './areaFx';

// ---- Timing at Normal speed (ms; times the speed factor) ----
// The clock winds on Timekeeper, leaves at CHRONO_FLY_AT, is on the ally at CHRONO_RING_AT and rings there
const CHRONO_FLY_AT = 200;
const CHRONO_RING_AT = 400;
const CHRONO_END_MS = 680;
/** The ally's ability starts this long after the event. */
export const CHRONO_LEAD_MS = 520;

const SVG = 'http://www.w3.org/2000/svg';

export interface ChronoPlan {
  /** The ally's card. */
  allyKey: string;
  /** The event as the ally's own: it is the actor, the ability is its own, and so are the hit and the crit. */
  act: BattleEvent;
}

/**
 * Timekeeper's Chrono Shift that ordered an ally's ability. null for every other event, and for an ordered Hack
 * (its steal plays the moment the event arrives: battle/hackMotion.ts).
 */
export function chronoPlan(ev: BattleEvent | null | undefined): ChronoPlan | null {
  if (!ev || ev.kind !== 'ability' || ev.abilityName !== 'Chrono Shift' || !ev.actor || ev.control?.length) return null;
  const commands = ev.commands ?? [];
  // The ally's ability is noted once it has run: after the attacks it ordered itself (Declare War)
  const at = commands.map(c => c.kind).lastIndexOf('ability');
  const order = commands[at];
  const cut = order ? order.key.lastIndexOf(':') : -1;
  if (!order || cut < 1 || order.key === ev.actor.key) return null;
  const rest = commands.filter((_, i) => i !== at);
  const act: BattleEvent = {
    ...ev,
    actor: { playerId: order.key.slice(0, cut), heroIndex: Number(order.key.slice(cut + 1)), key: order.key, name: order.name },
    abilityName: order.abilityName ?? null,
    // An older server does not say: the ability then plays the plain way
    cast: order.cast ?? null,
    variant: order.variant ?? null,
    hit: order.hit,
    crit: order.crit,
    targetKey: order.targetKey ?? ev.targetKey ?? null,
    commands: rest.length ? rest : undefined,
    ordered: true,
  };
  return { allyKey: order.key, act };
}

/** How long the ally's ability waits for the clock, in ms at Normal speed. 0 for every other event, and when nothing is drawn. */
export function chronoLeadMs(ev: BattleEvent | null | undefined, drawn = true): number {
  return drawn && !motionReduced() && chronoPlan(ev) ? CHRONO_LEAD_MS : 0;
}

// ---- Drawing ----

const mid = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
const artPoint = (card: HTMLElement) => mid((card.querySelector<HTMLElement>('.card-art') ?? card).getBoundingClientRect());
const rgbOf = (hex: string) => {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16) || 0;
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
};

// A clock face: twelve marks and two hands (the hands turn; see playChronoShift)
function clock() {
  const root = document.createElementNS(SVG, 'svg');
  root.setAttribute('viewBox', '0 0 40 40');
  root.setAttribute('aria-hidden', 'true');
  const add = (tag: string, attrs: Record<string, string>) => {
    const el = document.createElementNS(SVG, tag);
    Object.entries(attrs).forEach(([name, value]) => el.setAttribute(name, value));
    root.appendChild(el);
    return el;
  };
  for (let i = 0; i < 12; i++) {
    const long = i % 3 === 0;
    add('path', { d: `M20 ${long ? 3.5 : 4.5}V${long ? 8 : 6.5}`, 'stroke-width': long ? '2' : '1.2', transform: `rotate(${i * 30} 20 20)` });
  }
  const hour = add('path', { d: 'M20 21V12', 'stroke-width': '2.8' });
  const minute = add('path', { d: 'M20 21V6.5', 'stroke-width': '1.8' });
  add('circle', { cx: '20', cy: '20', r: '2', stroke: 'none' });
  return { root, hour, minute };
}

/**
 * Chrono Shift. A clock winds up over Timekeeper's picture (its hands race forward), flies to `ally` and rings
 * there: two rings go out of it and the ally's card glows, ready to act. `findAlly`: the ally's card now. All of
 * it is over a little after CHRONO_LEAD_MS, when BattleFX starts the ally's ability.
 */
export function playChronoShift(ctx: AreaCtx, timekeeper: HTMLElement, ally: HTMLElement, findAlly: () => HTMLElement | null) {
  const { f } = ctx;
  const cw = timekeeper.getBoundingClientRect().width;
  const from = artPoint(timekeeper);
  const to = artPoint(ally);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const brass = ctx.token('--fav-gold');
  const glow = ctx.token('--chrono-glow');

  timekeeper.animate(
    [{ transform: 'scale(1)' }, { transform: 'scale(1.05)', offset: 0.35 }, { transform: 'scale(1)' }],
    { duration: 320 * f, easing: 'ease-out' }
  );

  const d = cw * 0.46;
  const dial = ctx.effect('battle-fx-chrono-clock', from.x - d / 2, from.y - d / 2, d, d, CHRONO_END_MS * f + 50);
  if (dial) {
    const { root, hour, minute } = clock();
    dial.appendChild(root);
    const at = (ms: number) => ms / CHRONO_END_MS;
    const there = `translate(${dx}px, ${dy}px)`;
    dial.animate(
      [
        { transform: 'translate(0, 0) scale(0.3)', opacity: 0 },
        { transform: 'translate(0, 0) scale(1.1)', opacity: 1, offset: at(90) },
        { transform: 'translate(0, 0) scale(1)', opacity: 1, offset: at(CHRONO_FLY_AT), easing: 'cubic-bezier(.5,0,.3,1)' },
        { transform: `${there} scale(0.9)`, opacity: 1, offset: at(CHRONO_RING_AT) },
        { transform: `${there} scale(1.2)`, opacity: 1, offset: at(CHRONO_RING_AT + 70) },
        { transform: `${there} scale(1)`, opacity: 1, offset: at(CHRONO_LEAD_MS) },
        { transform: `${there} scale(1.5)`, opacity: 0 }
      ],
      { duration: CHRONO_END_MS * f, fill: 'both' }
    );
    // Time runs ahead: the minute hand three times round while the hour hand makes a quarter turn
    const turn = (hand: SVGElement, deg: number) => {
      hand.style.transformOrigin = '20px 20px';
      hand.animate([{ transform: 'rotate(0deg)' }, { transform: `rotate(${deg}deg)` }],
        { duration: CHRONO_LEAD_MS * f, easing: 'cubic-bezier(.3,0,.2,1)', fill: 'both' });
    };
    turn(minute, 1080);
    turn(hour, 90);
  }

  // A few sparks trail the clock on its way
  for (let i = 1; i <= 3; i++) {
    ctx.later(() => {
      ctx.burst(from.x + dx * (i / 4), from.y + dy * (i / 4), [brass, glow], 3, { speed: 50, gravity: 40, life: 0.4 });
    }, (CHRONO_FLY_AT + ((CHRONO_RING_AT - CHRONO_FLY_AT) * i) / 4) * f);
  }

  // It rings on the ally: two rings, a few sparks, and the card glows until it acts
  ctx.later(() => {
    const card = findAlly();
    if (!card) return;
    const p = artPoint(card);
    [0, 110].forEach(delay => {
      ctx.effect('battle-fx-chrono-ring', p.x - d / 2, p.y - d / 2, d, d, (420 + delay) * f + 50)?.animate(
        [{ transform: 'scale(0.6)', opacity: 0 }, { transform: 'scale(1)', opacity: 1, offset: 0.15 }, { transform: 'scale(2.6)', opacity: 0 }],
        { duration: 420 * f, delay: delay * f, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }
      );
    });
    ctx.burst(p.x, p.y, [brass, glow, '#ffffff'], 12, { speed: 140, gravity: -30, life: 0.6 });
    const rgb = rgbOf(glow);
    card.animate(
      [
        { boxShadow: `0 0 0 0 rgba(${rgb}, 0)` },
        { boxShadow: `0 0 0 3px rgba(${rgb}, 0.95), 0 0 24px 8px rgba(${rgb}, 0.75)`, offset: 0.3 },
        { boxShadow: `0 0 0 3px rgba(${rgb}, 0.95), 0 0 24px 8px rgba(${rgb}, 0.75)`, offset: 0.6 },
        { boxShadow: `0 0 0 0 rgba(${rgb}, 0)` }
      ],
      { duration: 420 * f }
    );
  }, CHRONO_RING_AT * f);
}
