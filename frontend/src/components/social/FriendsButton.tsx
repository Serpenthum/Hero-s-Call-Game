import React from 'react';
import FriendsGlyph from './FriendsGlyph';

interface FriendsButtonProps {
  onClick(): void;
  isOpen: boolean;
  // Friend requests plus unread messages
  count: number;
}

// The small round Friends button in the top-right corner of every screen but the lobby (which has its own).
const FriendsButton: React.FC<FriendsButtonProps> = ({ onClick, isOpen, count }) => (
  <button
    type="button"
    className="friends-icon"
    onClick={onClick}
    aria-label={count > 0 ? `Friends, ${count} new` : 'Friends'}
    aria-expanded={isOpen}
    title="Friends"
  >
    <FriendsGlyph />
    {count > 0 && <span className="friends-icon-badge" aria-hidden="true">{count > 9 ? '9+' : count}</span>}
  </button>
);

export default FriendsButton;
