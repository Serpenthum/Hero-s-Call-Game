import { useCallback, useEffect, useRef, useState } from 'react';
import { socketService } from '../socketService';
import type { SurvivalBattleXP, SurvivalPackCard, SurvivalRunState, SurvivalSettlement, SurvivalStateUpdate } from '../types';

export type SurvivalState = SurvivalRunState;
export type PackCard = SurvivalPackCard;

// A battle's result, waiting for the screen to play it. before: the state the screen showed when it came (so the
// animation plays from it); after: the state the server sent. A tie has before equal to after.
export interface SurvivalResult {
  type: 'win' | 'loss' | 'tie';
  before: SurvivalState;
  after: SurvivalState;
  xp?: SurvivalBattleXP;
  runEnded: boolean;
  settlement?: SurvivalSettlement;
}

export interface SurvivalRun {
  state: SurvivalState | null;
  pending: SurvivalResult | null;
  packReveal: PackCard[];
  start(): void;
  startError: string | null;
  abandon(): void;
  ackResult(): void;
  ackPacks(): void;
}

// The player's Survival run. The only place on the site that listens to the run's socket events: it asks for the
// run when it mounts (and when the player or socket changes), holds each battle result until the screen has played
// it (ackResult), and holds unopened special packs until they are opened (ackPacks tells the server).
export function useSurvivalRun(user: { id: number } | null | undefined): SurvivalRun {
  const [state, setState] = useState<SurvivalState | null>(null);
  const [pending, setPending] = useState<SurvivalResult | null>(null);
  const [packReveal, setPackReveal] = useState<PackCard[]>([]);
  const [startError, setStartError] = useState<string | null>(null);
  // The state the screen is showing, read inside the listeners
  const shown = useRef<SurvivalState | null>(null);

  // Follow the current socket object (the app may create it after this mounts, or replace one the server closed)
  const [socket, setSocket] = useState(() => socketService.getSocket());
  useEffect(() => {
    setSocket(socketService.getSocket());
    return socketService.onSocketChange(setSocket);
  }, []);

  const userId = user?.id;
  // Another player signed in on this tab: nothing of the last player's run may show or play
  const [runOwner, setRunOwner] = useState(userId);
  if (runOwner !== userId) {
    setRunOwner(userId);
    setState(null);
    setPending(null);
    setPackReveal([]);
    setStartError(null);
  }
  useEffect(() => {
    shown.current = null;
  }, [userId]);

  useEffect(() => {
    if (!socket || userId === undefined) return;

    const show = (next: SurvivalState) => {
      shown.current = next;
      setState(next);
    };
    const onResponse = (data: { state: SurvivalRunState; packReveal: SurvivalPackCard[] }) => {
      show(data.state);
      setPackReveal(data.packReveal || []);
    };
    const onUpdate = (data: SurvivalStateUpdate) => {
      const packs = data.settlement?.packs;
      // After any openings not played yet: none is lost
      if (packs && packs.length > 0) setPackReveal(prev => [...prev, ...packs]);
      if (data.stale) {
        // A result for an older run's seat counted for nothing: no banner, only the run as it is now
      } else if (data.type === 'win' || data.type === 'loss' || data.type === 'tie') {
        const before = shown.current ?? data.state;
        setPending({ type: data.type, before, after: data.state, xp: data.xp, runEnded: data.runEnded, settlement: data.settlement });
      } else {
        // 'start' or 'reset' (abandon): nothing to play
        setPending(null);
        if (data.type === 'start') setStartError(null);
      }
      show(data.state);
    };
    const onStartFailed = (data: { message: string }) => setStartError(data.message);

    socket.on('survival-state-response', onResponse);
    socket.on('survival-state-update', onUpdate);
    socket.on('survival-start-failed', onStartFailed);
    socketService.getSurvivalState();
    return () => {
      socket.off('survival-state-response', onResponse);
      socket.off('survival-state-update', onUpdate);
      socket.off('survival-start-failed', onStartFailed);
    };
  }, [socket, userId]);

  const start = useCallback(() => {
    setStartError(null);
    socketService.startSurvivalRun();
  }, []);
  const abandon = useCallback(() => socketService.resetSurvivalState(), []);
  const ackResult = useCallback(() => setPending(null), []);
  const ackPacks = useCallback(() => {
    socketService.markSurvivalPacksSeen();
    setPackReveal([]);
  }, []);

  return { state, pending, packReveal, start, startError, abandon, ackResult, ackPacks };
}
