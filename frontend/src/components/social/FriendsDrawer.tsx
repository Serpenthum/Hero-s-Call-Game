import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { FriendRequest, Message, OnlinePlayer } from '../../types';
import { socketService } from '../../socketService';
import { friendSections, type FriendRow } from '../../social/friendSections';
import { historyIsFor, sentMessageIsFor, type UnreadChats } from '../../social/unread';
import FriendsDrawerView, { type FriendStatus } from './FriendsDrawerView';

interface FriendsDrawerProps {
  currentUserId: number;
  unread: UnreadChats;
  // The open conversation; null shows the list
  chatWith: { id: number; username: string } | null;
  onOpenChat(id: number, username: string): void;
  onCloseChat(): void;
  onClose(): void;
}

interface Presence {
  onlinePlayers: OnlinePlayer[];
  friendIds: number[];
  offlineFriends: { id: number; username: string; icon?: string | null }[];
}

const NOBODY: Presence = { onlinePlayers: [], friendIds: [], offlineFriends: [] };

// Last data seen, shown at once when the drawer reopens while a fresh copy loads
let cache: { presence: Presence; requests: FriendRequest[] } | null = null;

const POLL_INTERVAL_MS = 5000;
const RATE_LIMIT_RETRY_MS = 1100;
const NOTICE_MS = 3000;

// The socket's typed event list misses some friend events, so listen through an untyped view
type Listener = (data: any) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
type LooseSocket = { on(event: string, fn: Listener): void; off(event: string, fn: Listener): void };

// One conversation's messages: its history, what the player sends and what the friend sends meanwhile.
function useConversation(targetId: number | null): Message[] {
  const [messages, setMessages] = useState<Message[]>([]);

  useEffect(() => {
    setMessages([]);
    if (targetId === null) return;
    socketService.getMessages(targetId);
    const socket = socketService.getSocket() as unknown as LooseSocket | null;
    if (!socket) return;

    // Replies for other friends' chats are left alone
    const onHistory: Listener = data => {
      if (data.success && historyIsFor(targetId, data)) setMessages(data.messages || []);
    };
    const onSent: Listener = data => {
      if (data.success && data.message && sentMessageIsFor(targetId, data.message)) setMessages(prev => [...prev, data.message]);
    };
    const onReceived: Listener = (message: Message) => {
      if (message.sender_id === targetId) setMessages(prev => [...prev, message]);
    };
    socket.on('messages-response', onHistory);
    socket.on('message-response', onSent);
    socket.on('message-received', onReceived);
    return () => {
      socket.off('messages-response', onHistory);
      socket.off('message-response', onSent);
      socket.off('message-received', onReceived);
    };
  }, [targetId]);

  return messages;
}

