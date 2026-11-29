// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sound = vi.hoisted(() => ({ playSound: vi.fn() }));
vi.mock('../sound', async importOriginal => ({ ...(await importOriginal<typeof import('../sound')>()), playSound: sound.playSound }));
const motion = vi.hoisted(() => ({ speed: 'normal' as 'off' | 'fast' | 'normal' }));
vi.mock('../battleAnimations', async importOriginal => ({
  ...(await importOriginal<typeof import('../battleAnimations')>()),
  getAnimSpeed: () => motion.speed,
}));
// For the lobby test: no server, no network
const socket = vi.hoisted(() => ({ getQuests: vi.fn(), getReveals: vi.fn(), markRevealsSeen: vi.fn() }));
vi.mock('../socketService', () => ({ socketService: socket }));
vi.mock('../config', () => ({ default: { IMAGE_BASE_URL: 'http://img.test', API_BASE_URL: '', SOCKET_URL: '' } }));

import { useLobbyReveals, type LobbyReveals } from './useLobbyReveals';
import {
  ACHIEVEMENT_MS, PLAQUE_SPLIT_MS, QUEST_MS, QUEST_SOUND_MS, REVEALS_WAIT_MS, REVEAL_START_MS, SHARD_SOUND_MS, STILL_PLAQUE_MS,
  summaryTimes,
} from './revealTimings';
import GameLobby from '../components/GameLobby';
import type { AchievementStrength, QuestRevealData, QuestView, Reveal } from '../types';
import { cleanup, click, render, settle, stubBrowserApis } from '../testing/dom';

type Totals = { coins: number; level: number; xp: number };

// Live totals after the quest below paid: it took the player from level 1 (20 XP) to level 2 (10 XP), with
// 10 coins for the quest and 20 for the level
const LIVE: Totals = { coins: 100, level: 2, xp: 10 };
const BEFORE: Totals = { coins: 70, level: 1, xp: 20 };

const questDone = (id: number): Reveal => ({
  id, kind: 'quest', questId: 'd_win2', scope: 'daily', text: 'Win 2 battles', target: 2, before: 1, after: 2, done: true,
  reward: { coins: 10, xp: 15 }, totalsBefore: { ...BEFORE },
});
const questMoved = (id: number): Reveal => ({
  id, kind: 'quest', questId: 'd_play3', scope: 'daily', text: 'Play 3 battles', target: 3, before: 1, after: 2, done: false,
  reward: { coins: 10, xp: 15 }, totalsBefore: { ...BEFORE },
});
const plaque = (id: number, strength: AchievementStrength): Reveal => ({
  id, kind: 'achievement', achievementId: `a_${id}`, tab: strength === 'normal' ? 'general' : 'rare', text: 'Win battles',
  strength, step: strength === 'normal' ? 1 : null, stepTarget: strength === 'normal' ? 10 : null, shards: 10,
  totalsBefore: { shards: 0 },
});

// The hook in a bare component; `hook` is what it returned on the last render
let hook: LobbyReveals;
const Harness = (props: { reveals: Reveal[]; live: Totals; onSeen(ids: number[]): void }) => {
  hook = useLobbyReveals(props);
  return null;
};
// Moves the clock on by exactly one phase's time (the next phase's timer starts when this act ends)
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
// The first reveal of a run waits REVEAL_START_MS (none with animations off): past it, so it is playing
const arrive = () => { if (motion.speed !== 'off') advance(REVEAL_START_MS); };
const mount = (reveals: Reveal[], onSeen = vi.fn(), live: Totals = LIVE, arrived = true) => {
  render(createElement(Harness, { reveals, live, onSeen }));
  if (arrived) arrive();
  return onSeen;
};
// Moves the clock on in small steps, so phase after phase can play within it
const play = (ms: number) => {
  for (let t = 0; t < ms; t += 10) advance(Math.min(10, ms - t));
};
const playing = () => hook.current && { id: hook.current.reveal.id, phase: hook.current.phase };
// questDone crosses a level, so its flight is the longer one (the bar bursts and the level's coins fly too)
const FLY_MS = QUEST_MS.fly + QUEST_MS.levelUp;
const DONE_MS = QUEST_MS.glow + QUEST_MS.fill + QUEST_MS.stamp + QUEST_MS.hold + FLY_MS;

