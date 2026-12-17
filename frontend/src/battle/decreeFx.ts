// Diplomat's Declare War and Peace Treaty, and Mech's Self Destruct, as drawn in the battle (mock-up picks
// 2026-12-17: "The sealed decree", "Signed and sealed", "Instant blast"). This module decides when each plays and
// when its numbers land, and draws the pictures; BattleFX flies the numbers and battleSound times the sounds from
// the same constants.
import type { BattleEvent } from '../battleAnimations';
import { motionReduced, type AreaCtx } from './areaFx';

// ---- Timing at Normal speed (ms; times the speed factor) ----
// Declare War: the decree flies, the seal stamps, then one commanded attack after the other
const WAR_DECREE_MS = 300;
const WAR_SEAL_AT = 280;
const WAR_SEAL_MS = 360;
export const WAR_FIRST_HIT_MS = 620;
export const WAR_HIT_GAP_MS = 360;
const WAR_LUNGE_MS = 420;
const WAR_SEAL_AFTER_MS = 240;
export const warHitMs = (i: number) => WAR_FIRST_HIT_MS + i * WAR_HIT_GAP_MS;
// Peace Treaty: the parchment unrolls, is signed and sealed, turns to light, and everyone is healed
const PEACE_UNROLL_AT = 80;
const PEACE_UNROLL_MS = 180;
const PEACE_SIGN_AT = 300;
const PEACE_SIGN_MS = 320;
const PEACE_SEAL_AT = 660;
const PEACE_LIGHT_AT = 900;
export const PEACE_HEAL_MS = 1080;
// Self Destruct: the card pulls in, goes off, and every number lands
const BLAST_MS = 120;
export const BLAST_HIT_MS = 180;

const SVG = 'http://www.w3.org/2000/svg';

export type OwnPicture = 'war' | 'peace' | 'blast';

/** Which of this module's pictures an event is, by the ability's name; null for every other event. */
export function ownPicture(ev: BattleEvent | null | undefined): OwnPicture | null {
  if (!ev || ev.kind !== 'ability' || !ev.actor) return null;
  if (ev.abilityName === 'Declare War') return warPlan(ev) ? 'war' : null;
  // The two activated specials are never commanded by another hero
  if (ev.commands?.length) return null;
  if (ev.abilityName === 'Peace Treaty') return 'peace';
  if (ev.abilityName === 'Self Destruct') return 'blast';
  return null;
}

export interface WarHit {
  /** The ally that attacks. */
  key: string;
  hit: boolean;
  crit: boolean;
  /** HP the target lost to this attack (0: a miss, or the hit was blocked). */
  lost: number;
  /** The target's HP once this attack is in. */
  hpAfter: number;
  /** This attack defeated the target. */
  died: boolean;
  /** When it lands, from the event's start. */
  atMs: number;
}
export interface WarPlan {
  targetKey: string;
  hits: WarHit[];
  /**
   * Each attack has its own number, and they add up to what the target lost. false (an older server, or the
   * target's HP changed by more than the attacks): the charges still play, and the target's whole change lands as
   * one number with the first attack, as every other row does.
   */
  split: boolean;
}

/**
 * Diplomat's own Declare War: the allies it sent, in order. An attack on a target that is already down is left out
 * (the server still rolls it, as a miss). null when the event is not one, or names no target.
 */
export function warPlan(ev: BattleEvent | null | undefined): WarPlan | null {
  if (!ev || ev.kind !== 'ability' || ev.abilityName !== 'Declare War' || !ev.actor || !ev.targetKey) return null;
  const commands = ev.commands ?? [];
  if (!commands.length || commands.some(c => c.kind !== 'attack')) return null;
  const targetKey = ev.targetKey;
  const row = ev.targets.find(t => t.key === targetKey);
  const total = row && row.delta < 0 ? -row.delta : 0;
  const known = commands.every(c => typeof c.lost === 'number' && c.lost >= 0);
  const sum = known ? commands.reduce((n, c) => n + (c.lost ?? 0), 0) : -1;
  // A target brought back inside the event (Resurrect) plays the usual way, in two numbers
  const split = known && sum === total && (!row || (row.delta <= 0 && !row.revived && (row.hpAfter > 0 || row.died)));
  const hits: WarHit[] = [];
  let hp = row ? row.hpAfter - row.delta : 0;
  let down = false;
  commands.forEach(c => {
    if (down) return;
    const lost = split ? c.lost ?? 0 : 0;
    hp -= lost;
    const died = split && !!row?.died && lost > 0 && hp <= 0;
    hits.push({ key: c.key, hit: c.hit, crit: c.crit, lost, hpAfter: Math.max(0, hp), died, atMs: warHitMs(hits.length) });
    down = died;
  });
  return { targetKey, hits, split };
}

