// The dice gate: a battle reply with new rolls in its log waits for its dice before it reaches the board.
//
// Every battle message that changes the game state goes through run(gameState, step), in arrival order.
// step.event plays the reply's battle event (animations, sounds); step.state puts a game state on the board.
// - Nothing to roll, nothing waiting, and not the end of the battle: both run at once, as if the gate were not
//   there (the Off setting takes this path for everything but the final blow).
// - Otherwise the message joins a queue. A queued message with rolls locks input, plays its dice, then applies;
//   the messages behind it wait their turn, so a turn-ended never overtakes the attack-result before it.
// - The reply that ends the battle first goes on the board as if the battle went on (the fallen hero at 0 HP, its
//   fall playing); once every flying number has landed and END_HOLD_MS more has passed, the finished game (and with
//   it the result screen) follows.
// rush() makes the dice of the current drain finish in a fraction of their time (a press on Attack, an ability or
// End turn). An action reply with rolls that arrives while dice still play rushes them on its own, unless keepUp()
// says no (the tutorial). A reply without rolls (a turn-ended) never does.
// quick() (the Quick dice switch) rushes every drain from its first dice on, as if pressed at once; quickChanged()
// rushes the dice rolling now when it turns on (turning it off counts from the next drain).
// idle() and onIdle() tell when everything queued is on the board.
// flush(gameState) is for a full resync or a surrender/forfeit: everything queued applies now, in order, and
// the log in gameState counts as seen (a reconnect never replays the rolls it missed).
// The gate always opens: a safety timer applies the state even if the dice never finish (hidden tab, error).
import { getAnimSpeed, speedFactor } from '../../battleAnimations';
import { resetFlights, whenAllLanded } from '../hpImpact';
import { mergeLog, type LogEntry } from '../log';
import { playDice, setDiceRush } from './playDice';
import { diceTimeMs, rollGroups, type DicePlayer } from './specs';
import type { RollGroup } from './types';

// The part of a game state the gate reads
export interface GatedState {
  id: string;
  log?: LogEntry[];
  players?: DicePlayer[];
  phase?: string;
  winner?: string | null;
  mode?: string; // 'tutorial', 'draft', ...: read by App's quick()
}

export interface GateStep<S> {
  // the reply's battle event: lunge, shake, floating numbers, sounds; rushed when its drain was rushed
  event?: (pace: { rushed: boolean }) => void;
  // the log entries this reply brought that the client had not seen, told at once on run() (before any dice)
  fresh?: (entries: LogEntry[]) => void;
  state: (gameState: S) => void; // puts this game state on the board
  action?: boolean; // an attack-result or ability-result: may rush dice still playing (keep-up)
}

export interface DiceGate {
  run<S extends GatedState>(gameState: S | null | undefined, step: GateStep<S>): void;
  flush(gameState?: GatedState | null): void;
  clear(): void;
  busy(): boolean;
  rush(): void; // the dice of the current drain finish fast; nothing happens when nothing is draining
  quickChanged(): void; // the Quick dice switch changed: on, the dice rolling now are rushed
  idle(): Promise<void>; // resolves when nothing waits (at once if nothing does)
  onIdle(listener: () => void): () => void; // called after the last state of a drain is applied
}

interface Waiting {
  step: GateStep<GatedState>;
  gameState: GatedState | null | undefined;
  groups: RollGroup[];
  ending: boolean; // the reply that ends the battle
  shown: boolean; // its event and the not-yet-ended state are on the board; the finished state is still to come
  gameId: string | null;
}

const SAFETY_MS = 4000; // added to the dice's expected length before the gate opens on its own
// How long the finished battle waits after the final blow's numbers have landed (the landing waits at most
// LAND_MAX_MS): the fall that starts at the landing, with a little to spare. Scaled by the Fast factor; Off still
// shows the hero at 0 HP for a moment.
const END_HOLD_MS = 1000;
const END_HOLD_OFF_MS = 600;
const LAND_MAX_MS = 3000; // the longest the final blow waits for its flying numbers
const BUSY_CLASS = 'battle-dice-busy'; // on <body> while dice play: the battle board ignores the pointer

