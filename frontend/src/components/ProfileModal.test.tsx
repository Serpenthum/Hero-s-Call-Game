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

// The player's stats answer; the achievements book has no answer here, so the Collection counts stay unknown
function stubFetch(reply: Record<string, unknown>) {
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    if (String(url).includes('/api/player-stats/')) return { ok: true, status: 200, json: async () => ({ success: true, stats: reply }) };
    return { ok: false, status: 404, json: async () => ({ success: false }) };
  }));
}

// The four Record tiles, as [number, label] pairs in the order drawn
function tiles(root: HTMLElement): (string | null | undefined)[][] {
  return Array.from(root.querySelectorAll('.prof-tile'))
    .map(tile => [tile.querySelector('b')?.textContent, tile.querySelector(':scope > span')?.textContent]);
}

beforeEach(() => stubBrowserApis());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('ProfileModal', () => {
  it('shows the frame at once and the Record tiles from /api/player-stats', async () => {
    stubFetch(stats({}));
    const root = render(<ProfileModal user={user} allHeroes={[]} isOpen onClose={() => {}} />);
    expect(root.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Profile');
    expect(root.textContent).toContain('Loading profile…');
    await settle();
    expect(tiles(root)).toEqual([
      ['4', 'Wins'],
      ['2', 'Losses'],
      ['67%', 'Win rate'],
      ['5', 'Best Survival run'],
    ]);
    expect(root.querySelectorAll('.prof-dots i').length).toBe(7);
    expect(root.querySelectorAll('.prof-dots i.on').length).toBe(5);
  });

  it('no longer shows perfect runs or a hero card', async () => {
    stubFetch(stats({ perfect_runs: 3, favorite_hero: 'Fighter', hero_usage_count: { Fighter: 9 } }));
    const root = render(<ProfileModal user={user} allHeroes={[]} isOpen onClose={() => {}} />);
    await settle();
    expect(root.textContent).not.toContain('Perfect');
    expect(root.querySelector('.hero-card')).toBeNull();
  });

  it('shows the empty line when no hero has been played', async () => {
    stubFetch(stats({}));
    const root = render(<ProfileModal user={user} allHeroes={[]} isOpen onClose={() => {}} />);
    await settle();
    expect(root.querySelector('.prof-most-none')?.textContent).toBe('Play a battle to see your most played heroes.');
  });
});
