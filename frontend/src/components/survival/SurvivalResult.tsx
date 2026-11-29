// A battle's result, played over the Survival table: the banner (this component draws it) and the steps of what
// happens on the table under it (the table draws those: it is told each step through onStep).
// The times are the approved mockup's (docs/superpowers/specs/2026-11-29-survival-redesign-mockup.html, playResult).
import React, { useEffect, useRef, useState } from 'react';
import type { SurvivalResult as Result } from '../../survival/useSurvivalRun';
import { MAX_WINS, lifeWord, livesLeft } from '../../survival/survivalRules';
import { cardMotionOff } from '../../cards/cardMotion';
import { xpForLevel } from '../../lobby/revealOrder';

/** When each step starts, in ms after the banner comes in. */
export const RESULT_MS = {
  mark: 700, // the win mark fills with a pop, or a life mark cracks and the track shakes
  stamp: 1400, // win: the team cards are stamped "Used" and grey, one after another
  kept: 1500, // loss: the team glows (it stays picked)
  fly: 2500, // win: the stamped cards fly into "used this run"
  count: 3300, // win: "used" counts up, "heroes left" counts down
  out: 3600, // the banner fades
  done: 3900, // the table is in its end state: onDone
} as const;

/** With animations off or reduced motion the banner stands still this long (or until a tap), then onDone. */
export const STILL_MS = 2000;

export type ResultStep = 'banner' | 'mark' | 'stamp' | 'kept' | 'fly' | 'count' | 'out';

const ORDER: ResultStep[] = ['banner', 'mark', 'stamp', 'kept', 'fly', 'count', 'out'];
const STEPS: Record<Result['type'], Exclude<ResultStep, 'banner'>[]> = {
  win: ['mark', 'stamp', 'fly', 'count', 'out'],
  loss: ['mark', 'kept', 'out'],
  tie: ['out'],
};

/** Has the result playing (now) got as far as this step? */
export const stepReached = (now: ResultStep | null, step: ResultStep): boolean =>
  now !== null && ORDER.indexOf(now) >= ORDER.indexOf(step);

interface SurvivalResultProps {
  result: Result;
  /** The result has played to its end. With animations off or reduced motion: after STILL_MS, or a tap. */
  onDone(): void;
  /** Each step of the timeline as it starts, for the table under the banner (never called with animations off:
      the table then shows its end state at once) */
  onStep?(step: ResultStep): void;
}

// A tie shows no progress line, only "Level N!" when it levels up (ruling R12)
const XPRow: React.FC<{ xp: NonNullable<Result['xp']>; progress: boolean }> = ({ xp, progress }) => {
  const need = xpForLevel(xp.newLevel);
  const to = Math.min(1, xp.newXP / need);
  // After a level-up the bar starts again from empty
  const from = xp.leveledUp ? 0 : Math.max(0, Math.min(to, (xp.newXP - xp.xpGained) / need));
  return (
    <div className="sv-res-xp">
      <span className="sv-res-xp-gain">+{xp.xpGained} XP</span>
      <span className="sv-res-xp-bar" aria-hidden="true">
        <span className="sv-res-xp-fill" style={{ '--from': from, '--to': to } as React.CSSProperties} />
      </span>
      {xp.leveledUp
        ? <span className="sv-res-xp-lvl sv-res-xp-lvl--up">Level {xp.newLevel}!</span>
        : progress && <span className="sv-res-xp-lvl">Level {xp.newLevel} · {xp.newXP} / {need}</span>}
    </div>
  );
};

const SurvivalResult: React.FC<SurvivalResultProps> = ({ result, onDone, onStep }) => {
  const still = cardMotionOff();
  const [out, setOut] = useState(false);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const stepRef = useRef(onStep);
  stepRef.current = onStep;

  useEffect(() => {
    if (still) {
      // Nothing moves: the banner stands for a moment so the outcome is still seen, and a tap or a key ends it
      let over = false;
      const end = () => {
        if (over) return;
        over = true;
        doneRef.current();
      };
      // Enter or Space that ends the banner is used up, press and release (a button answers Space on release),
      // so the control that has the keyboard under the banner does not also get it
      const onKey = (event: KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          const key = event.key;
          const release = (up: KeyboardEvent) => {
            if (up.key !== key) return;
            up.preventDefault();
            up.stopPropagation();
            window.removeEventListener('keyup', release, true);
          };
          window.addEventListener('keyup', release, true);
        }
        end();
      };
      const timer = window.setTimeout(end, STILL_MS);
      window.addEventListener('pointerdown', end);
      window.addEventListener('keydown', onKey, true);
      return () => {
        window.clearTimeout(timer);
        window.removeEventListener('pointerdown', end);
        window.removeEventListener('keydown', onKey, true);
      };
    }
    setOut(false);
    stepRef.current?.('banner');
    const timers = STEPS[result.type].map(step => window.setTimeout(() => {
      if (step === 'out') setOut(true);
      stepRef.current?.(step);
    }, RESULT_MS[step]));
    timers.push(window.setTimeout(() => doneRef.current(), RESULT_MS.done));
    return () => timers.forEach(timer => window.clearTimeout(timer));
  }, [result, still]);

  const { type, after, xp } = result;
  const lives = livesLeft(after.losses);
  return (
    <>
      {/* A win: no card can be picked while the team is stamped and flies off. Only the band and the hand are
          covered; the top bar (way out, Filter) and the foot always answer. A loss or a tie covers nothing. */}
      {type === 'win' && !still && <div className="sv-result-veil" />}
      <div
        className={`sv-result${type === 'win' ? '' : ` sv-result--${type}`}${out && !still ? ' sv-result--out' : ''}${still ? ' sv-result--still' : ''}`}
        role="status"
      >
        <h3>{type === 'win' ? 'Victory' : type === 'loss' ? 'Defeat' : 'Tie'}</h3>
        {type === 'win' && <p>Win {after.wins} of {MAX_WINS}</p>}
        {type === 'loss' && <p>{lives === 0 ? 'No lives' : `${lives} ${lifeWord(lives)}`} left</p>}
        {xp && <XPRow xp={xp} progress={type !== 'tie'} />}
      </div>
    </>
  );
};

export default SurvivalResult;
