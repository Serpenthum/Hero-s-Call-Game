import { useEffect, useRef } from 'react';

/** How long an ended Survival battle stays on screen before the player is back at the Survival table. */
export const SURVIVAL_RETURN_MS = 1200;

/**
 * A Survival battle has no end screen: whatever ended it (an attack, an ability, a surrender, a tie, a disconnect
 * forfeit, the opponent leaving), `onReturn` runs SURVIVAL_RETURN_MS after it ended. `endedGameId` is the ended
 * Survival battle's id, or null when there is none; the wait is called off when it goes back to null or changes
 * (the player left first, or a new game began) and on unmount.
 */
export function useSurvivalReturn(endedGameId: string | null, onReturn: () => void): void {
  const latest = useRef(onReturn);
  latest.current = onReturn;
  useEffect(() => {
    if (!endedGameId) return;
    const timer = window.setTimeout(() => latest.current(), SURVIVAL_RETURN_MS);
    return () => window.clearTimeout(timer);
  }, [endedGameId]);
}
