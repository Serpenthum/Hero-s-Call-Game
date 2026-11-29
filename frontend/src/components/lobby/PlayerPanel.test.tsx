// @vitest-environment jsdom
import { act, useState, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// "Battle animations" setting: 'off' is the still version (it also follows reduced motion)
const motion = vi.hoisted(() => ({ speed: 'normal' as 'off' | 'fast' | 'normal' }));
vi.mock('../../battleAnimations', async importOriginal => ({
  ...(await importOriginal<typeof import('../../battleAnimations')>()),
  getAnimSpeed: () => motion.speed,
}));

import PlayerPanel from './PlayerPanel';
import LobbyTopBar from './LobbyTopBar';
import type { QuestView } from '../../types';
import { cleanup, render } from '../../testing/dom';

const daily = (id: string, text: string, progress: number, target: number): QuestView => ({
  id, scope: 'daily', text, progress, target, completed: progress >= target, reward: { coins: 10, xp: 15 },
});
const DAILY: QuestView[] = [
  daily('d_play3', 'Play 3 battles', 1, 3),
  daily('d_win2', 'Win 2 battles', 0, 2),
  daily('d_damage40', 'Deal 40 damage', 12, 40),
];
const WEEKLY: QuestView = {
  id: 'w_play20', scope: 'weekly', text: 'Play 20 battles', progress: 4, target: 20, completed: false,
  reward: { coins: 50, xp: 50 },
};
// Monday 30 November 2026, 00:00 UTC
const WEEK_ENDS = '2026-11-30T00:00:00.000Z';

const show = (props: Partial<ComponentProps<typeof PlayerPanel>> = {}) => render(
  <PlayerPanel
    username="Ada" profileIcon={null} record={null}
    daily={DAILY} weekly={WEEKLY} weeklyResetAt={WEEK_ENDS}
    shownProgress={{}} revealing={null}
    resetText="New in 5h 12m" collection={null}
    onOpenProfile={() => {}} onOpenShop={() => {}} onOpenBinder={() => {}}
    {...props}
  />,
);
const rows = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('li.lobby-quest'));
const row = (root: HTMLElement, key: string) => root.querySelector<HTMLElement>(`li.lobby-quest[data-quest="${key}"]`)!;

