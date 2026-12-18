import React from 'react';
import FriendAvatar from './FriendAvatar';

interface MessageToastProps {
  username: string;
  icon?: string | null;
  text: string;
  onOpen(): void;
}

// A message that arrived while Friends was closed: a pill at the top of the screen; a tap opens that conversation.
const MessageToast: React.FC<MessageToastProps> = ({ username, icon, text, onOpen }) => (
  <button type="button" className="friends-toast" onClick={onOpen} aria-label={`New message from ${username}`}>
    <FriendAvatar name={username} icon={icon} online />
    <span className="friends-toast-text"><b>{username}:</b> {text}</span>
  </button>
);

export default MessageToast;
