// The one button in the opponent's pop-up during a battle: what it says and whether it can be pressed.

export interface FriendPresence {
  friendIds?: number[];
  onlinePlayers?: { id: number; username: string }[];
  offlineFriends?: { id: number; username: string }[];
}

// Usernames are the same name whatever their capitals
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// Is this username one of the player's friends, going by the server's presence answer?
export function isFriendName(username: string, presence: FriendPresence): boolean {
  if ((presence.offlineFriends ?? []).some(friend => sameName(friend.username, username))) return true;
  const friendIds = presence.friendIds ?? [];
  return (presence.onlinePlayers ?? []).some(player => sameName(player.username, username) && friendIds.includes(player.id));
}

export interface FriendButtonInput {
  // null until the server has said who the player's friends are
  isFriend: boolean | null;
  // none: not asked; sent: Add friend was pressed (the server has answered yes, or not answered yet)
  request: 'none' | 'sent';
  // The server's refusal of the request
  error: string | null;
}

export type FriendButton =
  | { kind: 'loading' | 'add' | 'sent' | 'friends'; label: string; disabled: boolean }
  | { kind: 'error'; label: string };

export function friendButton({ isFriend, request, error }: FriendButtonInput): FriendButton {
  // "Already friends" is no failure: it is the Friends state the list had not told us yet
  if (isFriend || (error && /already friends/i.test(error))) return { kind: 'friends', label: 'Friends', disabled: true };
  if (error) return { kind: 'error', label: error };
  if (request === 'sent') return { kind: 'sent', label: 'Request sent', disabled: true };
  if (isFriend === null) return { kind: 'loading', label: 'Add friend', disabled: true };
  return { kind: 'add', label: 'Add friend', disabled: false };
}
