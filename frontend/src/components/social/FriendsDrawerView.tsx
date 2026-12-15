import React, { useEffect, useRef, useState } from 'react';
import type { FriendRequest, Message } from '../../types';
import type { FriendRow } from '../../social/friendSections';
import { timeLabel, withDayBreaks } from '../../social/chatTime';
import Icon from '../ui/Icon';

const QUICK_MESSAGES = ['Good game', 'Nice roll!', 'One more?'];
const MAX_MESSAGE = 500;

export type FriendStatus = 'lobby' | 'battle' | 'offline';

export interface DrawerChat {
  friend: { id: number; username: string };
  status: FriendStatus;
  messages: Message[];
}

export interface FriendsDrawerViewProps {
  currentUserId: number;
  requests: FriendRequest[];
  online: FriendRow[];
  offline: FriendRow[];
  // The one line under the list when an action failed
  error: string | null;
  // The Add friend request just went out: Send reads "Sent" for a moment
  addSent: boolean;
  // The open conversation; null shows the list
  chat: DrawerChat | null;
  // A row to start opened (the sample screens)
  initialOpenRow?: number | null;
  onClose(): void;
  onRespond(requesterId: number, accept: boolean): void;
  onAddFriend(username: string): void;
  onChallenge(friend: FriendRow): void;
  onMessage(friend: FriendRow): void;
  onWatch(friend: FriendRow): void;
  onRemove(friend: FriendRow): void;
  onBack(): void;
  onSend(text: string): void;
}

const Avatar: React.FC<{ name: string; online?: boolean }> = ({ name, online }) => (
  <span className={`fd-av${online ? ' fd-av--on' : ''}`} aria-hidden="true">
    {name.charAt(0).toUpperCase()}
    {online && <i className="fd-dot" />}
  </span>
);

const STATUS_LABEL: Record<FriendStatus, string> = { lobby: 'In lobby', battle: 'In battle', offline: 'Offline' };
const StatusChip: React.FC<{ status: FriendStatus }> = ({ status }) => (
  <span className={`fd-chip fd-chip--${status}`}>{STATUS_LABEL[status]}</span>
);

const Section: React.FC<{ title: string; count: number }> = ({ title, count }) => (
  <h3 className="fd-sec">{title}<span>{count}</span></h3>
);

const Conversation: React.FC<Pick<FriendsDrawerViewProps, 'currentUserId' | 'onBack' | 'onClose' | 'onSend'> & { chat: DrawerChat }> = ({
  chat, currentUserId, onBack, onClose, onSend,
}) => {
  const [text, setText] = useState('');
  const scroller = useRef<HTMLDivElement>(null);

  // The newest message stays in view
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat.messages]);

  const send = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    onSend(trimmed);
    setText('');
  };

  return (
    <>
      <div className="fd-head">
        <button type="button" className="fd-ib fd-back" onClick={onBack} aria-label="Back to friends"><Icon name="back" size={20} /></button>
        <Avatar name={chat.friend.username} online={chat.status !== 'offline'} />
        <h2 className="fd-title fd-title--name">{chat.friend.username}</h2>
        <StatusChip status={chat.status} />
        <span className="fd-grow" />
        <button type="button" className="fd-ib" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button>
      </div>
      <div className="fd-msgs" ref={scroller}>
        {withDayBreaks(chat.messages).map(({ day, message }) => (
          <React.Fragment key={message.id}>
            {day && <div className="fd-day">{day}</div>}
            <div className={`fd-m${message.sender_id === currentUserId ? ' fd-m--me' : ''}`}>
              {message.message}
              <span className="fd-time">{timeLabel(message.created_at)}</span>
            </div>
          </React.Fragment>
        ))}
      </div>
      <div className="fd-quick">
        {QUICK_MESSAGES.map(quick => (
          <button key={quick} type="button" className="fd-q" onClick={() => onSend(quick)}>{quick}</button>
        ))}
      </div>
      <form className="fd-form fd-send" onSubmit={send}>
        <input
          className="fd-in"
          type="text"
          value={text}
          onChange={e => setText(e.target.value)}
          maxLength={MAX_MESSAGE}
          aria-label={`Message ${chat.friend.username}`}
          placeholder="Message"
          autoComplete="off"
        />
        <button type="submit" className="fd-btn fd-btn--primary" disabled={!text.trim()}>Send</button>
      </form>
    </>
  );
};

