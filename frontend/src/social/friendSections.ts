import type { UnreadChats } from './unread';

export interface FriendRow {
  id: number;
  username: string;
  icon: string | null;
  online: boolean;
  inBattle: boolean;
  unread: number;
}

interface Presence {
  onlinePlayers: { id: number; username: string; icon?: string | null; isInGame: boolean }[];
  friendIds: number[];
  offlineFriends: { id: number; username: string; icon?: string | null }[];
}

const byName = (a: FriendRow, b: FriendRow) => a.username.localeCompare(b.username);

// The drawer's two friend lists: online friends (unread first, then by name) and offline friends by name.
// Strangers who are online are left out: the drawer lists friends only.
export function friendSections({ onlinePlayers, friendIds, offlineFriends }: Presence, unread: UnreadChats) {
  const unreadOf = (id: number) => unread.get(id)?.count ?? 0;
  const online: FriendRow[] = onlinePlayers
    .filter(p => friendIds.includes(p.id))
    .map(p => ({ id: p.id, username: p.username, icon: p.icon ?? null, online: true, inBattle: p.isInGame, unread: unreadOf(p.id) }))
    .sort((a, b) => (b.unread > 0 ? 1 : 0) - (a.unread > 0 ? 1 : 0) || byName(a, b));
  const onlineIds = new Set(online.map(f => f.id));
  const offline: FriendRow[] = offlineFriends
    .filter(f => !onlineIds.has(f.id))
    .map(f => ({ id: f.id, username: f.username, icon: f.icon ?? null, online: false, inBattle: false, unread: unreadOf(f.id) }))
    .sort(byName);
  return { online, offline };
}
