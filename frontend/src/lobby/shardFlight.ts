// The loose pieces of an achievement plaque: the ring and sparks as its medal is stamped, a very hard feat's
// storm of sparks and rising embers, the shards that burst out of the plaque, hang and stream into the lobby's
// Binder tile, and the tile's answer (its icon bumps and its glow flashes as each shard lands; then rings open
// from it, the glow holds and the amount rises out of it). Everything here is an overlay (.shard-fx, on the page
// body) or a transform or opacity on the tile, so nothing changes the lobby's layout.
// A reveal that plays to its end leaves its last pieces to finish by themselves. One cut short by a tap loses
// every piece at once, and the Binder answers there and then: the shards are in it either way.
// Look: styles/AchievementReveal.css. Timings: revealTimings.ts (the approved mockup's).
import type { AchievementStrength } from '../types';
import { ACHIEVEMENT_FX_MS, SHARD_FX_MS as S } from './revealTimings';

const NEVER = new Promise<void>(() => undefined);

// No Web Animations (an old browser, a test page) or reduced motion: nothing flies
const canAnimate = () => typeof document !== 'undefined' && typeof Element.prototype.animate === 'function'
  && !(typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

const TIER: Record<AchievementStrength, number> = { normal: 1, hard: 2, very_hard: 3 };

// How many shards fly, how big, and how they hang before they go: a small fan over the plaque for a step, a ring
// round the amount for a hard feat, a wide ring of twelve for a very hard one
const SHARDS: Record<AchievementStrength, { n: number; size: number; radius: number; fan: boolean; spin: number }> = {
  normal: { n: 3, size: 17, radius: 26, fan: true, spin: 90 },
  hard: { n: 6, size: 20, radius: 46, fan: false, spin: 200 },
  very_hard: { n: 12, size: 23, radius: 92, fan: false, spin: 360 },
};

// Every run still on the page, so leaving the lobby can take them all away
const runs = new Set<Run>();

// One plaque's pieces: its timers, animations and nodes, so a skip can end all of it at once
class Run {
  dead = false;
  private timers = new Set<number>();
  private anims = new Set<Animation>();
  private nodes = new Set<Element>();

  constructor() { runs.add(this); }

  wait(ms: number): Promise<void> {
    if (this.dead) return NEVER;
    return new Promise(resolve => {
      const timer = window.setTimeout(() => { this.timers.delete(timer); resolve(); }, ms);
      this.timers.add(timer);
    });
  }

  anim(el: Element, frames: Keyframe[], options: KeyframeAnimationOptions): Promise<void> {
    if (this.dead) return NEVER;
    const animation = el.animate(frames, { fill: 'backwards', easing: 'ease-out', ...options });
    this.anims.add(animation);
    return new Promise(resolve => {
      const finished = () => { this.anims.delete(animation); if (!this.dead) resolve(); };
      animation.finished.then(finished, finished);
    });
  }

  // A piece on the overlay, centred on (x, y) in the window
  put(className: string, x: number, y: number, vars?: Record<string, string>, child?: Node): HTMLElement {
    const node = document.createElement('div');
    node.className = className;
    node.style.left = `${x}px`;
    node.style.top = `${y}px`;
    if (vars) for (const name in vars) node.style.setProperty(name, vars[name]);
    if (child) node.appendChild(child);
    layer().appendChild(node);
    this.nodes.add(node);
    return node;
  }

  drop(node: Element) {
    this.nodes.delete(node);
    node.remove();
  }

  kill() {
    if (this.dead) return;
    this.dead = true;
    this.timers.forEach(timer => window.clearTimeout(timer));
    this.anims.forEach(animation => animation.cancel());
    this.nodes.forEach(node => node.remove());
    this.timers.clear();
    this.anims.clear();
    this.nodes.clear();
    runs.delete(this);
  }
}

function layer(): HTMLElement {
  let el = document.querySelector<HTMLElement>('.shard-fx');
  if (!el) {
    el = document.createElement('div');
    el.className = 'shard-fx';
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
  }
  return el;
}

interface Box { x: number; y: number; w: number; h: number; cx: number; cy: number }
function box(el: Element): Box {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
}

// The plaque's own scale (AchievementReveal.css sets --k: larger on a computer than on a sideways phone)
function scaleOf(el: Element): number {
  const k = parseFloat(getComputedStyle(el).getPropertyValue('--k'));
  return Number.isFinite(k) && k > 0 ? k : 1;
}

interface BurstOptions {
  n: number; dist: number; size?: number; colors: string[]; dur: number; grav?: number; from?: number; arc?: number; delay?: number;
}

// Sparks thrown out from a point, falling a little
function burst(r: Run, k: number, x: number, y: number, o: BurstOptions) {
  for (let i = 0; i < o.n; i++) {
    const angle = (o.from ?? 0) + (i / o.n) * (o.arc ?? Math.PI * 2) + rnd(-0.25, 0.25);
    const dist = o.dist * k * rnd(0.55, 1);
    const grav = (o.grav ?? 18) * k;
    const node = r.put('shard-piece shard-piece--spark', x, y, { '--sz': `${(o.size ?? 4) * k * rnd(0.7, 1.3)}px`, '--c': o.colors[i % o.colors.length] });
    const dx = Math.cos(angle) * dist;
    const dy = Math.sin(angle) * dist;
    r.anim(node, [
      { transform: 'translate(0,0) scale(1)', opacity: 1 },
      { transform: `translate(${dx * 0.7}px,${dy * 0.7 + grav * 0.2}px) scale(1)`, opacity: 1, offset: 0.45 },
      { transform: `translate(${dx}px,${dy + grav}px) scale(.2)`, opacity: 0 },
    ], { duration: o.dur * rnd(0.75, 1.15), delay: o.delay ?? 0, fill: 'both', easing: 'cubic-bezier(.1,.6,.3,1)' }).then(() => r.drop(node));
  }
}

// A ring that opens and fades
function ring(r: Run, k: number, x: number, y: number, o: { size: number; color: string; to: number; dur: number }) {
  const node = r.put('shard-piece shard-piece--ring', x, y, { '--sz': `${o.size * k}px`, '--c': o.color });
  r.anim(node, [{ transform: 'scale(.3)', opacity: 0.95 }, { transform: `scale(${o.to})`, opacity: 0 }], { duration: o.dur, fill: 'both' })
    .then(() => r.drop(node));
}

interface FlightOptions { delay: number; out: number; hang: number; dur: number; bend: number; spin: number }
type Point = { x: number; y: number };

// A shard pops out of the plaque to its place, hangs a beat, then flies along a curve to the Binder, speeding up
// and turning as it goes
function flight(r: Run, node: Element, mid: Point, end: Point, o: FlightOptions): Promise<void> {
  const total = o.out + o.hang + o.dur;
  const steps = 14;
  const frames: Keyframe[] = [
    { transform: 'translate(0,0) scale(.2)', opacity: 0, offset: 0 },
    { transform: `translate(${mid.x * 0.8}px,${mid.y * 0.8}px) scale(1.2)`, opacity: 1, offset: (o.out * 0.6) / total },
    { transform: `translate(${mid.x}px,${mid.y}px) scale(1)`, opacity: 1, offset: o.out / total },
    { transform: `translate(${mid.x * 1.05}px,${mid.y * 1.05 - 2}px) scale(1) rotate(${o.spin * 0.15}deg)`, opacity: 1, offset: (o.out + o.hang) / total },
  ];
  const vx = end.x - mid.x;
  const vy = end.y - mid.y;
  const len = Math.hypot(vx, vy) || 1;
  const cx = (mid.x + end.x) / 2 - (vy / len) * o.bend;
  const cy = (mid.y + end.y) / 2 + (vx / len) * o.bend;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const e = Math.pow(t, 2.1);
    const u = 1 - e;
    const x = u * u * mid.x * 1.05 + 2 * u * e * cx + e * e * end.x;
    const y = u * u * (mid.y * 1.05 - 2) + 2 * u * e * cy + e * e * end.y;
    frames.push({
      transform: `translate(${x}px,${y}px) scale(${1 - 0.3 * e}) rotate(${o.spin * (0.15 + 0.85 * e)}deg)`,
      opacity: 1,
      offset: (o.out + o.hang + o.dur * t) / total,
    });
  }
  return r.anim(node, frames, { duration: total, delay: o.delay, fill: 'both', easing: 'linear' }).then(() => r.drop(node));
}

