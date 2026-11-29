// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ProfileModal from './ProfileModal';
import { cleanup, render, settle, stubBrowserApis } from '../testing/dom';

const user = {
  id: 7, username: 'Tester', victory_points: 0, survival_wins: 0, survival_losses: 0,
  survival_used_heroes: [], available_heroes: ['Fighter'],
};

const stats = (extra: Record<string, unknown>) => ({
  id: 1, user_id: 7, level: 3, xp: 40, total_wins: 4, total_losses: 2, favorite_hero: null,
  hero_usage_count: {}, highest_survival_run: 5, profile_icon: 'Fighter', ...extra,
});

function statValue(root: HTMLElement, label: string): string | null | undefined {
  const item = Array.from(root.querySelectorAll('.stat-item'))
    .find(el => el.querySelector('.stat-label')?.textContent === label);
  return item?.querySelector('.stat-value')?.textContent;
}

beforeEach(() => stubBrowserApis());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('ProfileModal Survival stats', () => {
  it('shows "Perfect Survival Runs" with the value from /api/player-stats', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ success: true, stats: stats({ perfect_runs: 2 }) }) })));
    const root = render(<ProfileModal user={user} allHeroes={[]} isOpen onClose={() => {}} />);
    await settle();
    expect(statValue(root, 'Highest Survival Run')).toBe('5 wins');
    expect(statValue(root, 'Perfect Survival Runs')).toBe('2');
  });

  it('shows 0 perfect runs when the API leaves the field out', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({ success: true, stats: stats({}) }) })));
    const root = render(<ProfileModal user={user} allHeroes={[]} isOpen onClose={() => {}} />);
    await settle();
    expect(statValue(root, 'Perfect Survival Runs')).toBe('0');
  });
});
