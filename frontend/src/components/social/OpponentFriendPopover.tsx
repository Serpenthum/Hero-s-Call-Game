import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { socketService } from '../../socketService';
import { friendButton, isFriendName } from '../../social/friendButton';
import '../../styles/Social.css';

// The server answers a second presence request within a second with rateLimited; ask once more after that
const RATE_LIMIT_RETRY_MS = 1100;
// With no answer about who the friends are by now, offer Add friend anyway (the server refuses a friend)
const PRESENCE_WAIT_MS = 2500;
const EDGE = 8;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Listener = (data: any) => void;
type LooseSocket = { on(event: string, fn: Listener): void; off(event: string, fn: Listener): void };

interface Props {
  // The opponent's username
  name: string;
  // What was tapped (the opponent's name and picture); null while the pop-up is closed
  anchor: HTMLElement | null;
  onClose: () => void;
}

// The small pop-up beside the opponent's name in a battle: their name and Add friend. It stays mounted for
// the whole battle, so a request already sent still shows as sent when it is opened again.
const OpponentFriendPopover: React.FC<Props> = ({ name, anchor, onClose }) => {
  const [isFriend, setIsFriend] = useState<boolean | null>(null);
  const [request, setRequest] = useState<'none' | 'sent'>('none');
  const [error, setError] = useState<string | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const awaitingAnswer = useRef(false);
  const open = !!anchor;

  // Each time it opens, ask the server who the friends are
  useEffect(() => {
    if (!open) return;
    let retried = false;
    let retryTimer: number | undefined;
    const onPresence: Listener = data => {
      if (data.rateLimited) {
        if (retried) return;
        retried = true;
        retryTimer = window.setTimeout(() => socketService.getOnlinePlayers(), RATE_LIMIT_RETRY_MS);
        return;
      }
      if (data.success) setIsFriend(isFriendName(name, data));
    };
    const giveUp = window.setTimeout(() => setIsFriend(known => known ?? false), PRESENCE_WAIT_MS);
    const socket = socketService.getSocket() as unknown as LooseSocket | null;
    socket?.on('online-players-response', onPresence);
    socketService.getOnlinePlayers();
    return () => {
      socket?.off('online-players-response', onPresence);
      window.clearTimeout(retryTimer);
      window.clearTimeout(giveUp);
    };
  }, [open, name]);

  // The server's answer to Add friend (only one this pop-up asked for: the Friends drawer sends them too)
  useEffect(() => {
    if (request !== 'sent') return;
    const onAnswer: Listener = data => {
      if (!awaitingAnswer.current) return;
      awaitingAnswer.current = false;
      if (!data.success) setError(data.error || 'Request failed');
    };
    const socket = socketService.getSocket() as unknown as LooseSocket | null;
    socket?.on('friend-request-response', onAnswer);
    return () => socket?.off('friend-request-response', onAnswer);
  }, [request]);

  // A tap anywhere else, or Escape, closes it
  useEffect(() => {
    if (!anchor) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (boxRef.current?.contains(target) || anchor.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [anchor, onClose]);

  // Under the name and picture, kept inside the screen. A pop-up wider than the name plate (phones) lines up
  // with its right edge and grows to the left, away from the hero cards.
  useLayoutEffect(() => {
    if (!anchor) {
      setPlace(null);
      return;
    }
    const put = () => {
      const box = boxRef.current;
      if (!box) return;
      const at = anchor.getBoundingClientRect();
      // On phones the tapped box is as tall as the row: go by what is drawn in it
      const drawn = Array.from(anchor.children).map(child => child.getBoundingClientRect()).filter(rect => rect.height > 0);
      const bottom = drawn.length ? Math.max(...drawn.map(rect => rect.bottom)) : at.bottom;
      const wanted = box.offsetWidth > at.width ? at.right - box.offsetWidth : at.left;
      const left = Math.max(EDGE, Math.min(wanted, window.innerWidth - box.offsetWidth - EDGE));
      const top = Math.max(EDGE, Math.min(bottom + 6, window.innerHeight - box.offsetHeight - EDGE));
      setPlace({ left, top });
    };
    put();
    window.addEventListener('resize', put);
    return () => window.removeEventListener('resize', put);
  }, [anchor]);

  if (!anchor) return null;
  const button = friendButton({ isFriend, request, error });
  const add = () => {
    awaitingAnswer.current = true;
    setRequest('sent');
    socketService.sendFriendRequest(name);
  };

  return createPortal(
    <div
      ref={boxRef}
      className="fd-pop"
      role="dialog"
      aria-label={name}
      style={place ? { left: place.left, top: place.top } : { visibility: 'hidden' }}
    >
      <div className="fd-pop-name">{name}</div>
      {button.kind === 'error' ? (
        <div className="fd-pop-error" role="status">{button.label}</div>
      ) : (
        <button
          type="button"
          className={`fd-btn${button.kind === 'add' || button.kind === 'loading' ? ' fd-btn--primary' : ''}`}
          disabled={button.disabled}
          onClick={add}
        >
          {button.label}
        </button>
      )}
    </div>,
    document.body,
  );
};

export default OpponentFriendPopover;
