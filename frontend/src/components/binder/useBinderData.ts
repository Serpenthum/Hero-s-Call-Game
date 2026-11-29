// Loads what the binder shows: every hero, plus the signed-in player's owned, holo and favourite heroes and their
// shards. Crafting a hero, or the holographic of one already owned, with shards goes through here too.
import { useCallback, useEffect, useRef, useState } from 'react';
import config from '../../config';
import { authHeaders } from '../../authSession';
import { craftErrorText } from '../shop/shopRules';
import type { BinderHero, Collection } from './binderRules';
import { type Look, type LooksAccount, looksFrom } from '../../cards/looks';

export interface BinderData {
  heroes: BinderHero[];
  collection: Collection;
  loading: boolean;
  error: boolean;
  retry: () => void;
  toggleFavourite: (name: string) => Promise<void>;
  shards: number;
  craft: (name: string) => Promise<CraftResult>;
  craftHolo: (name: string) => Promise<CraftResult>;
  craftGilded: (name: string) => Promise<CraftResult>; // the Gilded border of a hero already owned
  saveLook: (name: string, look: Look) => Promise<CraftResult>; // equips a look; shown at once, undone if refused
  // Reads the account again (owned, holo, shards); a failed read keeps what is on screen
  refreshAccount: () => Promise<void>;
}

export type CraftResult = { ok: true } | { ok: false; message: string };

const API = config.API_BASE_URL;
// An old server has no craft route (404); no network reads the same
export const CRAFT_UNAVAILABLE = "Crafting isn't available right now.";
// A stalled connection must not hold the large view shut: past this the craft gives up and reads as unavailable
export const CRAFT_TIMEOUT_MS = 15000;
// The server's refusal when the account already has the hero: the binder, which showed it locked, is out of date
const ALREADY_OWNED = 'You already have this hero.';
// The same for a holographic craft: the account already has the finish, or no longer shows the hero
const ALREADY_HOLO = 'You already have this holographic.';
const HOLO_NOT_OWNED = "You don't have this hero yet.";

// What a craft reply may carry. A reply may be any JSON at all, null included: only an object that says success
// is a craft.
type CraftReply = ({
  success?: boolean; message?: unknown; shards?: number; available_heroes?: string[]; holo_heroes?: string[];
} & LooksAccount) | null;

type AccountLooks = ReturnType<typeof looksFrom>;
const NO_LOOKS: AccountLooks = looksFrom(null);
// The same looks as before keep the old object, so an account read that changed nothing re-renders nothing
const keepIfSame = (next: AccountLooks) => (prev: AccountLooks) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
// The server's refusal when the hero already has its Gilded border: the binder is out of date
const ALREADY_GILDED = 'You already have this border.';
// Saving a look failed for a reason the player cannot act on
export const LOOK_UNAVAILABLE = "That couldn't be saved right now.";

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return response.json();
}