describe('PlayerPanel quest box', () => {
  beforeEach(() => {
    motion.speed = 'normal';
    vi.useFakeTimers();
    // Friday 27 November 2026, midday UTC: 2.5 days before the weekly resets
    vi.setSystemTime(new Date('2026-11-27T12:00:00.000Z'));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('three dailies, then the weekly with "This week · 3 days left"', () => {
    const root = show();
    const list = rows(root);
    expect(list.map(li => li.dataset.quest)).toEqual(['daily:d_play3', 'daily:d_win2', 'daily:d_damage40', 'weekly:w_play20']);
    expect(list.slice(0, 3).some(li => li.classList.contains('lobby-quest--weekly'))).toBe(false);
    const weekly = list[3];
    expect(weekly.classList.contains('lobby-quest--weekly')).toBe(true);
    expect(weekly.querySelector('.lobby-quest-when')?.textContent).toBe('This week · 3 days left');
    // The heading note keeps the daily countdown
    expect(root.querySelector('.lobby-sec-note')?.textContent).toBe('New in 5h 12m');
  });

  it('a row shows "1/3" and its reward on the bar\'s line', () => {
    const root = show();
    const play = row(root, 'daily:d_play3');
    expect(play.querySelector('.lobby-quest-text')?.textContent).toBe('Play 3 battles');
    expect(play.querySelector('.lobby-quest-progress')?.textContent).toBe('1/3');
    const foot = play.querySelector('.lobby-quest-foot')!;
    expect(foot.querySelector('.lobby-quest-bar')).not.toBeNull();
    const reward = foot.querySelector('.lobby-quest-reward')!;
    expect(reward.querySelector('.coin-icon')).not.toBeNull();
    expect(Array.from(reward.querySelectorAll('span')).map(s => s.textContent)).toEqual(['10', '·', '15 XP']);

    const weekly = row(root, 'weekly:w_play20').querySelector('.lobby-quest-foot .lobby-quest-reward')!;
    expect(Array.from(weekly.querySelectorAll('span')).map(s => s.textContent)).toEqual(['50', '·', '50 XP']);
  });

  it('a finished quest shows a tick and its reward greyed', () => {
    const root = show({ daily: [daily('d_play3', 'Play 3 battles', 3, 3), ...DAILY.slice(1)] });
    const done = row(root, 'daily:d_play3');
    expect(done.classList.contains('completed')).toBe(true);
    expect(done.querySelector('.lobby-quest-progress svg')).not.toBeNull();
    expect(done.querySelector('.lobby-quest-progress')?.textContent).not.toContain('3/3');
    expect(done.querySelector('.lobby-quest-reward')?.classList.contains('is-paid')).toBe(true);
    expect((done.querySelector('.lobby-quest-bar > i') as HTMLElement).style.width).toBe('100%');

    const open = row(root, 'daily:d_win2');
    expect(open.classList.contains('completed')).toBe(false);
    expect(open.querySelector('.lobby-quest-reward')?.classList.contains('is-paid')).toBe(false);
  });

  it('a row with a pending reveal shows its progress before the reveal', () => {
    // The server says 3/3 (paid), but its reveal has not played: the row shows 2/3, not done
    const finished = [daily('d_play3', 'Play 3 battles', 3, 3), ...DAILY.slice(1)];
    const root = show({ daily: finished, shownProgress: { 'daily:d_play3': 2 } });
    const pending = row(root, 'daily:d_play3');
    expect(pending.classList.contains('completed')).toBe(false);
    expect(pending.querySelector('.lobby-quest-progress')?.textContent).toBe('2/3');
    expect(pending.querySelector('.lobby-quest-reward')?.classList.contains('is-paid')).toBe(false);
    cleanup();

    // While its bar fills it shows the new value, still not done; the stamp marks it done
    const filling = row(show({ daily: finished, shownProgress: { 'daily:d_play3': 3 }, revealing: { key: 'daily:d_play3', phase: 'fill' } }), 'daily:d_play3');
    expect(filling.classList.contains('completed')).toBe(false);
    expect(filling.querySelector('.lobby-quest-progress')?.textContent).toBe('3/3');
    cleanup();

    const stamped = row(show({ daily: finished, shownProgress: { 'daily:d_play3': 3 }, revealing: { key: 'daily:d_play3', phase: 'stamp' } }), 'daily:d_play3');
    expect(stamped.classList.contains('completed')).toBe(true);
    expect(stamped.querySelector('.lobby-quest-reward')?.classList.contains('is-paid')).toBe(true);
  });

  it('a reveal left from an earlier day never shows more than the live progress', () => {
    // Yesterday's "Win 2 battles" went from 1 to 2 and its reveal never played; today the same quest is at 0 of 2
    const root = show({ shownProgress: { 'daily:d_win2': 2 }, revealing: { key: 'daily:d_win2', phase: 'stamp' } });
    const today = row(root, 'daily:d_win2');
    expect(today.querySelector('.lobby-quest-progress')?.textContent).toBe('0/2');
    expect((today.querySelector('.lobby-quest-bar > i') as HTMLElement).style.width).toBe('0%');
    expect(today.className).toBe('lobby-quest');
    expect(document.querySelector('.quest-gains')).toBeNull();
    cleanup();

    // A reveal at or under the live progress is today's: it drives the row
    const mine = row(show({ shownProgress: { 'daily:d_play3': 0 }, revealing: { key: 'daily:d_play3', phase: 'glow' } }), 'daily:d_play3');
    expect(mine.querySelector('.lobby-quest-progress')?.textContent).toBe('0/3');
    expect(mine.classList.contains('is-revealing')).toBe(true);
  });

  it('the revealing row carries its phase class', () => {
    const finished = [daily('d_play3', 'Play 3 battles', 3, 3), ...DAILY.slice(1)];
    for (const phase of ['glow', 'fill', 'stamp'] as const) {
      const root = show({
        daily: finished, shownProgress: { 'daily:d_play3': phase === 'glow' ? 2 : 3 }, revealing: { key: 'daily:d_play3', phase },
      });
      const revealing = row(root, 'daily:d_play3');
      expect(revealing.classList.contains('is-revealing')).toBe(true);
      expect(revealing.classList.contains(`is-${phase}`)).toBe(true);
      expect(['is-glow', 'is-fill', 'is-stamp'].filter(name => revealing.classList.contains(name))).toEqual([`is-${phase}`]);
      // This reveal ends with the stamp, and the stamp is what marks the row done
      expect(revealing.classList.contains('is-finishing')).toBe(true);
      expect(revealing.classList.contains('completed')).toBe(phase === 'stamp');
      // The other rows carry nothing
      expect(row(root, 'daily:d_win2').className).toBe('lobby-quest');
      cleanup();
    }

    // A quest that only moved (1 to 2 of 3) ends with a small tick, not a stamp
    const moved = [daily('d_play3', 'Play 3 battles', 2, 3), ...DAILY.slice(1)];
    const glowing = row(show({ daily: moved, shownProgress: { 'daily:d_play3': 1 }, revealing: { key: 'daily:d_play3', phase: 'glow' } }), 'daily:d_play3');
    expect(glowing.className).toBe('lobby-quest is-revealing is-glow is-moving');
    cleanup();
    const filling = row(show({ daily: moved, shownProgress: { 'daily:d_play3': 2 }, revealing: { key: 'daily:d_play3', phase: 'fill' } }), 'daily:d_play3');
    expect(filling.className).toBe('lobby-quest is-revealing is-fill is-moving');
    expect(filling.querySelector('.lobby-quest-glow')).not.toBeNull();
    expect(filling.querySelector('.lobby-quest-bar > .lobby-quest-glint')).not.toBeNull();
  });

  it('the number counts up along the bar while it fills', () => {
    // "Deal 40 damage" went from 22 to 40 in one battle; the server already has it finished
    const finished = [...DAILY.slice(0, 2), daily('d_damage40', 'Deal 40 damage', 40, 40)];
    let fill: () => void = () => undefined;
    const Host = () => {
      const [filling, setFilling] = useState(false);
      fill = () => setFilling(true);
      return (
        <PlayerPanel
          username="Ada" profileIcon={null} record={null}
          daily={finished} weekly={WEEKLY} weeklyResetAt={WEEK_ENDS}
          shownProgress={{ 'daily:d_damage40': filling ? 40 : 22 }}
          revealing={{ key: 'daily:d_damage40', phase: filling ? 'fill' : 'glow' }}
          resetText="New in 5h 12m" collection={null}
          onOpenProfile={() => {}} onOpenShop={() => {}} onOpenBinder={() => {}}
        />
      );
    };
    const root = render(<Host />);
    const shown = () => row(root, 'daily:d_damage40').querySelector('.lobby-quest-progress')?.textContent;
    expect(shown()).toBe('22/40');

    // The bar starts to fill (800 ms): the number starts where it was, is part of the way at half time, and has
    // arrived by the end
    act(() => fill());
    expect(shown()).toBe('22/40');
    act(() => { vi.advanceTimersByTime(400); });
    const half = Number(shown()?.split('/')[0]);
    expect(half).toBeGreaterThan(22);
    expect(half).toBeLessThan(40);
    act(() => { vi.advanceTimersByTime(450); });
    expect(shown()).toBe('40/40');
    // The bar itself already has its full width; it grows to it by transform
    expect((row(root, 'daily:d_damage40').querySelector('.lobby-quest-bar > i') as HTMLElement).style.width).toBe('100%');
  });

  it('"+10 coins" and "+15 XP" appear beside a finished row in the amounts phase', () => {
    const finished = [daily('d_play3', 'Play 3 battles', 3, 3), ...DAILY.slice(1)];
    const at = (phase: 'stamp' | 'amounts') => show({
      daily: finished, shownProgress: { 'daily:d_play3': 3 }, revealing: { key: 'daily:d_play3', phase },
    });

    // Not before the stamp is over
    at('stamp');
    expect(document.querySelector('.quest-gains')).toBeNull();
    cleanup();

    const root = at('amounts');
    const gains = Array.from(document.querySelectorAll('.quest-gains .quest-gain'));
    expect(gains).toHaveLength(2);
    // The coin icon stands for the word "coins", as everywhere in the game
    expect(gains[0].querySelector('.coin-icon')).not.toBeNull();
    expect(gains[0].textContent).toBe('+10');
    expect(gains[1].textContent).toBe('+15 XP');
    // They are an overlay on the page: nothing is added inside the panel, so the rows keep their size
    expect(root.querySelector('.quest-gains')).toBeNull();
    cleanup();

    // A quest that only moved shows no amounts
    show({ shownProgress: { 'daily:d_play3': 1 }, revealing: { key: 'daily:d_play3', phase: 'fill' } });
    expect(document.querySelector('.quest-gains')).toBeNull();
  });

  it('animations off: no flight pieces are made', () => {
    // jsdom has no Web Animations: a stand-in whose animations never end, so the pieces stay to be counted
    const prototype = Element.prototype as { animate?: unknown };
    prototype.animate = () => ({ finished: new Promise<void>(() => undefined), cancel: () => undefined });
    try {
      const finished = [daily('d_play3', 'Play 3 battles', 3, 3), ...DAILY.slice(1)];
      // The lobby with its top bar (the coins' target), the finished quest's amounts flying
      const flying = () => render(
        <div className="lobby">
          <LobbyTopBar coins={120} coinsBumping={false} level={5} xp={60} levelFlash={false} onLogout={() => {}} />
          <PlayerPanel
            username="Ada" profileIcon={null} record={null}
            daily={finished} weekly={WEEKLY} weeklyResetAt={WEEK_ENDS}
            shownProgress={{ 'daily:d_play3': 3 }} revealing={{ key: 'daily:d_play3', phase: 'fly' }}
            resetText="New in 5h 12m" collection={null}
            onOpenProfile={() => {}} onOpenShop={() => {}} onOpenBinder={() => {}}
          />
        </div>,
      );

      // Animations on: five coins leave the amount, and the coin number counts up from before the quest paid
      const moving = flying();
      expect(document.querySelectorAll('.quest-fx .quest-piece--coin')).toHaveLength(5);
      expect(moving.querySelector('.lobby-coins .quest-count')?.textContent).toBe('110');
      cleanup();
      // Cut short (the lobby is left): nothing stays behind
      expect(document.querySelector('.quest-fx')).toBeNull();

      // Animations off: no pieces, no amounts, and the top bar shows its own value
      motion.speed = 'off';
      const still = flying();
      expect(document.querySelectorAll('.quest-fx .quest-piece')).toHaveLength(0);
      expect(document.querySelector('.quest-gains')).toBeNull();
      expect(still.querySelector('.quest-count')).toBeNull();
      expect(still.querySelector('.lobby-coins-amount')?.textContent).toBe('120');
      expect(row(still, 'daily:d_play3').classList.contains('completed')).toBe(true);
    } finally {
      delete prototype.animate;
    }
  });

  it('"1 day left" on Sunday', () => {
    // Sunday 29 November 2026, 10:00 UTC: 14 hours before the reset
    vi.setSystemTime(new Date('2026-11-29T10:00:00.000Z'));
    const root = show();
    expect(row(root, 'weekly:w_play20').querySelector('.lobby-quest-when')?.textContent).toBe('This week · 1 day left');
  });

  it('an old server: no weekly row, today\'s list only', () => {
    const root = show({ weekly: null, weeklyResetAt: null });
    expect(rows(root).map(li => li.dataset.quest)).toEqual(['daily:d_play3', 'daily:d_win2', 'daily:d_damage40']);
    expect(root.querySelector('.lobby-quest--weekly')).toBeNull();
  });
});