const lockBoard = (on: boolean) => {
  if (typeof document !== 'undefined') document.body.classList.toggle(BUSY_CLASS, on);
};

const settingNow = (): 'off' | 'fast' | 'normal' => {
  if (typeof document !== 'undefined' && document.hidden) return 'off'; // nobody is watching: no dice
  return getAnimSpeed();
};

const isEnded = (state: GatedState) => state.phase === 'ended' || !!state.winner;
// The final state as it looks a moment before the battle is called: the same board, nobody has won yet
const stillPlaying = <S extends GatedState>(state: S): S => ({ ...state, phase: 'battle', winner: null });

export function createDiceGate(opts: {
  currentGameId: () => string | null | undefined; // the game on screen
  play?: (groups: RollGroup[], speed: 'fast' | 'normal') => Promise<void>;
  lock?: (on: boolean) => void;
  keepUp?: () => boolean; // may an action reply rush the dice before it (false in the tutorial)
  hurry?: (on: boolean) => void; // makes the dice playing now and later fast, or normal again
  landed?: (maxMs: number) => Promise<void>; // every flying number has landed, or maxMs passed
  // Quick dice: every drain is rushed from its first dice. Called with the game state whose dice are about to play
  // (or playing), so App can say no for a tutorial reply before that game is drawn.
  quick?: (gameState: GatedState | null | undefined) => boolean;
}): DiceGate {
  const play = opts.play ?? playDice;
  const lock = opts.lock ?? lockBoard;
  const keepUp = opts.keepUp ?? (() => true);
  const hurry = opts.hurry ?? setDiceRush;
  const landed = opts.landed ?? whenAllLanded;
  const quick = opts.quick ?? (() => false);
  // The log as this client will have it once everything accepted is applied (the same merge as the battle log),
  // and whether that game is over
  let seen: { gameId: string | null; log: LogEntry[]; ended: boolean } = { gameId: null, log: [], ended: false };
  let queue: Waiting[] = [];
  let draining = false;
  let generation = 0; // flush() and clear() start a new one: a drain from before stops where it is
  let release: (() => void) | null = null; // ends the current wait early
  let rolling = false; // the current drain is waiting for dice
  let rushed = false; // the current drain was rushed
  let idleWaiters: Array<() => void> = [];
  const idleListeners = new Set<() => void>();

  // Takes a state in: the log entries it brings that the client has not seen yet, and whether it ends the battle
  const accept = (state: GatedState): { fresh: LogEntry[]; ending: boolean } => {
    const same = seen.gameId === state.id;
    const have = same ? seen.log : [];
    const next = mergeLog(have, state.log);
    // Only a battle this client watched going on ends on screen; one it first sees finished just shows
    const ending = same && !seen.ended && isEnded(state);
    seen = { gameId: state.id, log: next, ended: (same && seen.ended) || isEnded(state) };
    if (next === have) return { fresh: [], ending };
    const appended = have.length > 0 && next.length > have.length && next[0] === have[0];
    return { fresh: appended ? next.slice(have.length) : next, ending };
  };

  const safely = (what: () => void) => {
    try {
      what();
    } catch (error) {
      console.error('A battle update failed after its dice:', error);
    }
  };

  // Ends a wait early when flush() or clear() comes; a safety timer bounds it
  const waitAtMost = (ms: number, work: Promise<void> | null) => new Promise<void>(resolve => {
    const timer = window.setTimeout(resolve, ms);
    release = resolve;
    work?.catch(error => console.error('Dice failed:', error)).then(() => { window.clearTimeout(timer); resolve(); });
  });

  // Plays the dice, but never waits longer than they should take plus a margin
  const waitForDice = (groups: RollGroup[]) => {
    const speed = settingNow();
    if (speed === 'off') return Promise.resolve();
    return waitAtMost(diceTimeMs(groups, speed) + SAFETY_MS, Promise.resolve().then(() => play(groups, speed)));
  };

  const endHoldMs = () => {
    const speed = settingNow();
    return speed === 'off' ? END_HOLD_OFF_MS : END_HOLD_MS * speedFactor(speed);
  };

  const drain = async () => {
    const mine = generation;
    draining = true;
    let rolledFor: string | null = null; // the game whose dice last played in this drain
    while (queue.length > 0) {
      const item = queue[0];
      if (item.groups.length > 0) {
        lock(true);
        rolling = true;
        if (quick(item.gameState)) rush(); // before the dice start, so they are rushed from their first frame
        await waitForDice(item.groups);
        release = null;
        if (mine !== generation) return; // flushed or cleared meanwhile: that already handled the queue
        rolling = false;
        rolledFor = item.gameId;
      }
      // Left the battle while its dice played: what was waiting for it would put it back on screen
      const left = rolledFor !== null && item.gameId === rolledFor && opts.currentGameId() !== rolledFor;
      if (left) { queue.shift(); continue; }
      if (item.ending && item.gameState) {
        // The final blow plays out on a board that has not ended yet, input still locked
        lock(true);
        const finalState = item.gameState;
        safely(() => { item.step.event?.({ rushed }); item.step.state(stillPlaying(finalState)); });
        item.shown = true;
        // The hero falls when the number lands: the hold starts from there
        await waitAtMost(LAND_MAX_MS, Promise.resolve().then(() => landed(LAND_MAX_MS)));
        release = null;
        if (mine !== generation) return;
        await waitAtMost(endHoldMs(), null);
        release = null;
        if (mine !== generation) return;
        queue.shift();
        if (opts.currentGameId() === item.gameId) safely(() => item.step.state(finalState));
        continue;
      }
      queue.shift();
      safely(() => { item.step.event?.({ rushed }); item.step.state(item.gameState as GatedState); });
    }
    draining = false;
    if (rushed) hurry(false);
    rushed = false;
    lock(false);
    wakeIdle();
    idleListeners.forEach(listener => safely(listener));
  };

  const wakeIdle = () => {
    const waiters = idleWaiters;
    idleWaiters = [];
    waiters.forEach(resolve => resolve());
  };

  // Idempotent: a second rush in the same drain changes nothing; the drain's end (or stop) undoes it
  const rush = () => {
    if (!draining || rushed) return;
    rushed = true;
    hurry(true);
  };

  // Stops waiting: hands back what was queued and resets the drain
  const stop = (): Waiting[] => {
    generation++;
    const waiting = queue;
    queue = [];
    draining = false;
    rolling = false;
    if (release) { release(); release = null; }
    if (rushed) hurry(false);
    rushed = false;
    lock(false);
    resetFlights(); // numbers still in the air: their cards go straight to their health
    wakeIdle();
    return waiting;
  };

  return {
    run(gameState, step) {
      const taken = gameState && gameState.id ? accept(gameState) : { fresh: [], ending: false };
      const groups = taken.fresh.length > 0 && settingNow() !== 'off' ? rollGroups(taken.fresh, gameState?.players || []) : [];
      const gated = step as GateStep<GatedState>;
      if (taken.fresh.length > 0) safely(() => gated.fresh?.(taken.fresh));
      if (!draining && queue.length === 0 && groups.length === 0 && !taken.ending) {
        gated.event?.({ rushed: false });
        gated.state(gameState as GatedState);
        return;
      }
      queue.push({ step: gated, gameState, groups, ending: taken.ending, shown: false, gameId: gameState?.id ?? null });
      // Keep up: an action with its own dice behind dice still playing hurries them along
      if (gated.action && groups.length > 0 && draining && rolling && keepUp()) rush();
      if (!draining) void drain();
    },
    flush(gameState) {
      stop().forEach(item => safely(() => {
        // A final blow already on the board only needs its finished state
        if (!item.shown) item.step.event?.({ rushed: false });
        item.step.state(item.gameState as GatedState);
      }));
      if (gameState && gameState.id) accept(gameState);
    },
    clear() {
      stop();
      seen = { gameId: null, log: [], ended: false };
    },
    busy: () => draining || queue.length > 0,
    rush,
    quickChanged() {
      if (rolling && quick(queue[0]?.gameState)) rush(); // queue[0]: the item whose dice play now
    },
    idle: () => (draining || queue.length > 0 ? new Promise<void>(resolve => { idleWaiters.push(resolve); }) : Promise.resolve()),
    onIdle(listener) {
      idleListeners.add(listener);
      return () => { idleListeners.delete(listener); };
    },
  };
}
