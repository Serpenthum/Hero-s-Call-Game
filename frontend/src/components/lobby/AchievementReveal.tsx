import React, { useEffect, useLayoutEffect, useRef } from 'react';
import Shard from '../ui/Shard';
import type { AchievementStrength, Reveal } from '../../types';
import type { RevealPhase } from '../../lobby/useLobbyReveals';
import { ACHIEVEMENT_FX_MS, SHARD_FX_MS } from '../../lobby/revealTimings';
import { plaquePieces, showShardAmount, type PlaquePieces } from '../../lobby/shardFlight';
import '../../styles/AchievementReveal.css';

interface AchievementRevealProps {
  reveal: Reveal;
  phase: RevealPhase;
  still: boolean;
  onSkip(): void;
}

const KICKER = { hard: 'Hard feat', very_hard: 'Very hard feat' } as const;

// The reveal's timings, handed to the stylesheet (AchievementReveal.css) as --a-* custom properties, so
// revealTimings.ts stays the one place for them: `plaqueIn` becomes --a-plaque-in, `rays2At` --a-rays-2-at.
const timingVars = (strength: AchievementStrength): React.CSSProperties => {
  const T = ACHIEVEMENT_FX_MS[strength];
  const vars: Record<string, string> = {};
  for (const [name, value] of Object.entries(T)) {
    vars[`--a-${name.replace(/[A-Z]|\d+/g, part => `-${part.toLowerCase()}`)}`] = `${value}ms`;
  }
  // The plaque and its light go once the shards have hung, so the Binder is in plain view when they land
  const lightLeaves = T.shardOut + T.shardHang + SHARD_FX_MS.leaveAfter;
  vars['--a-light-leave'] = `${lightLeaves}ms`;
  vars['--a-leave'] = `${lightLeaves + T.leaveDelay}ms`;
  vars['--a-line-in'] = `${SHARD_FX_MS.lineIn}ms`;
  vars['--a-plaque-out'] = `${SHARD_FX_MS.plaqueOut}ms`;
  return vars as React.CSSProperties;
};
const TIMINGS: Record<AchievementStrength, React.CSSProperties> = {
  normal: timingVars('normal'),
  hard: timingVars('hard'),
  very_hard: timingVars('very_hard'),
};

// The brass and the ember the medals are filled with (the achievements book draws the same two)
const MedalPaints: React.FC = () => (
  <defs>
    <linearGradient id="ach-brass" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" style={{ stopColor: 'var(--pack-spark)' }} />
      <stop offset="0.5" style={{ stopColor: 'var(--brass-hi)' }} />
      <stop offset="1" style={{ stopColor: 'var(--brass-dim)' }} />
    </linearGradient>
    <radialGradient id="ach-ember" cx="0.4" cy="0.3" r="0.8">
      <stop offset="0" style={{ stopColor: 'var(--mode-flame-core)' }} />
      <stop offset="0.45" style={{ stopColor: 'var(--ember-hi)' }} />
      <stop offset="1" style={{ stopColor: 'color-mix(in srgb, var(--ember) 60%, var(--card-black))' }} />
    </radialGradient>
  </defs>
);

const SUN = 'M32 1L37.4 11.7L47.5 5.2L46.8 17.2L58.8 16.5L52.3 26.6L63 32L52.3 37.4L58.8 47.5L46.8 46.8L47.5 58.8L37.4 52.3'
  + 'L32 63L26.6 52.3L16.5 58.8L17.2 46.8L5.2 47.5L11.7 37.4L1 32L11.7 26.6L5.2 16.5L17.2 17.2L16.5 5.2L26.6 11.7z';

