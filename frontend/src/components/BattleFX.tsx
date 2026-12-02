import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BattleEvent,
  CastType,
  battleEventBus,
  SUDDEN_DEATH_AFTER_MS,
  getAnimSpeed,
  speedFactor,
  sfx
} from '../battleAnimations';
import { playHackMotion } from '../battle/hackMotion';
import {
  NUMBER_FLIGHT_MS,
  NUMBER_HANG_CRIT_MS,
  NUMBER_HANG_MS,
  expectFlight,
  landFlight,
  numberLandMs,
  onFlightsReset,
  takeNumberStart,
  type ImpactKind
} from '../battle/hpImpact';
import '../styles/BattleFX.css';

interface BattleFXProps {
  gameOverResult: 'victory' | 'defeat' | 'neutral' | null;
}

interface Particle {
  x: number; y: number; vx: number; vy: number;
  life: number; max: number; size: number; color: string; gravity: number;
}

const CAST_COLORS: Record<CastType, string> = {
  damage: '#ff6a3d',
  heal: '#4ade80',
  buff: '#facc15',
  debuff: '#a855f7',
  summon: '#60a5fa',
  generic: '#e5e7eb'
};

const CONFETTI = ['#facc15', '#f87171', '#60a5fa', '#4ade80', '#c084fc'];

// Total input-lock time per event, in ms at normal speed.
const LOCK_MS = { attack: 650, ability: 800, tick: 600 };

// Colour tokens (tokens.css) for the canvas sparks and the WAAPI glows, which cannot use var()
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const reducedMotion = () =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Battle numbers, from the card's width: hit and heal 0.44, crit 0.62, poison and other unrolled ticks 0.32.
const NUMBER_SIZE: Record<ImpactKind, number> = { hit: 0.44, heal: 0.44, crit: 0.62, poison: 0.32 };
const TICK_NUMBER_SIZE = 0.32;
// Timing at Normal (ms): pop at 90 (scale 1.45, crit 1.7), settle at 200, hang until NUMBER_HANG_MS (crit
// NUMBER_HANG_CRIT_MS), then the NUMBER_FLIGHT_MS flight into the health gem, ending at scale 0.2 (crit 0.16).
// The hang and flight live in battle/hpImpact.ts (the defeat sound is timed to the landing). Times f.
const NUMBER_POP_MS = 90;
const NUMBER_SETTLE_MS = 200;
// A second number on a card already showing one starts this far sideways (times the card's width), and this far
// down (a third one up), tilted a little, so they read as separate numbers and not as one long one.
const NUMBER_SIDE_OFFSET = 0.2;
const NUMBER_SIDE_DROP = 0.3;
const NUMBER_SIDE_TILT = 5;
// Around the number, at Normal (ms, times f): the picture's colour wash, the crit ring, the spark on the health
// gem, the gem's bump (HeroCard holds the hp-bump class this long), the defeated card's fall and its settle.
const WASH_MS = 900;
const RING_MS = 600;
const SPARK_MS = 450;
const BUMP_MS = 360;
const FALL_MS = 500;
const FALL_SETTLE_MS = 300;
// A fall never holds its card longer than this (the card's defeated look normally takes over well before).
const FALL_HOLD_MAX_MS = 3000;

