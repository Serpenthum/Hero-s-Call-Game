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

export type SurvivalActProps = Omit<SurvivalFootProps, 'layout' | 'onAbandon'>;

/**
 * The one main button (Start run, Pick N more, Find battle, Cancel search), the note above it, and Searching… or the
 * wallet beside it. In a run it sits on the right of the team band; before one, in the foot.
 */
export const SurvivalAct: React.FC<SurvivalActProps> = ({
  mode, coins, picked, searching, note, onStart, onShort, onFind, onCancel,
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
  );
};

/** Abandon, for the left of the team band in a run */
export const AbandonButton: React.FC<{ layout: 'table' | 'focus'; onAbandon(): void }> = ({ layout, onAbandon }) => (
  <button type="button" className="sv-abandon" onClick={onAbandon}>
    {layout === 'table' ? 'Abandon run' : 'Abandon'}
  </button>
);

/** The foot before a run is paid for (and while loading): the main button bottom centre, the wallet beside it. */
const SurvivalFoot: React.FC<SurvivalFootProps> = ({ layout, onAbandon, ...act }) => (
  <footer className="sv-foot">
    {act.mode === 'run' && <AbandonButton layout={layout} onAbandon={onAbandon} />}
    <SurvivalAct {...act} />
  </footer>
);

export default SurvivalFoot;
