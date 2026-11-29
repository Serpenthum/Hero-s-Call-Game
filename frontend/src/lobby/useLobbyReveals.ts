import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { QuestRevealData, Reveal } from '../types';
import { getAnimSpeed } from '../battleAnimations';
import { playSound } from '../sound';
import { displayTotals, fromAbsoluteXP, orderReveals, questKey, toAbsoluteXP, type Totals } from './revealOrder';
import { ACHIEVEMENT_MS, PLAQUE_SPLIT_MS, QUEST_MS, QUEST_SOUND_MS, REVEAL_START_MS, SHARD_SOUND_MS, STILL_PLAQUE_MS, summaryTimes } from './revealTimings';

export type QuestPhase = 'glow' | 'fill' | 'stamp' | 'amounts' | 'fly';
export type PlaquePhase = 'drop' | 'stamp' | 'shards';
export type RevealPhase = QuestPhase | PlaquePhase;

interface LobbyRevealsOptions {
  reveals: Reveal[];
  live: Totals;
  onSeen(ids: number[]): void;
}

export interface LobbyReveals {
  current: { reveal: Reveal; phase: RevealPhase } | null;
  display: Totals;
  shownProgress: Record<string, number>;
  // The finished quest now playing takes the top bar up a level as it lands (its bar bursts as it flies)
  levelUp: boolean;
  skip(): void;
  still: boolean;
}

const QUEST_DONE: RevealPhase[] = ['glow', 'fill', 'stamp', 'amounts', 'fly'];
const QUEST_MOVED: RevealPhase[] = ['glow', 'fill'];
const PLAQUE: RevealPhase[] = ['drop', 'stamp', 'shards'];
const PLAQUE_STILL: RevealPhase[] = ['shards'];

const phasesOf = (reveal: Reveal, still: boolean) =>
  reveal.kind === 'quest' ? (reveal.done ? QUEST_DONE : QUEST_MOVED) : still ? PLAQUE_STILL : PLAQUE;

function phaseMs(reveal: Reveal, phase: RevealPhase, still: boolean, levelUp: boolean): number {
  if (reveal.kind === 'quest') {
    return phase === 'glow' ? QUEST_MS.glow
      : phase === 'fill' ? QUEST_MS.fill
        : phase === 'stamp' ? QUEST_MS.stamp
          : phase === 'amounts' ? QUEST_MS.hold
            // A level up takes longer to land: the bar bursts and the level's coins fly too
            : QUEST_MS.fly + (reveal.done && levelUp ? QUEST_MS.levelUp : 0);
  }
  if (reveal.kind === 'summary') {
    // The day-one plaque takes longer to read the more lines it lists
    const T = summaryTimes(reveal.lines?.length ?? 0, reveal.shards);
    return still ? T.still : phase === 'drop' ? T.drop : phase === 'stamp' ? T.stamp : T.shards;
  }
  if (still) return STILL_PLAQUE_MS;
  const split = PLAQUE_SPLIT_MS[reveal.strength];
  return phase === 'drop' ? split.drop : phase === 'stamp' ? split.stamp : ACHIEVEMENT_MS[reveal.strength] - split.drop - split.stamp;
}

// Does this finished quest's XP take the top bar up a level? `landed` is what the top bar shows once the quest has
// landed. Quest pay counts as paid last (as displayTotals and the flight have it), so this follows what the bar
// shows, never the server's totalsBefore (which has the quest paid before the battle that finished it).
export function levelsUp(reveal: QuestRevealData, landed: Totals): boolean {
  const before = fromAbsoluteXP(Math.max(0, toAbsoluteXP(landed.level, landed.xp) - reveal.reward.xp));
  return landed.level > before.level;
}

/**
 * Plays the lobby's pending reveals one after another (quests, then achievements: orderReveals), each by itself;
 * a tap skips the running one to its end. Each reveal is marked seen when it ends or is skipped, never before, so
 * one cut short by leaving plays again next visit. Until a quest's amounts land the top bar shows the totals from
 * before it. The first reveal of a run waits REVEAL_START_MS (arriving in the lobby). Animations off: quest values
 * land at once, with no wait, and a plaque shows for STILL_PLAQUE_MS and goes (the day-one plaque a little
 * longer, by its lines).
 */
