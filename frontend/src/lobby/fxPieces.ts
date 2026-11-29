// What the lobby's reveals share for their loose pieces (questFlight.ts: coins, XP stars and sparks; shardFlight.ts:
// shards, sparks and embers): a run of pieces that a skip can end at once, sparks thrown from a point, a ring that
// opens, and a piece's flight along a curve. Every piece is laid on an overlay on the page body and moves by
// transform and opacity only, so nothing here changes the lobby's layout.

const NEVER = new Promise<void>(() => undefined);

// No Web Animations (an old browser, a test page) or reduced motion: nothing flies, and the values simply show
export const canAnimate = () => typeof document !== 'undefined' && typeof Element.prototype.animate === 'function'
  && !(typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

export const rnd = (a: number, b: number) => a + Math.random() * (b - a);

/** The overlay of that class on the page body, made when first asked for. */
export function layer(className: string): HTMLElement {
  let el = document.querySelector<HTMLElement>(`.${className}`);
  if (!el) {
    el = document.createElement('div');
    el.className = className;
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
  }
  return el;
}

type Vars = Record<string, string>;

/** One run of pieces: its timers, animations and nodes, so a skip can end all of it at once. */
export class Run {
  dead = false;
  private timers = new Set<number>();
  private anims = new Set<Animation>();
  private nodes = new Set<Element>();
  private undo: Array<() => void> = [];

  // `layerClass`: the overlay its pieces go on. `piece`: the class its sparks and rings carry (`<piece>--spark`,
  // `<piece>--ring`), so each overlay's stylesheet draws its own.
  constructor(readonly layerClass: string, readonly piece: string) {}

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
  put(className: string, x: number, y: number, vars?: Vars, child?: Node): HTMLElement {
    const node = document.createElement('div');
    node.className = className;
    node.style.left = `${x}px`;
    node.style.top = `${y}px`;
    if (vars) for (const name in vars) node.style.setProperty(name, vars[name]);
    if (child) node.appendChild(child);
    layer(this.layerClass).appendChild(node);
    this.nodes.add(node);
    return node;
  }

  drop(node: Element) {
    this.nodes.delete(node);
    node.remove();
  }

  onKill(fn: () => void) { this.undo.push(fn); }

  kill() {
    if (this.dead) return;
    this.dead = true;
    this.timers.forEach(timer => window.clearTimeout(timer));
    this.anims.forEach(animation => animation.cancel());
    this.nodes.forEach(node => node.remove());
    this.undo.forEach(fn => fn());
    this.timers.clear();
    this.anims.clear();
    this.nodes.clear();
    this.undo = [];
  }
}

// `from` and `arc` (radians): the part of the circle the sparks leave through (all of it when left out)
export interface BurstOptions {
  n: number; dist: number; size?: number; colors: string[]; dur?: number; grav?: number; from?: number; arc?: number; delay?: number;
}

/** Sparks thrown out from a point, falling a little. `k`: the pieces' scale. */
export function burst(r: Run, k: number, x: number, y: number, o: BurstOptions) {
  for (let i = 0; i < o.n; i++) {
    const angle = (o.from ?? 0) + (i / o.n) * (o.arc ?? Math.PI * 2) + rnd(-0.25, 0.25);
    const dist = o.dist * k * rnd(0.55, 1);
    const grav = (o.grav ?? 18) * k;
    const color = o.colors[i % o.colors.length];
    const node = r.put(`${r.piece} ${r.piece}--spark`, x, y, { '--sz': `${(o.size ?? 4) * k * rnd(0.7, 1.3)}px`, '--c': color });
    const dx = Math.cos(angle) * dist;
    const dy = Math.sin(angle) * dist;
    r.anim(node, [
      { transform: 'translate(0,0) scale(1)', opacity: 1 },
      { transform: `translate(${dx * 0.7}px,${dy * 0.7 + grav * 0.2}px) scale(1)`, opacity: 1, offset: 0.45 },
      { transform: `translate(${dx}px,${dy + grav}px) scale(.2)`, opacity: 0 },
    ], { duration: (o.dur ?? 600) * rnd(0.75, 1.15), delay: o.delay ?? 0, fill: 'both', easing: 'cubic-bezier(.1,.6,.3,1)' }).then(() => r.drop(node));
  }
}

/** A ring that opens and fades. */
export function ring(r: Run, k: number, x: number, y: number, o: { size: number; color: string; to: number; dur: number }) {
  const node = r.put(`${r.piece} ${r.piece}--ring`, x, y, { '--sz': `${o.size * k}px`, '--c': o.color });
  r.anim(node, [{ transform: 'scale(.3)', opacity: 0.95 }, { transform: `scale(${o.to})`, opacity: 0 }], { duration: o.dur, fill: 'both' })
    .then(() => r.drop(node));
}

// `s1`: the piece's size as it arrives (1 is its own size). `spin`: degrees it turns on the way.
export interface FlightOptions { delay: number; out: number; hang: number; dur: number; bend: number; s1: number; spin?: number }
export type Point = { x: number; y: number };

/** A piece pops out of its spot, hangs a beat, then flies along a curve to its target, speeding up. */
export function flight(r: Run, node: Element, mid: Point, end: Point, o: FlightOptions): Promise<void> {
  const total = o.out + o.hang + o.dur;
  const spin = o.spin ?? 0;
  const steps = 14;
  const frames: Keyframe[] = [
    { transform: 'translate(0,0) scale(.2)', opacity: 0, offset: 0 },
    { transform: `translate(${mid.x * 0.8}px,${mid.y * 0.8}px) scale(1.2)`, opacity: 1, offset: (o.out * 0.6) / total },
    { transform: `translate(${mid.x}px,${mid.y}px) scale(1)`, opacity: 1, offset: o.out / total },
    { transform: `translate(${mid.x * 1.05}px,${mid.y * 1.05 - 2}px) scale(1) rotate(${spin * 0.15}deg)`, opacity: 1, offset: (o.out + o.hang) / total },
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
      transform: `translate(${x}px,${y}px) scale(${1 + (o.s1 - 1) * e}) rotate(${spin * (0.15 + 0.85 * e)}deg)`,
      opacity: 1,
      offset: (o.out + o.hang + o.dur * t) / total,
    });
  }
  return r.anim(node, frames, { duration: total, delay: o.delay, fill: 'both', easing: 'linear' }).then(() => r.drop(node));
}
