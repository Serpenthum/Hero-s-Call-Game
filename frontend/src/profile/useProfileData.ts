// Everything the profile window reads: the player's stats (GET /api/player-stats/:id on open), the achievements
// book (for the Collection box; a 404 or failure leaves every count null), and the picture save.
import { useCallback, useEffect, useMemo, useState } from 'react';
import config from '../config';
import { authHeaders } from '../authSession';
import type { Hero } from '../types';
import useAchievements from '../components/binder/useAchievements';
import { xpNeededForLevel } from '../components/XPBar';
import { collectionRows, mostPlayed, pictureChoices, type CollectionRow } from './profileRules';

export interface PlayerStats {
  id: number;
  user_id: number;
  level: number;
  xp: number;
  total_wins: number;
  total_losses: number;
  favorite_hero?: string | null; // still sent by the server; the profile no longer shows it
  hero_usage_count: { [heroName: string]: number };
  highest_survival_run: number;
  profile_icon: string;
}

export interface ProfileData {
  stats: PlayerStats | null;
  loading: boolean;
  collection: CollectionRow[];
  mostPlayed: { hero: Hero; times: number }[];
  level: { level: number; xp: number; needed: number } | null;
  saveIcon(name: string): Promise<boolean>;
}

// available_heroes: the owned heroes, so the save only takes a picture the chooser offers
export default function useProfileData(
  user: { id: number; available_heroes: string[] },
  heroes: Hero[],
  isOpen: boolean,
): ProfileData {
  const [stats, setStats] = useState<PlayerStats | null>(null);
  const [loading, setLoading] = useState(true);
  const { view } = useAchievements(isOpen);

  useEffect(() => {
    if (!isOpen) return;
    let current = true;
    setLoading(true);
    (async () => {
      try {
        const response = await fetch(`${config.API_BASE_URL}/api/player-stats/${user.id}`);
        const data = await response.json();
        if (current && data.success) setStats(data.stats);
      } catch (error) {
        console.error('Failed to fetch player stats:', error);
      } finally {
        if (current) setLoading(false);
      }
    })();
    return () => { current = false; };
  }, [isOpen, user.id]);

  const collection = useMemo(() => collectionRows(view, heroes), [view, heroes]);
  const played = useMemo(() => mostPlayed(stats?.hero_usage_count ?? {}, heroes), [stats, heroes]);
  const level = useMemo(
    () => (stats ? { level: stats.level, xp: stats.xp, needed: xpNeededForLevel(stats.level) } : null),
    [stats],
  );

  const saveIcon = useCallback(async (name: string): Promise<boolean> => {
    const currentIcon = stats?.profile_icon ?? 'Sorcerer';
    if (!pictureChoices(heroes, user.available_heroes, currentIcon).some(h => h.name === name)) return false;
    try {
      const response = await fetch(`${config.API_BASE_URL}/api/update-profile-icon`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ userId: user.id, heroName: name }),
      });
      const data = await response.json();
      if (!data.success) return false;
      setStats(prev => (prev ? { ...prev, profile_icon: name } : prev));
      return true;
    } catch (error) {
      console.error('Failed to update profile icon:', error);
      return false;
    }
  }, [stats, heroes, user.id, user.available_heroes]);

  return { stats, loading, collection, mostPlayed: played, level, saveIcon };
}