// The Friends drawer: slides in from the right, full height (full width on phones). It lists requests and
// friends, and turns into a conversation when Message is pressed.
const FriendsDrawer: React.FC<FriendsDrawerProps> = ({ currentUserId, unread, chatWith, onOpenChat, onCloseChat, onClose }) => {
  const [presence, setPresence] = useState<Presence>(cache?.presence ?? NOBODY);
  const [requests, setRequests] = useState<FriendRequest[]>(cache?.requests ?? []);
  const [error, setError] = useState<string | null>(null);
  const [addSent, setAddSent] = useState(false);
  const noticeTimer = useRef<number>();
  const messages = useConversation(chatWith?.id ?? null);

  // A tap outside the drawer or Escape closes it; the Friends buttons toggle it themselves, so they are left alone
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target || !target.isConnected) return;
      if (target.closest('.fd, .friends-icon, .lobby-friends')) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  // While the drawer is open, refresh presence every few seconds (skipped while the browser tab is hidden)
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') socketService.getOnlinePlayers();
    };
    const id = window.setInterval(refresh, POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  useEffect(() => {
    socketService.getOnlinePlayers();
    socketService.getFriendRequests();
    const socket = socketService.getSocket() as unknown as LooseSocket | null;
    if (!socket) return;

    const remember = (next: Partial<NonNullable<typeof cache>>) => {
      cache = { presence: cache?.presence ?? NOBODY, requests: cache?.requests ?? [], ...next };
    };
    // A failed action shows as one line; the list stays
    const notice = (text: string) => {
      setError(text);
      window.clearTimeout(noticeTimer.current);
      noticeTimer.current = window.setTimeout(() => setError(null), NOTICE_MS);
    };
    let retryTimer: number | undefined;

    const onPresence: Listener = data => {
      // Asked too soon after the last time; ask again once the server's window has passed
      if (data.rateLimited) {
        window.clearTimeout(retryTimer);
        retryTimer = window.setTimeout(() => socketService.getOnlinePlayers(), RATE_LIMIT_RETRY_MS);
        return;
      }
      if (!data.success) {
        notice(data.error || 'Failed to get friends');
        return;
      }
      const next: Presence = {
        onlinePlayers: data.onlinePlayers || [],
        friendIds: data.friendIds || [],
        offlineFriends: data.offlineFriends || [],
      };
      setPresence(next);
      remember({ presence: next });
    };
    const onRequests: Listener = data => {
      if (!data.success) return;
      setRequests(data.requests || []);
      remember({ requests: data.requests || [] });
    };
    const onRequestSent: Listener = data => {
      if (!data.success) {
        notice(data.error || 'Failed to send friend request');
        return;
      }
      setError(null);
      setAddSent(true);
      window.setTimeout(() => setAddSent(false), NOTICE_MS);
    };
    // A request that arrives while the list is open shows up in it straight away
    const onRequestReceived: Listener = () => socketService.getFriendRequests();
    // Accepting, declining and removing change both the requests and who counts as a friend
    const refreshAll = () => {
      socketService.getFriendRequests();
      socketService.getOnlinePlayers();
    };
    const onResponded: Listener = data => {
      if (data.success) refreshAll();
      else notice(data.error || 'Failed to answer the request');
    };
    const onRemoved: Listener = data => {
      if (data.success) refreshAll();
      else notice(data.error || 'Failed to remove friend');
    };
    const onSpectatable: Listener = data => {
      if (data.success && data.canSpectate && data.gameInfo) {
        socketService.spectateGame(data.gameInfo.gameId, data.gameInfo.playerId);
        // Out of the way, so the watched battle is not hidden behind the drawer
        onClose();
      } else {
        notice('That battle cannot be watched');
      }
    };
    const onStatus: Listener = ({ userId, username, online }) => {
      setPresence(prev => {
        const others = prev.onlinePlayers.filter(p => p.id !== userId);
        // The status change does not carry their picture: keep the one already known
        const icon = [...prev.onlinePlayers, ...prev.offlineFriends].find(p => p.id === userId)?.icon ?? null;
        if (online) return { ...prev, onlinePlayers: [...others, { id: userId, username, icon, isInGame: false }] };
        const friend = prev.friendIds.includes(userId) && !prev.offlineFriends.some(f => f.id === userId);
        return {
          ...prev,
          onlinePlayers: others,
          offlineFriends: friend ? [...prev.offlineFriends, { id: userId, username, icon }] : prev.offlineFriends,
        };
      });
    };
    const onMessageSent: Listener = data => {
      if (!data.success) notice(data.error || 'Failed to send message');
    };

    const events: Array<[string, Listener]> = [
      ['online-players-response', onPresence],
      ['friend-requests-response', onRequests],
      ['friend-request-response', onRequestSent],
      ['friend-request-received', onRequestReceived],
      ['friend-request-accepted', refreshAll],
      ['friend-removed', refreshAll],
      ['friend-response-result', onResponded],
      ['remove-friend-response', onRemoved],
      ['player-spectatable-result', onSpectatable],
      ['player-online-status-changed', onStatus],
      ['message-response', onMessageSent],
    ];
    events.forEach(([event, fn]) => socket.on(event, fn));
    return () => {
      events.forEach(([event, fn]) => socket.off(event, fn));
      window.clearTimeout(retryTimer);
      window.clearTimeout(noticeTimer.current);
    };
    // onClose is stable (App memoises it)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { online, offline } = useMemo(() => friendSections(presence, unread), [presence, unread]);

  const statusOf = (id: number): FriendStatus => {
    const row = online.find(f => f.id === id);
    return row ? (row.inBattle ? 'battle' : 'lobby') : 'offline';
  };
  const iconOf = (id: number) => [...online, ...offline].find(f => f.id === id)?.icon ?? null;

  return (
    <FriendsDrawerView
      currentUserId={currentUserId}
      requests={requests}
      online={online}
      offline={offline}
      error={error}
      addSent={addSent}
      chat={chatWith ? { friend: { ...chatWith, icon: iconOf(chatWith.id) }, status: statusOf(chatWith.id), messages } : null}
      onClose={onClose}
      onRespond={(requesterId, accept) => socketService.respondToFriendRequest(requesterId, accept)}
      onAddFriend={username => {
        setError(null);
        socketService.sendFriendRequest(username);
      }}
      onChallenge={(friend: FriendRow) => {
        socketService.challengeFriend(friend.id);
        onClose();
      }}
      onMessage={(friend: FriendRow) => onOpenChat(friend.id, friend.username)}
      onWatch={(friend: FriendRow) => socketService.checkPlayerSpectatable(friend.id.toString())}
      onRemove={(friend: FriendRow) => socketService.removeFriend(friend.id)}
      onBack={onCloseChat}
      onSend={text => chatWith && socketService.sendMessage(chatWith.id, text)}
    />
  );
};

export default FriendsDrawer;