// "+60" on its blue chip, centred over the Binder tile (and never off the screen)
function amountChip(r: Run, k: number, tile: Element, shardIcon: Node | null, shards: number, big: boolean): HTMLElement {
  // One amount at a time over the tile: a newer one takes the place of one still rising
  layer().querySelectorAll('.shard-gain').forEach(old => old.remove());
  const chip = r.put(`shard-gain${big ? ' shard-gain--big' : ''}`, 0, 0);
  if (shardIcon) chip.appendChild(shardIcon.cloneNode(true));
  chip.append(`+${shards}`);
  const at = box(tile);
  const width = chip.offsetWidth;
  const height = chip.offsetHeight;
  chip.style.left = `${Math.max(4, Math.min(window.innerWidth - width - 4, at.cx - width / 2))}px`;
  chip.style.top = `${Math.max(4, Math.min(window.innerHeight - height - 4, at.y - height - 6 * k))}px`;
  return chip;
}

// The Binder answers: rings for the bigger ones, the glow holds, and the amount rises out of the tile
function answer(r: Run, k: number, tile: Element, strength: AchievementStrength, shards: number, shardIcon: Node | null) {
  const tier = TIER[strength];
  const at = box(tile);
  const glow = tile.querySelector('.lobby-tile-glow');
  for (let i = 0; i < tier - 1; i++) {
    const node = r.put('shard-piece--tilering', at.cx, at.cy, { '--w': `${at.w}px`, '--h': `${at.h}px` });
    r.anim(node, [{ transform: 'scale(1)', opacity: 0.9 }, { transform: 'scale(1.5,1.9)', opacity: 0 }],
      { duration: S.answerRing, delay: i * S.answerRingStagger, fill: 'both' }).then(() => r.drop(node));
  }
  if (glow) {
    r.anim(glow, [{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }],
      { duration: S.answerGlow + S.answerGlowPerTier * tier });
  }
  const chip = amountChip(r, k, tile, shardIcon, shards, tier === 3);
  const lasts = S.amount + S.amountPerTier * tier;
  r.anim(chip, [
    { transform: 'translateY(14px) scale(.5)', opacity: 0 },
    { transform: 'translateY(0) scale(1.12)', opacity: 1, offset: 0.2 },
    { transform: 'translateY(-2px) scale(1)', opacity: 1, offset: 0.75 },
    { transform: 'translateY(-14px) scale(1)', opacity: 0 },
  ], { duration: lasts, fill: 'both' }).then(() => r.drop(chip));
  // The last sparks and embers are long gone by then: the run is over
  r.wait(lasts + 100).then(() => r.kill());
}

