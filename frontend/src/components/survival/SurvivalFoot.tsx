import React from 'react';
import Coin from '../Coin';
import { ENTRY } from '../../survival/survivalRules';

interface SurvivalFootProps {
  layout: 'table' | 'focus';
  /** 'loading' until the run is known; 'start' with no paid run; 'run' in a paid run */
  mode: 'loading' | 'start' | 'run';
  coins: number;
  picked: number;
  searching: boolean;
  /** A short message above the main button (short of coins, a refused start) */
  note: string | null;
  onStart(): void;
  /** Tapped "Need 20 coins" */
  onShort(): void;
  onFind(): void;
  onCancel(): void;
  onAbandon(): void;
}

/**
 * The foot: the one main button bottom centre (always the same button, in the same place), Searching… or the
 * wallet to its right, and Abandon bottom left in a run.
 */
const SurvivalFoot: React.FC<SurvivalFootProps> = ({
  layout, mode, coins, picked, searching, note, onStart, onShort, onFind, onCancel, onAbandon,
}) => {
  const short = mode === 'start' && coins < ENTRY;
  let label: React.ReactNode;
  let onClick: () => void;
  let disabled = false;
  let cancel = false;
  if (mode === 'loading') {
    // Same button, same size, no words until the run is known
    label = ' ';
    onClick = () => {};
    disabled = true;
  } else if (mode === 'start') {
    label = short ? `Need ${ENTRY} coins` : <>Start run · <Coin /> {ENTRY}</>;
    onClick = short ? onShort : onStart;
  } else if (searching) {
    label = 'Cancel search';
    onClick = onCancel;
    cancel = true;
  } else if (picked < 3) {
    label = `Pick ${3 - picked} more`;
    onClick = () => {};
    disabled = true;
  } else {
    label = 'Find battle';
    onClick = onFind;
  }

  return (
    <footer className="sv-foot">
      {mode === 'run' && (
        <button type="button" className="sv-abandon" onClick={onAbandon}>
          {layout === 'table' ? 'Abandon run' : 'Abandon'}
        </button>
      )}
      <div className="sv-act-wrap">
        {note && <p className="sv-note" role="status">{note}</p>}
        <button
          type="button"
          className={`sv-act${cancel ? ' sv-act--cancel' : ''}${short ? ' sv-act--short' : ''}`}
          disabled={disabled}
          // Short of coins: greyed and marked disabled, but a tap still says why
          aria-disabled={short || disabled ? true : undefined}
          onClick={onClick}
        >
          {label}
        </button>
        {mode === 'run' && searching && (
          <span className="sv-searching" role="status"><span className="sv-spin" aria-hidden="true" />Searching…</span>
        )}
        {mode === 'start' && (
          <span className="sv-wallet">You have <Coin /> {coins}</span>
        )}
      </div>
    </footer>
  );
};

export default SurvivalFoot;
