import React from 'react';
import { MAX_LOSSES, MAX_WINS } from '../../survival/survivalRules';

interface SurvivalTopBarProps {
  layout: 'table' | 'focus';
  wins: number;
  losses: number;
  /** A battle result is playing its mark (see SurvivalTrack) */
  fx?: 'pop' | 'crack' | null;
  /** The Show used heroes button, just left of the way out */
  usedToggle: React.ReactNode;
  onLeave(): void;
}

export const CupIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M7 3h10v2h3v3a4 4 0 0 1-4 4h-.3A5 5 0 0 1 13 14.9V17h3v3H8v-3h3v-2.1A5 5 0 0 1 8.3 12H8a4 4 0 0 1-4-4V5h3zm0 4H6v1a2 2 0 0 0 1 1.7zm10 0v2.7A2 2 0 0 0 18 8V7z" />
  </svg>
);

export type TrackFx = 'pop' | 'crack' | null;

interface SurvivalTrackProps {
  wins: number;
  losses: number;
  /** "Wins" / "Lives" before the marks */
  labelled?: boolean;
  /** The mark just made plays: the newest win pops, or the newest lost life cracks and the track shakes */
  fx?: TrackFx;
}

/** The run track: 7 win marks (ticks, the next one ringed, a trophy last) and 3 life marks. */
export const SurvivalTrack: React.FC<SurvivalTrackProps> = ({ wins, losses, labelled = false, fx = null }) => (
  <div
    className={`sv-track${fx === 'crack' ? ' sv-track--shake' : ''}`}
    aria-label={`${wins} ${wins === 1 ? 'win' : 'wins'}, ${losses} ${losses === 1 ? 'loss' : 'losses'}`}
  >
    <div className="sv-pips">
      {labelled && <span className="sv-pips-label" aria-hidden="true">Wins</span>}
      {Array.from({ length: MAX_WINS }, (_, i) => {
        const won = i < wins;
        const goal = i === MAX_WINS - 1;
        const classes = [
          'sv-pip', won ? 'sv-pip--win' : '', i === wins ? 'sv-pip--next' : '', goal && !won ? 'sv-pip--goal' : '',
          fx === 'pop' && i === wins - 1 ? 'sv-pip--pop' : '',
        ].filter(Boolean).join(' ');
        return (
          <i key={i} className={classes} data-w={i} aria-hidden="true">
            {won ? '✓' : goal ? <CupIcon /> : i + 1}
          </i>
        );
      })}
    </div>
    <span className="sv-track-sep" aria-hidden="true" />
    <div className="sv-pips">
      {labelled && <span className="sv-pips-label" aria-hidden="true">Lives</span>}
      {Array.from({ length: MAX_LOSSES }, (_, i) => (
        <i
          key={i}
          className={`sv-pip sv-pip--life${i < losses ? ' sv-pip--lost' : ''}${fx === 'crack' && i === losses - 1 ? ' sv-pip--crack' : ''}`}
          data-l={i}
          aria-hidden="true"
        >
          {i < losses ? '✕' : ''}
        </i>
      ))}
    </div>
  </div>
);

interface UsedToggleProps {
  layout: 'table' | 'focus';
  on: boolean;
  count: number;
  onToggle(): void;
}

/** Shows (or hides) the heroes used up this run among the others. */
export const UsedToggle: React.FC<UsedToggleProps> = ({ layout, on, count, onToggle }) => (
  <button type="button" className={`sv-bar-btn sv-used-btn${on ? ' sv-bar-btn--on' : ''}`} aria-pressed={on} onClick={onToggle}>
    {layout === 'table' ? `${on ? 'Hide' : 'Show'} used heroes (${count})` : `Used (${count})`}
  </button>
);

/** "Survival", the run track (7 win marks, 3 life marks), Show used heroes and the way out. */
const SurvivalTopBar: React.FC<SurvivalTopBarProps> = ({ layout, wins, losses, fx = null, usedToggle, onLeave }) => {
  const labelled = layout === 'table';
  return (
    <header className="sv-bar">
      <h2 className="sv-title">Survival</h2>
      <SurvivalTrack wins={wins} losses={losses} labelled={labelled} fx={fx} />
      {usedToggle}
      <button type="button" className="sv-bar-btn sv-leave" title="Back to the lobby; your run is kept" onClick={onLeave}>
        {labelled ? 'Return to lobby' : 'Lobby'}
      </button>
    </header>
  );
};

export default SurvivalTopBar;
