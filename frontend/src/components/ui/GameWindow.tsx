import React, { useEffect, useRef } from 'react';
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

// Every window on screen, in the order they opened. The last one is on top and is the only one Escape closes.
const openWindows: object[] = [];

// The one window frame of the profile, the picture chooser, Settings and How to play: a dimmed backdrop (a click
// on it closes), a walnut panel with a brass border, and a header with optional buttons left, the title in the
// middle and the X right. On a sideways phone the panel fills the screen but for 6px on each side.
// Opening moves the keyboard's focus onto the panel (which draws no ring); closing hands it back.
const GameWindow: React.FC<GameWindowProps> = ({ title, onClose, tools, className = '', children }) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const me = {};
    openWindows.push(me);
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || openWindows[openWindows.length - 1] !== me) return;
      e.preventDefault();
      closeRef.current();
    };
    document.addEventListener('keydown', onKey);

    return () => {
      document.removeEventListener('keydown', onKey);
      openWindows.splice(openWindows.indexOf(me), 1);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div className="gw-backdrop" onClick={onClose}>
      <div
        ref={panelRef}
        className={`gw-panel ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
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
};

export default GameWindow;
