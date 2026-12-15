import { describe, expect, it } from 'vitest';
import { addUnread, clearUnread, historyIsFor, sentMessageIsFor, totalUnread, unreadFromServer, UnreadChats } from './unread';

describe('unread chats', () => {
  it('counts every message, and opening the chat clears them all', () => {
    let unread: UnreadChats = new Map();
    for (let i = 0; i < 5; i++) unread = addUnread(unread, 7, 'Mira', []);
    unread = addUnread(unread, 9, 'Thorn', []);
    expect(totalUnread(unread)).toBe(6);
    expect(unread.get(7)).toEqual({ username: 'Mira', count: 5 });

    unread = clearUnread(unread, 7);
    expect(totalUnread(unread)).toBe(1);
    expect(unread.has(7)).toBe(false);
  });

  it('does not count a message for a chat that is already open', () => {
    const unread = addUnread(new Map(), 7, 'Mira', [7]);
    expect(totalUnread(unread)).toBe(0);
  });

  it('leaves the map alone when clearing a friend with nothing unread', () => {
    const unread: UnreadChats = new Map([[7, { username: 'Mira', count: 1 }]]);
    expect(clearUnread(unread, 9)).toBe(unread);
  });
});

describe('which chat a server reply belongs to', () => {
  const me = 1;
  it('takes a history only for the chat the server names', () => {
    expect(historyIsFor(7, { targetUserId: 7, messages: [] })).toBe(true);
    expect(historyIsFor(9, { targetUserId: 7, messages: [] })).toBe(false);
  });

  it('without a name, takes a history only when every message is with that friend', () => {
    const withMira = [{ sender_id: me, receiver_id: 7 }, { sender_id: 7, receiver_id: me }];
    expect(historyIsFor(7, { messages: withMira })).toBe(true);
    expect(historyIsFor(9, { messages: withMira })).toBe(false);
  });

  it('puts a sent message only in the chat with the friend it went to', () => {
    expect(sentMessageIsFor(7, { receiver_id: 7 })).toBe(true);
    expect(sentMessageIsFor(9, { receiver_id: 7 })).toBe(false);
  });
});

describe('unread counts from the server', () => {
  it('becomes the badge map, leaving out the open conversation', () => {
    const unread = unreadFromServer([
      { senderId: 7, username: 'Mira', count: 3 },
      { senderId: 9, username: 'Thorn', count: 1 },
    ], 9);
    expect(totalUnread(unread)).toBe(3);
    expect(unread.has(9)).toBe(false);
  });
});
