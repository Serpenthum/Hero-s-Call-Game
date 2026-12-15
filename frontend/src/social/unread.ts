import type { Message } from '../types';

// Unread messages per friend: who sent them and how many have not been read yet.
export type UnreadChats = Map<number, { username: string; count: number }>;

// A message arrived from senderId. A chat already open with them reads it at once, so it is not unread.
export function addUnread(unread: UnreadChats, senderId: number, username: string, openChatIds: number[]): UnreadChats {
  if (openChatIds.includes(senderId)) return unread;
  const next = new Map(unread);
  const prev = next.get(senderId);
  next.set(senderId, { username: prev?.username ?? username, count: (prev?.count ?? 0) + 1 });
  return next;
}

// Opening a chat reads every message from that friend.
export function clearUnread(unread: UnreadChats, userId: number): UnreadChats {
  if (!unread.has(userId)) return unread;
  const next = new Map(unread);
  next.delete(userId);
  return next;
}

export function totalUnread(unread: UnreadChats): number {
  let total = 0;
  unread.forEach(entry => { total += entry.count; });
  return total;
}

const involves = (message: Pick<Message, 'sender_id' | 'receiver_id'>, userId: number) =>
  message.sender_id === userId || message.receiver_id === userId;

// A chat history from the server belongs to the chat with targetUserId. The server names the chat; an
// older server that does not is trusted only when every message is between the player and that friend.
export function historyIsFor(
  targetUserId: number,
  data: { targetUserId?: number; messages?: Pick<Message, 'sender_id' | 'receiver_id'>[] },
): boolean {
  if (typeof data.targetUserId === 'number') return data.targetUserId === targetUserId;
  return (data.messages || []).every(m => involves(m, targetUserId));
}

// The player's own sent message belongs only in the chat with the friend it went to.
export function sentMessageIsFor(targetUserId: number, message: Pick<Message, 'receiver_id'>): boolean {
  return message.receiver_id === targetUserId;
}

// The server's unread counts (asked for at sign-in) as the badge's map; the conversation already open is read.
export function unreadFromServer(
  list: { senderId: number; username: string; count: number }[],
  openChatId: number | null,
): UnreadChats {
  const unread: UnreadChats = new Map();
  for (const { senderId, username, count } of list) {
    if (senderId !== openChatId && count > 0) unread.set(senderId, { username, count });
  }
  return unread;
}
