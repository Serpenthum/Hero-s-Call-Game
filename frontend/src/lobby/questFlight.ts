// The loose pieces of a quest reveal: sparks and rings by the quest row, the coins and XP stars that fly from the
// amounts beside a finished quest to the top bar, the coin number climbing as each coin lands, the XP bar
// filling, and a level up's burst and ribbon. Everything here is an overlay (.quest-fx, on the page body) that
// moves by transform and opacity only and never changes the lobby's layout. While a flight runs the top bar's
// own coin number, level text and XP fill are hidden under stand-ins that this file counts up; they are taken
// away when it ends, is skipped or is cut short, and the real values (already final) show again.
// Look: styles/QuestReveal.css. Timings: revealTimings.ts (the approved mockup's).
import { LEVEL_UP_COINS, fromAbsoluteXP, toAbsoluteXP, xpForLevel } from './revealOrder';
import { QUEST_FX_MS as T } from './revealTimings';

const EASE = 'cubic-bezier(.2,.7,.2,1)';
const NEVER = new Promise<void>(() => undefined);

// No Web Animations (an old browser, a test page) or reduced motion: nothing flies, and the values simply show
const canAnimate = () => typeof document !== 'undefined' && typeof Element.prototype.animate === 'function'
  && !(typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

// Pieces are 1.6 times larger on a computer than on a sideways phone, as in the mockup
export const pieceScale = () =>
  (typeof window.matchMedia === 'function' && window.matchMedia('(max-height: 500px)').matches ? 1 : 1.6);

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const sx = (v: number) => `scaleX(${clamp01(v)})`;

function layer(): HTMLElement {
  let el = document.querySelector<HTMLElement>('.quest-fx');
  if (!el) {
    el = document.createElement('div');
    el.className = 'quest-fx';
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
  }
  return el;
}

function centre(el: Element) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

type Vars = Record<string, string>;

// One run of pieces: its timers, animations and nodes, so a skip can end all of it at once
class Run {
  dead = false;
  private timers = new Set<number>();
  private anims = new Set<Animation>();
  private nodes = new Set<Element>();
  private undo: Array<() => void> = [];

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
    layer().appendChild(node);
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

// Sparks and rings that only decorate: they finish by themselves, whatever the reveal does next
let loose = new Run();

interface BurstOptions { n: number; dist: number; size?: number; colors: string[]; dur?: number; grav?: number }

// Sparks thrown out from a point, falling a little
function burst(r: Run, x: number, y: number, o: BurstOptions) {
  const k = pieceScale();
  for (let i = 0; i < o.n; i++) {
    const angle = (i / o.n) * Math.PI * 2 + rnd(-0.25, 0.25);
    const dist = o.dist * k * rnd(0.55, 1);
    const grav = (o.grav ?? 18) * k;
    const color = o.colors[i % o.colors.length];
    const node = r.put('quest-piece quest-piece--spark', x, y, { '--sz': `${(o.size ?? 4) * k * rnd(0.7, 1.3)}px`, '--c': color });
    const dx = Math.cos(angle) * dist;
    const dy = Math.sin(angle) * dist;
    r.anim(node, [
      { transform: 'translate(0,0) scale(1)', opacity: 1 },
      { transform: `translate(${dx * 0.7}px,${dy * 0.7 + grav * 0.2}px) scale(1)`, opacity: 1, offset: 0.45 },
      { transform: `translate(${dx}px,${dy + grav}px) scale(.2)`, opacity: 0 },
    ], { duration: (o.dur ?? 600) * rnd(0.75, 1.15), fill: 'both', easing: 'cubic-bezier(.1,.6,.3,1)' }).then(() => r.drop(node));
  }
}

// A ring that opens and fades
function ring(r: Run, x: number, y: number, o: { size: number; color: string; to: number; dur: number }) {
  const node = r.put('quest-piece quest-piece--ring', x, y, { '--sz': `${o.size * pieceScale()}px`, '--c': o.color });
  r.anim(node, [{ transform: 'scale(.3)', opacity: 0.95 }, { transform: `scale(${o.to})`, opacity: 0 }], { duration: o.dur, fill: 'both' })
    .then(() => r.drop(node));
}

const bump = (r: Run, el: Element, to = 1.35, duration: number = T.landBump) =>
  r.anim(el, [{ transform: 'scale(1)' }, { transform: `scale(${to})` }, { transform: 'scale(1)' }], { duration });

interface FlightOptions { delay: number; out: number; hang: number; dur: number; bend: number; s1: number; spin?: number }
type Point = { x: number; y: number };

// A piece pops out of its spot, hangs a beat, then flies along a curve to its target, speeding up
function flight(r: Run, node: Element, mid: Point, end: Point, o: FlightOptions): Promise<void> {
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

// Counts a number from one value to another in at most 24 steps
async function countTo(r: Run, set: (value: number) => void, from: number, to: number, duration: number) {
  const steps = Math.min(Math.abs(to - from), 24);
  for (let i = 1; i <= steps; i++) {
    await r.wait(duration / steps);
    set(Math.round(from + ((to - from) * i) / steps));
  }
  set(to);
}

function xpStar(): SVGElement {
  const holder = document.createElement('div');
  holder.innerHTML = '<svg class="xp-star" viewBox="0 0 24 24" aria-hidden="true">'
    + '<path d="M12 1.5l2.9 7.6 7.6 2.9-7.6 2.9-2.9 7.6-2.9-7.6L1.5 12l7.6-2.9z" fill="var(--pack-glow)" stroke="var(--brass-dim)" stroke-width="1.2" stroke-linejoin="round"/>'
    + '<circle cx="12" cy="12" r="2.6" fill="var(--card-white)"/></svg>';
  return holder.firstChild as SVGElement;
}

/** A quest that only moved: a few sparks at the bar's new end. */
export function tickSparks(barFill: Element): void {
  if (!canAnimate()) return;
  const r = barFill.getBoundingClientRect();
  burst(loose, r.right, r.top + r.height / 2, { n: 5, dist: 13, size: 3, colors: ['var(--pack-glow)', 'var(--brass-hi)'], dur: T.tickSparks, grav: 6 });
}

/** A quest stamped done: a ring and sparks from its tick. */
export function stampBurst(tick: Element): void {
  if (!canAnimate()) return;
  const at = centre(tick);
  ring(loose, at.x, at.y, { size: 18, color: 'var(--verdigris)', to: 2.6, dur: T.stampRing });
  burst(loose, at.x, at.y, { n: 10, dist: 30, size: 3.5, colors: ['var(--pack-glow)', 'var(--verdigris)', 'var(--brass-hi)'], dur: T.stampSparks, grav: 12 });
}

/** Takes every loose piece away (the lobby is left). */
export function clearQuestFx(): void {
  loose.kill();
  loose = new Run();
  document.querySelector('.quest-fx')?.remove();
}

interface TopBar {
  coinsBox: HTMLElement;
  amount: HTMLElement;
  coinIcon: Element;
  levelBox: HTMLElement;
  levelText: HTMLElement;
  bar: HTMLElement;
  coins: number;
  level: number;
  xp: number;
}

// The top bar's parts and the totals it shows now (the hook has already landed the reward, so these are final)
function readTopBar(lobby: ParentNode): TopBar | null {
  const amount = lobby.querySelector<HTMLElement>('.lobby-coins-amount');
  const coinIcon = lobby.querySelector('.lobby-coins .coin-icon');
  const levelText = lobby.querySelector<HTMLElement>('.lobby-level-text');
  const bar = lobby.querySelector<HTMLElement>('.lobby-level .xp-bar');
  const coinsBox = amount?.parentElement;
  const levelBox = levelText?.parentElement;
  if (!amount || !coinIcon || !levelText || !bar || !coinsBox || !levelBox) return null;
  const coins = Number(amount.textContent);
  const shown = /^Level (\d+) · (\d+) \/ \d+ XP$/.exec(levelText.textContent ?? '');
  if (!Number.isFinite(coins) || !shown) return null;
  return { coinsBox, amount, coinIcon, levelBox, levelText, bar, coins, level: Number(shown[1]), xp: Number(shown[2]) };
}

export interface QuestFlight {
  // Where the reveal plays: the lobby root (its top bar is the target)
  lobby: ParentNode;
  // The icons in the amounts beside the quest row, where the pieces start
  coinsFrom: Element | null;
  xpFrom: Element | null;
  coins: number;
  xp: number;
}

/**
 * A finished quest's coins and XP fly to the top bar: the coin number climbs as each coin lands, the XP bar fills
 * as the first star lands, and a level up bursts the bar and sends its 20 coins too. Returns a function that ends
 * it at once (a skip, or the reveal's end), leaving the top bar's real values on show.
 */
export function flyQuestReward({ lobby, coinsFrom, xpFrom, coins, xp }: QuestFlight): () => void {
  const top = canAnimate() ? readTopBar(lobby) : null;
  if (!top || (coins <= 0 && xp <= 0)) return () => undefined;

  // The totals from before this quest paid, worked out as displayTotals does
  const before = fromAbsoluteXP(Math.max(0, toAbsoluteXP(top.level, top.xp) - xp));
  const levels = Math.max(0, top.level - before.level);
  const levelCoins = levels * LEVEL_UP_COINS;
  const r = new Run();
  const k = pieceScale();

  // Stand-ins over the real coin number, level text and XP fill, which keep their place underneath
  const coinTwin = document.createElement('span');
  coinTwin.className = 'lobby-coins-amount quest-count';
  coinTwin.style.left = `${top.amount.offsetLeft}px`;
  coinTwin.style.top = `${top.amount.offsetTop}px`;
  top.coinsBox.appendChild(coinTwin);

  const levelTwin = document.createElement('span');
  levelTwin.className = 'lobby-level-text quest-count';
  levelTwin.style.left = `${top.levelText.offsetLeft}px`;
  levelTwin.style.top = `${top.levelText.offsetTop}px`;
  const levelNum = document.createElement('span');
  levelNum.className = 'quest-count-level';
  const levelRest = document.createElement('span');
  levelTwin.append(levelNum, levelRest);
  top.levelBox.appendChild(levelTwin);

  const fill = document.createElement('i');
  fill.className = 'quest-xp-fill';
  const flash = document.createElement('i');
  flash.className = 'quest-xp-flash';
  top.bar.append(fill, flash);

  top.coinsBox.setAttribute('data-counting', '');
  top.levelBox.setAttribute('data-counting', '');
  r.onKill(() => {
    coinTwin.remove();
    levelTwin.remove();
    fill.remove();
    flash.remove();
    top.coinsBox.removeAttribute('data-counting');
    top.levelBox.removeAttribute('data-counting');
  });

  let coinsShown = Math.max(0, top.coins - coins - levelCoins);
  let level = before.level;
  const setCoins = (value: number) => { coinTwin.textContent = String(value); };
  const setLevel = (xpShown: number) => {
    levelNum.textContent = `Level ${level}`;
    levelRest.textContent = ` · ${xpShown} / ${xpForLevel(level)} XP`;
  };
  setCoins(coinsShown);
  setLevel(before.xp);
  fill.style.transform = sx(before.xp / xpForLevel(level));

  // Coins fly to the coin counter; the number climbs as each one lands
  const flyCoins = async (from: Element | null, amount: number) => {
    const start = coinsShown;
    coinsShown += amount;
    if (amount > 0 && from) {
      const a = centre(from);
      const b = centre(top.coinIcon);
      const n = Math.max(4, Math.min(9, Math.round(amount / 3) + 2));
      let landed = 0;
      const jobs: Promise<void>[] = [];
      for (let i = 0; i < n; i++) {
        const node = r.put('quest-piece quest-piece--coin', a.x, a.y, { '--sz': `${18 * k}px` }, top.coinIcon.cloneNode(true));
        const angle = (i / n) * Math.PI * 2 + rnd(0, 0.7);
        const radius = rnd(14, 28) * k;
        jobs.push(flight(r, node, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * 0.8 }, { x: b.x - a.x, y: b.y - a.y }, {
          delay: i * T.coinStagger, out: T.coinOut, hang: T.coinHang, dur: T.coinTravel, bend: (i % 2 ? 1 : -1) * rnd(20, 55) * k, s1: 1.1,
        }).then(() => {
          landed++;
          setCoins(Math.round(start + (amount * landed) / n));
          bump(r, coinTwin);
          ring(r, b.x, b.y, { size: 22, color: 'var(--pack-glow)', to: 1.9, dur: T.landRing });
        }));
      }
      await Promise.all(jobs);
    }
    setCoins(coinsShown);
  };

  // The XP bar fills; a level up bursts it, changes the level, and pays its coins from a ribbon under the bar
  const gainXP = async () => {
    let need = xpForLevel(level);
    if (levels === 0) {
      fill.style.transform = sx(top.xp / need);
      r.anim(fill, [{ transform: sx(before.xp / need) }, { transform: sx(top.xp / need) }], { duration: T.xpFill, easing: EASE });
      r.anim(flash, [{ opacity: 0 }, { opacity: 0.45 }, { opacity: 0 }], { duration: T.xpFill });
      await countTo(r, setLevel, before.xp, top.xp, T.xpFill);
      return;
    }
    fill.style.transform = sx(1);
    r.anim(fill, [{ transform: sx(before.xp / need) }, { transform: sx(1) }], { duration: T.levelFill, easing: 'ease-in' });
    await countTo(r, setLevel, before.xp, need, T.levelFill);
    const box = top.bar.getBoundingClientRect();
    const midY = box.top + box.height / 2;
    r.anim(flash, [{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 0 }], { duration: T.levelBurst });
    ring(r, box.left + box.width / 2, midY, { size: 40, color: 'var(--pack-glow)', to: 3.2, dur: T.levelBurst });
    burst(r, box.left + box.width * 0.2, midY, { n: 6, dist: 34, colors: ['var(--pack-glow)', 'var(--brass-hi)'], dur: 700 });
    burst(r, box.left + box.width / 2, midY, { n: 8, dist: 44, colors: ['var(--pack-light)', 'var(--ember-glow)'], dur: 800 });
    burst(r, box.left + box.width * 0.8, midY, { n: 6, dist: 34, colors: ['var(--pack-glow)', 'var(--brass-hi)'], dur: 700 });
    await r.wait(T.levelPause);

    level = top.level;
    need = xpForLevel(level);
    setLevel(0);
    fill.style.transform = sx(top.xp / need);
    bump(r, levelNum, 1.5);
    r.anim(fill, [{ transform: sx(0) }, { transform: sx(0), offset: 0.25 }, { transform: sx(top.xp / need) }], { duration: T.levelRefill, easing: EASE });

    const ribbon = r.put('quest-ribbon', 0, box.bottom + 9 * k);
    const label = document.createElement('span');
    label.textContent = `Level ${level}!`;
    const chip = document.createElement('span');
    chip.className = 'quest-gain quest-gain--ribbon';
    const chipCoin = top.coinIcon.cloneNode(true);
    chip.append(chipCoin, `+${levelCoins}`);
    ribbon.append(label, chip);
    const width = ribbon.offsetWidth;
    ribbon.style.left = `${Math.max(6, Math.min(window.innerWidth - width - 6, box.left + box.width / 2 - width / 2))}px`;
    r.anim(ribbon, [
      { transform: 'translateY(-14px) scale(.7)', opacity: 0 },
      { transform: 'translateY(2px) scale(1.06)', opacity: 1, offset: 0.6 },
      { transform: 'none', opacity: 1 },
    ], { duration: T.ribbonIn });

    await countTo(r, setLevel, 0, top.xp, T.levelCount);
    await r.wait(T.ribbonHold);
    r.anim(chip, [{ opacity: 1 }, { opacity: 0 }], { duration: T.gainFade, delay: T.gainFadeDelay, fill: 'forwards' });
    await flyCoins(chipCoin as Element, levelCoins);
    await r.anim(ribbon, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-8px)' }], { duration: T.ribbonOut, fill: 'forwards' });
  };

  // XP stars fly to the XP bar, landing about where the new XP ends; the bar fills as the first one lands
  const flyXP = async () => {
    if (xp <= 0) return;
    const jobs: Promise<void>[] = [];
    if (xpFrom) {
      const box = top.bar.getBoundingClientRect();
      const a = centre(xpFrom);
      const n = 6;
      const tx = box.left + box.width * Math.min(1, (before.xp + xp / 2) / xpForLevel(before.level));
      for (let i = 0; i < n; i++) {
        const node = r.put('quest-piece', a.x, a.y, { '--sz': `${13 * k}px` }, xpStar());
        const angle = (i / n) * Math.PI * 2 + rnd(0, 0.7);
        const radius = rnd(12, 24) * k;
        jobs.push(flight(r, node, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * 0.8 },
          { x: tx - a.x + rnd(-6, 6) * k, y: box.top + box.height / 2 - a.y },
          { delay: i * T.xpStagger, out: T.xpOut, hang: T.xpHang, dur: T.xpTravel, bend: (i % 2 ? 1 : -1) * rnd(15, 45) * k, s1: 0.8, spin: 180 }));
      }
      await jobs[0];
    }
    await Promise.all([...jobs, gainXP()]);
  };

  Promise.all([flyCoins(coinsFrom, coins), r.wait(T.xpDelay).then(flyXP)]).then(() => r.kill());
  return () => r.kill();
}
