import { useEffect, useRef, useState } from 'react';
import {
  nextLossText, SUDDEN_DEATH_RULE, suddenDeathStage, warningText,
} from '../battle/suddenDeath';
import type { SuddenDeathStage, SuddenDeathState } from '../battle/suddenDeath';
import '../styles/SuddenDeath.css';

interface Props {
  suddenDeath: SuddenDeathState | null | undefined;
}

/**
 * The sidebar line under the turn banner, for players and spectators alike: from turn 35 the count to sudden
 * death, from turn 40 the rule and what this turn's end takes. It stays for the rest of the match, so a player
 * who comes back or a spectator who joins late sees it too.
 */
export function SuddenDeathLine({ suddenDeath }: Props) {
  const stage = suddenDeathStage(suddenDeath);
  if (!stage || !suddenDeath) return null;
  if (stage === 'warning') {
    return <div className="sudden-death-line sudden-death-line--warning" role="status">{warningText(suddenDeath)}</div>;
  }
  return (
    <div className="sudden-death-line sudden-death-line--active" role="status">
      <span className="sudden-death-line__title">Sudden death:</span> {SUDDEN_DEATH_RULE}
      {suddenDeath.nextLoss > 0 && <span className="sudden-death-line__next">{nextLossText(suddenDeath)}</span>}
    </div>
  );
}

const SHOW_MS = 6000;

/**
 * Over the board, once per stage: "Sudden death in 5 turns" when turn 35 starts, the rule when turn 40 starts.
 * It goes away by itself; the sidebar line stays.
 */
export function SuddenDeathAnnouncement({ suddenDeath }: Props) {
  const stage = suddenDeathStage(suddenDeath);
  const shown = useRef<SuddenDeathStage>(null); // the last stage announced
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!stage || stage === shown.current) return;
    shown.current = stage;
    setVisible(true);
    const timer = window.setTimeout(() => setVisible(false), SHOW_MS);
    return () => window.clearTimeout(timer);
  }, [stage]);

  if (!visible || !stage || !suddenDeath) return null;
  return (
    <div className={`sudden-death-announce sudden-death-announce--${stage}`} role="alert">
      {stage === 'warning'
        ? warningText(suddenDeath)
        : <><b>Sudden death:</b> {SUDDEN_DEATH_RULE}</>}
    </div>
  );
}