/**
 * When this event's impact is (the numbers of every row this module does not time itself, the sound), in ms at
 * Normal speed: Declare War's first attack, Peace Treaty's light, Self Destruct's blast. null for every other
 * event, and when nothing is drawn.
 */
export function decreeImpactMs(ev: BattleEvent | null | undefined, drawn = true): number | null {
  if (!ev || !drawn || motionReduced()) return null;
  const own = ownPicture(ev);
  return own === 'war' ? WAR_FIRST_HIT_MS : own === 'peace' ? PEACE_HEAL_MS : own === 'blast' ? BLAST_HIT_MS : null;
}

/** How long after the impact Declare War's target falls: with the attack that defeats it. 0 otherwise. */
export function warDeathSlamMs(ev: BattleEvent | null | undefined, drawn = true): number {
  if (!drawn || motionReduced()) return 0;
  const plan = warPlan(ev);
  const last = plan?.split ? plan.hits.find(h => h.died) : undefined;
  return last ? last.atMs - WAR_FIRST_HIT_MS : 0;
}

// ---- Drawing ----

const mid = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
const artPoint = (card: HTMLElement) => {
  const art = (card.querySelector<HTMLElement>('.card-art') ?? card).getBoundingClientRect();
  return { x: art.left + art.width / 2, y: art.top + art.height / 2 };
};
const rgbOf = (hex: string) => {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16) || 0;
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
};
function svg(viewBox: string, build: (add: (tag: string, attrs: Record<string, string>) => SVGElement) => void) {
  const root = document.createElementNS(SVG, 'svg');
  root.setAttribute('viewBox', viewBox);
  root.setAttribute('aria-hidden', 'true');
  build((tag, attrs) => {
    const el = document.createElementNS(SVG, tag);
    Object.entries(attrs).forEach(([name, value]) => el.setAttribute(name, value));
    root.appendChild(el);
    return el;
  });
  return root;
}
// Crossed swords, for the wax seal
const swords = () => svg('0 0 32 32', add => {
  add('path', { d: 'M7 5L21 19M25 5L11 19', 'stroke-width': '2.6' });
  add('path', { d: 'M17.5 22.5l5-5M9.5 17.5l5 5', 'stroke-width': '2.6' });
  add('path', { d: 'M21.5 19.5L26 24M10.5 19.5L6 24', 'stroke-width': '3.6' });
});
// An olive sprig, for the treaty's seal
const olive = () => svg('0 0 32 32', add => {
  add('path', { d: 'M5 28C10 20 18 12 29 7', fill: 'none', 'stroke-width': '1.8', 'stroke-linecap': 'round' });
  ([[9, 22, -50], [13, 14, -65], [19, 8.5, -20], [16, 24, 20], [21, 17, 10], [26, 11, 25]] as const).forEach(([x, y, r]) =>
    add('ellipse', { cx: `${x}`, cy: `${y}`, rx: '5.2', ry: '2.3', transform: `rotate(${r} ${x} ${y})`, stroke: 'none' }));
});
function ring(ctx: AreaCtx, cls: string, x: number, y: number, d: number, ms: number, to: number, delay = 0) {
  return ctx.effect(`battle-fx-decree-ring ${cls}`, x - d / 2, y - d / 2, d, d, ms + delay + 50)?.animate(
    [{ transform: 'scale(0.3)', opacity: 0 }, { transform: 'scale(0.5)', opacity: 1, offset: 0.12 }, { transform: `scale(${to})`, opacity: 0 }],
    { duration: ms, delay, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }
  );
}
// A card above its neighbours for a while (it leaves its place)
function lift(ctx: AreaCtx, card: HTMLElement, ms: number) {
  const prev = card.style.zIndex;
  card.style.zIndex = '60';
  ctx.later(() => { card.style.zIndex = prev; }, ms);
}

export interface WarCharge {
  /** The ally's card, looked up when its turn comes (null: it left the page). */
  find: () => HTMLElement | null;
  hit: boolean;
  crit: boolean;
  atMs: number;
}

