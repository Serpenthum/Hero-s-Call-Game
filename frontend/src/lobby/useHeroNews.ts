// Loads the hero news this account has not seen (GET /api/hero-news) once per sign-in, and marks it seen when the
// pop-up closes (POST /api/hero-news/seen). A failed load shows nothing: the lobby asks again the next time it opens.
import { useCallback, useEffect, useMemo, useState } from 'react';
import config from '../config';
import { authHeaders } from '../authSession';
import type { Hero } from '../types';
import { lastReleaseId, newsPages, type NewsPage, type NewsRelease } from './heroNews';

// Loaded at most once per account per page load, and kept here until the pop-up is closed: the lobby mounts again
// after every battle (and twice at once in development), and news it has not shown yet must still be there.
const loads = new Map<number, Promise<NewsRelease[]>>();

async function loadNews(): Promise<NewsRelease[]> {
  const response = await fetch(`${config.API_BASE_URL}/api/hero-news`, { headers: authHeaders() });
  const data = await response.json();
  return response.ok && data?.success && Array.isArray(data.releases) ? data.releases : [];
}

export interface HeroNews {
  pages: NewsPage[];
  close: () => void;
}

export default function useHeroNews(userId: number | null, allHeroes: Hero[]): HeroNews {
  const [releases, setReleases] = useState<NewsRelease[]>([]);

  useEffect(() => {
    if (userId === null) return;
    let current = true;
    let load = loads.get(userId);
    if (!load) {
      load = loadNews();
      loads.set(userId, load);
      // A failed load is forgotten: try again next time the lobby opens
      load.catch(() => { if (loads.get(userId) === load) loads.delete(userId); });
    }
    load.then(found => { if (current) setReleases(found); }, () => undefined);
    return () => { current = false; };
  }, [userId]);

  const pages = useMemo(() => (allHeroes.length > 0 ? newsPages(releases, allHeroes) : []), [releases, allHeroes]);

  const close = useCallback(() => {
    const id = lastReleaseId(releases);
    setReleases([]);
    if (userId !== null) loads.set(userId, Promise.resolve([]));
    if (!id) return;
    fetch(`${config.API_BASE_URL}/api/hero-news/seen`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ id }),
    }).catch(() => { /* shown again at the next sign-in */ });
  }, [releases, userId]);

  return { pages, close };
}

// Tests only: forget which accounts have loaded
export function resetHeroNewsLoads() {
  loads.clear();
}
