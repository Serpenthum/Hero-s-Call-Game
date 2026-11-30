import React from 'react';
import CloseButton from '../CloseButton';
import '../../styles/GameWindow.css';

interface GameWindowProps {
  // Shown in the header and read out as the dialog's name
  title: string;
  onClose(): void;
  // Buttons for the header's top left; give each the class "gw-tool"
  tools?: React.ReactNode;
  // Goes on the panel. The window's own class sets its size there with --gw-w and --gw-h.
  className?: string;
  children: React.ReactNode;
}

// The one window frame of the profile, the picture chooser, Settings and How to play: a dimmed backdrop (a click
// on it closes), a walnut panel with a brass border, and a header with optional buttons left, the title in the
// middle and the X right. On a sideways phone the panel fills the screen but for 6px on each side.
const GameWindow: React.FC<GameWindowProps> = ({ title, onClose, tools, className = '', children }) => (
  <div className="gw-backdrop" onClick={onClose}>
    <div
      className={`gw-panel ${className}`.trim()}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={e => e.stopPropagation()}
    >
      <div className="gw-head">
        <div className="gw-tools">{tools}</div>
        <h2 className="gw-title">{title}</h2>
        <div className="gw-close"><CloseButton onClick={onClose} /></div>
      </div>
      <div className="gw-body">{children}</div>
    </div>
  </div>
);

export default GameWindow;