/**
 * Declare War. Diplomat sends a decree to `target`, a red wax seal with crossed swords stamps onto it, and each
 * commanded ally in turn glows red and charges the sealed card (charge.atMs: when it lands; BattleFX puts the
 * number, the jolt or the dodge there). The seal fades after the last charge. `findTarget`: the target's card now.
 */
export function playDeclareWar(ctx: AreaCtx, diplomat: HTMLElement, target: HTMLElement, findTarget: () => HTMLElement | null, charges: WarCharge[]) {
  const { f } = ctx;
  const d = diplomat.getBoundingClientRect();
  const t = target.getBoundingClientRect();
  const cw = t.width;
  const from = mid(d);
  // The seal sits in the picture's upper right: clear of the stat gems on the left and of the number in the middle
  const sealAt = (r: DOMRect) => ({ x: r.left + r.width * 0.74, y: r.top + r.height * 0.2 });
  const to = sealAt(t);
  const red = ctx.token('--ember-hi');
  const last = charges.length ? charges[charges.length - 1].atMs : WAR_FIRST_HIT_MS;
  const sealUntil = last + WAR_SEAL_AFTER_MS;

  lift(ctx, diplomat, 320 * f);
  diplomat.animate(
    [{ transform: 'scale(1)' }, { transform: 'scale(1.05)', offset: 0.35 }, { transform: 'scale(1)' }],
    { duration: 320 * f, easing: 'ease-out' }
  );

  // The decree: a small written sheet, from Diplomat to the target
  const w = cw * 0.25;
  const h = cw * 0.32;
  const sheet = ctx.effect('battle-fx-decree', from.x - w / 2, from.y - h / 2, w, h, (WAR_DECREE_MS + 60) * f + 50);
  if (sheet) {
    sheet.style.fontSize = `${cw}px`;
    for (let i = 0; i < 3; i++) sheet.appendChild(document.createElement('i'));
    sheet.appendChild(document.createElement('b'));
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    sheet.animate(
      [
        { transform: 'translate(0, 0) scale(0.4)', opacity: 0 },
        { transform: 'translate(0, 0) scale(1)', opacity: 1, offset: 0.22 },
        { transform: `translate(${dx}px, ${dy}px) rotate(-10deg) scale(1)`, opacity: 1, offset: 0.9 },
        { transform: `translate(${dx}px, ${dy}px) rotate(-10deg) scale(0.5)`, opacity: 0 }
      ],
      { duration: (WAR_DECREE_MS + 60) * f, easing: 'cubic-bezier(.3,.1,.3,1)', fill: 'both' }
    );
  }

  // The seal stamps down and stays on the target until the last attack is in
  const size = cw * 0.38;
  ctx.later(() => {
    const card = findTarget();
    if (!card) return;
    const r = card.getBoundingClientRect();
    const { x, y } = sealAt(r);
    const stay = (sealUntil - WAR_SEAL_AT) * f;
    const seal = ctx.effect('battle-fx-war-seal', x - size / 2, y - size / 2, size, size, stay + 50);
    if (seal) {
      seal.appendChild(swords());
      const land = (WAR_SEAL_MS - WAR_SEAL_AT) / (sealUntil - WAR_SEAL_AT);
      seal.animate(
        [
          { transform: 'scale(2.4) rotate(-20deg)', opacity: 0 },
          { transform: 'scale(1) rotate(0deg)', opacity: 1, offset: land },
          { transform: 'scale(1.08)', opacity: 1, offset: land * 1.5 },
          { transform: 'scale(1)', opacity: 1, offset: land * 2.2 },
          { transform: 'scale(1)', opacity: 1, offset: 1 - (200 / (sealUntil - WAR_SEAL_AT)) },
          { transform: 'scale(1.5)', opacity: 0 }
        ],
        { duration: stay, fill: 'both' }
      );
    }
    ctx.later(() => {
      ring(ctx, 'battle-fx-decree-ring--war', x, y, size * 1.1, 400 * f, 2.2);
      ctx.burst(x, y, [red, ctx.token('--ember'), '#ffffff'], 12, { speed: 150, gravity: 120, life: 0.5 });
      findTarget()?.animate(
        [{ transform: 'translate(0, 0)' }, { transform: 'translate(0, 4px) scale(0.985)', offset: 0.3 }, { transform: 'translate(0, 0)' }],
        { duration: 200 * f }
      );
    }, (WAR_SEAL_MS - WAR_SEAL_AT) * f);
  }, WAR_SEAL_AT * f);

  // One ally after the other: a red glow, then the charge; its streak crosses the target as it lands
  charges.forEach((charge, i) => {
    const start = Math.max(0, charge.atMs - WAR_LUNGE_MS / 2);
    ctx.later(() => {
      const ally = charge.find();
      const card = findTarget();
      if (!ally || !card || ally === card) return;
      const a = mid(ally.getBoundingClientRect());
      const b = mid(card.getBoundingClientRect());
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      lift(ctx, ally, (WAR_LUNGE_MS + 40) * f);
      ally.animate(
        [
          { boxShadow: `0 0 0 0 rgba(${rgbOf(red)}, 0)` },
          { boxShadow: `0 0 0 3px rgba(${rgbOf(red)}, 0.95), 0 0 26px 8px rgba(${rgbOf(red)}, 0.8)`, offset: 0.3 },
          { boxShadow: `0 0 0 3px rgba(${rgbOf(red)}, 0.95), 0 0 26px 8px rgba(${rgbOf(red)}, 0.8)`, offset: 0.65 },
          { boxShadow: `0 0 0 0 rgba(${rgbOf(red)}, 0)` }
        ],
        { duration: (WAR_LUNGE_MS + 120) * f }
      );
      const side = i % 2 === 0 ? 1 : -1;
      ally.animate(
        charge.hit
          ? [
              { transform: 'translate(0, 0) scale(1)' },
              { transform: `translate(${-dx * 0.05}px, ${-dy * 0.05}px) scale(1.02)`, offset: 0.2 },
              { transform: `translate(${dx * 0.5}px, ${dy * 0.5}px) scale(1.08)`, offset: 0.5 },
              { transform: 'translate(0, 0) scale(1)' }
            ]
          // A miss swings past and stumbles back
          : [
              { transform: 'translate(0, 0) scale(1) rotate(0deg)' },
              { transform: `translate(${-dx * 0.05}px, ${-dy * 0.05}px) scale(1.02) rotate(0deg)`, offset: 0.2 },
              { transform: `translate(${dx * 0.42}px, ${dy * 0.42}px) scale(1.06) rotate(${side * 9}deg)`, offset: 0.5 },
              { transform: `translate(${dx * 0.18}px, ${dy * 0.18}px) scale(1) rotate(${-side * 4}deg)`, offset: 0.75 },
              { transform: 'translate(0, 0) scale(1) rotate(0deg)' }
            ],
        { duration: WAR_LUNGE_MS * f, easing: 'ease-in-out' }
      );
    }, start * f);
    if (!charge.hit) return;
    ctx.later(() => {
      const card = findTarget();
      if (!card) return;
      const p = artPoint(card);
      const long = card.getBoundingClientRect().width * (charge.crit ? 1.05 : 0.88);
      const thick = Math.max(8, cw * 0.065);
      const streak = ctx.effect(`battle-fx-war-slash${charge.crit ? ' crit' : ''}`, p.x - long / 2, p.y - thick / 2, long, thick, 520 * f + 50);
      const turn = `rotate(${i % 2 === 0 ? 38 : -38}deg)`;
      streak?.animate(
        [
          { transform: turn, clipPath: 'inset(0 100% 0 0)', opacity: 0 },
          { transform: turn, clipPath: 'inset(0 0 0 0)', opacity: 1, offset: 0.18 },
          { transform: turn, clipPath: 'inset(0 0 0 0)', opacity: 1, offset: 0.6 },
          { transform: turn, clipPath: 'inset(0 0 0 0)', opacity: 0 }
        ],
        { duration: 520 * f, fill: 'both' }
      );
    }, Math.max(0, charge.atMs - 30) * f);
  });
}

