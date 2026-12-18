import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BattleEvent,
  BattleOpener,
  CastType,
  battleEventBus,
  battleOpenersBus,
  SUDDEN_DEATH_AFTER_MS,
  getAnimSpeed,
  onFxHurry,
  speedFactor,
  sfx
} from '../battleAnimations';
import { playHackMotion } from '../battle/hackMotion';
import {
  FIREBALL_HIT_MS,
  areaPlan,
  fireballPlays,
  leanOut,
  playAura,
  playBurn,
  playFireball,
  type AreaCard,
  type AreaCtx,
  type AreaHit,
  type AreaStep,
  areaDeathSlamMs,
  turretHitMs
} from '../battle/areaFx';
import {
  BEAST_ARRIVE_MS,
  PLAIN_SUMMON_MS,
  TURRET_BUILD_MS,
  playBeastArrives,
  playBeastAttack,
  playOpeners,
  playShamanStrike,
  playSummonMark,
  playTurretBuilt,
  playTurretSacrifice,
  playTurrets,
  shamanStrike,
  summonImpactMs,
  type SummonCtx
} from '../battle/summonFx';
import {
  BLAST_HIT_MS,
  PEACE_HEAL_MS,
  WAR_FIRST_HIT_MS,
  ownPicture,
  playDeclareWar,
  playPeaceTreaty,
  playSelfDestruct,
  warDeathSlamMs,
  warPlan,
  type WarHit
} from '../battle/decreeFx';
import { CHRONO_LEAD_MS, chronoPlan, playChronoShift } from '../battle/chronoFx';
import { SLASH_HIT_MS, playSlash, slashDrawn } from '../battle/slashFx';
import { HEAL_HIT_MS, healDrawn, healsOf, playHealImpact, playHealRise } from '../battle/healFx';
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
import '../styles/Taunt.css';
import '../styles/Summons.css';
import '../styles/Decree.css';
import '../styles/Chrono.css';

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
// A critical heal's number (battle/healFx.ts): this much larger than a heal's
const HEAL_CRIT_NUMBER = 1.2;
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
// Angel's Resurrect, the pillar of light, at Normal (ms, times f). Nothing of it shows until the killing number has
// landed and the card has counted down to 0 and stood there a moment (RES_ZERO_BEAT_MS, never less than the count
// itself takes): then Angel answers for RES_ANSWER_MS, and from there the pillar is down at RES_DROP_MS, the
// card floats up and its colour comes back from RES_LIFT_AT to the flash at RES_FLASH_AT (where the healing number
// slams), and all of it is gone at RES_END_MS.
const RES_ANSWER_MS = 420;
const RES_ZERO_BEAT_MS = 700;
const RES_ZERO_BEAT_MIN_MS = 650; // the health's own count down takes up to 600 ms at any speed
// The healing number is announced when the killing one lands and lands after all of the above
const RES_HEAL_SNAP_MS = 5000;
const RES_DROP_MS = 180;
const RES_LIFT_AT = 240;
const RES_FLASH_AT = 900;
const RES_FLASH_MS = 420;
const RES_END_MS = 1500;
// The revived card's colour is held until its own look is alive again, never longer than this
const RES_COLOUR_HOLD_MAX_MS = 3000;
// Wizard's Arcane Shield breaking, at Normal (ms, times f): the bubble swells white and is gone at SHIELD_POP_MS,
// its pieces fly for SHIELD_SHARD_MS. SHIELD_OUT_X / _Y: how far the bubble stands out from the card, in the card's
// width and height (HeroCard.css .shield-bubble). The copy waits at most SHIELD_HOLD_MAX_MS for its impact.
const SHIELD_POP_MS = 240;
const SHIELD_SHARD_MS = 720;
const SHIELD_SHARDS = 16;
const SHIELD_OUT_X = 0.05;
const SHIELD_OUT_Y = 0.035;
const SHIELD_HOLD_MAX_MS = 6000;
// An area special's number (Aura of Death, Endless Burn) is announced when its event arrives and lands up to two
// seconds into its step: its card waits this long, plus the step's own start, before it gives up and counts
const AREA_SNAP_MS = 4500;
// The status the server adds when the shield blocks a hit (statusEffects.arcaneShieldUsed)
const SHIELD_USED = 'arcaneShieldUsed';
// A taunt landing, at Normal (ms, times f). It starts TAUNT_AFTER_MS after the event's impact (the damage number is
// up by then): the taunter flares and shouts, the line leaves it at TAUNT_LINE_AT and reaches the taunted card at
// TAUNT_HIT_MS, where the Taunt mark pops on and then flies into the Taunted badge.
const TAUNT_AFTER_MS = 250;
const TAUNT_LINE_AT = 80;
const TAUNT_HIT_MS = 330;
// A hero that ignores Taunt (Barbarian): the mark breaks TAUNT_BREAK_MS after it popped on and its halves fall
// for TAUNT_BREAK_FALL_MS. A taunt that ended: the badge holds TAUNT_END_HOLD_MS, then falls for TAUNT_END_FALL_MS.
const TAUNT_BREAK_MS = 480;
const TAUNT_BREAK_FALL_MS = 620;
// A status mark (the badge's picture, large on the card): pops for MARK_POP_MS, then flies into its badge in
// MARK_FLY_MS. A taunt's mark holds TAUNT_MARK_HOLD_MS first.
const MARK_POP_MS = 180;
const MARK_FLY_MS = 280;
const TAUNT_MARK_HOLD_MS = 560;
// Poison lands POISON_AFTER_MS after the impact (the damage number has left the picture by then): the cloud, then
// the mark POISON_MARK_AT later; it counts one stack every POISON_COUNT_MS (POISON_COUNT_MAX steps at most), holds
// POISON_HOLD_MS and flies into the badge. On an immune hero the mark breaks POISON_IMMUNE_BREAK_MS after it shows.
const POISON_AFTER_MS = 420;
const POISON_MARK_AT = 110;
const POISON_COUNT_MS = 150;
const POISON_COUNT_MAX = 4;
const POISON_HOLD_MS = 200;
const POISON_IMMUNE_BREAK_MS = 380;
// Poison's damage at the turn's end: the badge swells, a drop leaves it at POISON_DROP_AT and reaches the health gem
// at POISON_BITE_MS, where the health drops.
const POISON_DROP_AT = 140;
const POISON_BITE_MS = 400;
// A fallen hero's summons: its badge breaks off SUMMON_LOST_AFTER_MS after the card falls
const SUMMON_LOST_AFTER_MS = 180;
// A Turret given up to block a hit jumps out this long before the hit lands on it
const SACRIFICE_LEAD_MS = 220;
// The start-of-battle specials wait this long for the board to be drawn
const OPENERS_AFTER_MS = 500;
const TAUNT_END_HOLD_MS = 260;
const TAUNT_END_FALL_MS = 560;
// A press on Attack, an ability or End turn while an animation plays: the rest of it takes this share of its time
const HURRY = 0.3;
// The parts of a card that HeroCard.css greys when it is defeated
const DEAD_LOOK_PARTS = '.card-art, .card-stats, .card-lower, .card-status';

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
  // Every pending timer, with what it runs and when it is due, so a press can bring them all forward
  const timers = useRef(new Map<number, { fn: () => void; due: number; notBefore: number }>());
  // 1, or HURRY once the player pressed through: every time still to come is multiplied by it, until nothing is left
  const pace = useRef(1);
  const [locked, setLocked] = useState(false);

  // The animations this component runs (everything in its layer, and what it started on the cards) at the hurried
  // rate. The cards' own CSS animations (foil, shield bubble) and the dice are left alone.
  const hurryAnimations = () => {
    if (pace.current === 1 || typeof document.getAnimations !== 'function') return;
    const layer = numbersRef.current;
    document.getAnimations().forEach(animation => {
      const target = (animation.effect as KeyframeEffect | null)?.target;
      if (!target || animation.playState !== 'running') return;
      if (animation.effect?.getComputedTiming().iterations === Infinity) return;
      const inLayer = !!layer && layer.contains(target);
      const onCard = !inLayer && !(animation instanceof CSSAnimation) && !(animation instanceof CSSTransition)
        && !!target.closest('[data-anim-key]') && !target.closest('.dice-overlay');
      if (inLayer || onCard) animation.playbackRate = 1 / HURRY;
    });
  };
  const arm = (fn: () => void, ms: number, notBefore = 0) => {
    const id = window.setTimeout(() => {
      timers.current.delete(id);
      fn();
      // What it started plays hurried too; with nothing left to come, the next event plays at its own pace
      hurryAnimations();
      if (timers.current.size === 0) pace.current = 1;
    }, ms);
    timers.current.set(id, { fn, due: Date.now() + ms, notBefore });
  };
  // atLeast: a wait a press must not cut below this (ms from now), for a step that follows something the press
  // does not hurry (the health counting down on the card)
  const later = (fn: () => void, ms: number, atLeast = 0) =>
    arm(fn, Math.max(ms * pace.current, atLeast), atLeast > 0 ? Date.now() + atLeast : 0);
  // A press while an animation plays: all that is left of it finishes in a fraction of its time
  const hurry = () => {
    if (pace.current !== 1 || timers.current.size === 0) return;
    pace.current = HURRY;
    const now = Date.now();
    const waiting = Array.from(timers.current.entries());
    timers.current.clear();
    waiting.forEach(([id, timer]) => {
      window.clearTimeout(id);
      arm(timer.fn, Math.max(Math.max(0, timer.due - now) * HURRY, timer.notBefore - now), timer.notBefore);
    });
    hurryAnimations();
  };

  // ---- Particles (single lightweight canvas, runs only while particles exist) ----
  const step = useCallback((time: number) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) { rafRef.current = null; return; }
    const dt = Math.min(0.05, (time - lastTime.current) / 1000 || 0.016) / pace.current;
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

  // ---- Angel's Resurrect: the pillar of light ----
  // Angel answers: its card lifts in gold light and a spark leaves it for the sky above the fallen ally.
  const angelAnswer = (angel: HTMLElement, target: HTMLElement, f: number) => {
    const gold = token('--gild-2');
    const rgb = hexToRgb(gold);
    if (reducedMotion()) { glow(angel, rgb, f); return; }
    const total = (RES_ANSWER_MS + RES_FLASH_AT) * f;
    const a = angel.getBoundingClientRect();
    liftAndRestore(angel, total);
    angel.animate(
      [
        { transform: 'translateY(0) scale(1)', boxShadow: `0 0 0 0 rgba(${rgb}, 0)`, offset: 0 },
        { transform: `translateY(${a.height * 0.012}px) scale(0.99)`, boxShadow: `0 0 0 0 rgba(${rgb}, 0)`, offset: 0.08 },
        { transform: `translateY(${-a.height * 0.035}px) scale(1.03)`, boxShadow: `0 0 34px 10px rgba(${rgb}, 0.85)`, offset: 0.3 },
        { transform: `translateY(${-a.height * 0.03}px) scale(1.03)`, boxShadow: `0 0 26px 8px rgba(${rgb}, 0.7)`, offset: 0.8 },
        { transform: 'translateY(0) scale(1)', boxShadow: `0 0 0 0 rgba(${rgb}, 0)`, offset: 1 }
      ],
      { duration: total, easing: 'ease-in-out' }
    );
    const from = center(angel);
    burst(from.x, from.y, [gold, token('--gild-1'), '#ffffff'], 16, { speed: 90, gravity: -90, up: true, life: 1 });
    // The spark: from the top of Angel's card, up in an arc, out of the screen above the ally
    const to = center(target);
    const size = a.width * 0.16;
    const spark = effect('battle-fx-res-spark', -size / 2, -size / 2, size, size, RES_ANSWER_MS * f + 50);
    spark?.animate(
      [
        { transform: `translate(${from.x}px, ${a.top}px) scale(0.3)`, opacity: 0, offset: 0 },
        { transform: `translate(${from.x}px, ${a.top}px) scale(1)`, opacity: 1, offset: 0.25 },
        { transform: `translate(${(from.x + to.x) / 2}px, ${a.top * 0.35}px) scale(0.9)`, opacity: 1, offset: 0.7 },
        { transform: `translate(${to.x}px, ${-size}px) scale(0.6)`, opacity: 0.9, offset: 1 }
      ],
      { duration: RES_ANSWER_MS * f, easing: 'ease-in', fill: 'both' }
    );
  };

  // The defeated look lifted from a card while the light is on it: colour comes back over `ms`, and stays until
  // the card's own look is alive again (its health counts up when the healing number lands).
  const liftDeadLook = (card: HTMLElement, ms: number) => {
    const held = Array.from(card.querySelectorAll<HTMLElement>(DEAD_LOOK_PARTS)).map(part =>
      part.animate(
        [{ filter: getComputedStyle(part).filter || 'none' }, { filter: 'grayscale(0) brightness(1)' }],
        { duration: ms, easing: 'ease-in', fill: 'forwards' }
      )
    );
    let over = false;
    let observer: MutationObserver | null = null;
    const drop = () => {
      if (over) return;
      over = true;
      observer?.disconnect();
      falls.current.delete(drop);
      held.forEach(anim => anim.cancel?.());
    };
    let coloured = false;
    const check = () => { if (coloured && !card.classList.contains('dead')) drop(); };
    if (typeof MutationObserver === 'function') {
      observer = new MutationObserver(check);
      observer.observe(card, { attributes: true, attributeFilter: ['class'] });
    }
    falls.current.add(drop);
    later(() => { coloured = true; check(); }, ms);
    later(drop, RES_COLOUR_HOLD_MAX_MS);
  };

  // The pillar: light falls on the fallen card, lifts it as its colour returns, then a flash and two rings; the
  // light pinches shut and the card comes down. onFlash runs at the flash with the card as it is then (null when
  // it left the page): the healing number slams there. Under reduced motion only a gold glow, and the flash at once.
  const pillarOfLight = (card: HTMLElement, key: string, f: number, onFlash: (card: HTMLElement | null) => void) => {
    const gen = numbersGen.current;
    const gold = token('--gild-2');
    const colours = [gold, token('--gild-1'), '#ffffff'];
    if (reducedMotion()) {
      glow(card, hexToRgb(gold), f);
      onFlash(card);
      return;
    }
    const r = card.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const total = RES_END_MS * f;
    const flashAt = RES_FLASH_AT / RES_END_MS;
    const w = r.width * 1.25;
    const foot = r.bottom + r.width * 0.05;

    const pillar = effect('battle-fx-pillar', cx - w / 2, 0, w, foot, total + 50);
    pillar?.animate(
      [
        { clipPath: 'inset(0 0 100% 0)', transform: 'scaleX(0.7)', opacity: 1, offset: 0, easing: 'cubic-bezier(.6,0,.85,.35)' },
        { clipPath: 'inset(0 0 0% 0)', transform: 'scaleX(1.06)', opacity: 1, offset: RES_DROP_MS / RES_END_MS },
        { clipPath: 'inset(0 0 0% 0)', transform: 'scaleX(1)', opacity: 0.9, offset: flashAt * 0.5 },
        { clipPath: 'inset(0 0 0% 0)', transform: 'scaleX(1.12)', opacity: 1, offset: flashAt, easing: 'ease-in' },
        { clipPath: 'inset(0 0 0% 0)', transform: 'scaleX(0.04)', opacity: 0, offset: 1 }
      ],
      { duration: total, fill: 'both' }
    );
    const bw = r.width * 1.7;
    const bh = r.width * 0.36;
    const bloom = effect('battle-fx-res-bloom', cx - bw / 2, foot - bh * 0.6, bw, bh, total + 50);
    bloom?.animate(
      [
        { transform: 'scale(0.2)', opacity: 0, offset: 0 },
        { transform: 'scale(0.2)', opacity: 0, offset: (RES_DROP_MS * 0.8) / RES_END_MS },
        { transform: 'scale(1.1)', opacity: 1, offset: (RES_DROP_MS * 1.6) / RES_END_MS },
        { transform: 'scale(1)', opacity: 0.8, offset: flashAt },
        { transform: 'scale(1.5)', opacity: 0, offset: 1 }
      ],
      { duration: total, easing: 'ease-out', fill: 'both' }
    );
    // Motes climb the light while it stands
    [RES_DROP_MS, RES_DROP_MS + 200, RES_DROP_MS + 420].forEach((at, i) => {
      later(() => {
        if (gen !== numbersGen.current) return;
        burst(cx + (i - 1) * w * 0.26, r.bottom - r.height * 0.08, colours, 7, { speed: 170, gravity: -220, up: true, life: 1.1, spread: 0.5, angle: -Math.PI / 2 });
      }, at * f);
    });

    // The card: pressed by the light, then it floats up, hangs to the flash and comes down softly
    liftAndRestore(card, total);
    card.animate(
      [
        { transform: 'translateY(0) scale(1)', offset: 0 },
        { transform: `translateY(${r.height * 0.012}px) scale(0.985)`, offset: RES_DROP_MS / RES_END_MS, easing: 'ease-in-out' },
        { transform: `translateY(${-r.height * 0.06}px) scale(1.03)`, offset: flashAt * 0.85, easing: 'ease-in-out' },
        { transform: `translateY(${-r.height * 0.065}px) scale(1.04)`, offset: flashAt, easing: 'cubic-bezier(.3,0,.4,1)' },
        { transform: `translateY(${r.height * 0.008}px) scale(0.995)`, offset: flashAt + (1 - flashAt) * 0.55 },
        { transform: 'translateY(0) scale(1)', offset: 1 }
      ],
      { duration: total }
    );
    later(() => {
      if (gen !== numbersGen.current) return;
      const now = liveCard(card, key);
      if (now) liftDeadLook(now, (RES_FLASH_AT - RES_LIFT_AT) * f);
    }, RES_LIFT_AT * f);

    later(() => {
      if (gen !== numbersGen.current) return;
      const now = liveCard(card, key);
      if (now) {
        const box = now.getBoundingClientRect();
        const flash = effect('battle-fx-res-flash', box.left, box.top, box.width, box.height, RES_FLASH_MS * f + 50);
        if (flash) {
          flash.style.borderRadius = getComputedStyle(now).borderRadius;
          flash.animate(
            [{ opacity: 0 }, { opacity: 0.95, offset: 0.18 }, { opacity: 0 }],
            { duration: RES_FLASH_MS * f, easing: 'ease-out', fill: 'both' }
          );
        }
        const c = center(now);
        const d = box.width * 0.9;
        [0, 130].forEach((wait, i) => {
          const ring = effect('battle-fx-ring', c.x - d / 2, c.y - d / 2, d, d, (RING_MS + wait) * f + 50);
          if (!ring) return;
          ring.style.setProperty('--ring-w', `${box.width * (i === 0 ? 0.03 : 0.018)}px`);
          ring.animate(
            [{ transform: 'scale(0.35)', opacity: 0 }, { transform: 'scale(0.5)', opacity: 1, offset: 0.1 }, { transform: `scale(${i === 0 ? 2.3 : 2.9})`, opacity: 0 }],
            { duration: RING_MS * f, delay: wait * f, easing: 'ease-out', fill: 'both' }
          );
        });
        burst(c.x, c.y, colours, 30, { speed: 280, gravity: 60, life: 0.9 });
      }
      onFlash(now);
    }, RES_FLASH_AT * f);
  };

  // ---- Wizard's Arcane Shield: the bubble breaks ----
  // A copy of the card's bubble in the fixed layer, laid over it before the state without the shield renders (the
  // card's own bubble goes with that state), so the bubble stays whole until the blocked hit arrives. null when
  // the card shows no bubble.
  const holdBubble = (card: HTMLElement): HTMLElement | null => {
    const layer = numbersRef.current;
    if (!layer || !card.querySelector('.shield-bubble')) return null;
    const r = card.getBoundingClientRect();
    const div = document.createElement('div');
    div.className = 'shield-bubble battle-fx-bubble';
    div.style.left = `${r.left - r.width * SHIELD_OUT_X}px`;
    div.style.top = `${r.top - r.height * SHIELD_OUT_Y}px`;
    div.style.width = `${r.width * (1 + SHIELD_OUT_X * 2)}px`;
    div.style.height = `${r.height * (1 + SHIELD_OUT_Y * 2)}px`;
    div.style.fontSize = getComputedStyle(card).fontSize; // the rim and glow are in em, as on the card
    layer.appendChild(div);
    later(() => div.remove(), SHIELD_HOLD_MAX_MS);
    return div;
  };

  // The break: the bubble swells and flares white, then bursts into pieces of its rim that fly out, turn and fall,
  // with a ring and sparks, and "Blocked" over the card. Under reduced motion it only fades.
  const breakBubble = (bubble: HTMLElement, card: HTMLElement, f: number) => {
    const cool = token('--holo-glow');
    floatText(card, 'Blocked', cool, f);
    if (reducedMotion()) {
      bubble.animate([{ opacity: 1 }, { opacity: 0 }], { duration: SHIELD_POP_MS * f, fill: 'forwards' });
      later(() => bubble.remove(), SHIELD_POP_MS * f + 50);
      return;
    }
    const b = bubble.getBoundingClientRect();
    const cx = b.left + b.width / 2;
    const cy = b.top + b.height / 2;
    glow(card, hexToRgb(cool), f);
    bubble.animate(
      [
        { transform: 'scale(1)', filter: 'brightness(1)', opacity: 1, offset: 0 },
        { transform: 'scale(0.975)', filter: 'brightness(1.6)', opacity: 1, offset: 0.25 },
        { transform: 'scale(1.07)', filter: 'brightness(3)', opacity: 1, offset: 0.7 },
        { transform: 'scale(1.12)', filter: 'brightness(3)', opacity: 0, offset: 1 }
      ],
      { duration: SHIELD_POP_MS * f, easing: 'ease-out', fill: 'forwards' }
    );
    later(() => bubble.remove(), SHIELD_POP_MS * f + 50);

    // The pieces start on the rim when the bubble bursts
    later(() => {
      const ring = effect('battle-fx-bubble-ring', b.left, b.top, b.width, b.height, RING_MS * f + 50);
      if (ring) {
        ring.style.fontSize = bubble.style.fontSize;
        ring.animate(
          [{ transform: 'scale(1.02)', opacity: 1 }, { transform: 'scale(1.32)', opacity: 0 }],
          { duration: RING_MS * f, easing: 'ease-out', fill: 'both' }
        );
      }
      for (let i = 0; i < SHIELD_SHARDS; i++) {
        const angle = (i / SHIELD_SHARDS) * Math.PI * 2 + (Math.random() - 0.5) * 0.3;
        const size = b.width * (0.09 + Math.random() * 0.1);
        // On the rim: the bubble's box, a little inside it
        const x = cx + Math.cos(angle) * b.width * 0.47;
        const y = cy + Math.sin(angle) * b.height * 0.47;
        const shard = effect('battle-fx-shard', x - size / 2, y - size / 2, size, size * (0.5 + Math.random() * 0.6), SHIELD_SHARD_MS * f + 50);
        if (!shard) continue;
        const reach = b.width * (0.3 + Math.random() * 0.4);
        const dx = Math.cos(angle) * reach;
        const dy = Math.sin(angle) * reach;
        const turn = (Math.random() - 0.5) * 520;
        const face = (angle * 180) / Math.PI + 90;
        shard.animate(
          [
            { transform: `translate(0, 0) rotate(${face}deg) scale(1)`, opacity: 1, offset: 0, easing: 'cubic-bezier(.1,.7,.3,1)' },
            { transform: `translate(${dx * 0.8}px, ${dy * 0.8}px) rotate(${face + turn * 0.6}deg) scale(0.9)`, opacity: 1, offset: 0.45, easing: 'ease-in' },
            { transform: `translate(${dx}px, ${dy + b.height * 0.16}px) rotate(${face + turn}deg) scale(0.4)`, opacity: 0, offset: 1 }
          ],
          { duration: SHIELD_SHARD_MS * f * (0.75 + Math.random() * 0.25), fill: 'both' }
        );
      }
      burst(cx, cy, [cool, token('--holo-spark-cool'), '#ffffff'], 26, { speed: 240, gravity: 220, life: 0.8 });
    }, SHIELD_POP_MS * 0.7 * f);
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
  // input. `small`: true for an unrolled tick other than poison (0.32); a number scales the kind's own size. The card is looked up again by its key at the
  // flight's start and at landing if it was replaced; onLand gets the card then, or null when none is left (the
  // number then lands without flying). `heal`: a heal that plays the rising motes (battle/healFx.ts): the number
  // reads "+N", and a critical one is as large and hangs as long as a critical hit, green with a gold glow.
  const flyNumber = (
    card: HTMLElement, key: string, amount: number, kind: ImpactKind, f: number, side: -1 | 0 | 1,
    onLand: (card: HTMLElement | null) => void, small: boolean | number = false, heal: { crit: boolean } | null = null
  ) => {
    const layer = numbersRef.current;
    if (!layer) { onLand(card); return; }
    const gen = numbersGen.current;
    const healCrit = !!heal?.crit;
    const crit = kind === 'crit' || healCrit;
    const cw = card.getBoundingClientRect().width;
    const art = card.querySelector<HTMLElement>('.card-art');
    const start = takeNumberStart(key) ?? center(art || card);
    const hang = crit ? NUMBER_HANG_CRIT_MS : NUMBER_HANG_MS;
    const pop = crit ? 1.7 : 1.45;
    const endScale = crit ? 0.16 : 0.2;
    const at = (x: number, y: number, scale: number, rot = 0) =>
      `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${scale}) rotate(${rot}deg)`;

    const num = document.createElement('div');
    num.className = `battle-fx-number ${kind}${healCrit ? ' heal-crit' : ''}`;
    num.textContent = heal ? `+${amount}` : String(amount);
    num.style.setProperty('--num-size', `${(small === true ? TICK_NUMBER_SIZE * (healCrit ? HEAL_CRIT_NUMBER : 1) : NUMBER_SIZE[kind] * (healCrit ? HEAL_CRIT_NUMBER : 1) * (typeof small === 'number' ? small : 1)) * cw}px`);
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
    // A critical bursts a gold ring out from the number (a critical heal has its own rings: battle/healFx.ts)
    if (kind === 'crit') {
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
        const d = g.width * (healCrit ? 3.6 : 2.6);
        const spark = effect(`battle-fx-spark ${kind}${healCrit ? ' heal-crit' : ''}`, g.left + g.width / 2 - d / 2, g.top + g.height / 2 - d / 2, d, d, SPARK_MS * f + 50);
        if (healCrit) burst(g.left + g.width / 2, g.top + g.height / 2, [token('--num-crit'), '#ffffff', token('--num-heal')], 10, { speed: 200 * cw / 220, gravity: 0, life: 0.4 });
        spark?.animate(
          [{ transform: 'scale(0.2)', opacity: 1 }, { transform: 'scale(1.5)', opacity: 0 }],
          { duration: SPARK_MS * f, easing: 'ease-out', fill: 'both' }
        );
        gem.style.setProperty('--hp-bump-ms', `${BUMP_MS * speedFactor(getAnimSpeed())}ms`);
      }
      onLand(now);
    }, numberLandMs(crit ? 'crit' : kind) * f);
  };

  // ---- Area specials: Aura of Death and Endless Burn (battle/areaFx.ts draws them) ----
  // One step: the special's own picture starts now, and each hero's number slams when the picture reaches its card.
  // A hero whose card is gone, or a step whose source is gone, still lands its numbers so no card is left waiting.
  const playAreaStep = (
    step: AreaStep, ctx: AreaCtx, nodes: Map<string, HTMLElement>, flightIds: Map<AreaHit, number>, gen: number, numberF: number
  ) => {
    if (gen !== numbersGen.current) return;
    const source = liveCard(nodes.get(step.sourceKey), step.sourceKey);
    const cards: AreaCard[] = [];
    step.hits.forEach(hit => {
      const el = liveCard(nodes.get(hit.key), hit.key);
      if (el) cards.push({ key: hit.key, el });
    });
    // The Turrets' volley: one shot per hit, in order (the same hero may be shot more than once)
    if (step.kind === 'turret' && source) {
      playTurrets(ctx as SummonCtx, source, step.hits.map(hit => ({ el: liveCard(nodes.get(hit.key), hit.key), lost: hit.lost })));
    }
    const delays = !source || step.kind === 'turret' ? new Map<string, number>()
      : step.kind === 'burn' ? playBurn(ctx, source, cards, step.sourceKey) : playAura(ctx, source, cards);
    step.hits.forEach((hit, shot) => {
      const flightId = flightIds.get(hit);
      if (flightId === undefined) return;
      later(() => {
        if (gen !== numbersGen.current) return;
        const el = liveCard(nodes.get(hit.key), hit.key);
        if (!el) { landFlight(hit.key, flightId, hit.hpAfter, 'hit'); return; }
        const already = flying.current.get(hit.key) ?? 0;
        const side = already === 0 ? 0 : already % 2 === 1 ? 1 : -1;
        flying.current.set(hit.key, already + 1);
        // Rolled damage: the number is a hit's size, not a tick's
        flyNumber(el, hit.key, hit.lost, 'hit', numberF, side, landed => {
          const left = (flying.current.get(hit.key) ?? 1) - 1;
          if (left > 0) flying.current.set(hit.key, left); else flying.current.delete(hit.key);
          landFlight(hit.key, flightId, hit.hpAfter, 'hit');
          if (landed && hit.died) fall(landed, hit.key, ctx.f);
        }, false);
      }, (step.kind === 'turret' ? turretHitMs(shot) : delays.get(hit.key) ?? 0) * ctx.f);
    });
  };

  // ---- Status marks ----
  // A badge's picture as a large round mark, for the numbers layer: the sprite symbol in the badge's rim colour.
  // count: the corner number (Poison's stacks).
  const makeMark = (symbol: string, rim: 'debuff' | 'poison' | 'buff', count?: string) => {
    const mark = document.createElement('div');
    mark.className = `battle-fx-mark battle-fx-mark--${rim}`;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 32 32');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${symbol}`);
    svg.appendChild(use);
    mark.appendChild(svg);
    if (count !== undefined) {
      const chip = document.createElement('span');
      chip.className = 'battle-fx-mark-count';
      chip.textContent = count;
      mark.appendChild(chip);
    }
    return mark;
  };

  // Where a mark shows on a card: a box in the middle of its picture, half the card wide
  const markBox = (card: HTMLElement) => {
    const r = card.getBoundingClientRect();
    const art = (card.querySelector<HTMLElement>('.card-art') ?? card).getBoundingClientRect();
    const size = r.width * 0.5;
    return { left: art.left + art.width / 2 - size / 2, top: art.top + art.height * 0.42 - size / 2, size };
  };

  // Pops a mark onto a card; it lives `ms`. Returns its box (null when the layer is gone) and where it stands.
  const popMark = (card: HTMLElement, mark: HTMLElement, f: number, ms: number) => {
    const at = markBox(card);
    const box = effect('battle-fx-mark-box', at.left, at.top, at.size, at.size, ms + 50);
    if (box) {
      box.style.fontSize = `${at.size}px`;
      box.appendChild(mark);
      box.animate(
        [
          { transform: 'scale(0.3)', opacity: 0 },
          { transform: 'scale(1.14)', opacity: 1, offset: 0.6 },
          { transform: 'scale(1)', opacity: 1 }
        ],
        { duration: MARK_POP_MS * f, easing: 'ease-out', fill: 'both' }
      );
    }
    return { box, at };
  };

  // The mark shrinks into the card's badge of that kind (the card's top right corner when the badge is not there)
  const flyMarkToBadge = (box: HTMLElement, at: { left: number; top: number; size: number }, card: HTMLElement, badgeKey: string, f: number) => {
    const badge = card.querySelector<HTMLElement>(`[data-badge="${badgeKey}"]`);
    const c = card.getBoundingClientRect();
    const to = badge ? badge.getBoundingClientRect()
      : { left: c.right - c.width * 0.2, top: c.top + c.width * 0.04, width: c.width * 0.16, height: c.width * 0.16 };
    const dx = to.left + to.width / 2 - (at.left + at.size / 2);
    const dy = to.top + to.height / 2 - (at.top + at.size / 2);
    box.animate(
      [
        { transform: 'translate(0, 0) scale(1)', opacity: 1 },
        { transform: `translate(${dx}px, ${dy}px) scale(${to.width / at.size})`, opacity: 1, offset: 0.85 },
        { transform: `translate(${dx}px, ${dy}px) scale(${to.width / at.size})`, opacity: 0 }
      ],
      { duration: MARK_FLY_MS * f, easing: 'cubic-bezier(.5,0,.3,1)', fill: 'both' }
    );
    // The badge answers when the mark arrives
    later(() => {
      liveBadge(card, badgeKey)?.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(1.5)', offset: 0.35 }, { transform: 'scale(1)' }],
        { duration: 320 * f, easing: 'ease-out' }
      );
    }, MARK_FLY_MS * 0.85 * f);
  };

  const liveBadge = (card: HTMLElement, badgeKey: string) => {
    const now = liveCard(card, card.dataset.animKey ?? '');
    return now?.querySelector<HTMLElement>(`[data-badge="${badgeKey}"]`) ?? null;
  };

  // The card's own badge stays out of sight until its mark arrives (`ms` from now). Asked right after the event,
  // once the new state has drawn the badge.
  const hideBadgeFor = (key: string, badgeKey: string, ms: number) => {
    later(() => {
      const card = liveCard(null, key);
      card?.querySelector<HTMLElement>(`[data-badge="${badgeKey}"]`)?.animate(
        [{ opacity: 0 }, { opacity: 0, offset: 0.999 }, { opacity: 1 }],
        { duration: Math.max(1, ms - 40) }
      );
    }, 40);
  };

  // ---- Poison lands ----
  // A cloud of gas puffs over the card and bubbles rise; Poison's mark shows large and counts up to the hero's
  // stacks, then flies into the Poison badge. Under reduced motion: a glow and the number.
  const poisonCloud = (card: HTMLElement, f: number) => {
    const r = card.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height * 0.45;
    const d = r.width * 0.56;
    [[-0.2, -0.14], [0.2, -0.22], [-0.26, 0.14], [0.24, 0.18], [0, -0.02]].forEach(([dx, dy], i) => {
      const total = 950 * f;
      effect('battle-fx-poison-puff', cx - d / 2, cy - d / 2, d, d, total + i * 30 * f + 50)?.animate(
        [
          { transform: 'translate(0, 0) scale(0.3)', opacity: 0 },
          { transform: `translate(${dx * r.width * 0.5}px, ${dy * r.width * 0.5}px) scale(1.05)`, opacity: 1, offset: 0.16 },
          { transform: `translate(${dx * r.width * 0.9}px, ${dy * r.width * 0.9}px) scale(1.3)`, opacity: 0.85, offset: 0.6 },
          { transform: `translate(${dx * r.width * 1.1}px, ${dy * r.width * 1.1 - r.width * 0.14}px) scale(1.5)`, opacity: 0 }
        ],
        { duration: total, delay: i * 30 * f, easing: 'ease-out', fill: 'both' }
      );
    });
    burst(cx, r.top + r.height * 0.7, [token('--num-poison'), token('--poison'), '#ffffff'], 12, { speed: 60, gravity: -90, up: true, life: 1 });
  };

  const playPoisons = (poisons: NonNullable<BattleEvent['poisons']>, nodes: Map<string, HTMLElement>, f: number) => {
    const rgb = hexToRgb(token('--num-poison'));
    poisons.forEach(({ key, added, total }) => {
      const card = liveCard(nodes.get(key), key);
      if (!card) return;
      glow(card, rgb, f * 1.4);
      if (reducedMotion()) {
        floatText(card, `+${added} Poison`, token('--num-poison'), f);
        return;
      }
      poisonCloud(card, f);
      // The stacks it counts through: every one when few, else evenly spread, always ending on the total
      const first = total - added + 1;
      const steps: number[] = [];
      const n = Math.min(added, POISON_COUNT_MAX);
      for (let i = 0; i < n; i++) steps.push(n === 1 ? total : Math.round(first + (i * (total - first)) / (n - 1)));
      const stay = (MARK_POP_MS + steps.length * POISON_COUNT_MS + POISON_HOLD_MS) * f;
      later(() => {
        const now = liveCard(card, key);
        if (!now) return;
        const mark = makeMark('i-poison', 'poison', String(steps[0]));
        const { box, at } = popMark(now, mark, f, stay + MARK_FLY_MS * f);
        if (!box) return;
        const chip = mark.querySelector<HTMLElement>('.battle-fx-mark-count');
        steps.forEach((value, i) => {
          later(() => {
            if (!chip) return;
            chip.textContent = String(value);
            chip.animate([{ transform: 'scale(1.6)' }, { transform: 'scale(1)' }], { duration: POISON_COUNT_MS * f, easing: 'ease-out' });
          }, (MARK_POP_MS * 0.6 + i * POISON_COUNT_MS) * f);
        });
        later(() => {
          const then = liveCard(now, key);
          if (then) flyMarkToBadge(box, at, then, 'poison', f);
        }, stay);
      }, POISON_MARK_AT * f);
    });
  };

  // A hero immune to Poison (Mech) is given some: the cloud starts, Poison's mark shows, cracks in two and falls
  // away, and the gas is blown off. Under reduced motion: the word.
  const playPoisonImmune = (keys: string[], nodes: Map<string, HTMLElement>, f: number) => {
    keys.forEach(key => {
      const card = liveCard(nodes.get(key), key);
      if (!card) return;
      if (reducedMotion()) {
        floatText(card, 'Immune', token('--num-poison'), f);
        return;
      }
      poisonCloud(card, f);
      later(() => {
        const now = liveCard(card, key);
        if (!now) return;
        const { box, at } = popMark(now, makeMark('i-poison', 'poison'), f, POISON_IMMUNE_BREAK_MS * f);
        if (!box) return;
        later(() => {
          box.remove();
          const copy = () => {
            const twin = makeMark('i-poison', 'poison');
            twin.style.fontSize = `${at.size}px`;
            return twin;
          };
          shatter(copy, at.left, at.top, at.size, at.size, at.size * 1.4, TAUNT_BREAK_FALL_MS * f);
          const then = liveCard(now, key);
          if (!then) return;
          // The hero shrugs: a bright ring pushes the gas off
          const c = then.getBoundingClientRect();
          const ring = c.width * 1.1;
          effect('battle-fx-taunt-shout battle-fx-taunt-shout--immune', c.left + c.width / 2 - ring / 2, c.top + c.height / 2 - ring / 2, ring, ring, 520 * f + 50)?.animate(
            [{ transform: 'scale(0.4)', opacity: 0 }, { transform: 'scale(0.7)', opacity: 1, offset: 0.12 }, { transform: 'scale(1.9)', opacity: 0 }],
            { duration: 520 * f, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }
          );
          glow(then, '255, 255, 255', f);
          burst(at.left + at.size / 2, at.top + at.size / 2, [token('--num-poison'), '#ffffff'], 16, { speed: 240, life: 0.6 });
        }, POISON_IMMUNE_BREAK_MS * f);
      }, POISON_MARK_AT * f);
    });
  };

  // ---- Poison's damage at the turn's end ----
  // The Poison badge swells and lets a drop go; it arcs over the top of the card onto the health gem, which flashes,
  // and the loss shows small beside it. onLand runs when the drop arrives. Returns false (and plays nothing) when
  // the card has no Poison badge or motion is reduced: the caller then flies the usual number.
  const poisonBite = (card: HTMLElement, key: string, amount: number, f: number, onLand: (card: HTMLElement | null) => void) => {
    const badge = card.querySelector<HTMLElement>('[data-badge="poison"]');
    const gem = card.querySelector<HTMLElement>('.card-gem-hp');
    if (!badge || !gem || reducedMotion() || !numbersRef.current) return false;
    const gen = numbersGen.current;
    const b = badge.getBoundingClientRect();
    const cw = card.getBoundingClientRect().width;
    badge.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.65)', offset: 0.35 }, { transform: 'scale(1)' }],
      { duration: 320 * f, easing: 'ease-out' }
    );
    const ringD = b.width * 1.2;
    effect('battle-fx-poison-ring', b.left + b.width / 2 - ringD / 2, b.top + b.height / 2 - ringD / 2, ringD, ringD, 460 * f + 50)?.animate(
      [{ transform: 'scale(0.9)', opacity: 1 }, { transform: 'scale(2.3)', opacity: 0 }],
      { duration: 460 * f, easing: 'ease-out', fill: 'both' }
    );
    later(() => {
      if (gen !== numbersGen.current) return;
      const now = liveCard(card, key);
      const to = now?.querySelector<HTMLElement>('.card-gem-hp')?.getBoundingClientRect();
      if (!to) return;
      const d = cw * 0.1;
      const x0 = b.left + b.width / 2 - d / 2;
      const y0 = b.top + b.height / 2 - d / 2;
      const dx = to.left + to.width / 2 - d / 2 - x0;
      const dy = to.top + to.height / 2 - d / 2 - y0;
      const fly = (POISON_BITE_MS - POISON_DROP_AT) * f;
      effect('battle-fx-poison-drop', x0, y0, d, d * 1.25, fly + 50)?.animate(
        [
          { transform: 'translate(0, 0) scale(0.5)', opacity: 0 },
          { transform: `translate(${dx * 0.08}px, ${cw * 0.03}px) scale(1)`, opacity: 1, offset: 0.12 },
          { transform: `translate(${dx * 0.55}px, ${dy * 0.5 - cw * 0.12}px) scale(1.1)`, opacity: 1, offset: 0.6 },
          { transform: `translate(${dx}px, ${dy}px) scale(1)`, opacity: 1 }
        ],
        { duration: fly, easing: 'ease-in', fill: 'both' }
      );
    }, POISON_DROP_AT * f);
    later(() => {
      if (gen !== numbersGen.current) return;
      const now = liveCard(card, key);
      const hp = now?.querySelector<HTMLElement>('.card-gem-hp');
      if (now && hp) {
        const g = hp.getBoundingClientRect();
        const d = g.width * 2.6;
        effect('battle-fx-spark poison', g.left + g.width / 2 - d / 2, g.top + g.height / 2 - d / 2, d, d, SPARK_MS * f + 50)?.animate(
          [{ transform: 'scale(0.2)', opacity: 1 }, { transform: 'scale(1.5)', opacity: 0 }],
          { duration: SPARK_MS * f, easing: 'ease-out', fill: 'both' }
        );
        hp.style.setProperty('--hp-bump-ms', `${BUMP_MS * speedFactor(getAnimSpeed())}ms`);
        // The loss, small, beside the gem
        const lost = effect('battle-fx-poison-loss', g.right + g.width * 0.08, g.top + g.height * 0.14, cw * 0.3, g.height * 0.7, 760 * f + 50);
        if (lost) {
          lost.textContent = `\u2212${amount}`;
          lost.style.fontSize = `${g.height * 0.7}px`;
          lost.animate(
            [
              { transform: 'scale(0.4)', opacity: 0 },
              { transform: 'scale(1.3)', opacity: 1, offset: 0.12 },
              { transform: 'scale(1)', opacity: 1, offset: 0.25 },
              { transform: 'translateY(-10%)', opacity: 1, offset: 0.7 },
              { transform: 'translateY(-60%)', opacity: 0 }
            ],
            { duration: 760 * f, easing: 'ease-out', fill: 'both' }
          );
        }
        shake(now, f, false);
      }
      onLand(now);
    }, POISON_BITE_MS * f);
    return true;
  };

  // ---- A taunt breaks ----
  // Two jagged halves of `make()`'s element, laid over (left, top, width, height): they jolt apart along a crack,
  // then fall away turning and fade. Used for the Taunted badge when a taunt ends and for the banner on a hero
  // that ignores Taunt. `drop`: how far the halves fall, in px.
  const TAUNT_HALVES = [
    'polygon(0 0, 56% 0, 44% 30%, 57% 55%, 43% 80%, 52% 100%, 0 100%)',
    'polygon(56% 0, 100% 0, 100% 100%, 52% 100%, 43% 80%, 57% 55%, 44% 30%)'
  ];
  const shatter = (make: () => HTMLElement, left: number, top: number, width: number, height: number, drop: number, ms: number) => {
    TAUNT_HALVES.forEach((clip, i) => {
      const side = i === 0 ? -1 : 1;
      const piece = effect('battle-fx-taunt-piece', left, top, width, height, ms + 50);
      if (!piece) return;
      piece.style.clipPath = clip;
      piece.appendChild(make());
      piece.animate(
        [
          { transform: 'translate(0, 0) rotate(0deg)', opacity: 1, filter: 'brightness(2.2)', offset: 0 },
          { transform: `translate(${side * width * 0.05}px, 0) rotate(${side * 3}deg)`, opacity: 1, filter: 'brightness(1.3)', offset: 0.18 },
          { transform: `translate(${side * width * 0.07}px, ${drop * 0.06}px) rotate(${side * 5}deg)`, opacity: 1, filter: 'brightness(1)', offset: 0.4 },
          { transform: `translate(${side * width * 0.3}px, ${drop}px) rotate(${side * 34}deg)`, opacity: 0, filter: 'brightness(0.7)', offset: 1 }
        ],
        { duration: ms, easing: 'cubic-bezier(.5,0,.9,.6)', fill: 'both' }
      );
    });
  };

  // A hero's last taunt ended (ran out, its taunter fell, cleansed): its Taunted badge cracks in two and falls off
  // the card. Called before the new state draws, while the badge is still on the card: a copy of it is what
  // breaks. Under reduced motion: the words only.
  const playTauntEnds = (keys: string[], nodes: Map<string, HTMLElement>, f: number) => {
    keys.forEach(key => {
      const card = nodes.get(key);
      const badge = card?.querySelector<HTMLElement>('[data-badge="taunted"]');
      if (!card || !badge) return;
      if (reducedMotion()) {
        floatText(card, 'Taunt ended', token('--focus-c'), f);
        return;
      }
      const r = badge.getBoundingClientRect();
      const fontSize = getComputedStyle(badge).fontSize;
      const copy = () => {
        const twin = badge.cloneNode(true) as HTMLElement;
        twin.querySelector('.badge-tip')?.remove();
        twin.style.fontSize = fontSize;
        twin.style.display = 'block';
        return twin;
      };
      // It holds whole for a beat with a shiver, then cracks
      const hold = TAUNT_END_HOLD_MS * f;
      const whole = effect('battle-fx-taunt-piece', r.left, r.top, r.width, r.height, hold);
      whole?.appendChild(copy());
      whole?.animate(
        [
          { transform: 'translate(0, 0) scale(1)' },
          { transform: 'translate(-2px, 0) scale(1.3)', offset: 0.4 },
          { transform: 'translate(2px, 0) scale(1.3)', offset: 0.6 },
          { transform: 'translate(-1.5px, 0) scale(1.25)', offset: 0.8 },
          { transform: 'translate(0, 0) scale(1.2)' }
        ],
        { duration: hold, easing: 'ease-in-out', fill: 'both' }
      );
      later(() => {
        shatter(copy, r.left, r.top, r.width, r.height, r.height * 2.6, TAUNT_END_FALL_MS * f);
        burst(r.left + r.width / 2, r.top + r.height / 2, [token('--focus-c'), token('--taunt-line'), '#ffffff'], 14, { speed: 150, gravity: 420, life: 0.6 });
      }, hold);
    });
  };

  // ---- A fallen hero's summons go with it ----
  // Called before the new state draws, while the badge is still on the card: a copy of it stays in its place until
  // the card has fallen (`wait` ms from now), then swells, rattles, splits in two and drops. Nothing under reduced
  // motion: the badge just goes with the state.
  const playSummonsLost = (lost: NonNullable<BattleEvent['summonsLost']>, nodes: Map<string, HTMLElement>, f: number, wait: number) => {
    if (reducedMotion()) return;
    const badgeOf = { turret: 'turrets', totem: 'totems', beast: 'beast' } as const;
    lost.forEach(({ key, kind }) => {
      const card = nodes.get(key);
      const badge = card?.querySelector<HTMLElement>(`[data-badge="${badgeOf[kind]}"]`);
      if (!card || !badge) return;
      const r = badge.getBoundingClientRect();
      const fontSize = getComputedStyle(badge).fontSize;
      const copy = () => {
        const twin = badge.cloneNode(true) as HTMLElement;
        twin.querySelector('.badge-tip')?.remove();
        twin.style.fontSize = fontSize;
        twin.style.display = 'block';
        return twin;
      };
      const hold = 320 * f;
      const whole = effect('battle-fx-taunt-piece', r.left, r.top, r.width, r.height, wait + hold);
      whole?.appendChild(copy());
      later(() => {
        whole?.animate(
          [
            { transform: 'translate(0, 0) scale(1)' },
            { transform: 'translate(-2px, 0) scale(1.5)', offset: 0.35 },
            { transform: 'translate(3px, 0) scale(1.5)', offset: 0.5 },
            { transform: 'translate(-3px, 0) scale(1.45)', offset: 0.65 },
            { transform: 'translate(2px, 0) scale(1.4)', offset: 0.8 },
            { transform: 'translate(0, 0) scale(1.3)' }
          ],
          { duration: hold, easing: 'ease-in-out', fill: 'both' }
        );
      }, wait);
      later(() => {
        shatter(copy, r.left, r.top, r.width, r.height, r.height * 3, TAUNT_END_FALL_MS * f);
        burst(r.left + r.width / 2, r.top + r.height / 2, [token('--verdigris'), token('--badge-stone'), '#ffffff'], 14, { speed: 150, gravity: 420, life: 0.6 });
      }, wait + hold);
    });
  };

  // ---- The battle starts: every start-of-battle special, one hero at a time (battle/summonFx.ts playOpeners) ----
  const playBattleOpeners = (openers: BattleOpener[]) => {
    const speed = getAnimSpeed();
    if (speed === 'off' || document.hidden) return;
    const f = speedFactor(speed);
    const gen = numbersGen.current;
    later(() => {
      if (gen !== numbersGen.current) return;
      if (reducedMotion()) {
        // No motion: each card it changes says what it got, one special after another
        openers.forEach((opener, i) => later(() => {
          const colour = token(opener.tone === 'debuff' ? '--opener-debuff' : '--brass-hi');
          opener.targets.forEach(key => {
            const card = liveCard(null, key);
            if (card) floatText(card, opener.special, colour, f);
          });
        }, i * 700 * f));
        return;
      }
      playOpeners(summonCtx(f), openers, key => liveCard(null, key));
    }, OPENERS_AFTER_MS);
  };

  // What battle/summonFx.ts draws with: the area effects' tools plus the card shake, glow, marks and the break
  const summonCtx = (f: number): SummonCtx => ({
    f, effect, later, burst, token, shatter,
    shake: (el, strong) => shake(el, f, strong),
    glow: (el, rgb, long = 1) => glow(el, rgb, f * long),
    mark: (symbol, count, rim = 'buff') => makeMark(symbol, rim, count),
    live: liveCard
  });

  // ---- A taunt lands ----
  // Says who taunted whom without words: each taunter's card flares and shouts once, a line of light goes from it
  // to every hero it taunted, and the taunt's mark stamps onto each of those. Under reduced motion: a glow and the
  // words.
  const playTaunts = (taunts: NonNullable<BattleEvent['taunts']>, nodes: Map<string, HTMLElement>, f: number) => {
    const ember = token('--focus-c');
    const rgb = hexToRgb(ember);
    const still = reducedMotion();
    const shouted = new Set<string>();
    taunts.forEach(({ key, byKey, ignored }) => {
      const taunter = liveCard(nodes.get(byKey), byKey);
      const target = liveCard(nodes.get(key), key);
      if (!taunter || !target) return;
      const name = taunter.dataset.heroName ?? '';
      if (still) {
        glow(target, rgb, f);
        floatText(target, ignored ? 'Ignores Taunt' : name ? `Taunted by ${name}` : 'Taunted', ember, f);
        return;
      }
      const a = taunter.getBoundingClientRect();
      if (!shouted.has(byKey)) {
        shouted.add(byKey);
        const from = center(taunter);
        liftAndRestore(taunter, 620 * f);
        taunter.animate(
          [
            { transform: 'scale(1) rotate(0deg)' },
            { transform: 'scale(1.08) rotate(-1.5deg)', offset: 0.3 },
            { transform: 'scale(1.04) rotate(0deg)', offset: 0.6 },
            { transform: 'scale(1) rotate(0deg)' }
          ],
          { duration: 600 * f, easing: 'ease-out' }
        );
        glow(taunter, rgb, f * 1.4);
        const ring = a.width * 1.1;
        effect('battle-fx-taunt-shout', from.x - ring / 2, from.y - ring / 2, ring, ring, 520 * f + 50)?.animate(
          [
            { transform: 'scale(0.5)', opacity: 0 },
            { transform: 'scale(0.7)', opacity: 1, offset: 0.1 },
            { transform: 'scale(1.9)', opacity: 0 }
          ],
          { duration: 520 * f, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }
        );
      }
      // The line: out of the taunter, into the taunted card
      later(() => {
        const to = liveCard(target, key);
        const src = liveCard(taunter, byKey);
        if (!to || !src) return;
        const p = center(src);
        const q = center(to);
        const length = Math.hypot(q.x - p.x, q.y - p.y);
        const turn = `rotate(${Math.atan2(q.y - p.y, q.x - p.x)}rad)`;
        const thick = Math.max(4, a.width * 0.035);
        const total = (TAUNT_HIT_MS - TAUNT_LINE_AT + 600) * f;
        const reach = ((TAUNT_HIT_MS - TAUNT_LINE_AT) * f) / total;
        effect('battle-fx-taunt-line', p.x, p.y - thick / 2, length, thick, total + 50)?.animate(
          [
            { transform: `${turn} scaleX(0)`, opacity: 1, offset: 0 },
            { transform: `${turn} scaleX(1)`, opacity: 1, offset: reach },
            { transform: `${turn} scaleX(1)`, opacity: 0.9, offset: reach + (1 - reach) * 0.5 },
            { transform: `${turn} scaleX(1)`, opacity: 0, offset: 1 }
          ],
          { duration: total, easing: 'ease-out', fill: 'both' }
        );
      }, TAUNT_LINE_AT * f);
      // It lands: the card jolts and the taunt's mark stamps onto its picture, then flies into its Taunted badge.
      // On a hero that ignores Taunt (Barbarian) the mark does not get there: the hero swells with rage and the
      // mark cracks in two and falls away.
      later(() => {
        const to = liveCard(target, key);
        if (!to) return;
        shake(to, f, false);
        glow(to, rgb, f * 1.4);
        const { x, y } = center(to);
        burst(x, y, [ember, token('--taunt-line'), '#ffffff'], 14, { speed: 190, life: 0.6 });
        const stay = (ignored ? TAUNT_BREAK_MS : TAUNT_MARK_HOLD_MS) * f;
        const { box, at } = popMark(to, makeMark('i-taunt', 'debuff'), f, stay + (ignored ? 0 : MARK_FLY_MS * f));
        if (!box) return;
        later(() => {
          const card = liveCard(to, key);
          if (!card) return;
          if (!ignored) { flyMarkToBadge(box, at, card, 'taunted', f); return; }
          box.remove();
          const c = card.getBoundingClientRect();
          const rage = token('--taunt-rage');
          liftAndRestore(card, 640 * f);
          card.animate(
            [
              { transform: 'scale(1) rotate(0deg)' },
              { transform: 'scale(1.13) rotate(-2deg)', offset: 0.18 },
              { transform: 'scale(1.1) rotate(2deg)', offset: 0.34 },
              { transform: 'scale(1.12) rotate(-1.5deg)', offset: 0.5 },
              { transform: 'scale(1.08) rotate(1deg)', offset: 0.68 },
              { transform: 'scale(1) rotate(0deg)' }
            ],
            { duration: 620 * f, easing: 'ease-out' }
          );
          glow(card, hexToRgb(rage), f * 1.6);
          effect('battle-fx-taunt-rage', c.left, c.top, c.width, c.height, 620 * f + 50)?.animate(
            [{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0.7, offset: 0.55 }, { opacity: 0 }],
            { duration: 620 * f, easing: 'ease-out', fill: 'both' }
          );
          const mid = { x: c.left + c.width / 2, y: c.top + c.height / 2 };
          const ring = c.width * 1.1;
          effect('battle-fx-taunt-shout battle-fx-taunt-shout--rage', mid.x - ring / 2, mid.y - ring / 2, ring, ring, 560 * f + 50)?.animate(
            [
              { transform: 'scale(0.5)', opacity: 0 },
              { transform: 'scale(0.8)', opacity: 1, offset: 0.12 },
              { transform: 'scale(2.1)', opacity: 0 }
            ],
            { duration: 560 * f, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }
          );
          const copy = () => {
            const twin = makeMark('i-taunt', 'debuff');
            twin.style.fontSize = `${at.size}px`;
            return twin;
          };
          shatter(copy, at.left, at.top, at.size, at.size, at.size * 1.4, TAUNT_BREAK_FALL_MS * f);
          burst(at.left + at.size / 2, at.top + at.size / 2, [rage, ember, '#ffffff'], 26, { speed: 260, gravity: 380, life: 0.75 });
        }, stay);
      }, TAUNT_HIT_MS * f);
    });
  };

  // ---- Event playback ----
  const play = useCallback((arrived: BattleEvent) => {
    const currentSpeed = getAnimSpeed();
    // Off or a hidden tab: nothing plays and no number is announced, so the cards count at once.
    if (currentSpeed === 'off' || document.hidden) return;
    const f = speedFactor(currentSpeed);
    const rushed = arrived.pace === 'rushed';
    // After a rush the numbers play at the Fast factor, whatever the setting.
    const numberF = rushed ? speedFactor('fast') : f;
    const nodes = collectNodes();
    // Chrono Shift (battle/chronoFx.ts): the clock goes from Timekeeper to the ally it orders, and `lead` later the
    // ally's ability plays as the ally's own event (`ev` from here on), with its own picture when it has one.
    const chronoFound = reducedMotion() ? null : chronoPlan(arrived);
    const chrono = chronoFound && arrived.actor && nodes.has(arrived.actor.key) && nodes.has(chronoFound.allyKey) ? chronoFound : null;
    const ev = chrono ? chrono.act : arrived;
    const lead = chrono ? CHRONO_LEAD_MS * f : 0;
    const gen = numbersGen.current;

    // Announce every number now, before the state with the new health renders (the gate emits the event, then
    // applies the state), so each card waits for its number. Only for cards on screen: a flight nobody can fly
    // would leave its card waiting until the registry's snap.
    // Angel's Resurrect in this event: `key` is Angel, `targetKey` the ally brought back. The server never shows
    // that ally at 0: its row goes from the health it had straight to the health it came back with. The site plays
    // it in two numbers: what it lost (down to 0, the card falls grey), then, at the pillar's flash, what it came
    // back with. Only when the event says which ally (targetKey) and both cards are on screen.
    const resurrect = (ev.triggers ?? []).find(t => t.special === 'Resurrect' && !!t.targetKey && nodes.has(t.key) && nodes.has(t.targetKey));
    const lostBeforeRevive = (t: BattleEvent['targets'][number]) =>
      resurrect && t.key === resurrect.targetKey && t.hpAfter > 0 ? Math.max(0, t.hpAfter - t.delta) : 0;
    // Aura of Death and Endless Burn inside this turn change (battle/areaFx.ts): each plays as its own step with its
    // own numbers, after what else the turn change did. `rows` is then that rest; without a plan, the whole event.
    const still = reducedMotion();
    const planned = still ? null : areaPlan(ev);
    const plan = planned && planned.steps.every(step => nodes.has(step.sourceKey)) ? planned : null;
    // Declare War, Peace Treaty and Self Destruct have their own pictures (battle/decreeFx.ts). Declare War's
    // target gets one number per commanded attack (`war.split`), so its row is not among `rows` then.
    const own = still || !ev.actor || !nodes.has(ev.actor.key) ? null : ownPicture(ev);
    const warFound = own === 'war' ? warPlan(ev) : null;
    const war = warFound && nodes.has(warFound.targetKey) ? warFound : null;
    const rows = plan ? plan.rests : war?.split ? ev.targets.filter(t => t.key !== war.targetKey) : ev.targets;
    const areaCtx: SummonCtx = summonCtx(f);
    const warFlights = new Map<WarHit, number>();
    war?.hits.forEach(hit => {
      if (war.split && hit.lost > 0) warFlights.set(hit, expectFlight(war.targetKey, AREA_SNAP_MS + hit.atMs + (chrono ? CHRONO_LEAD_MS : 0)));
    });
    const flights = rows.map(t => ((t.delta !== 0 || lostBeforeRevive(t) > 0) && nodes.has(t.key) ? expectFlight(t.key, chrono ? AREA_SNAP_MS : undefined) : null));
    // The area numbers are announced now too, so each card holds its health until its own number lands
    const areaFlights = new Map<AreaHit, number>();
    plan?.steps.forEach(step => step.hits.forEach(hit => {
      if (hit.lost > 0 && nodes.has(hit.key)) areaFlights.set(hit, expectFlight(hit.key, AREA_SNAP_MS + step.startMs));
    }));
    // Arcane Shield blocked a hit on these cards: their bubbles are held now and break at the impact
    const bubbles = new Map<string, HTMLElement>();
    ev.targets.forEach(t => {
      const card = t.statusesAdded.includes(SHIELD_USED) ? nodes.get(t.key) : undefined;
      const bubble = card ? holdBubble(card) : null;
      if (bubble) bubbles.set(t.key, bubble);
    });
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
      later(() => setLocked(false), LOCK_MS[ev.kind] * f + lead);
    }

    // Wizard's own Fireball: the cards it is thrown at are every enemy card still standing, hit or missed
    let fireRow: { key: string; el: HTMLElement }[] = [];
    if (!still && fireballPlays(ev) && actorEl && ev.actor) {
      const struck = ev.targets.find(t => t.delta < 0 && t.key !== ev.actor?.key);
      const side = struck?.playerId ?? (ev.targetKey ? ev.targetKey.split(':')[0] : null);
      fireRow = Array.from(nodes.entries())
        .filter(([key, el]) => el !== actorEl && !el.classList.contains('dead')
          && (side !== null ? key.startsWith(`${side}:`) : !key.startsWith(`${ev.actor?.playerId}:`)))
        .map(([key, el]) => ({ key, el }));
    }
    const fireball = fireRow.length > 0;
    // Self Destruct rolls for every other hero: the cards standing now, so one with nothing to show was missed
    const blastRow = own === 'blast' && actorEl
      ? Array.from(nodes.entries()).filter(([, el]) => el !== actorEl && !el.classList.contains('dead')).map(([key, el]) => ({ key, el }))
      : [];
    let blastAt: { x: number; y: number } | null = null;

    let impactDelay: number;
    // What the acting card does from the event's start (after Chrono Shift's clock: `lead` later)
    let begin: () => void = () => {};
    // Elemental Strike and the Beast's attack have their own pictures and their own impact time (battle/summonFx.ts)
    const ownImpact = summonImpactMs(ev);
    const strike = ownImpact !== null ? shamanStrike(ev) : null;
    const primaryKey = primaryEl?.dataset.animKey ?? ev.targetKey ?? null;

    if (ownImpact !== null && strike && actorEl) {
      impactDelay = ownImpact * f;
      begin = () => {
        liftAndRestore(actorEl, ownImpact * f);
        playShamanStrike(areaCtx, actorEl, primaryEl ?? null, primaryKey, strike, ev.totemDice ?? [], ev.hit, ev.crit);
      };
    } else if (ownImpact !== null && ev.variant === 'beast_attack' && actorEl && primaryEl && primaryKey && actorEl !== primaryEl) {
      impactDelay = ownImpact * f;
      const target = primaryEl;
      begin = () => {
        liftAndRestore(actorEl, 450 * f);
        playBeastAttack(areaCtx, actorEl, target, primaryKey, ev.hit, ev.crit);
      };
    } else if (war && actorEl) {
      // The decree, the seal, then each ally's charge: the first one is the impact for every other row
      impactDelay = WAR_FIRST_HIT_MS * f;
      const target = nodes.get(war.targetKey) as HTMLElement;
      begin = () => playDeclareWar(areaCtx, actorEl, target, () => liveCard(target, war.targetKey), war.hits.map(hit => ({
        find: () => liveCard(nodes.get(hit.key), hit.key), hit: hit.hit, crit: hit.crit, atMs: hit.atMs
      })));
    } else if (own === 'peace' && actorEl) {
      impactDelay = PEACE_HEAL_MS * f;
      begin = () => playPeaceTreaty(areaCtx, actorEl, Array.from(nodes.values()));
    } else if (own === 'blast' && actorEl) {
      impactDelay = BLAST_HIT_MS * f;
      const struck = ev.targets.filter(t => t.delta < 0 && t.key !== ev.actor?.key).map(t => nodes.get(t.key));
      begin = () => playSelfDestruct(areaCtx, actorEl, struck.filter((el): el is HTMLElement => !!el));
    // Without its own picture (reduced motion) the Beast's attack plays like a basic attack lunge toward the target.
    } else if (ev.kind === 'attack' || ev.variant === 'beast_attack') {
      impactDelay = (ev.kind === 'attack' ? 160 : 200) * f;
      if (actorEl && primaryEl && actorEl !== primaryEl) {
        const target = primaryEl;
        begin = () => {
          const a = center(actorEl);
          const b = center(target);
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
        };
      }
    } else if (ev.kind === 'tick') {
      impactDelay = (80 + (ev.suddenDeath ? SUDDEN_DEATH_AFTER_MS : 0)) * f;
    } else if (fireball && actorEl) {
      // The wind-up and the throw; the numbers wait for the orb
      impactDelay = FIREBALL_HIT_MS * f;
      begin = () => {
        liftAndRestore(actorEl, FIREBALL_HIT_MS * f);
        blastAt = playFireball(areaCtx, actorEl, fireRow.map(c => c.el));
      };
    } else if (slashDrawn(ev) && actorEl && primaryEl && primaryKey && actorEl !== primaryEl) {
      // Swordsman's Colossal Strike (battle/slashFx.ts): the cut is done at the ability's usual impact
      impactDelay = SLASH_HIT_MS * f;
      const target = primaryEl;
      begin = () => {
        liftAndRestore(actorEl, 450 * f);
        playSlash(areaCtx, actorEl, target, primaryKey, ev.hit, ev.crit);
      };
    } else {
      impactDelay = 300 * f;
      if (actorEl) {
        begin = () => {
          glow(actorEl, hexToRgb(color), f);
          const { x, y } = center(actorEl);
          burst(x, y, [color, '#ffffff'], 14, { speed: 90, gravity: -60, up: true, life: 0.8 });
          if (cast === 'summon') {
            actorEl.animate(
              [{ transform: 'scale(1)' }, { transform: 'scale(1.12)', offset: 0.4 }, { transform: 'scale(1)' }],
              { duration: 450 * f }
            );
          }
        };
      }
    }
    // The heals that play the rising motes (battle/healFx.ts), by card: every heal but Resurrect's and Peace Treaty's.
    // The motes start up to HEAL_HIT_MS before the impact, so most are in the air when the "+N" slams.
    // Under reduced motion the plain glow plays, and the number still reads "+N" (`plusKeys`).
    const healRows = healsOf(ev, arrived.healCrits);
    const plusKeys = new Set(healRows.map(h => h.key));
    const heals = new Map(
      (healDrawn() ? healRows : [])
        .filter(h => rows.some(t => t.key === h.key && t.delta > 0) && nodes.has(h.key))
        .map(h => [h.key, h] as const)
    );
    const riseHeals = () => heals.forEach(h => {
      const card = liveCard(nodes.get(h.key), h.key);
      if (card && gen === numbersGen.current) playHealRise(areaCtx, card, h.key, h.crit);
    });
    if (chrono && actorEl && arrived.actor) {
      const keeper = nodes.get(arrived.actor.key) as HTMLElement;
      liftAndRestore(keeper, 320 * f);
      playChronoShift(areaCtx, keeper, actorEl, () => liveCard(actorEl, chrono.allyKey));
      impactDelay += lead;
      later(begin, lead);
    } else {
      begin();
    }
    if (heals.size > 0) {
      const riseAt = impactDelay - HEAL_HIT_MS * f;
      if (riseAt > 0) later(riseHeals, riseAt); else riseHeals();
    }

    // Declare War: each commanded attack lands on the target at its own time, with its own number or its own miss
    war?.hits.forEach((hit, i) => {
      later(() => {
        if (gen !== numbersGen.current) return;
        const key = war.targetKey;
        const flightId = warFlights.get(hit);
        const kind: ImpactKind = hit.crit ? 'crit' : 'hit';
        const el = liveCard(nodes.get(key), key);
        // An Arcane Shield on the target breaks with the first attack (its row is not among `rows`)
        const bubble = i === 0 && war.split ? bubbles.get(key) : undefined;
        if (bubble) {
          if (el) breakBubble(bubble, el, numberF); else bubble.remove();
        }
        if (!el) {
          if (flightId !== undefined) landFlight(key, flightId, hit.hpAfter, kind);
          return;
        }
        if (!hit.hit) {
          const dir = i % 2 === 0 ? 1 : -1;
          el.animate(
            [
              { transform: 'translateX(0) rotate(0deg)' },
              { transform: `translateX(${dir * 26}px) rotate(${dir * 5}deg)`, offset: 0.35 },
              { transform: `translateX(${dir * 26}px) rotate(${dir * 5}deg)`, offset: 0.6 },
              { transform: 'translateX(0) rotate(0deg)' }
            ],
            { duration: 300 * f, easing: 'ease-out' }
          );
          floatText(el, 'Miss', '#94a3b8', f, dir * 30);
          return;
        }
        if (flightId === undefined) return;
        const { x, y } = center(el);
        shake(el, f, hit.crit);
        burst(x, y, ['#ffffff', '#fde68a'], hit.crit ? 24 : 12, { speed: 220 });
        const already = flying.current.get(key) ?? 0;
        flying.current.set(key, already + 1);
        flyNumber(el, key, hit.lost, kind, numberF, already === 0 ? 0 : already % 2 === 1 ? 1 : -1, landed => {
          const left = (flying.current.get(key) ?? 1) - 1;
          if (left > 0) flying.current.set(key, left); else flying.current.delete(key);
          landFlight(key, flightId, hit.hpAfter, kind);
          if (landed && hit.died) fall(landed, key, f);
        }, false);
      }, hit.atMs * f + lead);
    });

    later(() => {
      const sparkCount = ev.crit ? 24 : 12;

      // Self Destruct's misses: a hero the blast took nothing from leans out of it
      if (blastRow.length && actorEl) {
        const from = center(liveCard(actorEl, ev.actor?.key ?? '') ?? actorEl);
        blastRow.forEach(({ key, el }) => {
          if (ev.targets.some(t => t.key === key) || ev.turretSacrifices?.includes(key) || !el.isConnected) return;
          leanOut(el, from, f);
          floatText(el, 'Miss', '#94a3b8', f);
        });
      }

      // Fireball's misses: each enemy with nothing to show for it leans out of the blast
      if (fireball && blastAt) {
        const from = blastAt;
        fireRow.forEach(({ key, el }) => {
          if (ev.targets.some(t => t.key === key) || !el.isConnected) return;
          leanOut(el, from, f);
          floatText(el, 'Miss', '#94a3b8', f);
        });
      }

      if (ev.kind !== 'tick' && !ev.hit && primaryEl && !fireball && !own) {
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
      rows.forEach((t, i) => {
        const flightId = flights[i];
        const el = liveCard(nodes.get(t.key), t.key);
        const bubble = bubbles.get(t.key);
        if (bubble) {
          if (el && gen === numbersGen.current) breakBubble(bubble, el, numberF); else bubble.remove();
        }
        if (!el) {
          // The card left the page before its impact: its number lands without flying
          if (flightId !== null && gen === numbersGen.current) {
            landFlight(t.key, flightId, t.hpAfter, t.poisoned ? 'poison' : t.delta > 0 ? 'heal' : ev.crit ? 'crit' : 'hit');
          }
          return;
        }
        const { x, y } = center(el);

        // The ally Angel brings back: the number it lost, then the pillar of light and the number it came back with
        const lost = lostBeforeRevive(t);
        if (resurrect && lost > 0) {
          anyDamage = true;
          shake(el, f, ev.crit);
          burst(x, y, ev.kind === 'attack' ? ['#ffffff', '#fde68a'] : [color, '#ffffff'], sparkCount, { speed: 220 });
          if (flightId === null || gen !== numbersGen.current) return;
          const kind: ImpactKind = ev.crit ? 'crit' : 'hit';
          const already = flying.current.get(t.key) ?? 0;
          flying.current.set(t.key, already + 1);
          const landed = () => {
            const left = (flying.current.get(t.key) ?? 1) - 1;
            if (left > 0) flying.current.set(t.key, left); else flying.current.delete(t.key);
          };
          flyNumber(el, t.key, lost, kind, numberF, already === 0 ? 0 : already % 2 === 1 ? 1 : -1, card => {
            landed();
            // The healing number is announced before this one lands, so the card counts down to 0 and waits there
            const healId = expectFlight(t.key, RES_HEAL_SNAP_MS);
            landFlight(t.key, flightId, 0, kind);
            const heal = (now: HTMLElement | null) => {
              if (gen !== numbersGen.current) return;
              if (!now) { landFlight(t.key, healId, t.hpAfter, 'heal'); return; }
              flying.current.set(t.key, (flying.current.get(t.key) ?? 0) + 1);
              flyNumber(now, t.key, t.hpAfter, 'heal', numberF, 0, () => {
                landed();
                landFlight(t.key, healId, t.hpAfter, 'heal');
              });
            };
            if (!card) { heal(null); return; }
            // The damage is in. Once the card has counted down and stands grey at 0, Angel answers; then the light falls
            const beat = Math.max(RES_ZERO_BEAT_MIN_MS, RES_ZERO_BEAT_MS * numberF);
            later(() => {
              if (gen !== numbersGen.current) return;
              const angel = liveCard(nodes.get(resurrect.key), resurrect.key);
              const ally = liveCard(card, t.key);
              if (angel && ally) angelAnswer(angel, ally, numberF);
            }, beat, RES_ZERO_BEAT_MIN_MS);
            later(() => {
              if (gen !== numbersGen.current) return;
              const now = liveCard(card, t.key);
              if (now) pillarOfLight(now, t.key, numberF, heal); else heal(null);
            }, beat + RES_ANSWER_MS * numberF, RES_ZERO_BEAT_MIN_MS + RES_ANSWER_MS * HURRY);
          }, false);
          return;
        }

        // Self Destruct takes Mech with it: no number of its own, the card is down as the blast clears
        if (own === 'blast' && t.key === ev.actor?.key && t.delta < 0 && t.died && t.hpAfter <= 0 && !t.revived) {
          if (flightId !== null && gen === numbersGen.current) landFlight(t.key, flightId, t.hpAfter, 'hit');
          fall(el, t.key, f);
          return;
        }

        if (t.delta < 0 && t.poisoned) {
          anyDamage = true;
          // The Poison badge bites: a drop from the badge to the health gem (poisonBite). Without the badge on the
          // card, or under reduced motion: a purple glow and the number, as before.
          if (flightId !== null && gen === numbersGen.current
            && poisonBite(el, t.key, Math.abs(t.delta), numberF, landed => {
              landFlight(t.key, flightId, t.hpAfter, 'poison');
              if (landed && t.died && t.hpAfter <= 0 && !t.revived) fall(landed, t.key, f);
            })) return;
          const poison = token('--num-poison');
          glow(el, hexToRgb(poison), f);
          burst(x, y + 40, [poison, token('--poison'), token('--num-poison-deep')], 14, { speed: 70, gravity: -70, up: true, life: 0.9 });
        } else if (t.delta < 0) {
          anyDamage = true;
          shake(el, f, ev.crit);
          burst(x, y, ev.kind === 'attack' ? ['#ffffff', '#fde68a'] : [color, '#ffffff'], sparkCount, { speed: 220 });
        } else if (t.delta > 0 && heals.has(t.key)) {
          if (gen === numbersGen.current) playHealImpact(areaCtx, el, t.key, !!heals.get(t.key)?.crit);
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
          // Peace Treaty: the other side's heals are the smaller ones
          }, ev.kind === 'tick' || (own === 'peace' && t.delta > 0 && t.playerId !== ev.actor?.playerId ? 0.72 : false),
          kind === 'heal' ? heals.get(t.key) ?? (plusKeys.has(t.key) ? { crit: false } : null) : null);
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

      // Resurrect on an ally with no row of its own in this event (it came back with the health it had): the light
      // alone, the card's health plays its own revive
      if (resurrect && resurrect.targetKey && !ev.targets.some(t => t.key === resurrect.targetKey)) {
        const angel = liveCard(nodes.get(resurrect.key), resurrect.key);
        const ally = liveCard(nodes.get(resurrect.targetKey), resurrect.targetKey);
        if (angel && ally) {
          angelAnswer(angel, ally, numberF);
          const allyKey = resurrect.targetKey;
          later(() => {
            if (gen !== numbersGen.current) return;
            const now = liveCard(ally, allyKey);
            if (now) pillarOfLight(now, allyKey, numberF, () => {});
          }, RES_ANSWER_MS * numberF);
        }
      }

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

    // Summons that arrived: each plays on its summoner's card at the impact, and the badge waits for its mark. A
    // Totem added by Elemental Strike is the head that drops onto the pole (playShamanStrike), so it has none.
    (ev.summons ?? []).forEach(({ key, kind, count, added }) => {
      if (still || (kind === 'totem' && strike && key === ev.actor?.key)) return;
      const badgeKey = kind === 'turret' ? 'turrets' : kind === 'totem' ? 'totems' : 'beast';
      const length = kind === 'turret' ? TURRET_BUILD_MS : kind === 'beast' ? BEAST_ARRIVE_MS : PLAIN_SUMMON_MS;
      // Only a badge that is new hides until then; one that was there already just counts up
      if ((added ?? count) >= count) hideBadgeFor(key, badgeKey, impactDelay + length * f);
      later(() => {
        if (gen !== numbersGen.current) return;
        const card = liveCard(nodes.get(key), key);
        if (!card) return;
        if (kind === 'turret') playTurretBuilt(areaCtx, card, key, count);
        else if (kind === 'beast') playBeastArrives(areaCtx, card, key);
        else playSummonMark(areaCtx, card, key, `i-totem${Math.min(3, Math.max(1, count))}`, badgeKey);
      }, impactDelay);
    });
    // Protective Gear: a Turret jumps in front of the Engineer and takes the hit. In a turn change the hit is the
    // enemy Turret shot that took nothing from the Engineer; otherwise it is the event's impact.
    if (ev.turretSacrifices?.length && !still) {
      const seen = new Map<string, number>();
      ev.turretSacrifices.forEach(key => {
        const nth = seen.get(key) ?? 0;
        seen.set(key, nth + 1);
        let hitAt = impactDelay + nth * 140 * f;
        const volley = plan?.steps.find(step => step.kind === 'turret' && step.hits.some(hit => hit.key === key && hit.lost === 0));
        if (volley) {
          const shots = volley.hits.map((hit, i) => ({ hit, i })).filter(({ hit }) => hit.key === key && hit.lost === 0);
          const shot = shots[Math.min(nth, shots.length - 1)];
          hitAt = impactDelay + (volley.startMs + turretHitMs(shot.i)) * f;
        }
        const lead = Math.min(hitAt, SACRIFICE_LEAD_MS * f);
        later(() => {
          if (gen !== numbersGen.current) return;
          const card = liveCard(nodes.get(key), key);
          if (card) playTurretSacrifice(areaCtx, card, key, lead);
        }, hitAt - lead);
      });
    }
    // A fallen hero's summons: the badge is copied now, while it is on the card, and breaks once the card is down
    if (ev.summonsLost?.length) {
      const owner = ev.targets.find(t => ev.summonsLost?.some(lost => lost.key === t.key));
      const landing = numberLandMs(ev.crit && !owner?.poisoned ? 'crit' : 'hit') * numberF;
      playSummonsLost(ev.summonsLost, nodes, f, impactDelay + (areaDeathSlamMs(ev) + (war ? warDeathSlamMs(ev) : 0)) * f + landing + (FALL_MS * 0.5 + SUMMON_LOST_AFTER_MS) * f);
    }

    // Taunts that landed in this event, once its impact is up
    // Taunts that ended: now, while each badge is still on its card (the new state draws right after this)
    if (ev.tauntsEnded?.length) playTauntEnds(ev.tauntsEnded, nodes, f);
    if (ev.poisons?.length || ev.poisonImmune?.length) {
      const poisons = ev.poisons ?? [];
      const immune = ev.poisonImmune ?? [];
      if (!still) {
        poisons.forEach(({ key, added }) => hideBadgeFor(key, 'poison',
          impactDelay + (POISON_AFTER_MS + POISON_MARK_AT + MARK_POP_MS + Math.min(added, POISON_COUNT_MAX) * POISON_COUNT_MS + POISON_HOLD_MS + MARK_FLY_MS * 0.85) * f));
      }
      later(() => {
        if (gen !== numbersGen.current) return;
        playPoisons(poisons, nodes, f);
        playPoisonImmune(immune, nodes, f);
      }, impactDelay + POISON_AFTER_MS * f);
    }
    if (ev.taunts?.length) {
      const taunts = ev.taunts;
      if (!still) {
        taunts.forEach(({ key, ignored }) => {
          if (!ignored) hideBadgeFor(key, 'taunted', impactDelay + (TAUNT_AFTER_MS + TAUNT_HIT_MS + TAUNT_MARK_HOLD_MS + MARK_FLY_MS * 0.85) * f);
        });
      }
      later(() => {
        if (gen === numbersGen.current) playTaunts(taunts, nodes, f);
      }, impactDelay + TAUNT_AFTER_MS * f);
    }

    // The area specials, each at its own time after the tick's impact
    plan?.steps.forEach(step => {
      later(() => playAreaStep(step, areaCtx, nodes, areaFlights, gen, numberF), impactDelay + step.startMs * f);
    });
  }, [burst]);

  useEffect(() => battleEventBus.subscribe(play), [play]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => battleOpenersBus.subscribe(playBattleOpeners), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => onFxHurry(hurry), []);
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
    timers.current.forEach((_, id) => window.clearTimeout(id));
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
