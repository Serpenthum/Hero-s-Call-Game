// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PlayerPanel from './PlayerPanel';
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
