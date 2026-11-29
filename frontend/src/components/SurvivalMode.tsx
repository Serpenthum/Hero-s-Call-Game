import React from 'react';
import type { Hero } from '../types';
import type { SurvivalRun } from '../survival/useSurvivalRun';
import SurvivalTable, { type SurvivalTableUser } from './survival/SurvivalTable';

interface SurvivalModeProps {
  onReturnToLobby: () => void;
  onStartBattle: (team: Hero[]) => void;
  onCancelSearch?: () => void;
  isSearchingForMatch?: boolean;
  user?: SurvivalTableUser | null;
  /** The player's run (App holds it, so battle results that arrive during a battle are kept for this screen) */
  run: SurvivalRun;
  /** Special packs were opened on this screen: App fetches the player again */
  onPacksOpened?: () => void;
  /** The team (names) the player just fought with: the table picks it again after a loss or a tie */
  initialTeam?: string[];
}

/** The Survival screen: the table, for a signed-in player. */
const SurvivalMode: React.FC<SurvivalModeProps> = ({
  onReturnToLobby, onStartBattle, onCancelSearch, isSearchingForMatch = false, user, run, onPacksOpened, initialTeam,
}) => {
  if (!user) return null;
  return (
    <SurvivalTable
      user={user}
      run={run}
      searching={isSearchingForMatch}
      onFindBattle={onStartBattle}
      onCancelSearch={() => onCancelSearch?.()}
      onReturnToLobby={onReturnToLobby}
      onPacksOpened={onPacksOpened}
      initialTeam={initialTeam}
    />
  );
};

export default SurvivalMode;
