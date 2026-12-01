// The dice themselves: four real solids drawn on a 2D canvas (no 3D library), thrown along a bouncing path
// and always landing with the rolled number facing the player.

type V3 = [number, number, number];
type M3 = [V3, V3, V3];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 => mul(a, 1 / (len(a) || 1));
const mv = (m: M3, v: V3): V3 => [dot(m[0], v), dot(m[1], v), dot(m[2], v)];
const mm = (a: M3, b: M3): M3 => {
  const cols = [0, 1, 2].map(j => mv(a, [b[0][j], b[1][j], b[2][j]]));
  return [0, 1, 2].map(i => [cols[0][i], cols[1][i], cols[2][i]]) as M3;
};
const rot = (axis: V3, ang: number): M3 => {
  const [x, y, z] = norm(axis), c = Math.cos(ang), s = Math.sin(ang), t = 1 - c;
  return [
    [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
    [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c],
  ];
};

type Kind = 'd4' | 'd6' | 'd8' | 'd20';

interface Face {
  idx: number[]; // corners, in order around the face
  c: V3; // centre
  n: V3; // outward normal
  u: V3; // the number's "up"
  r: V3; // the number's "right"
  fs: number; // number height, in model units
  j: number; // 0..1, fixed per face: varies the colour blend so no two faces match
  num: number;
}

interface Solid {
  kind: Kind;
  v: V3[];
  faces: Face[];
  tilt: M3; // the resting pose leans a little, so the die still reads as a solid
}

function buildSolid(kind: Kind): Solid {
  const P = (1 + Math.sqrt(5)) / 2;
  let v: V3[] = [];
  if (kind === 'd4') v = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]];
  if (kind === 'd6') for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) v.push([x, y, z]);
  if (kind === 'd8') v = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  if (kind === 'd20') for (const a of [-1, 1]) for (const b of [-P, P]) v.push([0, a, b], [a, b, 0], [b, 0, a]);
  v = v.map(norm);

  const groups: number[][] = [];
  if (kind === 'd6') {
    for (let ax = 0; ax < 3; ax++) for (const s of [-1, 1]) groups.push(v.map((_, i) => i).filter(i => Math.sign(v[i][ax]) === s));
  } else {
    // every triangle whose three corners are all one edge apart
    let edge = Infinity;
    for (let i = 0; i < v.length; i++) for (let k = i + 1; k < v.length; k++) edge = Math.min(edge, len(sub(v[i], v[k])));
    const near = (i: number, k: number) => Math.abs(len(sub(v[i], v[k])) - edge) < 1e-6;
    for (let i = 0; i < v.length; i++) for (let k = i + 1; k < v.length; k++) for (let m = k + 1; m < v.length; m++)
      if (near(i, k) && near(k, m) && near(i, m)) groups.push([i, k, m]);
  }

  const scale = { d4: 0.92, d6: 1.2, d8: 1.0, d20: 1.22 }[kind];
  const faces: Face[] = groups.map((idx, i) => {
    const c = mul(idx.reduce((s, k) => add(s, v[k]), [0, 0, 0] as V3), 1 / idx.length);
    const n = norm(c);
    const e1 = norm(sub(v[idx[0]], c)), e2 = cross(n, e1);
    const angle = (k: number) => Math.atan2(dot(sub(v[k], c), e2), dot(sub(v[k], c), e1));
    const order = idx.slice().sort((a, b) => angle(a) - angle(b));
    const mid = mul(add(v[order[0]], v[order[1]]), 0.5);
    const u = kind === 'd6' ? norm(sub(mid, c)) : norm(sub(v[order[0]], c));
    const h = Math.sin((i + 1) * 12.9898) * 43758.5453;
    return { idx: order, c, n, u, r: cross(u, n), fs: len(sub(mid, c)) * scale, j: h - Math.floor(h), num: 0 };
  });

  // Opposite faces add up to N + 1, as on real dice (a D4 has no opposite faces)
  const N = faces.length;
  if (kind === 'd4') faces.forEach((f, i) => { f.num = i + 1; });
  else {
    const lows: number[] = [];
    for (let k = 1; k <= N / 2; k++) lows.push(k);
    lows.sort((a, b) => ((a * 7) % 11) - ((b * 7) % 11));
    let li = 0;
    for (const f of faces) {
      if (f.num) continue;
      const opp = faces.find(g => len(add(g.c, f.c)) < 1e-6) as Face;
      const k = lows[li++], flip = li % 2 === 0;
      f.num = flip ? N + 1 - k : k;
      opp.num = flip ? k : N + 1 - k;
    }
  }

  const [tx, ty] = { d4: [-0.42, 0.34], d6: [-0.3, 0.27], d8: [-0.26, 0.22], d20: [-0.13, 0.1] }[kind];
  return { kind, v, faces, tilt: mm(rot([1, 0, 0], tx), rot([0, 1, 0], ty)) };
}

