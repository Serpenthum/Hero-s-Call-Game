// Loads the hero news this account has not seen (GET /api/hero-news) once per sign-in, and marks it seen when the
// pop-up closes (POST /api/hero-news/seen). A failed load shows nothing: the news waits for the next sign-in.
import { useCallback, useEffect, useMemo, useState } from 'react';
import config from '../config';
import { authHeaders } from '../authSession';
import type { Hero } from '../types';
import { lastReleaseId, newsPages, type NewsPage, type NewsRelease } from './heroNews';

// Loaded at most once per account per page load: the lobby mounts again after every battle
const loadedFor = new Set<number>();

export interface HeroNews {
  pages: NewsPage[];
  close: () => void;
}

export default function useHeroNews(userId: number | null, allHeroes: Hero[]): HeroNews {
  const [releases, setReleases] = useState<NewsRelease[]>([]);

  useEffect(() => {
    if (userId === null || loadedFor.has(userId)) return;
    loadedFor.add(userId);
    let current = true;
    (async () => {
      try {
        const response = await fetch(`${config.API_BASE_URL}/api/hero-news`, { headers: authHeaders() });
        const data = await response.json();
        if (current && response.ok && data?.success && Array.isArray(data.releases)) setReleases(data.releases);
      } catch {
        loadedFor.delete(userId); // try again next time the lobby opens
      }
    })();
    return () => { current = false; };
  }, [userId]);

  const pages = useMemo(() => (allHeroes.length > 0 ? newsPages(releases, allHeroes) : []), [releases, allHeroes]);

  const close = useCallback(() => {
    const id = lastReleaseId(releases);
    setReleases([]);
    if (!id) return;
    fetch(`${config.API_BASE_URL}/api/hero-news/seen`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ id }),
    }).catch(() => { /* shown again at the next sign-in */ });
  }, [releases]);

  return { pages, close };
}

// Tests only: forget which accounts have loaded
export function resetHeroNewsLoads() {
  loadedFor.clear();
}