// The three medals: a brass star on a ribbon for a step, a brass shield with a flame for a hard feat, a brass sun
// round a gem for a very hard one (the last two as in the achievements book)
const Medal: React.FC<{ strength: AchievementStrength }> = ({ strength }) => (
  <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <MedalPaints />
    {strength === 'normal' ? (
      <g strokeLinejoin="round">
        <path d="M22 36 L14 60 L24 55 L29 62 L33 42 z M42 36 L50 60 L40 55 L35 62 L31 42 z" fill="var(--ember)" stroke="var(--card-ink)" strokeWidth="2" />
        <circle cx="32" cy="26" r="21" fill="url(#ach-brass)" stroke="var(--card-ink)" strokeWidth="2.5" />
        <circle cx="32" cy="26" r="15" fill="var(--walnut)" stroke="var(--brass-dim)" strokeWidth="1.5" />
        <path d="M32 14.5l3.5 7.2 7.9 1.1-5.7 5.5 1.4 7.8-7.1-3.8-7.1 3.8 1.4-7.8-5.7-5.5 7.9-1.1z" fill="var(--brass-hi)" stroke="var(--card-ink)" strokeWidth="1.2" />
      </g>
    ) : strength === 'hard' ? (
      <g strokeLinejoin="round">
        <path d="M32 3 L57 11 V30 C57 46 47 56 32 62 C17 56 7 46 7 30 V11 z" fill="url(#ach-brass)" stroke="var(--card-ink)" strokeWidth="2.5" />
        <path d="M32 9.5 L51 15.5 V30 C51 43 43 51 32 55.5 C21 51 13 43 13 30 V15.5 z" fill="var(--walnut)" stroke="var(--brass-dim)" strokeWidth="1.5" />
        <path
          d="M32 14c2 7.5 9.5 10 9.5 19.5a9.5 9.5 0 0 1-19 0c0-3.4 1.3-5.7 3.2-7.6.6 2.8 1.9 4.4 3.8 5.1C28.6 26 29.2 19.5 32 14z"
          fill="url(#ach-ember)" stroke="var(--card-ink)" strokeWidth="1.4"
        />
        <path d="M32 43a4.8 4.8 0 0 1-4.8-4.8c0-2.9 2.4-4 4.8-8 2.4 4 4.8 5.1 4.8 8A4.8 4.8 0 0 1 32 43z" fill="var(--mode-flame-core)" />
      </g>
    ) : (
      <g strokeLinejoin="round">
        <path d={SUN} fill="url(#ach-brass)" stroke="var(--card-ink)" strokeWidth="2" />
        <circle cx="32" cy="32" r="19" fill="var(--walnut)" stroke="var(--card-ink)" strokeWidth="2" />
        <circle cx="32" cy="32" r="16" fill="none" stroke="var(--brass-hi)" strokeWidth="1.5" />
        <path d="M32 18 L43 31 L32 47 L21 31 z" fill="url(#ach-ember)" stroke="var(--card-ink)" strokeWidth="1.6" />
        <path d="M32 18 L36 31 L32 47 M21 31 H43 M32 18 L28 31 L32 47" fill="none" stroke="var(--mode-flame-core)" strokeWidth="1.1" opacity="0.8" />
        <path d="M26.5 25 L30 21" fill="none" stroke="var(--card-white)" strokeWidth="2" strokeLinecap="round" opacity="0.8" />
      </g>
    )}
  </svg>
);

// A step's plaque sits at the top of the table, clear of the player panel: over the middle of the featured card
// and the mode cards together. (The bigger ones take the middle of the screen, in the stylesheet.)
function placeOverTable(root: HTMLElement, lobby: ParentNode) {
  const boxes = [lobby.querySelector('.mode-cards'), lobby.querySelector('.lobby-stage')]
    .filter((el): el is Element => el !== null)
    .map(el => el.getBoundingClientRect())
    .filter(box => box.width > 0);
  if (boxes.length === 0) return;
  const left = Math.min(...boxes.map(box => box.left));
  const right = Math.max(...boxes.map(box => box.right));
  root.style.setProperty('--ach-x', `${(left + right) / 2}px`);
}