export function useLobbyReveals({ reveals, live, onSeen }: LobbyRevealsOptions): LobbyReveals {
  const still = getAnimSpeed() === 'off';
  const onSeenRef = useRef(onSeen);
  onSeenRef.current = onSeen;
  // Played to the end or skipped (and marked seen), and those whose amounts have reached the top bar or Binder
  const ended = useRef(new Set<number>());
  const landed = useRef(new Set<number>());
  // The sound cues already played, so a phase entered twice (React's Strict Mode) never plays its sound twice
  const cued = useRef(new Set<string>());
  // The sounds still to come: a flying quest's (the first coin landing, the level-up burst), or a plaque's (its
  // first shard reaching the Binder)
  const soundTimers = useRef<number[]>([]);
  // A run of reveals has started: only its first reveal waits REVEAL_START_MS. Over when nothing is left to play
  // (or the Shop, the Binder or the wait after a battle holds the list back).
  const runStarted = useRef(false);
  const [, setEndedCount] = useState(0);
  const [stage, setStage] = useState<{ id: number; phase: RevealPhase } | null>(null);

  const ordered = useMemo(() => orderReveals(reveals), [reveals]);
  const pending = ordered.filter(reveal => !ended.current.has(reveal.id));
  // The running reveal keeps playing even if a newer list sorts something before it
  const next = pending.find(reveal => reveal.id === stage?.id) ?? pending[0] ?? null;
  const phase = next && stage?.id === next.id ? stage.phase : null;
  const current = next && phase ? { reveal: next, phase } : null;

  const liveRef = useRef(live);
  liveRef.current = live;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  // The top bar once these reveals have landed (and the others not landed yet still held back)
  const totalsWith = useCallback((landing: Reveal[]) => displayTotals(liveRef.current,
    pendingRef.current.filter(r => !landed.current.has(r.id) && !landing.some(l => l.id === r.id))), []);
  const levelsUpNow = useCallback((reveal: QuestRevealData) => reveal.done && levelsUp(reveal, totalsWith([reveal])), [totalsWith]);

  const cue = useCallback((key: string, sound: 'quest' | 'coin' | 'levelup') => {
    if (cued.current.has(key)) return;
    cued.current.add(key);
    playSound(sound);
  }, []);

  // The amounts reach the top bar (a quest) or the Binder (a plaque's shards). A quest's amounts count at once,
  // as its pieces start to fly (the flight counts the top bar up to them); its sounds come as the pieces arrive.
  const land = useCallback((reveal: Reveal) => {
    if (landed.current.has(reveal.id)) return;
    landed.current.add(reveal.id);
    if (reveal.kind !== 'quest' && reveal.shards > 0) cue(`${reveal.id}:coin`, 'coin');
  }, [cue]);

  const clearSoundTimers = useCallback(() => {
    soundTimers.current.forEach(timer => window.clearTimeout(timer));
    soundTimers.current = [];
  }, []);
  useEffect(() => clearSoundTimers, [clearSoundTimers]);

  const end = useCallback((reveal: Reveal) => {
    if (ended.current.has(reveal.id)) return;
    // A finished quest's sounds not played yet (a skip, or an end before they were due) play now, once
    clearSoundTimers();
    if (reveal.kind === 'quest' && reveal.done) {
      if (reveal.reward.coins > 0) cue(`${reveal.id}:coin`, 'coin');
      if (levelsUpNow(reveal)) cue(`${reveal.id}:levelup`, 'levelup');
    }
    land(reveal);
    ended.current.add(reveal.id);
    setStage(null);
    setEndedCount(n => n + 1);
    onSeenRef.current([reveal.id]);
  }, [land, cue, clearSoundTimers, levelsUpNow]);

  const enter = useCallback((reveal: Reveal, to: RevealPhase) => {
    // A quest is stamped done, or a plaque lands (with animations off it is there from the start)
    if (to === 'stamp' || (still && reveal.kind !== 'quest')) cue(`${reveal.id}:quest`, 'quest');
    // A quest's amounts land as they start to fly: the top bar shows them from here. The coin sound waits for
    // the first coin to reach the counter, the level-up sound for the XP bar's burst.
    if (to === 'fly') {
      land(reveal);
      if (reveal.kind === 'quest' && reveal.done) {
        clearSoundTimers();
        if (reveal.reward.coins > 0) {
          soundTimers.current.push(window.setTimeout(() => cue(`${reveal.id}:coin`, 'coin'), QUEST_SOUND_MS.coin));
        }
        if (levelsUpNow(reveal)) {
          soundTimers.current.push(window.setTimeout(() => cue(`${reveal.id}:levelup`, 'levelup'), QUEST_SOUND_MS.levelup));
        }
      }
    }
    // A plaque's shards: the coin sound waits for the first one to reach the Binder (a skip or the end plays it)
    if (to === 'shards' && reveal.kind !== 'quest' && !still && reveal.shards > 0) {
      clearSoundTimers();
      const firstLands = reveal.kind === 'summary'
        ? summaryTimes(reveal.lines?.length ?? 0, reveal.shards).firstLand
        : SHARD_SOUND_MS[reveal.strength];
      soundTimers.current.push(window.setTimeout(() => cue(`${reveal.id}:coin`, 'coin'), firstLands));
    }
    setStage({ id: reveal.id, phase: to });
  }, [cue, land, still, clearSoundTimers, levelsUpNow]);

  const nextRef = useRef(next);
  nextRef.current = next;
  const nextId = next?.id ?? null;

  useEffect(() => {
    const reveal = nextRef.current;
    if (!reveal) {
      runStarted.current = false;
      return;
    }
    if (phase === null) {
      if (still && reveal.kind === 'quest') {
        // Animations off: every waiting quest lands at once (quests come before all else), one of each sound
        const quests = pendingRef.current.filter((r): r is QuestRevealData => r.kind === 'quest' && !ended.current.has(r.id));
        if (quests.length === 0) return;
        if (quests.some(q => q.done)) playSound('quest');
        if (quests.some(q => q.done && q.reward.coins > 0)) playSound('coin');
        if (totalsWith(quests).level > totalsWith([]).level) playSound('levelup');
        for (const q of quests) {
          landed.current.add(q.id);
          ended.current.add(q.id);
        }
        setEndedCount(n => n + 1);
        for (const q of quests) onSeenRef.current([q.id]);
        return;
      }
      const first = phasesOf(reveal, still)[0];
      if (still || runStarted.current) {
        enter(reveal, first);
        return;
      }
      // The first reveal of a run: a moment to arrive in the lobby first
      const wait = window.setTimeout(() => {
        runStarted.current = true;
        enter(reveal, first);
      }, REVEAL_START_MS);
      return () => window.clearTimeout(wait);
    }
    const timer = window.setTimeout(() => {
      const phases = phasesOf(reveal, still);
      const at = phases.indexOf(phase);
      if (at + 1 < phases.length) enter(reveal, phases[at + 1]);
      else end(reveal);
    }, phaseMs(reveal, phase, still, reveal.kind === 'quest' && levelsUpNow(reveal)));
    return () => window.clearTimeout(timer);
  }, [nextId, phase, still, enter, end, levelsUpNow, totalsWith]);

  const currentRef = useRef(current);
  currentRef.current = current;
  const skip = useCallback(() => {
    const playing = currentRef.current;
    if (playing) end(playing.reveal);
  }, [end]);

  // The quest box shows each waiting quest's progress from before its reveal, and the new progress once its bar
  // starts to fill; a quest whose reveal has ended shows its live row.
  const shownProgress: Record<string, number> = {};
  for (const reveal of pending) {
    if (reveal.kind !== 'quest') continue;
    const filling = reveal.id === current?.reveal.id && current.phase !== 'glow';
    shownProgress[questKey(reveal.scope, reveal.questId)] = filling ? reveal.after : reveal.before;
  }

  const display = displayTotals(live, pending.filter(reveal => !landed.current.has(reveal.id)));

  const levelUp = current?.reveal.kind === 'quest' && levelsUpNow(current.reveal);

  return { current, display, shownProgress, levelUp, skip, still };
}