// The Friends drawer as drawn: the list (requests, online, offline, add friend) or one conversation.
// It holds no server calls, so the sample screens can show it with made-up friends.
const FriendsDrawerView: React.FC<FriendsDrawerViewProps> = (props) => {
  const { requests, online, offline, error, addSent, chat, onClose, onRespond, onAddFriend, onChallenge, onMessage, onWatch, onRemove } = props;
  const [openRow, setOpenRow] = useState<number | null>(props.initialOpenRow ?? null);
  const [addName, setAddName] = useState('');

  // The name field empties once the request has gone out
  useEffect(() => {
    if (addSent) setAddName('');
  }, [addSent]);

  const submitAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const name = addName.trim();
    if (name) onAddFriend(name);
  };

  const act = (run: (friend: FriendRow) => void, friend: FriendRow) => () => {
    setOpenRow(null);
    run(friend);
  };

  const friendRow = (friend: FriendRow) => {
    const open = openRow === friend.id;
    return (
      <React.Fragment key={friend.id}>
        <div className={`fd-row${open ? ' fd-row--open' : ''}${friend.online ? '' : ' fd-row--off'}`}>
          <button type="button" className="fd-rb" aria-expanded={open} onClick={() => setOpenRow(open ? null : friend.id)}>
            <Avatar name={friend.username} online={friend.online} />
            <span className="fd-nm">{friend.username}</span>
            {friend.online && <StatusChip status={friend.inBattle ? 'battle' : 'lobby'} />}
            {friend.unread > 0 && <span className="fd-un" aria-label={`${friend.unread} unread`}>{friend.unread > 9 ? '9+' : friend.unread}</span>}
          </button>
          {friend.inBattle && !open && <button type="button" className="fd-btn" onClick={act(onWatch, friend)}>Watch</button>}
        </div>
        {open && (
          <div className="fd-acts">
            <button type="button" className="fd-btn" disabled={!friend.online || friend.inBattle} onClick={act(onChallenge, friend)}>Challenge</button>
            <button type="button" className="fd-btn" onClick={act(onMessage, friend)}>Message</button>
            {friend.inBattle && <button type="button" className="fd-btn" onClick={act(onWatch, friend)}>Watch</button>}
            <button type="button" className="fd-btn fd-btn--danger" onClick={act(onRemove, friend)}>Remove</button>
          </div>
        )}
      </React.Fragment>
    );
  };

  return (
    <>
      <div className="fd-scrim" />
      <aside className={`fd${chat ? ' fd--chat' : ''}`} aria-label={chat ? `Conversation with ${chat.friend.username}` : 'Friends'}>
        {chat ? <Conversation {...props} chat={chat} /> : (
          <>
            <div className="fd-head">
              <h2 className="fd-title">Friends</h2>
              <button type="button" className="fd-ib" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button>
            </div>
            <div className="fd-body">
              <div className="fd-col">
                {requests.length > 0 && (
                  <>
                    <Section title="Requests" count={requests.length} />
                    {requests.map(request => (
                      <div key={request.id} className="fd-row">
                        <Avatar name={request.username} />
                        <span className="fd-nm fd-grow">{request.username}</span>
                        <button type="button" className="fd-btn fd-btn--ok fd-btn--sq" aria-label={`Accept ${request.username}`} onClick={() => onRespond(request.id, true)}>
                          <Icon name="check" size={20} />
                        </button>
                        <button type="button" className="fd-btn fd-btn--danger fd-btn--sq" aria-label={`Decline ${request.username}`} onClick={() => onRespond(request.id, false)}>
                          <Icon name="close" size={20} />
                        </button>
                      </div>
                    ))}
                  </>
                )}
                <Section title="Online" count={online.length} />
                {online.map(friendRow)}
              </div>
              <div className="fd-col fd-col--end">
                <Section title="Offline" count={offline.length} />
                {offline.map(friendRow)}
                <div className="fd-foot">
                  {error && <div className="fd-error" role="alert">{error}</div>}
                  <form className="fd-add" onSubmit={submitAdd}>
                    <label htmlFor="fd-add-name">Add friend</label>
                    <div className="fd-form">
                      <input
                        id="fd-add-name"
                        className="fd-in"
                        type="text"
                        value={addName}
                        onChange={e => setAddName(e.target.value)}
                        placeholder="Player name"
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                      />
                      <button type="submit" className="fd-btn fd-btn--primary" disabled={!addName.trim()}>{addSent ? 'Sent' : 'Send'}</button>
                    </div>
                  </form>
                </div>
              </div>
            </div>
          </>
        )}
      </aside>
    </>
  );
};

export default FriendsDrawerView;