const solids: Partial<Record<Kind, Solid>> = {};
const solidFor = (sides: number): Solid => {
  // A size the game has no solid for is drawn as a D20 carrying the rolled number
  const kind: Kind = sides === 4 ? 'd4' : sides === 6 ? 'd6' : sides === 8 ? 'd8' : 'd20';
  return (solids[kind] ||= buildSolid(kind));
};

// bone = hit checks, ruby = damage, emerald = healing. Each face blends from the first pair to the second.
export type DieLook = 'bone' | 'ruby' | 'emerald';
type RGB = [number, number, number];
const LOOKS: Record<DieLook, { light: RGB; dark: RGB; light2: RGB; dark2: RGB; ink: string; edge: string }> = {
  bone: { light: [252, 246, 232], dark: [130, 118, 96], light2: [236, 206, 158], dark2: [120, 84, 62], ink: '#1b1512', edge: 'rgba(255,255,255,.6)' },
  ruby: { light: [226, 60, 70], dark: [80, 10, 22], light2: [250, 122, 64], dark2: [98, 8, 58], ink: '#fff3dc', edge: 'rgba(255,170,160,.55)' },
  emerald: { light: [64, 200, 122], dark: [8, 70, 46], light2: [170, 228, 88], dark2: [6, 74, 88], ink: '#f4ffe6', edge: 'rgba(190,255,200,.55)' },
};
const NUMBER_FONT = '"Alegreya Sans", "Segoe UI", system-ui, sans-serif';
const LIGHT = norm([-0.45, 0.7, 0.75]);
const HALF = norm(add(LIGHT, [0, 0, 1]));
const CAM = 4.2; // camera distance, in die radii: a gentle perspective

// Ask the browser for the heavy weights before the first die is drawn (canvas text does not wait for fonts)
export function preloadDiceFont() {
  try {
    document.fonts?.load(`800 20px ${NUMBER_FONT}`);
    document.fonts?.load(`900 20px ${NUMBER_FONT}`);
  } catch { /* the fallback font is fine */ }
}

export type ThrowFrom = 'left' | 'right' | 'top' | 'bottom';

export interface ThrowOptions {
  sides: number;
  value: number; // the number it lands on
  look: DieLook;
  at: [number, number]; // where it comes to rest, as fractions of the canvas
  size: number; // radius, as a fraction of the canvas width
  from: ThrowFrom;
  durMs: number;
}

export interface Die {
  crit(): void; // the number turns red, bursts out of the face, sparks fly
  dim(): void; // the die that did not count (advantage), or a miss
  leave(): void; // fade away
}

interface LiveDie extends Die {
  solid: Solid;
  look: DieLook;
  value: number;
  shown: number; // the face that carries the number
  size: number;
  path: Array<[number, number]>;
  segs: number[];
  total: number;
  target: M3;
  a1: V3; a2: V3; th1: number; th2: number;
  t0: number; dur: number;
  critAt: number; dimmed: boolean; dimK: number; outAt: number; outMs: number;
}

const LEAVE_MS = 240;
const RUSH_K = 0.12; // a rushed throw takes this share of its time (the same share as playDice's rushed waits)
const RUSH_LAND_MS = 80; // a die in the air when the rush begins is at rest this soon after
const RUSH_LEAVE_MS = 100; // a rushed die fades this fast, so it is gone before the next one lands on its spot
const clamp01 = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0); // NaN and negatives give 0

