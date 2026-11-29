import React from 'react';
import { MAX_LOSSES, MAX_WINS } from '../../survival/survivalRules';

interface SurvivalTopBarProps {
  layout: 'table' | 'focus';
  wins: number;
  losses: number;
  /** The Filter button and its panel, just left of the way out */
  filter: React.ReactNode;
  onLeave(): void;
}

export const CupIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M7 3h10v2h3v3a4 4 0 0 1-4 4h-.3A5 5 0 0 1 13 14.9V17h3v3H8v-3h3v-2.1A5 5 0 0 1 8.3 12H8a4 4 0 0 1-4-4V5h3zm0 4H6v1a2 2 0 0 0 1 1.7zm10 0v2.7A2 2 0 0 0 18 8V7z" />
  </svg>
);

/** "Survival", the run track (7 win marks, 3 life marks), Filter and the way out. */
const SurvivalTopBar: React.FC<SurvivalTopBarProps> = ({ layout, wins, losses, filter, onLeave }) => {
  const labelled = layout === 'table';
  return (
    <header className="sv-bar">
      <h2 className="sv-title">Survival</h2>
      <div className="sv-track" aria-label={`${wins} ${wins === 1 ? 'win' : 'wins'}, ${losses} ${losses === 1 ? 'loss' : 'losses'}`}>
        <div className="sv-pips">
          {labelled && <span className="sv-pips-label" aria-hidden="true">Wins</span>}
          {Array.from({ length: MAX_WINS }, (_, i) => {
            const won = i < wins;
            const goal = i === MAX_WINS - 1;
            const classes = ['sv-pip', won ? 'sv-pip--win' : '', i === wins ? 'sv-pip--next' : '', goal && !won ? 'sv-pip--goal' : '']
              .filter(Boolean).join(' ');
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
            <i key={i} className={`sv-pip sv-pip--life${i < losses ? ' sv-pip--lost' : ''}`} data-l={i} aria-hidden="true">
              {i < losses ? '✕' : ''}
            </i>
          ))}
        </div>
      </div>
      {filter}
      <button type="button" className="sv-bar-btn sv-leave" title="Back to the lobby; your run is kept" onClick={onLeave}>
        {labelled ? 'Return to lobby' : 'Lobby'}
      </button>
    </header>
  );
};

export default SurvivalTopBar;
