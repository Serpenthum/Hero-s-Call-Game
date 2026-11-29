// Loads the achievements book from the server (GET /api/achievements, the signed-in account only). The binder
// passes true once its Achievements side has first opened, so the book loads then, once.
import { useCallback, useEffect, useState } from 'react';
import config from '../../config';
import { authHeaders } from '../../authSession';
import type { AchievementsView } from '../../types';

// An old server has no achievements route (404); no network reads the same
export const ACHIEVEMENTS_UNAVAILABLE = "Achievements aren't available right now.";
export const ACHIEVEMENTS_FAILED = "Couldn't load the achievements.";
// A stalled connection must not leave the book loading until the Binder closes: past this (the same limit as a
// craft's) it gives up and offers Try again
export const ACHIEVEMENTS_TIMEOUT_MS = 15000;

export interface AchievementsData {
  view: AchievementsView | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

export default function useAchievements(signedIn: boolean): AchievementsData {
  const [view, setView] = useState<AchievementsView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!signedIn) return;
    let current = true;
    setLoading(true);
    setError(null);
    // A timer of our own, cleared the moment the request settles
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), ACHIEVEMENTS_TIMEOUT_MS);
    (async () => {
      let response: Response;
      try {
        response = await fetch(`${config.API_BASE_URL}/api/achievements`, { headers: authHeaders(), signal: limit.signal });
      } catch (err) {
        console.error('Error fetching achievements:', err);
        if (current) setError(limit.signal.aborted ? ACHIEVEMENTS_FAILED : ACHIEVEMENTS_UNAVAILABLE);
        return;
      }
      if (response.status === 404) {
        if (current) setError(ACHIEVEMENTS_UNAVAILABLE);
        return;
      }
      try {
        const data = await response.json() as Partial<AchievementsView> & { success?: boolean };
        if (limit.signal.aborted) throw new Error(`no answer within ${ACHIEVEMENTS_TIMEOUT_MS} ms`);
        if (!response.ok || !data?.success || !data.tabs) throw new Error(`HTTP ${response.status} for /api/achievements`);
        if (current) {
          setView({
            tabs: {
              general: data.tabs.general ?? [], heroes: data.tabs.heroes ?? [], rare: data.tabs.rare ?? [],
              // Legacies: only from a server that has them (an older one shows no Legacies tab)
              ...(Array.isArray(data.tabs.legacies) ? { legacies: data.tabs.legacies } : {}),
            },
            stepsDone: data.stepsDone ?? 0,
            stepsTotal: data.stepsTotal ?? 0,
            shardsEarned: data.shardsEarned ?? 0,
          });
        }
      } catch (err) {
        console.error('Error fetching achievements:', err);
        if (current) setError(ACHIEVEMENTS_FAILED);
      }
    })().finally(() => {
      clearTimeout(timer);
      if (current) setLoading(false);
    });
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [signedIn, attempt]);

  const retry = useCallback(() => setAttempt(a => a + 1), []);

  return { view, loading, error, retry };
}