export class DiceStage {
  private ctx: CanvasRenderingContext2D | null;
  private dice: LiveDie[] = [];
  private raf = 0;
  private dead = false;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private rushed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d');
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = canvas.clientWidth;
    this.h = canvas.clientHeight;
    canvas.width = Math.round(this.w * this.dpr);
    canvas.height = Math.round(this.h * this.dpr);
  }

  throw(o: ThrowOptions): Die {
    const solid = solidFor(o.sides);
    const face = solid.faces.find(f => f.num === o.value) || solid.faces.reduce((a, b) => (b.num > a.num ? b : a));
    const W = this.w, H = this.h;
    const j = () => (Math.random() - 0.5) * 0.12;
    const way: Record<ThrowFrom, Array<[number, number]>> = {
      left: [[-0.3 * W, (0.15 + j()) * H], [(0.84 + j()) * W, (0.6 + j()) * H], [(0.3 + j()) * W, (0.55 + j()) * H]],
      right: [[1.3 * W, (0.15 + j()) * H], [(0.16 + j()) * W, (0.6 + j()) * H], [(0.7 + j()) * W, (0.55 + j()) * H]],
      top: [[(0.2 + j()) * W, -0.25 * H], [(0.75 + j()) * W, (0.7 + j()) * H], [(0.3 + j()) * W, (0.5 + j()) * H]],
      bottom: [[(0.8 + j()) * W, 1.25 * H], [(0.3 + j()) * W, (0.22 + j()) * H], [(0.72 + j()) * W, (0.55 + j()) * H]],
    };
    const path: Array<[number, number]> = [...way[o.from], [o.at[0] * W, o.at[1] * H]];
    const segs = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i][0], p[1] - path[i][1]));
    const kick = () => this.kick();
    const leaveMs = () => (this.rushed ? RUSH_LEAVE_MS : LEAVE_MS);
    const d: LiveDie = {
      solid, look: o.look, value: o.value, shown: face.num, size: o.size * W, path, segs,
      total: segs.reduce((a, b) => a + b, 0),
      target: [face.r, face.u, face.n],
      a1: [Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5],
      a2: [Math.random() - 0.5, Math.random() - 0.5, Math.random()],
      th1: (4.5 + Math.random() * 2) * Math.PI * (Math.random() < 0.5 ? -1 : 1),
      th2: (2.5 + Math.random() * 2) * Math.PI,
      t0: performance.now(), dur: Math.max(1, o.durMs * (this.rushed ? RUSH_K : 1)),
      critAt: 0, dimmed: false, dimK: 0, outAt: 0, outMs: LEAVE_MS,
      crit() { d.critAt = performance.now(); kick(); },
      dim() { d.dimmed = true; kick(); },
      // a die never starts to fade before it has come to rest on its number
      leave() { if (!d.outAt) { d.outAt = Math.max(performance.now(), d.t0 + d.dur); d.outMs = leaveMs(); kick(); } },
    };
    this.dice.push(d);
    this.kick();
    return d;
  }

  leaveAll() { this.dice.forEach(d => d.leave()); }

  // Rushed: every die still in the air jumps ahead on its path, the spin all but spent, and is at rest on its
  // rolled number within RUSH_LAND_MS; dice thrown from now on take RUSH_K of their time.
  hurry(now: number): void {
    this.rushed = true;
    for (const d of this.dice) d.dur = Math.min(d.dur, Math.max(1, now - d.t0 + RUSH_LAND_MS));
    this.kick();
  }

  // Back to the normal speed for later throws
  calm(): void { this.rushed = false; }

  // How long until every die is at rest, in ms (0 when they all are)
  restIn(now: number): number {
    return this.dice.reduce((ms, d) => Math.max(ms, d.t0 + d.dur - now), 0);
  }

  // Where the dice rest: the centre of their rest spots, as fractions of the canvas (null with no dice). Dice
  // fading out (a rushed D20) are left out, unless every die is fading.
  restCentre(): [number, number] | null {
    const staying = this.dice.filter(d => !d.outAt);
    const dice = staying.length ? staying : this.dice;
    const n = dice.length;
    if (!n || !this.w || !this.h) return null;
    const sum = dice.reduce((s, d) => { const end = d.path[d.path.length - 1]; return [s[0] + end[0], s[1] + end[1]]; }, [0, 0]);
    return [sum[0] / n / this.w, sum[1] / n / this.h];
  }

  destroy() {
    this.dead = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.dice = [];
  }

  private kick() {
    if (!this.raf && !this.dead) this.raf = requestAnimationFrame(t => this.frame(t));
  }

  private frame(now: number) {
    this.raf = 0;
    const ctx = this.ctx;
    if (!ctx || this.dead) return;
    const dpr = this.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    this.dice = this.dice.filter(d => !d.outAt || now - d.outAt < d.outMs);

    let moving = false;
    for (const d of this.dice) {
      // The frame's clock and performance.now() can be a few ms apart either way, so every share of a time is
      // kept inside 0..1: a die is never drawn past its rest, bigger than itself or see-through the wrong way.
      const t = clamp01((now - d.t0) / (d.dur || 1));
      const s = 1 - (1 - t) * (1 - t);
      // where along the bouncing path
      let dist = s * d.total, i = 0;
      while (i < d.segs.length - 1 && dist > d.segs[i]) dist -= d.segs[i++];
      const q = clamp01(dist / (d.segs[i] || 1)), a = d.path[i], b = d.path[i + 1];
      const cm = d.critAt ? Math.max(0, now - d.critAt) : -1;
      const jolt = cm >= 0 && cm < 320 ? Math.sin(cm / 18) * d.size * 0.07 * (1 - cm / 320) : 0;
      const x = a[0] + (b[0] - a[0]) * q + jolt, y = a[1] + (b[1] - a[1]) * q;
      const hop = t < 1 ? Math.sin(Math.PI * q) * [1, 0.5, 0.2][i] : 0;
      // the spin runs down to nothing exactly as the die arrives, so it stops on the rolled face
      const spin = Math.pow(1 - t, 2.2);
      const R = mm(d.solid.tilt, mm(rot(d.a1, d.th1 * spin), mm(rot(d.a2, d.th2 * spin), d.target)));
      const since = now - (d.t0 + d.dur);
      let scale = 1 + hop * 0.32;
      if (since > 0 && since < 200) scale += Math.sin((since / 200) * Math.PI) * 0.13; // the landing thud
      if (cm >= 0 && cm < 320) scale += Math.sin((cm / 320) * Math.PI) * 0.16;
      let alpha = 1;
      if (d.dimmed) { d.dimK = Math.min(1, d.dimK + 0.08); alpha *= 1 - 0.68 * d.dimK; scale *= 1 - 0.2 * d.dimK; }
      if (d.outAt) { const k = clamp01((now - d.outAt) / d.outMs); alpha *= 1 - k; scale *= 1 - 0.3 * k; }

      // shadow on the portrait
      const sx = x + hop * d.size * 0.3, sy = y + d.size * (0.25 + hop * 0.5);
      const sh = ctx.createRadialGradient(sx, sy, 0, sx, sy, d.size * 1.25);
      sh.addColorStop(0, `rgba(0,0,0,${0.5 * alpha * (1 - hop * 0.5)})`);
      sh.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = sh;
      ctx.fillRect(x - d.size * 2, y - d.size * 2, d.size * 4, d.size * 4.5);

      this.drawDie(d, R, x, y, d.size * scale, alpha, cm, now);

      if (cm >= 0 && cm < 520) {
        const k = cm / 520, e = 1 - (1 - k) * (1 - k);
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(1.5, d.size * 0.06 * (1 - k));
        for (let r = 0; r < 12; r++) {
          const ang = (r / 12) * Math.PI * 2 + 0.2;
          const r1 = d.size * (1.05 + e * 0.7), r2 = r1 + d.size * (0.5 - 0.3 * k) * (r % 2 ? 1 : 0.55);
          ctx.strokeStyle = r % 2 ? `rgba(255,70,40,${1 - k})` : `rgba(255,220,120,${1 - k})`;
          ctx.beginPath();
          ctx.moveTo(x + Math.cos(ang) * r1, y + Math.sin(ang) * r1);
          ctx.lineTo(x + Math.cos(ang) * r2, y + Math.sin(ang) * r2);
          ctx.stroke();
        }
      }
      if (now - d.t0 < d.dur + 220 || d.outAt || d.critAt || (d.dimmed && d.dimK < 1)) moving = true;
    }
    if (moving) this.kick();
  }

  private drawDie(d: LiveDie, R: M3, cx: number, cy: number, size: number, alpha: number, critMs: number, now: number) {
    const ctx = this.ctx as CanvasRenderingContext2D, dpr = this.dpr;
    const L = LOOKS[d.look], geo = d.solid;
    if (critMs >= 0) {
      const glow = 0.7 * (0.75 + 0.25 * Math.sin(now / 90)) * alpha;
      const g = ctx.createRadialGradient(cx, cy, size * 0.4, cx, cy, size * 2);
      g.addColorStop(0, `rgba(255,90,40,${0.8 * glow})`);
      g.addColorStop(0.5, `rgba(255,190,60,${0.35 * glow})`);
      g.addColorStop(1, 'rgba(255,200,60,0)');
      ctx.fillStyle = g;
      ctx.fillRect(cx - size * 2, cy - size * 2, size * 4, size * 4);
    }
    const pts = geo.v.map(p => {
      const q = mv(R, p), k = CAM / (CAM - q[2]);
      return [cx + q[0] * size * k, cy - q[1] * size * k];
    });
    const vis: Array<{ f: Face; n: V3; c: V3 }> = [];
    for (const f of geo.faces) {
      const n = mv(R, f.n), c = mv(R, f.c);
      if (dot(n, [-c[0], -c[1], CAM - c[2]]) > 0) vis.push({ f, n, c });
    }
    vis.sort((a, b) => a.c[2] - b.c[2]);
    ctx.globalAlpha = alpha;
    ctx.lineJoin = 'round';
    for (const { f, n, c } of vis) {
      const lum = Math.min(1, 0.3 + 0.72 * Math.max(0, dot(n, LIGHT)));
      const spec = Math.pow(Math.max(0, dot(n, HALF)), 26) * 0.35;
      const shade = (dk: RGB, lt: RGB) => dk.map((v, i) => Math.round(Math.min(255, v + (lt[i] - v) * lum + 255 * spec)));
      const colA = shade(L.dark, L.light), colB = shade(L.dark2, L.light2);
      ctx.beginPath();
      f.idx.forEach((i, k) => (k ? ctx.lineTo(pts[i][0], pts[i][1]) : ctx.moveTo(pts[i][0], pts[i][1])));
      ctx.closePath();
      const pa = pts[f.idx[f.j > 0.5 ? 0 : 1]], pb = pts[f.idx[f.j > 0.5 ? 2 : f.idx.length - 1]];
      const grad = ctx.createLinearGradient(pa[0], pa[1], pb[0], pb[1]);
      const mix = colA.map((v, i) => Math.round(v + (colB[i] - v) * 0.35));
      grad.addColorStop(0, `rgb(${colA})`);
      grad.addColorStop(0.3 + f.j * 0.4, `rgb(${mix})`);
      grad.addColorStop(1, `rgb(${colB})`);
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.strokeStyle = L.edge;
      ctx.lineWidth = Math.max(1, size * 0.028);
      ctx.stroke();

      if (n[2] <= 0.18) continue;
      // The number is drawn in the face's own plane (model units x 100, so the font size stays sane)
      const k = (CAM / (CAM - c[2])) * size, r = mv(R, f.r), u = mv(R, f.u), s = k / 100;
      const text = String(f.num === d.shown ? d.value : f.num);
      const narrow = text.length > 1 ? 0.84 : 1;
      const ty = f.fs * (geo.kind === 'd6' ? 6 : 16);
      ctx.save();
      ctx.setTransform(dpr * r[0] * s, dpr * -r[1] * s, dpr * -u[0] * s, dpr * u[1] * s, dpr * (cx + c[0] * k), dpr * (cy - c[1] * k));
      ctx.globalAlpha = alpha * Math.min(1, (n[2] - 0.18) / 0.3);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (critMs >= 0 && f.num === d.shown) {
        const p = Math.min(1, critMs / 280), back = 1 + 2.7 * Math.pow(p - 1, 3) + 1.7 * Math.pow(p - 1, 2);
        const k2 = 1 + 0.5 * back + (p >= 1 ? 0.07 * Math.sin(critMs / 110) : 0);
        ctx.translate(0, ty);
        ctx.scale(k2, k2);
        ctx.font = `900 ${f.fs * 100 * narrow}px ${NUMBER_FONT}`;
        ctx.shadowColor = 'rgba(255,40,10,.95)';
        ctx.shadowBlur = size * 0.45 * dpr;
        ctx.lineJoin = 'round';
        ctx.lineWidth = f.fs * 22;
        ctx.strokeStyle = '#fff4cf';
        ctx.strokeText(text, 0, 0);
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#d6121a';
        ctx.fillText(text, 0, 0);
      } else {
        ctx.font = `800 ${f.fs * 100 * narrow}px ${NUMBER_FONT}`;
        ctx.fillStyle = L.ink;
        ctx.fillText(text, 0, ty);
      }
      ctx.restore();
      ctx.globalAlpha = alpha;
    }
    ctx.globalAlpha = 1;
  }
}
