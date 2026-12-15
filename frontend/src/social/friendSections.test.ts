import { describe, expect, it } from 'vitest';
import { friendSections } from './friendSections';
import type { UnreadChats } from './unread';

describe('friendSections', () => {
  const presence = {
    onlinePlayers: [
      { id: 2, username: 'Thorn', isInGame: true },
      { id: 3, username: 'Kael', isInGame: false },
      { id: 4, username: 'Mira', isInGame: false },
      { id: 9, username: 'Stranger', isInGame: false },
    ],
    friendIds: [2, 3, 4, 5, 6],
    offlineFriends: [{ id: 6, username: 'Rook' }, { id: 5, username: 'Bex' }],
  };

  it('lists online friends with unread first, then by name, and leaves strangers out', () => {
    const unread: UnreadChats = new Map([[4, { username: 'Mira', count: 2 }]]);
    const { online } = friendSections(presence, unread);
    expect(online.map(f => f.username)).toEqual(['Mira', 'Kael', 'Thorn']);
    expect(online[0].unread).toBe(2);
    expect(online.find(f => f.id === 2)?.inBattle).toBe(true);
  });

  it('lists offline friends by name', () => {
    const { offline } = friendSections(presence, new Map());
    expect(offline.map(f => f.username)).toEqual(['Bex', 'Rook']);
    expect(offline.every(f => !f.online)).toBe(true);
  });

  it('never lists a friend twice when presence and the offline list disagree for a moment', () => {
    const { online, offline } = friendSections({ ...presence, offlineFriends: [{ id: 3, username: 'Kael' }] }, new Map());
    expect(online.some(f => f.id === 3)).toBe(true);
    expect(offline).toEqual([]);
  });
});
