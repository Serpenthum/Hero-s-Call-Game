// The dice gate: a battle reply with new rolls in its log waits for its dice before it reaches the board.
//
// Every battle message that changes the game state goes through run(gameState, apply), in arrival order.
// - Nothing to roll and nothing waiting: apply() runs at once, as if the gate were not there (the Off setting
//   always takes this path).
// - Otherwise the message joins a queue. A queued message with rolls locks input, plays its dice, then applies;
//   the messages behind it wait their turn, so a turn-ended never overtakes the attack-result before it.
// flush(gameState) is for a full resync or the end of the game: everything queued applies now, in order, and the
// log in gameState counts as seen (a reconnect never replays the rolls it missed).
// The gate always opens: a safety timer applies the state even if the dice never finish (hidden tab, error).
import { getAnimSpeed } from '../../battleAnimations';
import { mergeLog, type LogEntry } from '../log';
import { playDice } from './playDice';
import { diceTimeMs, rollGroups, type DicePlayer } from './specs';
import type { RollGroup } from './types';

// The part of a game state the gate reads
export interface GatedState {
  id: string;
  log?: LogEntry[];
  players?: DicePlayer[];
}

export interface DiceGate {
  run(gameState: GatedState | null | undefined, apply: () => void): void;
  flush(gameState?: GatedState | null): void;
  clear(): void;
  busy(): boolean;
}

interface Waiting {
  apply: () => void;
  groups: RollGroup[];
  gameId: string | null;
}

const SAFETY_MS = 4000; // added to the dice's expected length before the gate opens on its own
const BUSY_CLASS = 'battle-dice-busy'; // on <body> while dice play: the battle board ignores the pointer

const lockBoard = (on: boolean) => {
  if (typeof document !== 'undefined') document.body.classList.toggle(BUSY_CLASS, on);
};

const settingNow = (): 'off' | 'fast' | 'normal' => {
  if (typeof document !== 'undefined' && document.hidden) return 'off'; // nobody is watching: no dice
  return getAnimSpeed();
};

export function createDiceGate(opts: {
  currentGameId: () => string | null | undefined; // the game on screen
  play?: (groups: RollGroup[], speed: 'fast' | 'normal') => Promise<void>;
  lock?: (on: boolean) => void;
}): DiceGate {
  const play = opts.play ?? playDice;
  const lock = opts.lock ?? lockBoard;
  // The log as this client will have it once everything accepted is applied (the same merge as the battle log)
  let seen: { gameId: string | null; log: LogEntry[] } = { gameId: null, log: [] };
  let queue: Waiting[] = [];
  let draining = false;
  let generation = 0; // flush() and clear() start a new one: a drain from before stops where it is
  let release: (() => void) | null = null; // ends the current wait early

  // The log entries this message brings that the client has not seen yet
  const freshEntries = (state: GatedState): LogEntry[] => {
    const have = seen.gameId === state.id ? seen.log : [];
    const next = mergeLog(have, state.log);
    seen = { gameId: state.id, log: next };
    if (next === have) return [];
    const appended = have.length > 0 && next.length > have.length && next[0] === have[0];
    return appended ? next.slice(have.length) : next;
  };

  const groupsFor = (state: GatedState | null | undefined): RollGroup[] => {
    if (!state || !state.id) return [];
    const fresh = freshEntries(state);
    if (fresh.length === 0 || settingNow() === 'off') return [];
    return rollGroups(fresh, state.players || []);
  };

  const safeApply = (apply: () => void) => {
    try {
      apply();
    } catch (error) {
      console.error('A battle update failed after its dice:', error);
    }
  };

  // Plays the dice, but never waits longer than they should take plus a margin
  const waitForDice = (groups: RollGroup[]) => new Promise<void>(resolve => {
    const speed = settingNow();
    if (speed === 'off') { resolve(); return; }
    const timer = window.setTimeout(resolve, diceTimeMs(groups, speed) + SAFETY_MS);
    release = resolve;
    Promise.resolve()
      .then(() => play(groups, speed))
      .catch(error => console.error('Dice failed:', error))
      .then(() => { window.clearTimeout(timer); resolve(); });
  });

  const drain = async () => {
    const mine = generation;
    draining = true;
    let rolledFor: string | null = null; // the game whose dice last played in this drain
    while (queue.length > 0) {
      const item = queue[0];
      if (item.groups.length > 0) {
        lock(true);
        await waitForDice(item.groups);
        release = null;
        if (mine !== generation) return; // flushed or cleared meanwhile: that already handled the queue
        rolledFor = item.gameId;
      }
      queue.shift();
      // Left the battle while its dice played: what was waiting for it would put it back on screen
      const left = rolledFor !== null && item.gameId === rolledFor && opts.currentGameId() !== rolledFor;
      if (!left) safeApply(item.apply);
    }
    draining = false;
    lock(false);
  };

  // Stops waiting: hands back what was queued and resets the drain
  const stop = (): Waiting[] => {
    generation++;
    const waiting = queue;
    queue = [];
    draining = false;
    if (release) { release(); release = null; }
    lock(false);
    return waiting;
  };

  return {
    run(gameState, apply) {
      const groups = groupsFor(gameState);
      if (!draining && queue.length === 0 && groups.length === 0) {
        apply();
        return;
      }
      queue.push({ apply, groups, gameId: gameState?.id ?? null });
      if (!draining) void drain();
    },
    flush(gameState) {
      stop().forEach(item => safeApply(item.apply));
      if (gameState && gameState.id) freshEntries(gameState);
    },
    clear() {
      stop();
      seen = { gameId: null, log: [] };
    },
    busy: () => draining || queue.length > 0,
  };
}
