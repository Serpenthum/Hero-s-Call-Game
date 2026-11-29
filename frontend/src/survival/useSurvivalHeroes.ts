import { useEffect, useState } from 'react';
import config from '../config';
import type { Hero } from '../types';

/** The heroes the player can take into Survival (the server's list for this player), [] until it loads or if it fails. */
export function useSurvivalHeroes(userId: number | undefined): Hero[] {
  const [heroes, setHeroes] = useState<Hero[]>([]);
  useEffect(() => {
    let live = true;
    const url = `${config.API_BASE_URL}/api/heroes${userId !== undefined ? `?userId=${userId}` : ''}`;
    fetch(url)
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((list: Hero[]) => { if (live && Array.isArray(list)) setHeroes(list); })
      .catch(err => console.error('Survival: could not load heroes', err));
    return () => { live = false; };
  }, [userId]);
  return heroes;
}
