import { useEffect, useState } from 'react';
import {
  announcedAt, nextLossText, shortLineText, SUDDEN_DEATH_RULE, suddenDeathStage, warningText,
} from '../battle/suddenDeath';
import type { SuddenDeathState } from '../battle/suddenDeath';
import '../styles/SuddenDeath.css';

interface Props {
  suddenDeath: SuddenDeathState | null | undefined;
}

interface AnnouncementProps extends Props {
  /** The game the notice belongs to: each stage is announced once per game in a page session */
  gameId?: string | null;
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
      {/* A computer: the rule and what this turn takes. A short screen: one short line (SuddenDeath.css) */}
      <span className="sudden-death-line__long">
        <span className="sudden-death-line__title">Sudden death:</span> {SUDDEN_DEATH_RULE}
        {suddenDeath.nextLoss > 0 && <span className="sudden-death-line__next">{nextLossText(suddenDeath)}</span>}
      </span>
      <span className="sudden-death-line__short">{shortLineText(suddenDeath)}</span>
    </div>
  );
}

const SHOW_MS = 6000;

/**
 * Over the board, once per stage and game: "Sudden death in 5 turns" when turn 35 starts, the rule when turn 40
 * starts. It goes away by itself; the sidebar line stays. A player back from a reload or a spectator who joins
 * late gets it once; a sidebar rebuilt in the same page shows only what is left of the 6 seconds.
 */
export function SuddenDeathAnnouncement({ suddenDeath, gameId }: AnnouncementProps) {
  const stage = suddenDeathStage(suddenDeath);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!stage) { setVisible(false); return; }
    const now = Date.now();
    const left = SHOW_MS - (now - announcedAt(gameId, stage, now));
    if (left <= 0) { setVisible(false); return; }
    setVisible(true);
    const timer = window.setTimeout(() => setVisible(false), left);
    return () => window.clearTimeout(timer);
  }, [stage, gameId]);

  if (!visible || !stage || !suddenDeath) return null;
  return (
    <div className={`sudden-death-announce sudden-death-announce--${stage}`} role="alert">
      {stage === 'warning'
        ? warningText(suddenDeath)
        : <><b>Sudden death:</b> {SUDDEN_DEATH_RULE}</>}
    </div>
  );
}