/**
 * Peace Treaty. A parchment unrolls in the middle of the board (between the two teams), a signature writes itself,
 * a gold seal stamps down, and the treaty turns into warm light that washes over the whole board. BattleFX heals
 * every hero at PEACE_HEAL_MS. `cards`: every card on the board.
 */
export function playPeaceTreaty(ctx: AreaCtx, diplomat: HTMLElement, cards: HTMLElement[]) {
  const { f } = ctx;
  const boxes = (cards.length ? cards : [diplomat]).map(card => card.getBoundingClientRect());
  const left = Math.min(...boxes.map(r => r.left));
  const right = Math.max(...boxes.map(r => r.right));
  const top = Math.min(...boxes.map(r => r.top));
  const bottom = Math.max(...boxes.map(r => r.bottom));
  const cw = diplomat.getBoundingClientRect().width;
  const x = (left + right) / 2;
  const y = (top + bottom) / 2;
  const w = cw * 1.76;
  const h = cw * 0.64;

  lift(ctx, diplomat, 320 * f);
  diplomat.animate(
    [{ transform: 'scale(1)' }, { transform: 'scale(1.05)', offset: 0.35 }, { transform: 'scale(1)' }],
    { duration: 320 * f, easing: 'ease-out' }
  );

  const total = PEACE_LIGHT_AT + 140;
  const sheet = ctx.effect('battle-fx-treaty', x - w / 2, y - h / 2, w, h, total * f + 50);
  if (sheet) {
    sheet.style.fontSize = `${cw}px`;
    const title = document.createElement('span');
    title.className = 'battle-fx-treaty-title';
    title.textContent = 'Peace Treaty';
    const line = document.createElement('i');
    const pen = svg('0 0 170 40', add => add('path', {
      d: 'M4 28c8-22 14-22 14-6s8 12 14-4c4-10 8-8 8 2s8 8 12-2 10-10 12 2c2 8 10 6 16-4s12-8 14 2 12 8 22-6c6-8 14-6 30 2',
      pathLength: '100', 'stroke-dasharray': '100 100', 'stroke-dashoffset': '100'
    }));
    pen.classList.add('battle-fx-treaty-pen');
    const seal = document.createElement('b');
    seal.appendChild(olive());
    sheet.append(title, pen, line, seal);

    const at = (ms: number) => ms / total;
    sheet.animate(
      [
        { transform: 'scaleX(0.06)', opacity: 0 },
        { transform: 'scaleX(0.06)', opacity: 1, offset: at(PEACE_UNROLL_AT) },
        { transform: 'scaleX(1)', opacity: 1, offset: at(PEACE_UNROLL_AT + PEACE_UNROLL_MS) },
        { transform: 'scaleX(1)', opacity: 1, offset: at(PEACE_LIGHT_AT) },
        { transform: 'scale(1.25)', opacity: 0 }
      ],
      { duration: total * f, fill: 'both' }
    );
    pen.querySelector('path')?.animate(
      [{ strokeDashoffset: 100 }, { strokeDashoffset: 0 }],
      { duration: PEACE_SIGN_MS * f, delay: PEACE_SIGN_AT * f, easing: 'ease-in-out', fill: 'both' }
    );
    seal.animate(
      [{ transform: 'scale(2.4)', opacity: 0 }, { transform: 'scale(1)', opacity: 1, offset: 0.7 }, { transform: 'scale(1.1)', opacity: 1, offset: 0.85 }, { transform: 'scale(1)', opacity: 1 }],
      { duration: 120 * f, delay: PEACE_SEAL_AT * f, fill: 'both' }
    );
  }

  // The treaty turns to light: a warm wash over the whole board and two waves out of the middle
  ctx.later(() => {
    const wash = ctx.effect('battle-fx-treaty-light', 0, 0, window.innerWidth, window.innerHeight, 520 * f + 50);
    if (wash) {
      wash.style.setProperty('--at-x', `${x}px`);
      wash.style.setProperty('--at-y', `${y}px`);
      wash.animate([{ opacity: 0 }, { opacity: 0.75, offset: 0.2 }, { opacity: 0 }], { duration: 520 * f, fill: 'both' });
    }
    const d = cw * 1.2;
    ring(ctx, 'battle-fx-decree-ring--gold battle-fx-decree-ring--thick', x, y, d, 600 * f, 4.2, 60 * f);
    ring(ctx, 'battle-fx-decree-ring--heal', x, y, d, 600 * f, 4.2, 160 * f);
    ctx.burst(x, y, [ctx.token('--fav-gold'), ctx.token('--num-heal'), '#ffffff'], 30, { speed: 260, gravity: -40, life: 0.9 });
  }, PEACE_LIGHT_AT * f);
}

