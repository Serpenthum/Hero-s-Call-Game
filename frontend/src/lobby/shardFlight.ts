// The loose pieces of an achievement plaque: the ring and sparks as its medal is stamped, a very hard feat's
// storm of sparks and rising embers, the shards that burst out of the plaque, hang and stream into the lobby's
// Binder tile, and the tile's answer (its icon bumps and its glow flashes as each shard lands; then rings open
// from it, the glow holds and the amount rises out of it). Everything here is an overlay (.shard-fx, on the page
// body) or a transform or opacity on the tile, so nothing changes the lobby's layout.
// A reveal that plays to its end leaves its last pieces to finish by themselves. One cut short by a tap loses
// every piece at once, and the Binder answers there and then: the shards are in it either way.
// Look: styles/AchievementReveal.css. Timings: revealTimings.ts (the approved mockup's).
import type { AchievementStrength } from '../types';
import { Run, burst, canAnimate, flight, layer, ring, rnd } from './fxPieces';
import { ACHIEVEMENT_FX_MS, SHARD_FX_MS as S, SUMMARY_FX_MS } from './revealTimings';

// A plaque's kind: one of the three strengths, or the day-one summary (as strong as a hard feat)
export type PlaqueKind = AchievementStrength | 'summary';

const TIER: Record<PlaqueKind, number> = { normal: 1, hard: 2, very_hard: 3, summary: 2 };
const FX_MS = { ...ACHIEVEMENT_FX_MS, summary: SUMMARY_FX_MS };

// How many shards fly, how big, and how they hang before they go: a small fan over the plaque for a step, a ring
// round the amount for a hard feat, a wide ring of twelve for a very hard one. The day-one plaque's ring has as
// many as it pays for (`shardCount`, 4 to 12).
const SHARDS: Record<PlaqueKind, { n: number; size: number; radius: number; fan: boolean; spin: number }> = {
  normal: { n: 3, size: 17, radius: 26, fan: true, spin: 90 },
  hard: { n: 6, size: 20, radius: 46, fan: false, spin: 200 },
  very_hard: { n: 12, size: 23, radius: 92, fan: false, spin: 360 },
  summary: { n: 4, size: 20, radius: 50, fan: false, spin: 200 },
};

const LAYER = 'shard-fx';

// Every run still on the page, so leaving the lobby can take them all away
const runs = new Set<Run>();
function shardRun(): Run {
  const run = new Run(LAYER, 'shard-piece');
  runs.add(run);
  run.onKill(() => runs.delete(run));
  return run;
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

// "+60" on its blue chip, centred over the Binder tile (and never off the screen)
function amountChip(r: Run, k: number, tile: Element, shardIcon: Node | null, shards: number, big: boolean): HTMLElement {
  // One amount at a time over the tile: a newer one takes the place of one still rising
  layer(LAYER).querySelectorAll('.shard-gain').forEach(old => old.remove());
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
function answer(r: Run, k: number, tile: Element, strength: PlaqueKind, shards: number, shardIcon: Node | null) {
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
  strength: PlaqueKind;
  shards: number;
  // How many shards fly, when the plaque's kind does not fix it (the day-one summary)
  shardCount?: number;
}

/** The loose pieces of one achievement plaque. Each step is called as the reveal reaches its phase. */
export function plaquePieces({ root, lobby, strength, shards, shardCount }: PlaqueOptions): PlaquePieces {
  const still: PlaquePieces = { drop() {}, stamp() {}, shards() {}, end() {} };
  if (!canAnimate()) return still;

  const T = FX_MS[strength];
  const tier = TIER[strength];
  const k = scaleOf(root);
  const r = shardRun();
  const done = new Set<string>();
  const once = (step: string) => (done.has(step) ? false : (done.add(step), true));
  const plaque = root.querySelector('.ach-plaque');
  const medal = root.querySelector('.ach-medal');
  const reward = root.querySelector('.ach-plaque-shards');
  const shardIcon = reward?.querySelector('.shard-icon') ?? null;
  const tile = lobby.querySelector<HTMLElement>('.binder-tile');
  layer(LAYER).style.setProperty('--k', String(k));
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
      } else if (strength === 'summary') {
        ring(r, k, m.cx, m.cy, { size: 50, color: 'var(--ember-glow)', to: 2.4, dur: T.stampRing });
        burst(r, k, m.cx, m.cy, { n: 14, dist: 70, colors: ['var(--ember-glow)', 'var(--pack-glow)', 'var(--brass-hi)'], dur: T.stampSparks, grav: 24 });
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
      const shape = { ...SHARDS[strength], ...(shardCount ? { n: shardCount } : {}) };
      const icon = tile.querySelector('.lobby-tile-icon') ?? tile;
      const glow = tile.querySelector('.lobby-tile-glow');
      // A step's three leave its shard; the bigger ones ring the whole amount
      const a = box(strength === 'very_hard' ? reward : shardIcon);
      // The tile can be off the screen (a small window that scrolls): the shards then fly to the nearest point on it
      const to = box(icon);
      const edge = 10 * k;
      const b = {
        cx: Math.max(edge, Math.min(window.innerWidth - edge, to.cx)),
        cy: Math.max(edge, Math.min(window.innerHeight - edge, to.cy)),
      };
      const jobs: Promise<void>[] = [];
      for (let i = 0; i < shape.n; i++) {
        const node = r.put('shard-piece shard-piece--shard', a.cx, a.cy, { '--sz': `${shape.size * k}px` }, shardIcon.cloneNode(true));
        const angle = shape.fan ? -Math.PI / 2 + (i - (shape.n - 1) / 2) * 0.7 : (i / shape.n) * Math.PI * 2 - Math.PI / 2;
        const radius = shape.radius * k * (shape.fan ? 1 : rnd(0.85, 1.1));
        jobs.push(flight(r, node, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * (shape.fan ? 1 : 0.62) }, { x: b.cx - a.cx, y: b.cy - a.cy }, {
          delay: i * T.shardStagger, out: T.shardOut, hang: T.shardHang, dur: T.shardTravel, bend: (i % 2 ? 1 : -1) * rnd(25, 70) * k, s1: 0.7, spin: shape.spin,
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
      if (!root.isConnected && tile?.isConnected) answer(shardRun(), k, tile, strength, shards, shardIcon);
    },
  };
}

/** Animations off: the amount simply shows over the Binder tile while the plaque does. Returns its remover. */
export function showShardAmount(root: HTMLElement, lobby: ParentNode, strength: PlaqueKind, shards: number): () => void {
  const tile = lobby.querySelector('.binder-tile');
  if (!tile) return () => undefined;
  const k = scaleOf(root);
  const r = shardRun();
  layer(LAYER).style.setProperty('--k', String(k));
  amountChip(r, k, tile, root.querySelector('.ach-plaque-shards .shard-icon'), shards, strength === 'very_hard');
  return () => r.kill();
}

/** Takes every piece away (the lobby is left). */
export function clearShardFx(): void {
  [...runs].forEach(run => run.kill());
  document.querySelector(`.${LAYER}`)?.remove();
}