const BattleFX: React.FC<BattleFXProps> = ({ gameOverResult }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const numbersRef = useRef<HTMLDivElement>(null);
  // Numbers on their way per card key (slammed, not yet landed): picks the side of the next one on that card.
  const flying = useRef(new Map<string, number>());
  // Bumped on every resetFlights(): numbers and impacts from before it stop (their flights are already gone).
  const numbersGen = useRef(0);
  // Fallen cards held in their fall until the card's own defeated look takes over; each entry lets go at once.
  const falls = useRef(new Set<() => void>());
  // The same holds by card key, so a later healing landing on that card (a revive) lets its fall go.
  const fallsByKey = useRef(new Map<string, () => void>());
  const particles = useRef<Particle[]>([]);
  const rafRef = useRef<number | null>(null);
  const lastTime = useRef(0);
  const timers = useRef<number[]>([]);
  const [locked, setLocked] = useState(false);

  const later = (fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  };

  // ---- Particles (single lightweight canvas, runs only while particles exist) ----
  const step = useCallback((time: number) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) { rafRef.current = null; return; }
    const dt = Math.min(0.05, (time - lastTime.current) / 1000 || 0.016);
    lastTime.current = time;

    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    particles.current = particles.current.filter(p => p.life > 0);
    for (const p of particles.current) {
      p.life -= dt;
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      ctx.globalAlpha = Math.max(0, p.life / p.max);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    rafRef.current = particles.current.length > 0 ? requestAnimationFrame(step) : null;
  }, []);

  const burst = useCallback((x: number, y: number, colors: string[], count: number, opts: { speed?: number; gravity?: number; up?: boolean; life?: number; angle?: number; spread?: number } = {}) => {
    const { speed: s = 180, gravity = 300, up = false, life = 0.7, angle: baseAngle, spread = 0.4 } = opts;
    for (let i = 0; i < count; i++) {
      const angle = baseAngle !== undefined
        ? baseAngle + (Math.random() - 0.5) * spread
        : up ? -Math.PI / 2 + (Math.random() - 0.5) * 1.2 : Math.random() * Math.PI * 2;
      const v = s * (0.4 + Math.random() * 0.8);
      particles.current.push({
        x, y,
        vx: Math.cos(angle) * v,
        vy: Math.sin(angle) * v,
        life, max: life,
        size: 2 + Math.random() * 3,
        color: colors[i % colors.length],
        gravity
      });
    }
    if (rafRef.current === null) {
      lastTime.current = performance.now();
      rafRef.current = requestAnimationFrame(step);
    }
  }, [step]);

  useEffect(() => {
    const resize = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = window.innerWidth * dpr;
      canvas.height = window.innerHeight * dpr;
      canvas.getContext('2d')?.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  // ---- DOM helpers ----
  const collectNodes = () => {
    const nodes = new Map<string, HTMLElement>();
    document.querySelectorAll<HTMLElement>('[data-anim-key]').forEach(n => nodes.set(n.dataset.animKey as string, n));
    return nodes;
  };

  // A card that may have been replaced since it was found (a hacked hero returning remounts in its own row):
  // the element if still on the page, otherwise the card now under the same key, otherwise null.
  const liveCard = (el: HTMLElement | null | undefined, key: string): HTMLElement | null => {
    if (el && el.isConnected) return el;
    const esc = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(key) : key.replace(/"/g, '\\"');
    return document.querySelector<HTMLElement>(`[data-anim-key="${esc}"]`);
  };

  const center = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top };
  };

  const floatText = (el: HTMLElement, text: string, color: string, f: number, drift = 0) => {
    const { x, top } = center(el);
    const div = document.createElement('div');
    div.className = 'battle-fx-float';
    div.textContent = text;
    div.style.left = `${x}px`;
    div.style.top = `${top + 24}px`;
    div.style.color = color;
    div.style.fontSize = '24px';
    document.body.appendChild(div);
    const anim = div.animate(
      [
        { transform: 'translate(-50%, 0) scale(0.6)', opacity: 0 },
        { transform: `translate(calc(-50% + ${drift * 0.3}px), -18px) scale(1.15)`, opacity: 1, offset: 0.2 },
        { transform: `translate(calc(-50% + ${drift}px), -70px) scale(1)`, opacity: 0 }
      ],
      { duration: 1000 * f, easing: 'ease-out' }
    );
    anim.onfinish = () => div.remove();
    // Guard against a paused/hidden tab leaving stray nodes.
    later(() => div.remove(), 1500);
  };

  // The struck card's shake: 320 ms, a critical 450 ms at double the swing with a twist. The colour flash is the
  // number's wash on the picture (flyNumber). None under reduced motion.
  const shake = (el: HTMLElement, f: number, strong: boolean) => {
    if (reducedMotion()) return;
    const m = strong ? 2 : 1;
    el.animate(
      [
        { transform: 'translate(0, 0) rotate(0deg)' },
        { transform: `translate(${-6 * m}px, ${2 * m}px) rotate(${-(m - 1)}deg)` },
        { transform: `translate(${5 * m}px, ${-2 * m}px) rotate(${m - 1}deg)` },
        { transform: `translate(${-3 * m}px, ${m}px) rotate(0deg)` },
        { transform: 'translate(0, 0) rotate(0deg)' }
      ],
      { duration: (strong ? 450 : 320) * f }
    );
  };

  const glow = (el: HTMLElement, rgb: string, f: number) => {
    el.animate(
      [
        { boxShadow: `0 0 0 0 rgba(${rgb}, 0)` },
        { boxShadow: `0 0 28px 10px rgba(${rgb}, 0.9)`, offset: 0.4 },
        { boxShadow: `0 0 0 0 rgba(${rgb}, 0)` }
      ],
      { duration: 600 * f }
    );
  };

  const hexToRgb = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
  };

  const liftAndRestore = (el: HTMLElement, ms: number) => {
    const prev = el.style.zIndex;
    el.style.zIndex = '60';
    later(() => { el.style.zIndex = prev; }, ms);
  };

  // The defeated hero's fall: plays when its number lands on the health. The card stays down (fill) until
  // HeroCard's defeated look arrives at the end of the health count, then eases into it; without the hold the
  // card would stand back up for a moment in between.
  const fall = (el: HTMLElement, key: string, f: number) => {
    // Down, grey and a little faint: the card's own defeated look brings the dark, so the two never stack up black
    const down = { opacity: 0.7, transform: 'scale(0.9) rotate(-2deg)', filter: 'grayscale(1) brightness(0.9)' };
    const held = el.animate(
      [{ opacity: 1, transform: 'scale(1) rotate(0deg)', filter: 'grayscale(0) brightness(1)' }, down],
      { duration: FALL_MS * f, easing: 'ease-in', fill: 'forwards' }
    );
    const { x, y } = center(el);
    burst(x, y, ['#6b7280', '#9ca3af', '#374151'], 18, { speed: 120, gravity: 200, life: 0.9 });

    let isDown = false;
    let over = false;
    let observer: MutationObserver | null = null;
    const letGo = (settle: boolean) => {
      if (over) return;
      over = true;
      observer?.disconnect();
      falls.current.delete(drop);
      if (fallsByKey.current.get(key) === drop) fallsByKey.current.delete(key);
      // The settle starts before the hold is cancelled, so no frame shows the card standing
      if (settle) {
        el.animate(
          [down, { opacity: 1, transform: 'scale(1) rotate(0deg)', filter: 'grayscale(1) brightness(1)' }],
          { duration: FALL_SETTLE_MS * f, easing: 'ease-out' }
        );
      }
      held.cancel?.();
    };
    const drop = () => letGo(false);
    const check = () => { if (isDown && el.classList.contains('dead')) letGo(true); };
    if (typeof MutationObserver === 'function') {
      observer = new MutationObserver(check);
      observer.observe(el, { attributes: true, attributeFilter: ['class'] });
    }
    falls.current.add(drop);
    fallsByKey.current.get(key)?.();
    fallsByKey.current.set(key, drop);
    later(() => { isDown = true; check(); }, FALL_MS * f);
    later(drop, FALL_HOLD_MAX_MS);
  };

  // One of a number's effects in the fixed layer: a box at viewport px, removed after `ms`.
  const effect = (cls: string, left: number, top: number, width: number, height: number, ms: number) => {
    const layer = numbersRef.current;
    if (!layer) return null;
    const div = document.createElement('div');
    div.className = cls;
    div.style.left = `${left}px`;
    div.style.top = `${top}px`;
    div.style.width = `${width}px`;
    div.style.height = `${height}px`;
    layer.appendChild(div);
    later(() => div.remove(), ms);
    return div;
  };

  // A damage or healing number: slams onto the card's picture (or where its dice came to rest), hangs, then flies
  // into the card's health gem and hits it; onLand runs when it arrives (hang + 300 ms, times f). With it: a
  // colour wash over the picture, a gold ring on a critical, and a spark on the gem (HeroCard bumps the gem and
  // counts). Everything lives in the fixed layer, so the card's clip and shake do not move it and it never takes
  // input. `small`: an unrolled tick other than poison (0.32). The card is looked up again by its key at the
  // flight's start and at landing if it was replaced; onLand gets the card then, or null when none is left (the
  // number then lands without flying).
  const flyNumber = (
    card: HTMLElement, key: string, amount: number, kind: ImpactKind, f: number, side: -1 | 0 | 1,
    onLand: (card: HTMLElement | null) => void, small = false
  ) => {
    const layer = numbersRef.current;
    if (!layer) { onLand(card); return; }
    const gen = numbersGen.current;
    const crit = kind === 'crit';
    const cw = card.getBoundingClientRect().width;
    const art = card.querySelector<HTMLElement>('.card-art');
    const start = takeNumberStart(key) ?? center(art || card);
    const hang = crit ? NUMBER_HANG_CRIT_MS : NUMBER_HANG_MS;
    const pop = crit ? 1.7 : 1.45;
    const endScale = crit ? 0.16 : 0.2;
    const at = (x: number, y: number, scale: number, rot = 0) =>
      `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${scale}) rotate(${rot}deg)`;

    const num = document.createElement('div');
    num.className = `battle-fx-number ${kind}`;
    num.textContent = String(amount);
    num.style.setProperty('--num-size', `${(small ? TICK_NUMBER_SIZE : NUMBER_SIZE[kind]) * cw}px`);
    layer.appendChild(num);

    // The slam point, kept on the screen so a number on an edge card is never cut off
    const halfW = num.offsetWidth / 2 + 4;
    const halfH = num.offsetHeight / 2 + 4;
    const keep = (v: number, half: number, size: number) => (size > half * 2 ? Math.min(Math.max(v, half), size - half) : v);
    const x0 = keep(start.x + side * NUMBER_SIDE_OFFSET * cw, halfW, window.innerWidth);
    const y0 = keep(start.y + side * NUMBER_SIDE_DROP * cw, halfH, window.innerHeight);
    const tilt = side * NUMBER_SIDE_TILT;
    const hangAt = at(x0, y0 - cw * 0.03, 1.04, tilt);

    // The picture flashes the number's colour: a copy of the picture's box in the layer, lit from the slam point
    const box = (art || card).getBoundingClientRect();
    const wash = effect(`battle-fx-wash ${kind}`, box.left, box.top, box.width, box.height, WASH_MS * f + 50);
    if (wash) {
      wash.style.borderRadius = getComputedStyle(card).borderRadius;
      wash.style.setProperty('--wash-x', `${x0 - box.left}px`);
      wash.style.setProperty('--wash-y', `${y0 - box.top}px`);
      wash.animate(
        [{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 0 }],
        { duration: WASH_MS * f, easing: 'ease-out', fill: 'both' }
      );
    }
    // A critical bursts a gold ring out from the number
    if (crit) {
      const d = cw * 0.5;
      const ring = effect('battle-fx-ring', x0 - d / 2, y0 - d / 2, d, d, RING_MS * f + 50);
      if (ring) {
        ring.style.setProperty('--ring-w', `${cw * 0.03}px`);
        ring.animate(
          [{ transform: 'scale(0.3)', opacity: 1 }, { transform: 'scale(3.2)', opacity: 0 }],
          { duration: RING_MS * f, easing: 'ease-out', fill: 'both' }
        );
      }
    }

    // Slam and hang, on the start point
    num.animate(
      [
        { transform: at(x0, y0, 0.2, crit ? -14 : -8), opacity: 0, offset: 0 },
        { transform: at(x0, y0, pop, crit ? 6 : 0), opacity: 1, offset: NUMBER_POP_MS / hang },
        { transform: at(x0, y0, 1, tilt), opacity: 1, offset: NUMBER_SETTLE_MS / hang },
        { transform: hangAt, opacity: 1, offset: 1 }
      ],
      { duration: hang * f, easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'forwards' }
    );
    // The flight: the health gem's position is read when it starts
    let lost = false;
    later(() => {
      if (gen !== numbersGen.current) return;
      const now = liveCard(card, key);
      if (!now) {
        lost = true;
        num.remove();
        onLand(null);
        return;
      }
      const gem = now.querySelector<HTMLElement>('.card-gem-hp');
      const end = center(gem || now);
      num.animate(
        [
          { transform: hangAt, opacity: 1, offset: 0 },
          { transform: at((x0 + end.x) / 2 + cw * 0.12, (y0 + end.y) / 2 - cw * 0.1, 0.6, -8), opacity: 1, offset: 0.5, easing: 'ease-in' },
          { transform: at(end.x, end.y, endScale), opacity: 0.9, offset: 1 }
        ],
        { duration: NUMBER_FLIGHT_MS * f, easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'forwards' }
      );
    }, hang * f);
    later(() => {
      if (gen !== numbersGen.current || lost) return;
      num.remove();
      const now = liveCard(card, key);
      // The hit on the health: a spark of the number's colour over the gem, and the gem's bump at this speed
      const gem = now?.querySelector<HTMLElement>('.card-gem-hp');
      if (gem) {
        const g = gem.getBoundingClientRect();
        const d = g.width * 2.6;
        const spark = effect(`battle-fx-spark ${kind}`, g.left + g.width / 2 - d / 2, g.top + g.height / 2 - d / 2, d, d, SPARK_MS * f + 50);
        spark?.animate(
          [{ transform: 'scale(0.2)', opacity: 1 }, { transform: 'scale(1.5)', opacity: 0 }],
          { duration: SPARK_MS * f, easing: 'ease-out', fill: 'both' }
        );
        gem.style.setProperty('--hp-bump-ms', `${BUMP_MS * speedFactor(getAnimSpeed())}ms`);
      }
      onLand(now);
    }, numberLandMs(kind) * f);
  };

  // ---- Event playback ----
  const play = useCallback((ev: BattleEvent) => {
    const currentSpeed = getAnimSpeed();
    // Off or a hidden tab: nothing plays and no number is announced, so the cards count at once.
    if (currentSpeed === 'off' || document.hidden) return;
    const f = speedFactor(currentSpeed);
    const rushed = ev.pace === 'rushed';
    // After a rush the numbers play at the Fast factor, whatever the setting.
    const numberF = rushed ? speedFactor('fast') : f;
    const nodes = collectNodes();
    const gen = numbersGen.current;

    // Announce every number now, before the state with the new health renders (the gate emits the event, then
    // applies the state), so each card waits for its number. Only for cards on screen: a flight nobody can fly
    // would leave its card waiting until the registry's snap.
    const flights = ev.targets.map(t => (t.delta !== 0 && nodes.has(t.key) ? expectFlight(t.key) : null));
    const actorEl = ev.actor ? nodes.get(ev.actor.key) : undefined;
    const cast: CastType = ev.cast || 'generic';
    const color = CAST_COLORS[cast];
    // Random side for the dodge and the attacker's whiff.
    const dodgeDir = Math.random() < 0.5 ? -1 : 1;

    // Primary target: the exact hero the server says was attacked, falling back to a name match on the enemy team.
    let primaryEl: HTMLElement | undefined = ev.targetKey ? nodes.get(ev.targetKey) : undefined;
    if (!primaryEl && ev.targetName && ev.actor) {
      for (const [key, node] of Array.from(nodes.entries())) {
        if (node.dataset.heroName === ev.targetName && !key.startsWith(`${ev.actor.playerId}:`)) {
          primaryEl = node;
          break;
        }
      }
    }

    // The input shield; a rushed event skips it (the player is pressing through). The numbers never extend it.
    if (!rushed) {
      setLocked(true);
      later(() => setLocked(false), LOCK_MS[ev.kind] * f);
    }

    let impactDelay: number;

    // Beast Tamer's command attack plays like a basic attack lunge toward the target.
    if (ev.kind === 'attack' || ev.variant === 'beast_attack') {
      impactDelay = (ev.kind === 'attack' ? 160 : 200) * f;
      if (actorEl && primaryEl && actorEl !== primaryEl) {
        const a = center(actorEl);
        const b = center(primaryEl);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        liftAndRestore(actorEl, (ev.hit ? 450 : 520) * f);
        const lunge = ev.hit
          ? [
              { transform: 'translate(0, 0) scale(1)' },
              { transform: `translate(${-dx * 0.05}px, ${-dy * 0.05}px) scale(1.02)`, offset: 0.2 },
              { transform: `translate(${dx * 0.55}px, ${dy * 0.55}px) scale(1.1)`, offset: 0.5 },
              { transform: 'translate(0, 0) scale(1)' }
            ]
          // Whiff: swings through empty air, overshoots, then stumbles back.
          : [
              { transform: 'translate(0, 0) scale(1) rotate(0deg)' },
              { transform: `translate(${-dx * 0.05}px, ${-dy * 0.05}px) scale(1.02) rotate(0deg)`, offset: 0.2 },
              { transform: `translate(${dx * 0.45}px, ${dy * 0.45}px) scale(1.08) rotate(${dodgeDir * 9}deg)`, offset: 0.5 },
              { transform: `translate(${dx * 0.2}px, ${dy * 0.2}px) scale(1) rotate(${-dodgeDir * 4}deg)`, offset: 0.75 },
              { transform: 'translate(0, 0) scale(1) rotate(0deg)' }
            ];
        actorEl.animate(lunge, { duration: (ev.hit ? 420 : 500) * f, easing: 'ease-in-out' });
      }
    } else if (ev.kind === 'tick') {
      impactDelay = (80 + (ev.suddenDeath ? SUDDEN_DEATH_AFTER_MS : 0)) * f;
    } else {
      impactDelay = 300 * f;
      if (actorEl) {
        glow(actorEl, hexToRgb(color), f);
        const { x, y } = center(actorEl);
        burst(x, y, [color, '#ffffff'], 14, { speed: 90, gravity: -60, up: true, life: 0.8 });
        if (cast === 'summon') {
          actorEl.animate(
            [{ transform: 'scale(1)' }, { transform: 'scale(1.12)', offset: 0.4 }, { transform: 'scale(1)' }],
            { duration: 450 * f }
          );
        }
      }
    }

    later(() => {
      const sparkCount = ev.crit ? 24 : 12;

      if (ev.kind !== 'tick' && !ev.hit && primaryEl) {
        const { x, y } = center(primaryEl);
        // Target sidesteps and briefly ghosts out of the way.
        primaryEl.animate(
          [
            { transform: 'translateX(0) rotate(0deg) scale(1)' },
            { transform: `translateX(${dodgeDir * 38}px) rotate(${dodgeDir * 7}deg) scale(0.95)`, offset: 0.35 },
            { transform: `translateX(${dodgeDir * 38}px) rotate(${dodgeDir * 7}deg) scale(0.95)`, offset: 0.65 },
            { transform: 'translateX(0) rotate(0deg) scale(1)' }
          ],
          { duration: 480 * f, easing: 'ease-out' }
        );
        primaryEl.animate([{ opacity: 1 }, { opacity: 0.55, offset: 0.35 }, { opacity: 1 }], { duration: 480 * f });
        // Grey wind streak that passes through where the target was.
        const from = actorEl ? center(actorEl) : { x, y: y - 200 };
        burst(x, y, ['#ffffff', '#cbd5e1', '#94a3b8'], 10, {
          speed: 380, gravity: 0, life: 0.35, angle: Math.atan2(y - from.y, x - from.x), spread: 0.25
        });
        floatText(primaryEl, 'Miss', '#94a3b8', f, dodgeDir * 30);
      }

      let anyDamage = false;
      ev.targets.forEach((t, i) => {
        const flightId = flights[i];
        const el = liveCard(nodes.get(t.key), t.key);
        if (!el) {
          // The card left the page before its impact: its number lands without flying
          if (flightId !== null && gen === numbersGen.current) {
            landFlight(t.key, flightId, t.hpAfter, t.poisoned ? 'poison' : t.delta > 0 ? 'heal' : ev.crit ? 'crit' : 'hit');
          }
          return;
        }
        const { x, y } = center(el);

        if (t.delta < 0 && t.poisoned) {
          anyDamage = true;
          // Poison is purple, like its number
          const poison = token('--num-poison');
          glow(el, hexToRgb(poison), f);
          burst(x, y + 40, [poison, token('--poison'), token('--num-poison-deep')], 14, { speed: 70, gravity: -70, up: true, life: 0.9 });
        } else if (t.delta < 0) {
          anyDamage = true;
          shake(el, f, ev.crit);
          burst(x, y, ev.kind === 'attack' ? ['#ffffff', '#fde68a'] : [color, '#ffffff'], sparkCount, { speed: 220 });
        } else if (t.delta > 0) {
          glow(el, hexToRgb(CAST_COLORS.heal), f);
          burst(x, y + 40, [CAST_COLORS.heal, '#ffffff'], 12, { speed: 80, gravity: -80, up: true, life: 0.9 });
        }

        // After a reset (gate flush/clear) this impact's flights are gone: its numbers do not fly
        if (flightId !== null && gen === numbersGen.current) {
          const kind: ImpactKind = t.poisoned ? 'poison' : t.delta > 0 ? 'heal' : ev.crit ? 'crit' : 'hit';
          const already = flying.current.get(t.key) ?? 0;
          const side = already === 0 ? 0 : already % 2 === 1 ? 1 : -1;
          flying.current.set(t.key, already + 1);
          flyNumber(el, t.key, Math.abs(t.delta), kind, numberF, side, landed => {
            const left = (flying.current.get(t.key) ?? 1) - 1;
            if (left > 0) flying.current.set(t.key, left); else flying.current.delete(t.key);
            landFlight(t.key, flightId, t.hpAfter, kind);
            // A healing landing (a revive) lets an earlier fall on this card go
            if (kind === 'heal') fallsByKey.current.get(t.key)?.();
            // The hero falls when its number lands, only if it ends defeated (not revived in the same event). The
            // death sound plays from the battle sound listener (sound/battleSound.ts), so it sounds with animations off.
            if (landed && t.died && t.hpAfter <= 0 && !t.revived) fall(landed, t.key, f);
          }, ev.kind === 'tick');
        }

        if (cast === 'buff' || cast === 'debuff') {
          if (t.statusesAdded.length > 0) {
            glow(el, hexToRgb(color), f);
            floatText(el, t.statusesAdded[0].replace(/_/g, ' '), color, f);
          }
        }

        if (t.revived) {
          burst(x, y, ['#fde047', '#ffffff'], 24, { speed: 150, gravity: -100, up: true, life: 1 });
        }
      });

      if (anyDamage) {
        if (ev.crit && !reducedMotion()) {
          // Shake .game-board, not .battle-layout: a transform on the layout would drag the fixed action bar with it.
          // Offsets stay negative so the scrollable overflow never grows (no scrollbar flash).
          document.querySelector('.game-board')?.animate(
            [
              { transform: 'translate(0, 0)' },
              { transform: 'translate(-5px, -3px)' },
              { transform: 'translate(0, 0)' },
              { transform: 'translate(-4px, -2px)' },
              { transform: 'translate(0, 0)' }
            ],
            { duration: 300 * f }
          );
        }
      }
    }, impactDelay);
  }, [burst]);

  useEffect(() => battleEventBus.subscribe(play), [play]);
  // A reset (gate flush/clear, battle start/end) drops every flight: take the numbers off the screen too.
  useEffect(() => onFlightsReset(() => {
    numbersGen.current += 1;
    flying.current.clear();
    numbersRef.current?.replaceChildren();
    Array.from(falls.current).forEach(drop => drop());
  }), []);
  // Hack steal / return / miss and System Failure motion (battle/hackMotion.ts: the plug-in point for Task 12)
  useEffect(() => battleEventBus.subscribe(playHackMotion), []);

  // ---- Victory / defeat cinematic ----
  useEffect(() => {
    if (!gameOverResult) return;
    // The win/lose sound plays even with animations off (fast timing then); only the visuals are skipped.
    const speed = getAnimSpeed();
    const animate = speed !== 'off';
    const f = speedFactor(speed === 'off' ? 'fast' : speed);
    later(() => {
      if (gameOverResult === 'victory') {
        try { sfx.win(); } catch { /* ignore */ }
        if (!animate) return;
        for (let i = 0; i < 5; i++) {
          later(() => burst(window.innerWidth * (0.15 + i * 0.175), window.innerHeight * 0.3, CONFETTI, 30, { speed: 300, gravity: 500, life: 1.6 }), i * 120);
        }
      } else if (gameOverResult === 'defeat') {
        try { sfx.lose(); } catch { /* ignore */ }
        if (!animate) return;
        burst(window.innerWidth / 2, window.innerHeight * 0.5, ['#4b5563', '#6b7280', '#1f2937'], 40, { speed: 160, gravity: 120, life: 1.6 });
      }
    }, 800 * f);
  }, [gameOverResult, burst]);

  useEffect(() => () => {
    timers.current.forEach(t => window.clearTimeout(t));
    Array.from(falls.current).forEach(drop => drop());
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
  }, []);

  return (
    <>
      <canvas ref={canvasRef} className="battle-fx-canvas" />
      <div ref={numbersRef} className="battle-fx-numbers" aria-hidden="true" />
      {locked && <div className="battle-fx-lock" />}
    </>
  );
};

export default BattleFX;