export default function useBinderData(
  userId: number | undefined,
  onFavoritesChange?: (favs: string[]) => void,
  onPurchaseComplete?: () => void, // after a craft, so the lobby refreshes its user as it does after a pack
): BinderData {
  const [heroes, setHeroes] = useState<BinderHero[]>([]);
  const [owned, setOwned] = useState<string[]>([]);
  const [holo, setHolo] = useState<string[]>([]);
  const [favourites, setFavourites] = useState<string[]>([]);
  const [shards, setShards] = useState(0);
  const [looks, setLooks] = useState<AccountLooks>(NO_LOOKS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const onFavoritesChangeRef = useRef(onFavoritesChange);
  onFavoritesChangeRef.current = onFavoritesChange;
  const onPurchaseCompleteRef = useRef(onPurchaseComplete);
  onPurchaseCompleteRef.current = onPurchaseComplete;

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError(false);

    const heroesUrl = userId ? `${API}/api/heroes?userId=${userId}&showAll=true` : `${API}/api/heroes`;
    getJson(heroesUrl)
      .then(data => { if (current) setHeroes(data as BinderHero[]); })
      .catch(err => {
        console.error('Error fetching heroes:', err);
        if (current) { setHeroes([]); setError(true); }
      })
      .finally(() => { if (current) setLoading(false); });

    if (!userId) {
      setOwned([]); setHolo([]); setFavourites([]); setShards(0); setLooks(NO_LOOKS);
      return () => { current = false; };
    }

    getJson(`${API}/api/favorite-heroes/${userId}`)
      .then(data => {
        if (current) setFavourites((data as { favoriteHeroes?: string[] }).favoriteHeroes || []);
      })
      .catch(err => {
        console.error('Error fetching favourite heroes:', err);
        if (current) setFavourites([]);
      });

    getJson(`${API}/api/user/${userId}`)
      .then(data => {
        if (!current) return;
        const { success, user } = data as {
          success?: boolean; user?: { available_heroes?: string[]; holo_heroes?: string[]; shards?: number } & LooksAccount;
        };
        setOwned(success && user ? user.available_heroes || [] : []);
        setHolo(success && user ? user.holo_heroes || [] : []);
        setLooks(keepIfSame(looksFrom(success ? user : null)));
        setShards(success && typeof user?.shards === 'number' ? user.shards : 0); // an old server sends none
      })
      .catch(err => {
        console.error('Error fetching owned heroes:', err);
        if (current) { setOwned([]); setHolo([]); setShards(0); setLooks(NO_LOOKS); }
      });

    return () => { current = false; };
  }, [userId, attempt]);

  const retry = useCallback(() => setAttempt(a => a + 1), []);

  // After a craft whose outcome is unsure: reads the account again (owned, holo, shards) and applies it only when
  // the read works. A failed read keeps everything on screen as it was; nothing reloads and nothing reads as loading.
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const refreshAccount = useCallback(async () => {
    if (!userId) return;
    try {
      const { success, user } = await getJson(`${API}/api/user/${userId}`) as {
        success?: boolean; user?: { available_heroes?: string[]; holo_heroes?: string[]; shards?: number } & LooksAccount;
      };
      if (!success || !user || userIdRef.current !== userId) return;
      setOwned(user.available_heroes || []);
      setHolo(user.holo_heroes || []);
      setLooks(keepIfSame(looksFrom(user)));
      if (typeof user.shards === 'number') setShards(user.shards);
    } catch (err) {
      console.error('Error crafting hero: the account could not be refreshed:', err);
    }
  }, [userId]);

  const toggleFavourite = useCallback(async (heroName: string) => {
    if (!userId) return;
    try {
      const response = await fetch(`${API}/api/toggle-favorite-hero`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ userId, heroName }),
      });
      if (!response.ok) return;
      const data = await response.json() as { favoriteHeroes?: string[] };
      const next = data.favoriteHeroes || [];
      setFavourites(next);
      onFavoritesChangeRef.current?.(next);
    } catch (err) {
      console.error('Error toggling favourite hero:', err);
    }
  }, [userId]);

  // Sends one craft to `route` and applies a yes with `apply`. Unsure whether it went through (no answer), or the
  // binder was out of date (one of `stale`): refresh the account from the server. The craft itself is never sent
  // again.
  const sendCraft = useCallback(async (
    route: string, heroName: string, stale: readonly string[], apply: (data: NonNullable<CraftReply>) => void,
  ): Promise<CraftResult> => {
    let response: Response;
    let data: CraftReply;
    const failed = (message: string): CraftResult => {
      if (message === CRAFT_UNAVAILABLE || stale.includes(message)) void refreshAccount();
      return { ok: false, message };
    };
    // A timer of our own, not AbortSignal.timeout, so it is cleared the moment the request settles
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), CRAFT_TIMEOUT_MS);
    try {
      response = await fetch(`${API}${route}`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ heroName }),
        signal: limit.signal,
      });
      if (response.status === 404) return failed(CRAFT_UNAVAILABLE);
      data = await response.json();
      // Nothing is assumed from a reply that lands after the limit: the next account load shows the truth
      if (limit.signal.aborted) throw new Error(`no answer within ${CRAFT_TIMEOUT_MS} ms`);
    } catch (err) {
      console.error('Error crafting hero:', err);
      return failed(CRAFT_UNAVAILABLE);
    } finally {
      clearTimeout(timer);
    }
    // Only a refusal the binder knows is shown as sent; a server error's own text never is
    if (!response.ok || !data?.success) return failed(craftErrorText(data?.message, CRAFT_UNAVAILABLE));
    apply(data);
    // The server said yes: a lobby refresh that throws does not undo the craft
    try {
      onPurchaseCompleteRef.current?.();
    } catch (err) {
      console.error('Error crafting hero: the lobby could not be told:', err);
    }
    return { ok: true };
  }, [refreshAccount]);

  // The request names the hero and nothing else: a craft always makes the normal card, never a holographic.
  const craft = useCallback((heroName: string) => sendCraft('/api/shop/craft', heroName, [ALREADY_OWNED], data => {
    if (Array.isArray(data.available_heroes)) setOwned(data.available_heroes);
    if (typeof data.shards === 'number') setShards(data.shards);
  }), [sendCraft]);

  // The holographic of a hero already owned. The reply's shards (as a hero craft's) leave out any achievement shards
  // this craft just paid; the binder reads the account again once the craft has landed (refreshAccount).
  const craftHolo = useCallback((heroName: string) => sendCraft('/api/shop/craft-holo', heroName, [ALREADY_HOLO, HOLO_NOT_OWNED], data => {
    if (Array.isArray(data.holo_heroes)) setHolo(data.holo_heroes);
    if (data.hero_looks && typeof data.hero_looks === 'object') setLooks(prev => ({ ...prev, hero_looks: data.hero_looks! }));
    if (typeof data.shards === 'number') setShards(data.shards);
  }), [sendCraft]);

  // The Gilded border of a hero already owned (300 shards); the server equips it
  const craftGilded = useCallback((heroName: string) => sendCraft('/api/shop/craft-gilded', heroName, [ALREADY_GILDED, HOLO_NOT_OWNED], data => {
    setLooks(prev => ({
      ...prev,
      gilded_heroes: Array.isArray(data.gilded_heroes) ? data.gilded_heroes : [...new Set([...prev.gilded_heroes, heroName])],
      hero_looks: data.hero_looks && typeof data.hero_looks === 'object' ? data.hero_looks : prev.hero_looks,
    }));
    if (typeof data.shards === 'number') setShards(data.shards);
  }), [sendCraft]);

  // Equips a look: shown at once; a refusal (or no answer) puts the old look back and reads the account again
  const saveLook = useCallback(async (heroName: string, look: Look): Promise<CraftResult> => {
    if (!userId) return { ok: false, message: LOOK_UNAVAILABLE };
    let before: AccountLooks['hero_looks'] = {};
    setLooks(prev => {
      before = prev.hero_looks;
      return { ...prev, hero_looks: { ...prev.hero_looks, [heroName]: look } };
    });
    try {
      const response = await fetch(`${API}/api/shop/look`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ heroName, ...look }),
      });
      const data = await response.json().catch(() => null) as ({ success?: boolean } & LooksAccount) | null;
      if (!response.ok || !data?.success) throw new Error(`look refused (${response.status})`);
      if (data.hero_looks) setLooks(prev => ({ ...prev, hero_looks: data.hero_looks! }));
      return { ok: true };
    } catch (err) {
      console.error('Error saving look:', err);
      setLooks(prev => ({ ...prev, hero_looks: before }));
      void refreshAccount();
      return { ok: false, message: LOOK_UNAVAILABLE };
    }
  }, [userId, refreshAccount]);

  return {
    heroes, collection: { owned, favourites, holo, looks }, loading, error, retry, toggleFavourite, shards, craft, craftHolo,
    craftGilded, saveLook, refreshAccount,
  };
}
