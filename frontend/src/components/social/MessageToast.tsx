import React from 'react';

interface MessageToastProps {
  username: string;
  text: string;
  onOpen(): void;
}

// A message that arrived while Friends was closed: a pill at the top of the screen; a tap opens that conversation.
const MessageToast: React.FC<MessageToastProps> = ({ username, text, onOpen }) => (
  <button type="button" className="friends-toast" onClick={onOpen} aria-label={`New message from ${username}`}>
    <span className="fd-av fd-av--on" aria-hidden="true">{username.charAt(0).toUpperCase()}<i className="fd-dot" /></span>
    <span className="friends-toast-text"><b>{username}:</b> {text}</span>
  </button>
);

export default MessageToast;
