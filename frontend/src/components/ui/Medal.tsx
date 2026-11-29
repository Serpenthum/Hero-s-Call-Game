import React from 'react';
import type { AchievementStrength } from '../../types';

// The brass and the ember the medals are filled with. Drawn once wherever medals show (the achievements book, an
// achievement plaque): an empty drawing that only holds the two paints.
export const MedalPaints: React.FC<{ className?: string }> = ({ className }) => (
  <svg className={className} width="0" height="0" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="medal-brass" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" style={{ stopColor: 'var(--pack-spark)' }} />
        <stop offset="0.5" style={{ stopColor: 'var(--brass-hi)' }} />
        <stop offset="1" style={{ stopColor: 'var(--brass-dim)' }} />
      </linearGradient>
      <radialGradient id="medal-ember" cx="0.4" cy="0.3" r="0.8">
        <stop offset="0" style={{ stopColor: 'var(--mode-flame-core)' }} />
        <stop offset="0.45" style={{ stopColor: 'var(--ember-hi)' }} />
        <stop offset="1" style={{ stopColor: 'color-mix(in srgb, var(--ember) 60%, var(--card-black))' }} />
      </radialGradient>
    </defs>
  </svg>
);

const SUN = 'M32 1L37.4 11.7L47.5 5.2L46.8 17.2L58.8 16.5L52.3 26.6L63 32L52.3 37.4L58.8 47.5L46.8 46.8L47.5 58.8L37.4 52.3'
  + 'L32 63L26.6 52.3L16.5 58.8L17.2 46.8L5.2 47.5L11.7 37.4L1 32L11.7 26.6L5.2 16.5L17.2 17.2L16.5 5.2L26.6 11.7z';

// The three medals: a brass star on a ribbon for a step, a brass shield with a flame for a hard feat, a brass sun
// round a gem for a very hard one. They need <MedalPaints /> somewhere on the page.
// Drawn from the approved mockup (docs/superpowers/specs/2026-11-28-quests-achievements-mockup.html).
const Medal: React.FC<{ strength: AchievementStrength; className?: string }> = ({ strength, className }) => (
  <svg className={className} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    {strength === 'normal' ? (
      <g strokeLinejoin="round">
        <path d="M22 36 L14 60 L24 55 L29 62 L33 42 z M42 36 L50 60 L40 55 L35 62 L31 42 z" fill="var(--ember)" stroke="var(--card-ink)" strokeWidth="2" />
        <circle cx="32" cy="26" r="21" fill="url(#medal-brass)" stroke="var(--card-ink)" strokeWidth="2.5" />
        <circle cx="32" cy="26" r="15" fill="var(--walnut)" stroke="var(--brass-dim)" strokeWidth="1.5" />
        <path d="M32 14.5l3.5 7.2 7.9 1.1-5.7 5.5 1.4 7.8-7.1-3.8-7.1 3.8 1.4-7.8-5.7-5.5 7.9-1.1z" fill="var(--brass-hi)" stroke="var(--card-ink)" strokeWidth="1.2" />
      </g>
    ) : strength === 'hard' ? (
      <g strokeLinejoin="round">
        <path d="M32 3 L57 11 V30 C57 46 47 56 32 62 C17 56 7 46 7 30 V11 z" fill="url(#medal-brass)" stroke="var(--card-ink)" strokeWidth="2.5" />
        <path d="M32 9.5 L51 15.5 V30 C51 43 43 51 32 55.5 C21 51 13 43 13 30 V15.5 z" fill="var(--walnut)" stroke="var(--brass-dim)" strokeWidth="1.5" />
        <path
          d="M32 14c2 7.5 9.5 10 9.5 19.5a9.5 9.5 0 0 1-19 0c0-3.4 1.3-5.7 3.2-7.6.6 2.8 1.9 4.4 3.8 5.1C28.6 26 29.2 19.5 32 14z"
          fill="url(#medal-ember)" stroke="var(--card-ink)" strokeWidth="1.4"
        />
        <path d="M32 43a4.8 4.8 0 0 1-4.8-4.8c0-2.9 2.4-4 4.8-8 2.4 4 4.8 5.1 4.8 8A4.8 4.8 0 0 1 32 43z" fill="var(--mode-flame-core)" />
      </g>
    ) : (
      <g strokeLinejoin="round">
        <path d={SUN} fill="url(#medal-brass)" stroke="var(--card-ink)" strokeWidth="2" />
        <circle cx="32" cy="32" r="19" fill="var(--walnut)" stroke="var(--card-ink)" strokeWidth="2" />
        <circle cx="32" cy="32" r="16" fill="none" stroke="var(--brass-hi)" strokeWidth="1.5" />
        <path d="M32 18 L43 31 L32 47 L21 31 z" fill="url(#medal-ember)" stroke="var(--card-ink)" strokeWidth="1.6" />
        <path d="M32 18 L36 31 L32 47 M21 31 H43 M32 18 L28 31 L32 47" fill="none" stroke="var(--mode-flame-core)" strokeWidth="1.1" opacity="0.8" />
        <path d="M26.5 25 L30 21" fill="none" stroke="var(--card-white)" strokeWidth="2" strokeLinecap="round" opacity="0.8" />
      </g>
    )}
  </svg>
);

export default Medal;