/**
 * Self Destruct. No warning: Mech's card pulls in for an instant and goes off. The whole board flashes and shakes,
 * two shockwaves race out, a scorch mark stays on every card that was hit (`hit`) and fades, and smoke rises from
 * what is left of Mech. BattleFX lands every number at BLAST_HIT_MS.
 */
export function playSelfDestruct(ctx: AreaCtx, mech: HTMLElement, hit: HTMLElement[]) {
  const { f } = ctx;
  const m = mech.getBoundingClientRect();
  const at = mid(m);
  const cw = m.width;

  lift(ctx, mech, 400 * f);
  mech.animate(
    [
      { transform: 'scale(1)' },
      { transform: 'scale(0.86)', offset: 0.24 },
      { transform: 'scale(1.2)', offset: 0.36 },
      { transform: 'scale(0.97)', offset: 0.66 },
      { transform: 'scale(1)' }
    ],
    { duration: (BLAST_MS + 220) * f }
  );
  ctx.effect('battle-fx-blast-core', m.left, m.top, m.width, m.height, (BLAST_MS + 60) * f + 50)?.animate(
    [{ opacity: 0 }, { opacity: 1, offset: 0.55 }, { opacity: 0 }],
    { duration: (BLAST_MS + 60) * f, fill: 'both' }
  );

  ctx.later(() => {
    const flash = ctx.effect('battle-fx-blast-flash', 0, 0, window.innerWidth, window.innerHeight, 320 * f + 50);
    if (flash) {
      flash.style.setProperty('--at-x', `${at.x}px`);
      flash.style.setProperty('--at-y', `${at.y}px`);
      flash.animate([{ opacity: 0 }, { opacity: 0.85, offset: 0.15 }, { opacity: 0 }], { duration: 320 * f, fill: 'both' });
    }
    ring(ctx, 'battle-fx-decree-ring--white battle-fx-decree-ring--blast', at.x, at.y, cw, 400 * f, 7);
    ring(ctx, 'battle-fx-decree-ring--flame battle-fx-decree-ring--thick', at.x, at.y, cw, 500 * f, 6, 100 * f);
    ctx.burst(at.x, at.y, ['#ffffff', ctx.token('--mode-flame-core'), ctx.token('--fx-flame'), ctx.token('--ember')], 46, { speed: 520, gravity: 160, life: 0.8 });
    // Shake .game-board, not .battle-layout (the fixed action bar must stay put); offsets stay negative so the
    // scrollable overflow never grows
    document.querySelector('.game-board')?.animate(
      [
        { transform: 'translate(0, 0)' },
        { transform: 'translate(-10px, -6px)' },
        { transform: 'translate(0, -1px)' },
        { transform: 'translate(-7px, -4px)' },
        { transform: 'translate(-1px, 0)' },
        { transform: 'translate(-3px, -2px)' },
        { transform: 'translate(0, 0)' }
      ],
      { duration: 340 * f }
    );
  }, BLAST_MS * f);

  // Scorch marks on what was hit, as the numbers land
  ctx.later(() => {
    hit.forEach(card => {
      if (!card.isConnected) return;
      const r = card.getBoundingClientRect();
      ctx.effect('battle-fx-scorch', r.left, r.top, r.width, r.height, 1050 * f + 50)?.animate(
        [{ opacity: 0 }, { opacity: 0.95, offset: 0.07 }, { opacity: 0.8, offset: 0.5 }, { opacity: 0 }],
        { duration: 1050 * f, fill: 'both' }
      );
    });
  }, BLAST_HIT_MS * f);

  // Smoke off the wreck
  for (let i = 0; i < 5; i++) {
    ctx.later(() => {
      const d = cw * 0.26;
      const px = m.left + cw * (0.28 + ((i * 37) % 70) / 160);
      ctx.effect('battle-fx-blast-smoke', px - d / 2, m.top + m.height * 0.45, d, d, 800 * f + 50)?.animate(
        [
          { transform: 'translateY(0) scale(0.4)', opacity: 0 },
          { transform: `translateY(${-cw * 0.12}px) scale(1)`, opacity: 0.85, offset: 0.15 },
          { transform: `translateY(${-cw * 0.65}px) scale(1.9)`, opacity: 0 }
        ],
        { duration: 800 * f, easing: 'ease-out', fill: 'both' }
      );
    }, (BLAST_MS + 200 + i * 140) * f);
  }
}
