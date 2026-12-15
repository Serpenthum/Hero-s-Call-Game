import React from 'react';
import { useFriendsOnline } from '../../lobby/useFriendsOnline';
import FriendsGlyph from '../social/FriendsGlyph';

export interface LobbyFriendsProps {
  onToggle(): void;
  isOpen: boolean;
  // Friend requests plus unread messages
  notificationCount: number;
}

const badgeText = (count: number) => (count > 9 ? '9+' : String(count));

// Friends in the lobby's top bar, with a green dot while a friend is online.
const LobbyFriendsButton: React.FC<LobbyFriendsProps> = ({ onToggle, isOpen, notificationCount }) => {
  const friendOnline = useFriendsOnline();
  const friendsLabel = [
    'Friends',
    notificationCount > 0 ? `${notificationCount} new` : null,
    friendOnline ? 'a friend is online' : null,
  ].filter(Boolean).join(', ');

  return (
    <button
      type="button"
      className={`lobby-bar-btn lobby-friends${isOpen ? ' is-open' : ''}`}
      onClick={onToggle}
      aria-label={friendsLabel}
      aria-expanded={isOpen}
      title="Friends"
    >
      <span className="lobby-bar-icon">
        <FriendsGlyph />
        {friendOnline && <span className="lobby-friends-online" aria-hidden="true" />}
      </span>
      <span className="lobby-bar-btn-label">Friends</span>
      {notificationCount > 0 && <span className="lobby-bar-badge" aria-hidden="true">{badgeText(notificationCount)}</span>}
    </button>
  );
};

export default LobbyFriendsButton;
