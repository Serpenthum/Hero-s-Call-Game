import { useEffect, useState } from 'react';
import config from '../config';
import type { Hero } from '../types';

/** The heroes the player can take into Survival (the server's list for this player): [] until it loads; failed if it could not.
 *  A new `version` fetches the list again (a special pack may have given a new hero). */
export function useSurvivalHeroes(userId: number | undefined, version = 0): { heroes: Hero[]; failed: boolean } {
  const [heroes, setHeroes] = useState<Hero[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    const url = `${config.API_BASE_URL}/api/heroes${userId !== undefined ? `?userId=${userId}` : ''}`;
    fetch(url)
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((list: Hero[]) => {
        if (!Array.isArray(list)) throw new Error('Not a hero list');
        if (live) setHeroes(list);
      })
      .catch(err => {
        console.error('Survival: could not load heroes', err);
        if (live) setFailed(true);
      });
    return () => { live = false; };
  }, [userId, version]);
  return { heroes, failed };
}