describe('useLobbyReveals', () => {
  beforeEach(() => {
    stubBrowserApis();
    vi.useFakeTimers();
    motion.speed = 'normal';
    sound.playSound.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('the first reveal waits 650 ms, the next ones do not', () => {
    expect(REVEAL_START_MS).toBe(650);
    const onSeen = mount([questMoved(1), questDone(2)], vi.fn(), LIVE, false);
    // Arriving: nothing plays, and the top bar and the quest box show what they showed before the battle
    expect(playing()).toBeNull();
    expect(hook.display).toEqual(BEFORE);
    expect(hook.shownProgress).toEqual({ 'daily:d_play3': 1, 'daily:d_win2': 1 });
    advance(649);
    expect(playing()).toBeNull();
    expect(hook.display).toEqual(BEFORE);
    expect(hook.shownProgress).toEqual({ 'daily:d_play3': 1, 'daily:d_win2': 1 });
    expect(onSeen).not.toHaveBeenCalled();
    advance(1);
    expect(playing()).toEqual({ id: 1, phase: 'glow' });

    // The second reveal starts the moment the first ends
    advance(QUEST_MS.glow);
    advance(QUEST_MS.fill);
    expect(onSeen.mock.calls).toEqual([[[1]]]);
    expect(playing()).toEqual({ id: 2, phase: 'glow' });
  });

  it('reveals play in order and each is marked seen once', () => {
    const onSeen = mount([plaque(3, 'normal'), questDone(2), questMoved(1)]);
    expect(playing()).toEqual({ id: 1, phase: 'glow' });

    advance(QUEST_MS.glow);
    expect(playing()).toEqual({ id: 1, phase: 'fill' });
    advance(QUEST_MS.fill);
    expect(onSeen.mock.calls).toEqual([[[1]]]);
    expect(playing()).toEqual({ id: 2, phase: 'glow' });

    for (const ms of [QUEST_MS.glow, QUEST_MS.fill, QUEST_MS.stamp, QUEST_MS.hold, FLY_MS]) advance(ms);
    expect(onSeen.mock.calls).toEqual([[[1]], [[2]]]);
    expect(playing()).toEqual({ id: 3, phase: 'drop' });

    play(ACHIEVEMENT_MS.normal + 100);
    expect(playing()).toBeNull();
    play(10000);
    expect(onSeen.mock.calls).toEqual([[[1]], [[2]], [[3]]]);
  });

  it('a tap skips the running reveal to its end and marks it seen', () => {
    const onSeen = mount([questDone(1), plaque(2, 'normal')]);
    expect(playing()).toEqual({ id: 1, phase: 'glow' });
    expect(hook.display).toEqual(BEFORE);

    act(() => hook.skip());
    expect(onSeen.mock.calls).toEqual([[[1]]]);
    expect(hook.display).toEqual(LIVE);
    expect(hook.shownProgress).toEqual({});
    expect(playing()).toEqual({ id: 2, phase: 'drop' });

    act(() => hook.skip());
    expect(onSeen.mock.calls).toEqual([[[1]], [[2]]]);
    expect(playing()).toBeNull();
    // Nothing is left to skip
    act(() => hook.skip());
    expect(onSeen).toHaveBeenCalledTimes(2);
  });

  it('a reveal not finished is not marked seen', () => {
    const onSeen = mount([questDone(1)]);
    advance(QUEST_MS.glow);
    advance(QUEST_MS.fill);
    expect(playing()).toEqual({ id: 1, phase: 'stamp' });
    cleanup(); // the player leaves the lobby mid-way
    play(DONE_MS + 1000);
    expect(onSeen).not.toHaveBeenCalled();
  });

  it('while reveals are pending the top bar shows the totals before them, then the live totals', () => {
    mount([questDone(1)]);
    expect(hook.display).toEqual(BEFORE);
    expect(hook.shownProgress).toEqual({ 'daily:d_win2': 1 });

    for (const ms of [QUEST_MS.glow, QUEST_MS.fill, QUEST_MS.stamp]) advance(ms);
    expect(playing()).toEqual({ id: 1, phase: 'amounts' });
    expect(hook.display).toEqual(BEFORE);
    expect(hook.shownProgress).toEqual({ 'daily:d_win2': 2 });

    advance(QUEST_MS.hold);
    expect(playing()).toEqual({ id: 1, phase: 'fly' });
    expect(hook.display).toEqual(LIVE);
    advance(FLY_MS);
    expect(playing()).toBeNull();
    expect(hook.display).toEqual(LIVE);
    expect(hook.shownProgress).toEqual({});
  });

  it('a finished quest flies for QUEST_MS.fly; a level up holds the flight longer', () => {
    // The same quest from level 2 with no XP: its 15 XP crosses no level
    const plain: Reveal = { ...(questDone(1) as QuestRevealData), totalsBefore: { coins: 90, level: 2, xp: 0 } };
    const onSeen = mount([plain], vi.fn(), { coins: 100, level: 2, xp: 15 });
    for (const ms of [QUEST_MS.glow, QUEST_MS.fill, QUEST_MS.stamp, QUEST_MS.hold]) advance(ms);
    expect(playing()).toEqual({ id: 1, phase: 'fly' });
    advance(QUEST_MS.fly - 1);
    expect(playing()).toEqual({ id: 1, phase: 'fly' });
    advance(1);
    expect(playing()).toBeNull();
    expect(onSeen.mock.calls).toEqual([[[1]]]);
    cleanup();

    // From level 1 with 20 of 25 XP the 15 XP cross a level: the bar bursts and the level's 20 coins fly too
    const onLevelSeen = mount([questDone(2)]);
    for (const ms of [QUEST_MS.glow, QUEST_MS.fill, QUEST_MS.stamp, QUEST_MS.hold]) advance(ms);
    advance(QUEST_MS.fly);
    expect(playing()).toEqual({ id: 2, phase: 'fly' });
    advance(QUEST_MS.levelUp - 1);
    expect(playing()).toEqual({ id: 2, phase: 'fly' });
    advance(1);
    expect(playing()).toBeNull();
    expect(onLevelSeen.mock.calls).toEqual([[[2]]]);
  });

  it('a level up follows the top bar (quest paid last), not the totalsBefore the server sent', () => {
    // Server: level 2 with 30 of 50, the quest's 15 XP (45), then the battle's 10: level 3 with 5. Its totalsBefore
    // says the quest crossed nothing, but the top bar shows 40 of 50 until the quest lands: it crosses the level.
    const crossing: Reveal = { ...(questDone(1) as QuestRevealData), totalsBefore: { coins: 100, level: 2, xp: 30 } };
    const onSeen = mount([crossing], vi.fn(), { coins: 134, level: 3, xp: 5 });
    expect(hook.display).toEqual({ coins: 104, level: 2, xp: 40 });
    for (const ms of [QUEST_MS.glow, QUEST_MS.fill, QUEST_MS.stamp, QUEST_MS.hold]) advance(ms);
    expect(playing()).toEqual({ id: 1, phase: 'fly' });
    expect(hook.levelUp).toBe(true);
    advance(QUEST_SOUND_MS.levelup);
    expect(sound.playSound.mock.calls.filter(([name]) => name === 'levelup')).toHaveLength(1);
    // The longer flight: the bar bursts
    advance(QUEST_MS.fly + QUEST_MS.levelUp - QUEST_SOUND_MS.levelup - 1);
    expect(playing()).toEqual({ id: 1, phase: 'fly' });
    advance(1);
    expect(onSeen.mock.calls).toEqual([[[1]]]);
    expect(sound.playSound.mock.calls.filter(([name]) => name === 'levelup')).toHaveLength(1);
    cleanup();
    sound.playSound.mockClear();

    // Server: level 2 with 40 of 50; the quest's 15 XP crossed the level there, then the battle's 10: level 3 with
    // 15. The end screen showed the battle's 10 XP reach level 3 (0 XP): the quest's flight crosses nothing.
    const notCrossing: Reveal = { ...(questDone(2) as QuestRevealData), totalsBefore: { coins: 100, level: 2, xp: 40 } };
    mount([notCrossing], vi.fn(), { coins: 134, level: 3, xp: 15 });
    expect(hook.display).toEqual({ coins: 124, level: 3, xp: 0 });
    for (const ms of [QUEST_MS.glow, QUEST_MS.fill, QUEST_MS.stamp, QUEST_MS.hold]) advance(ms);
    expect(playing()).toEqual({ id: 2, phase: 'fly' });
    expect(hook.levelUp).toBe(false);
    advance(QUEST_MS.fly);
    expect(playing()).toBeNull();
    expect(sound.playSound.mock.calls.filter(([name]) => name === 'levelup')).toHaveLength(0);
  });

  it('amounts wait 1.46 s before they fly', () => {
    expect(QUEST_MS.hold).toBe(1460);
    mount([questDone(1)]);
    for (const ms of [QUEST_MS.glow, QUEST_MS.fill, QUEST_MS.stamp]) advance(ms);
    expect(playing()).toEqual({ id: 1, phase: 'amounts' });
    advance(1459);
    expect(playing()).toEqual({ id: 1, phase: 'amounts' });
    advance(1);
    expect(playing()).toEqual({ id: 1, phase: 'fly' });
  });

  it('a normal plaque lasts about 3 s, a hard one 4 s, a very hard one about 6 s', () => {
    expect(ACHIEVEMENT_MS.normal).toBe(3000);
    expect(ACHIEVEMENT_MS.hard).toBe(4000);
    expect(ACHIEVEMENT_MS.very_hard).toBeGreaterThanOrEqual(5500);
    expect(ACHIEVEMENT_MS.very_hard).toBeLessThanOrEqual(6000);

    for (const strength of ['normal', 'hard', 'very_hard'] as const) {
      const onSeen = mount([plaque(1, strength)]);
      const phases: string[] = [];
      const note = () => { const p = playing(); if (p && phases[phases.length - 1] !== p.phase) phases.push(p.phase); };
      note();
      for (let t = 0; t < ACHIEVEMENT_MS[strength] - 100; t += 10) { advance(10); note(); }
      expect(onSeen).not.toHaveBeenCalled();
      for (let t = 0; t < 200; t += 10) { advance(10); note(); }
      expect(onSeen.mock.calls).toEqual([[[1]]]);
      expect(phases).toEqual(['drop', 'stamp', 'shards']);
      cleanup();
    }
  });

  it('animations off: values land at once and a plaque shows for 2 s', () => {
    motion.speed = 'off';
    const onSeen = mount([plaque(3, 'hard'), questDone(1), questMoved(2)]);
    expect(hook.still).toBe(true);
    // Both quests landed together, with one of each sound
    expect(onSeen.mock.calls).toEqual([[[2]], [[1]]]);
    expect(hook.display).toEqual(LIVE);
    expect(hook.shownProgress).toEqual({});
    expect(sound.playSound.mock.calls).toEqual([['quest'], ['coin'], ['levelup'], ['quest']]);
    expect(playing()).toEqual({ id: 3, phase: 'shards' });

    expect(STILL_PLAQUE_MS).toBe(2000);
    advance(1999);
    expect(playing()).toEqual({ id: 3, phase: 'shards' });
    advance(1);
    expect(onSeen.mock.calls).toEqual([[[2]], [[1]], [[3]]]);
    expect(playing()).toBeNull();
  });

  it('quest done plays the quest sound, coins the coin sound, a level up the levelup sound', () => {
    mount([questMoved(2), questDone(1)]);
    advance(QUEST_MS.glow);
    advance(QUEST_MS.fill); // the quest that only moved ends: no sound
    expect(sound.playSound).not.toHaveBeenCalled();

    advance(QUEST_MS.glow);
    advance(QUEST_MS.fill); // stamped done
    expect(sound.playSound.mock.calls).toEqual([['quest']]);
    advance(QUEST_MS.stamp);
    advance(QUEST_MS.hold); // the coins and XP stars leave: no sound yet
    expect(playing()).toEqual({ id: 1, phase: 'fly' });
    expect(sound.playSound.mock.calls).toEqual([['quest']]);
    advance(QUEST_SOUND_MS.coin - 1);
    expect(sound.playSound.mock.calls).toEqual([['quest']]);
    advance(1); // the first coin lands
    expect(sound.playSound.mock.calls).toEqual([['quest'], ['coin']]);
    advance(QUEST_SOUND_MS.levelup - QUEST_SOUND_MS.coin - 1);
    expect(sound.playSound.mock.calls).toEqual([['quest'], ['coin']]);
    advance(1); // the XP bar bursts
    expect(sound.playSound.mock.calls).toEqual([['quest'], ['coin'], ['levelup']]);
    advance(FLY_MS - QUEST_SOUND_MS.levelup);
    expect(playing()).toBeNull();
    expect(sound.playSound).toHaveBeenCalledTimes(3);
  });

  it('the coin sound comes 880 ms into the flight, the level-up sound at 1550 ms', () => {
    expect(QUEST_SOUND_MS).toEqual({ coin: 880, levelup: 1550 });
  });

  it('a skip before the first coin lands plays the coin and level-up sounds once, and never again', () => {
    mount([questDone(1)]);
    for (const ms of [QUEST_MS.glow, QUEST_MS.fill, QUEST_MS.stamp, QUEST_MS.hold]) advance(ms);
    advance(QUEST_SOUND_MS.coin - 1);
    expect(playing()).toEqual({ id: 1, phase: 'fly' });
    expect(sound.playSound.mock.calls).toEqual([['quest']]);

    act(() => hook.skip());
    expect(playing()).toBeNull();
    expect(sound.playSound.mock.calls).toEqual([['quest'], ['coin'], ['levelup']]);
    // The timers the flight had set are gone
    play(FLY_MS);
    expect(sound.playSound).toHaveBeenCalledTimes(3);
  });

  it('a skip after the coin sound plays only the level-up sound', () => {
    mount([questDone(1)]);
    for (const ms of [QUEST_MS.glow, QUEST_MS.fill, QUEST_MS.stamp, QUEST_MS.hold]) advance(ms);
    advance(QUEST_SOUND_MS.coin);
    expect(sound.playSound.mock.calls).toEqual([['quest'], ['coin']]);
    act(() => hook.skip());
    expect(sound.playSound.mock.calls).toEqual([['quest'], ['coin'], ['levelup']]);
    play(FLY_MS);
    expect(sound.playSound).toHaveBeenCalledTimes(3);
  });

  it('a plaque plays the quest sound as it lands and the coin sound as its first shard reaches the Binder', () => {
    // A step's shards pop out (220), hang (120) and fly (540): the first is in the Binder 880 ms into `shards`
    expect(SHARD_SOUND_MS).toEqual({ normal: 880, hard: 1120, very_hard: 1420 });
    for (const strength of ['normal', 'hard', 'very_hard'] as const) {
      sound.playSound.mockClear();
      mount([plaque(1, strength)]);
      expect(sound.playSound).not.toHaveBeenCalled();
      advance(PLAQUE_SPLIT_MS[strength].drop);
      expect(sound.playSound.mock.calls).toEqual([['quest']]);
      advance(PLAQUE_SPLIT_MS[strength].stamp);
      expect(playing()).toEqual({ id: 1, phase: 'shards' });
      advance(SHARD_SOUND_MS[strength] - 1);
      expect(sound.playSound.mock.calls).toEqual([['quest']]);
      advance(1);
      expect(sound.playSound.mock.calls).toEqual([['quest'], ['coin']]);
      // The reveal's end adds nothing
      play(ACHIEVEMENT_MS[strength]);
      expect(playing()).toBeNull();
      expect(sound.playSound).toHaveBeenCalledTimes(2);
      cleanup();
    }
  });

  it('the day-one plaque lasts by its lines, and its sounds play as its medal and its first shard land', () => {
    // Twelve lines worth 480 shards
    const dayOne: Reveal = {
      id: 9, kind: 'summary', steps: 12, shards: 480, totalsBefore: { shards: 0 },
      lines: Array.from({ length: 12 }, (_, i) => ({ id: `g_level:${i + 1}`, label: `Reach level: ${i + 1}`, shards: 40 })),
    };
    const T = summaryTimes(12, 480);
    expect([T.drop, T.stamp, T.shards, T.firstLand]).toEqual([560, 3720, 2140, 1140]);
    const onSeen = mount([dayOne]);
    expect(playing()).toEqual({ id: 9, phase: 'drop' });
    expect(sound.playSound).not.toHaveBeenCalled();
    advance(T.drop); // its medal is stamped
    expect(playing()).toEqual({ id: 9, phase: 'stamp' });
    expect(sound.playSound.mock.calls).toEqual([['quest']]);
    advance(T.stamp - 1); // the lines tick in, and it is read
    expect(playing()).toEqual({ id: 9, phase: 'stamp' });
    advance(1);
    expect(playing()).toEqual({ id: 9, phase: 'shards' });
    advance(T.firstLand - 1);
    expect(sound.playSound.mock.calls).toEqual([['quest']]);
    advance(1);
    expect(sound.playSound.mock.calls).toEqual([['quest'], ['coin']]);
    advance(T.shards - T.firstLand - 1);
    expect(onSeen).not.toHaveBeenCalled();
    advance(1);
    expect(onSeen.mock.calls).toEqual([[[9]]]);
    expect(playing()).toBeNull();
    expect(sound.playSound).toHaveBeenCalledTimes(2);
    cleanup();

    // A reveal stored before the lines existed plays as a short one
    const old: Reveal = { id: 10, kind: 'summary', steps: 6, shards: 150, totalsBefore: { shards: 0 } };
    const short = summaryTimes(0, 150);
    const seenOld = mount([old]);
    play(short.total - 10);
    expect(seenOld).not.toHaveBeenCalled();
    play(20);
    expect(seenOld.mock.calls).toEqual([[[10]]]);
  });

  it('animations off: the day-one plaque stands for 2.2 s and 60 ms more for each line', () => {
    motion.speed = 'off';
    const dayOne: Reveal = {
      id: 9, kind: 'summary', steps: 2, shards: 30, totalsBefore: { shards: 0 },
      lines: [{ id: 'g_wins:1', label: 'Win battles: 10', shards: 10 }, { id: 'g_wins:2', label: 'Win battles: 50', shards: 20 }],
    };
    const onSeen = mount([dayOne]);
    expect(playing()).toEqual({ id: 9, phase: 'shards' });
    expect(sound.playSound.mock.calls).toEqual([['quest']]);
    advance(2320 - 1);
    expect(playing()).toEqual({ id: 9, phase: 'shards' });
    advance(1);
    expect(onSeen.mock.calls).toEqual([[[9]]]);
    expect(sound.playSound.mock.calls).toEqual([['quest'], ['coin']]);
  });

  it('a plaque skipped before its shards land plays the coin sound at once, and only once', () => {
    mount([plaque(1, 'hard')]);
    advance(PLAQUE_SPLIT_MS.hard.drop);
    advance(PLAQUE_SPLIT_MS.hard.stamp);
    advance(SHARD_SOUND_MS.hard - 1);
    expect(sound.playSound.mock.calls).toEqual([['quest']]);
    act(() => hook.skip());
    expect(sound.playSound.mock.calls).toEqual([['quest'], ['coin']]);
    play(ACHIEVEMENT_MS.hard);
    expect(sound.playSound).toHaveBeenCalledTimes(2);
  });
});

describe('the lobby plays reveals', () => {
  const user = {
    id: 7, username: 'Ada', victory_points: LIVE.coins, survival_wins: 0, survival_losses: 0, survival_used_heroes: [],
    available_heroes: ['Fighter'], favorite_heroes: [], holo_heroes: [], xp: LIVE.xp, level: LIVE.level, best_gauntlet_trial: 0, shards: 60,
  };
  // Today's box as the server has it now: the quests the reveals below took to their `after`
  const win2 = (progress: number): QuestView => ({
    id: 'd_win2', scope: 'daily', text: 'Win 2 battles', progress, target: 2, completed: progress >= 2, reward: { coins: 10, xp: 15 },
  });
  const play3 = (progress: number): QuestView => ({
    id: 'd_play3', scope: 'daily', text: 'Play 3 battles', progress, target: 3, completed: progress >= 3, reward: { coins: 10, xp: 15 },
  });
  const TODAY: QuestView[] = [win2(2), play3(2)];
  const lobby = (onRevealsSeen = vi.fn(), reveals: Reveal[] = [questDone(1), plaque(2, 'hard')], onStartGame = vi.fn(),
    daily: QuestView[] = TODAY) => {
    const root = render(createElement(GameLobby, {
      onStartGame, onStartSurvival: () => undefined, onStartGauntlet: () => undefined, onLogout: () => undefined,
      victoryPoints: LIVE.coins, user, reveals, onRevealsSeen, daily,
    }));
    arrive();
    return { root, onRevealsSeen, onStartGame };
  };
  // The lobby just after a battle, as App holds it: the reveals not here yet, the top bar held at the totals from
  // before the battle. `answer` delivers the server's list (App clears the hold in the same update).
  let answer: (reveals: Reveal[]) => void;
  const AfterBattle = ({ daily = TODAY }: { daily?: QuestView[] }) => {
    const [app, setApp] = useState<{ reveals: Reveal[]; hold: Totals | null }>({ reveals: [], hold: BEFORE });
    answer = reveals => setApp({ reveals, hold: null });
    return createElement(GameLobby, {
      onStartGame: () => undefined, onStartSurvival: () => undefined, onStartGauntlet: () => undefined, onLogout: () => undefined,
      victoryPoints: LIVE.coins, user, daily, reveals: app.reveals, revealsHold: app.hold,
      onRevealsWaitOver: () => setApp(prev => ({ ...prev, hold: null })),
    });
  };
  const coinsShown = (root: HTMLElement) => root.querySelector('.lobby-coins-amount')?.textContent;
  const levelShown = (root: HTMLElement) => root.querySelector('.lobby-level-text')?.textContent;

  beforeEach(() => {
    stubBrowserApis();
    vi.useFakeTimers();
    motion.speed = 'normal';
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as Response)));
    socket.getReveals.mockClear();
    socket.markRevealsSeen.mockClear();
    sound.playSound.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('no modal and no OK button', async () => {
    const { root } = lobby();
    await settle();
    const okButton = () => Array.from(root.querySelectorAll('button'))
      .find(b => /ok/i.test(b.getAttribute('aria-label') || b.textContent || '')) ?? null;
    expect(socket.getReveals).toHaveBeenCalled();
    expect(okButton()).toBeNull();
    expect(root.querySelector('.quest-reward-modal')).toBeNull();

    // Through the quest to the plaque: still nothing to press
    for (const ms of [QUEST_MS.glow, QUEST_MS.fill, QUEST_MS.stamp, QUEST_MS.hold, FLY_MS]) advance(ms);
    expect(root.querySelector('.ach-plaque--hard')).not.toBeNull();
    expect(okButton()).toBeNull();
  });

  it('a tap anywhere in the lobby skips the running reveal and tells the server', async () => {
    const { root, onRevealsSeen } = lobby();
    await settle();
    expect(root.querySelector('.lobby-coins-amount')?.textContent).toBe(String(BEFORE.coins));

    click(root.querySelector('.lobby-main'));
    expect(socket.markRevealsSeen).toHaveBeenCalledWith([1]);
    expect(onRevealsSeen).toHaveBeenCalledWith([1]);
    expect(root.querySelector('.lobby-coins-amount')?.textContent).toBe(String(LIVE.coins));
    expect(root.querySelector('.ach-plaque--hard')).not.toBeNull();

    click(root.querySelector('.ach-plaque'));
    expect(socket.markRevealsSeen).toHaveBeenLastCalledWith([2]);
    expect(root.querySelector('.ach-plaque')).toBeNull();
  });

  it('a lobby opened after a battle before the reveals arrive never shows their pay, then plays it', async () => {
    const root = render(createElement(AfterBattle));
    await settle();
    // The server's battle rewards already hold the quest pay (LIVE); the top bar holds the totals from before
    expect(coinsShown(root)).toBe('70');
    expect(levelShown(root)).toContain('Level 1 ');
    advance(500);
    expect(coinsShown(root)).toBe('70');

    act(() => answer([questDone(1)]));
    expect(coinsShown(root)).toBe('70'); // no jump forward then back
    arrive();
    expect(coinsShown(root)).toBe('70');
    for (const ms of [QUEST_MS.glow, QUEST_MS.fill, QUEST_MS.stamp]) {
      advance(ms);
      expect(coinsShown(root)).toBe('70');
      expect(levelShown(root)).toContain('Level 1 ');
    }
    advance(QUEST_MS.hold); // the amounts fly
    expect(coinsShown(root)).toBe('100');
    expect(levelShown(root)).toContain('Level 2 ');
  });

  it('a quest finished in the battle does not look done while the lobby waits for the reveals', async () => {
    const winRow = (root: HTMLElement) => root.querySelector<HTMLElement>('li.lobby-quest[data-quest="daily:d_win2"]')!;
    const progressShown = (root: HTMLElement) => winRow(root).querySelector('.lobby-quest-progress')?.textContent;

    // The lobby before the battle: 1 of 2. Then the battle, during which the lobby is not on screen.
    render(createElement(GameLobby, {
      onStartGame: () => undefined, onStartSurvival: () => undefined, onStartGauntlet: () => undefined, onLogout: () => undefined,
      victoryPoints: BEFORE.coins, user, daily: [win2(1)],
    }));
    await settle();
    cleanup();

    // Back in the lobby: the server's list already has the quest finished and paid, its reveal is not here yet
    const root = render(createElement(AfterBattle, { daily: [win2(2)] }));
    await settle();
    expect(winRow(root).classList.contains('completed')).toBe(false);
    expect(progressShown(root)).toBe('1/2');

    // The reveals arrive: still as before the battle, until the reveal fills the bar and stamps the quest done
    act(() => answer([questDone(1)]));
    expect(winRow(root).classList.contains('completed')).toBe(false);
    expect(progressShown(root)).toBe('1/2');
    arrive();
    expect(winRow(root).classList.contains('is-glow')).toBe(true);
    expect(progressShown(root)).toBe('1/2');
    advance(QUEST_MS.glow);
    // The bar is filling; the number arrives with it
    expect(winRow(root).classList.contains('is-fill')).toBe(true);
    expect(progressShown(root)).toBe('1/2');
    expect(winRow(root).classList.contains('completed')).toBe(false);
    advance(QUEST_MS.fill);
    expect(winRow(root).classList.contains('completed')).toBe(true);
  });

  it('an old server never answers: the live totals show after the wait', async () => {
    const root = render(createElement(AfterBattle));
    await settle();
    expect(coinsShown(root)).toBe('70');
    advance(REVEALS_WAIT_MS - 1);
    expect(coinsShown(root)).toBe('70');
    advance(1);
    expect(coinsShown(root)).toBe('100');
    expect(levelShown(root)).toContain('Level 2 ');
  });

  it('a tap on a mode card during a reveal only skips it; after the reveals the same tap starts a search', async () => {
    const { root, onStartGame } = lobby(vi.fn(), [questMoved(1), questDone(2)]);
    await settle();
    const playRandom = root.querySelector('.mode-card-go') as HTMLElement; // Play random

    // Enter on the focused button skips the running reveal and is kept from the button
    act(() => { playRandom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect(socket.markRevealsSeen.mock.calls).toEqual([[[1]]]);

    click(playRandom);
    expect(socket.markRevealsSeen.mock.calls).toEqual([[[1]], [[2]]]);
    expect(onStartGame).not.toHaveBeenCalled();

    click(playRandom);
    expect(onStartGame).toHaveBeenCalledTimes(1);
    expect(onStartGame).toHaveBeenCalledWith('random');
  });

  it('a quest reveal left from an earlier day is marked seen at once and never plays', async () => {
    // Yesterday's "Win 2 battles" (finished, unplayed); today's box has other quests. Its pay is in the live totals.
    const { root, onRevealsSeen, onStartGame } = lobby(vi.fn(), [questDone(1)], vi.fn(), [play3(0)]);
    await settle();
    expect(socket.markRevealsSeen.mock.calls).toEqual([[[1]]]);
    expect(onRevealsSeen.mock.calls).toEqual([[[1]]]);
    // The top bar is not held back: the live totals, at once and after
    expect(coinsShown(root)).toBe(String(LIVE.coins));
    expect(levelShown(root)).toContain('Level 2 ');
    play(10000);
    expect(coinsShown(root)).toBe(String(LIVE.coins));
    expect(root.querySelector('.lobby-quest.is-revealing')).toBeNull();
    expect(sound.playSound).not.toHaveBeenCalled();
    expect(socket.markRevealsSeen).toHaveBeenCalledTimes(1);
    // Nothing plays, so the first tap is the player's own
    click(root.querySelector('.mode-card-go'));
    expect(onStartGame).toHaveBeenCalledWith('random');
  });

  it('the reveals arriving before the new quest list: today\'s reveal still plays', async () => {
    // In the lobby during the server's settling: the reveals answer comes while the box still holds the list from
    // before the battle (1 of 2); the server sends the new list (2 of 2) after it
    let setDaily: (daily: QuestView[]) => void = () => undefined;
    let answer: (reveals: Reveal[]) => void = () => undefined;
    const Settling = () => {
      const [daily, set] = useState<QuestView[]>([win2(1), play3(0)]);
      const [reveals, setRevealsNow] = useState<Reveal[]>([]);
      setDaily = set;
      answer = setRevealsNow;
      return createElement(GameLobby, {
        onStartGame: () => undefined, onStartSurvival: () => undefined, onStartGauntlet: () => undefined, onLogout: () => undefined,
        victoryPoints: LIVE.coins, user, daily, reveals,
      });
    };
    const root = render(createElement(Settling));
    await settle();
    act(() => answer([questDone(1)]));
    expect(socket.markRevealsSeen).not.toHaveBeenCalled();
    expect(coinsShown(root)).toBe(String(BEFORE.coins));
    act(() => setDaily([win2(2), play3(0)]));
    expect(socket.markRevealsSeen).not.toHaveBeenCalled();
    arrive();
    expect(root.querySelector('li.lobby-quest[data-quest="daily:d_win2"]')!.classList.contains('is-glow')).toBe(true);
    for (const ms of [QUEST_MS.glow, QUEST_MS.fill, QUEST_MS.stamp, QUEST_MS.hold]) advance(ms);
    expect(coinsShown(root)).toBe(String(LIVE.coins));
    advance(FLY_MS);
    expect(socket.markRevealsSeen.mock.calls).toEqual([[[1]]]);
    expect(sound.playSound.mock.calls.map(([name]) => name)).toEqual(['quest', 'coin', 'levelup']);
  });

  it("today's quest reveal still plays as normal", async () => {
    const { root } = lobby(vi.fn(), [questDone(1)], vi.fn(), [win2(2), play3(0)]);
    await settle();
    expect(socket.markRevealsSeen).not.toHaveBeenCalled();
    expect(coinsShown(root)).toBe(String(BEFORE.coins));
    const row = root.querySelector<HTMLElement>('li.lobby-quest[data-quest="daily:d_win2"]')!;
    expect(row.classList.contains('is-glow')).toBe(true);
    for (const ms of [QUEST_MS.glow, QUEST_MS.fill, QUEST_MS.stamp, QUEST_MS.hold]) advance(ms);
    expect(coinsShown(root)).toBe(String(LIVE.coins));
    advance(FLY_MS);
    expect(socket.markRevealsSeen.mock.calls).toEqual([[[1]]]);
    expect(sound.playSound.mock.calls.map(([name]) => name)).toEqual(['quest', 'coin', 'levelup']);
  });

  it('just after signing in, quest reveals wait for the quest list, then play', async () => {
    let setDaily: (daily: QuestView[]) => void = () => undefined;
    const SignIn = () => {
      const [daily, set] = useState<QuestView[]>([]);
      setDaily = set;
      return createElement(GameLobby, {
        onStartGame: () => undefined, onStartSurvival: () => undefined, onStartGauntlet: () => undefined, onLogout: () => undefined,
        victoryPoints: LIVE.coins, user, daily, reveals: [questDone(1)],
      });
    };
    const root = render(createElement(SignIn));
    await settle();
    play(2000);
    // No list yet: nothing is judged, marked seen or played
    expect(socket.markRevealsSeen).not.toHaveBeenCalled();
    expect(root.querySelector('.lobby-quest.is-revealing')).toBeNull();
    act(() => setDaily(TODAY));
    expect(coinsShown(root)).toBe(String(BEFORE.coins));
    arrive();
    expect(root.querySelector('li.lobby-quest[data-quest="daily:d_win2"]')!.classList.contains('is-glow')).toBe(true);
    expect(socket.markRevealsSeen).not.toHaveBeenCalled();
  });
});