// One achievement step or feat (or the day-one summary) on its plaque, in the lobby after a battle. It plays by
// itself; a tap anywhere skips it. Three strengths, each clearly more than the last: a step's brass plaque drops in
// under the top bar; a hard feat dims the lobby and is stamped down in its middle; a very hard feat opens from a
// flare in the dark. The look and the plaque's own motion are in AchievementReveal.css; the sparks, the shards
// that stream into the Binder tile and the tile's answer are lobby/shardFlight.ts. Animations off: the plaque
// stands still with the amount over the Binder tile, and nothing flies.
const AchievementReveal: React.FC<AchievementRevealProps> = ({ reveal, phase, still, onSkip }) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const pieces = useRef<PlaquePieces | null>(null);
  const strength = reveal.kind === 'achievement' ? reveal.strength : null;
  const shards = reveal.kind === 'quest' ? 0 : reveal.shards;

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (root && strength === 'normal') placeOverTable(root, root.closest('.lobby') ?? document);
  }, [reveal.id, strength]);

  // The loose pieces of this plaque. (An effect, not a layout effect: by the time its cleanup runs, a plaque cut
  // short is off the page, which is how shardFlight tells a tap from a rehearsal of the effect.)
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !strength) return;
    const lobby = root.closest('.lobby') ?? document;
    if (still) return showShardAmount(root, lobby, strength, shards);
    const made = plaquePieces({ root, lobby, strength, shards });
    pieces.current = made;
    return () => {
      pieces.current = null;
      made.end();
    };
  }, [reveal.id, strength, shards, still]);

  useEffect(() => {
    if (phase === 'drop' || phase === 'stamp' || phase === 'shards') pieces.current?.[phase]();
  }, [reveal.id, phase]);

  if (reveal.kind === 'quest') return null;

  const skip = (event: React.MouseEvent) => { event.stopPropagation(); onSkip(); };
  const rootClass = `ach-reveal ach-reveal--${phase}${still ? ' ach-reveal--still' : ''}`;

  // The day-one summary keeps its plain plaque (its look is its own task)
  if (reveal.kind === 'summary') {
    return (
      <div key={reveal.id} className={`${rootClass} ach-reveal--plain`} role="status" onClick={skip}>
        <div className="ach-plaque ach-plaque--summary">
          <span className="ach-plaque-kicker">Achievements</span>
          <span className="ach-plaque-name">Past play earned {reveal.steps} achievement {reveal.steps === 1 ? 'step' : 'steps'}</span>
          <span className="ach-plaque-shards"><Shard /><span>+{reveal.shards} shards</span></span>
        </div>
      </div>
    );
  }

  const kicker = reveal.strength === 'normal' ? `Step ${reveal.step ?? 1}` : KICKER[reveal.strength];
  const parts = [
    reveal.hero,
    reveal.tab === 'rare' ? 'Rare feat' : null,
    reveal.stepTarget !== null ? `${reveal.stepTarget} / ${reveal.stepTarget}` : null,
  ].filter(Boolean);
  const sub = parts.length > 0 ? parts.join(' · ') : null;
  const big = reveal.strength !== 'normal';
  const biggest = reveal.strength === 'very_hard';
  const line = (i: number) => ({ '--i': i } as React.CSSProperties);

  // Keyed by the reveal: each plaque in a queue is a new one, so its motion starts from the top
  return (
    <div
      key={reveal.id}
      ref={rootRef}
      className={`${rootClass} ach-reveal--is-${reveal.strength}`}
      role="status"
      style={TIMINGS[reveal.strength]}
      onClick={skip}
    >
      {big && <span className="ach-scrim" aria-hidden="true" />}
      <div className="ach-center">
        {big && <span className="ach-rays" aria-hidden="true" />}
        {biggest && <span className="ach-rays ach-rays--b" aria-hidden="true" />}
        {biggest && <span className="ach-bloom" aria-hidden="true" />}
        {biggest && <span className="ach-flare" aria-hidden="true" />}
        {big && <span className="ach-ring" aria-hidden="true" />}
        {biggest && <span className="ach-ring ach-ring--b" aria-hidden="true" />}
        <div className="ach-pos">
          <div className="ach-shake">
            <div className={`ach-plaque ach-plaque--${reveal.strength}`}>
              <span className="ach-clip" aria-hidden="true"><i className="ach-glint" /></span>
              <span className="ach-medal" aria-hidden="true"><Medal strength={reveal.strength} /></span>
              <span className="ach-body">
                <span className="ach-line ach-plaque-kicker" style={line(0)}>{kicker}</span>
                <span className="ach-line ach-plaque-name" style={line(1)}>{reveal.text}</span>
                {sub && <span className="ach-line ach-plaque-sub" style={line(2)}>{sub}</span>}
              </span>
              <span className="ach-plaque-shards"><Shard /><span>+{reveal.shards}<span className="ach-word"> shards</span></span></span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AchievementReveal;