export interface PlaquePieces {
  // The plaque is first seen
  drop(): void;
  // Its medal is stamped
  stamp(): void;
  // Its shards burst out and stream into the Binder tile
  shards(): void;
  // The reveal is over: played to its end (the last pieces finish by themselves) or cut short
  end(): void;
}

interface PlaqueOptions {
  // The plaque's root (.ach-reveal) and the lobby it plays in (its Binder tile is the target)
  root: HTMLElement;
  lobby: ParentNode;
  strength: AchievementStrength;
  shards: number;
}

/** The loose pieces of one achievement plaque. Each step is called as the reveal reaches its phase. */
export function plaquePieces({ root, lobby, strength, shards }: PlaqueOptions): PlaquePieces {
  const still: PlaquePieces = { drop() {}, stamp() {}, shards() {}, end() {} };
  if (!canAnimate()) return still;

  const T = ACHIEVEMENT_FX_MS[strength];
  const tier = TIER[strength];
  const k = scaleOf(root);
  const r = new Run();
  const done = new Set<string>();
  const once = (step: string) => (done.has(step) ? false : (done.add(step), true));
  const plaque = root.querySelector('.ach-plaque');
  const medal = root.querySelector('.ach-medal');
  const reward = root.querySelector('.ach-plaque-shards');
  const shardIcon = reward?.querySelector('.shard-icon') ?? null;
  const tile = lobby.querySelector<HTMLElement>('.binder-tile');
  layer().style.setProperty('--k', String(k));
  // The Binder has answered: from here the pieces finish by themselves
  let answered = false;

  return {
    drop() {
      if (!once('drop') || strength !== 'very_hard' || !plaque) return;
      // The plate slams down: a storm of sparks from under it
      r.wait(ACHIEVEMENT_FX_MS.very_hard.stormAt).then(() => {
        const p = box(plaque);
        burst(r, k, p.cx, p.cy, {
          n: 30, dist: 170, size: 5, dur: ACHIEVEMENT_FX_MS.very_hard.storm, grav: 36,
          colors: ['var(--pack-light)', 'var(--ember-glow)', 'var(--ember-hi)', 'var(--pack-glow)'],
        });
      });
    },

    stamp() {
      if (!once('stamp') || !medal || !plaque) return;
      const m = box(medal);
      const p = box(plaque);
      if (strength === 'normal') {
        burst(r, k, m.cx, m.cy, { n: 9, dist: 38, colors: ['var(--pack-glow)', 'var(--brass-hi)'], dur: T.stampSparks });
        ring(r, k, m.cx, m.cy, { size: 40, color: 'var(--brass-hi)', to: 1.9, dur: T.stampRing });
      } else if (strength === 'hard') {
        ring(r, k, m.cx, m.cy, { size: 56, color: 'var(--ember-glow)', to: 2.4, dur: T.stampRing });
        burst(r, k, m.cx, m.cy, { n: 16, dist: 78, colors: ['var(--ember-glow)', 'var(--pack-glow)', 'var(--ember-hi)'], dur: T.stampSparks, grav: 26 });
        // A few more jump off the plaque's top edge
        burst(r, k, p.cx, p.y, {
          n: 8, dist: 46, from: Math.PI, arc: Math.PI, colors: ['var(--pack-glow)', 'var(--brass-hi)'],
          dur: ACHIEVEMENT_FX_MS.hard.edgeSparks, delay: ACHIEVEMENT_FX_MS.hard.edgeSparksDelay,
        });
      } else {
        const V = ACHIEVEMENT_FX_MS.very_hard;
        ring(r, k, m.cx, m.cy, { size: 80, color: 'var(--pack-light)', to: 2.6, dur: T.stampRing });
        burst(r, k, m.cx, m.cy, { n: 16, dist: 70, colors: ['var(--pack-light)', 'var(--ember-glow)'], dur: T.stampSparks, grav: 22 });
        // Embers keep rising round the plate while it is read
        for (let i = 0; i < 22; i++) {
          const node = r.put('shard-piece shard-piece--spark', p.x + rnd(-20, p.w + 20), p.y + p.h + rnd(-10, 30) * k,
            { '--sz': `${rnd(3, 6) * k}px`, '--c': i % 3 ? 'var(--ember-spark)' : 'var(--ember-hi)' });
          r.anim(node, [
            { transform: 'translate(0,0)', opacity: 0 },
            { opacity: 0.9, offset: 0.15 },
            { transform: `translate(${rnd(-30, 30) * k}px,${-rnd(110, 210) * k}px) scale(.3)`, opacity: 0 },
          ], { duration: rnd(V.emberMin, V.emberMax), delay: rnd(0, V.emberSpread), fill: 'both' }).then(() => r.drop(node));
        }
      }
    },

    shards() {
      if (!once('shards') || !tile || !reward || !shardIcon) return;
      const shape = SHARDS[strength];
      const icon = tile.querySelector('.lobby-tile-icon') ?? tile;
      const glow = tile.querySelector('.lobby-tile-glow');
      // A step's three leave its shard; the bigger ones ring the whole amount
      const a = box(strength === 'very_hard' ? reward : shardIcon);
      const b = box(icon);
      const jobs: Promise<void>[] = [];
      for (let i = 0; i < shape.n; i++) {
        const node = r.put('shard-piece shard-piece--shard', a.cx, a.cy, { '--sz': `${shape.size * k}px` }, shardIcon.cloneNode(true));
        const angle = shape.fan ? -Math.PI / 2 + (i - (shape.n - 1) / 2) * 0.7 : (i / shape.n) * Math.PI * 2 - Math.PI / 2;
        const radius = shape.radius * k * (shape.fan ? 1 : rnd(0.85, 1.1));
        jobs.push(flight(r, node, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * (shape.fan ? 1 : 0.62) }, { x: b.cx - a.cx, y: b.cy - a.cy }, {
          delay: i * T.shardStagger, out: T.shardOut, hang: T.shardHang, dur: T.shardTravel, bend: (i % 2 ? 1 : -1) * rnd(25, 70) * k, spin: shape.spin,
        }).then(() => {
          // Each landing: the tile's icon bumps, its glow flashes, a few blue sparks; the bigger ones press it
          r.anim(icon, [{ transform: 'scale(1)' }, { transform: 'scale(1.32) rotate(-7deg)' }, { transform: 'scale(1)' }], { duration: S.tileBump });
          if (glow) r.anim(glow, [{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 0 }], { duration: S.tileFlash });
          burst(r, k, b.cx, b.cy, { n: 3, dist: 14, size: 3, colors: ['var(--shard-hot)', 'var(--shard)'], dur: S.landSparks, grav: 4 });
          if (tier > 1) r.anim(tile, [{ transform: 'none' }, { transform: 'translateY(2px) scale(.97)' }, { transform: 'none' }], { duration: S.tilePress });
        }));
      }
      Promise.all(jobs).then(() => {
        answered = true;
        answer(r, k, tile, strength, shards, shardIcon);
      });
    },

    end() {
      if (r.dead || answered) return;
      r.kill();
      // Cut short by a tap (the plaque is gone, the lobby is still there): the Binder answers at once
      if (!root.isConnected && tile?.isConnected) answer(new Run(), k, tile, strength, shards, shardIcon);
    },
  };
}

/** Animations off: the amount simply shows over the Binder tile while the plaque does. Returns its remover. */
export function showShardAmount(root: HTMLElement, lobby: ParentNode, strength: AchievementStrength, shards: number): () => void {
  const tile = lobby.querySelector('.binder-tile');
  if (!tile) return () => undefined;
  const k = scaleOf(root);
  const r = new Run();
  layer().style.setProperty('--k', String(k));
  amountChip(r, k, tile, root.querySelector('.ach-plaque-shards .shard-icon'), shards, strength === 'very_hard');
  return () => r.kill();
}

/** Takes every piece away (the lobby is left). */
export function clearShardFx(): void {
  [...runs].forEach(run => run.kill());
  document.querySelector('.shard-fx')?.remove();
}
