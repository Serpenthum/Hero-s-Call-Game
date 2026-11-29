// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HeroCollection from '../HeroCollection';
import type { BinderHero } from './binderRules';
import type { AchievementView, AchievementsView, LegacyAchievementView } from '../../types';
import { buttonByText, cleanup, click, render, settle, stubBrowserApis } from '../../testing/dom';
import { setAuthToken } from '../../authSession';
import config from '../../config';
import { ACHIEVEMENTS_FAILED, ACHIEVEMENTS_TIMEOUT_MS } from './useAchievements';

const API = config.API_BASE_URL;

const hero = (name: string): BinderHero => ({
  name, HP: 10, Defense: 7, Accuracy: '+1', BasicAttack: '1D6', Ability: [], Special: null, disabled: false,
});
const NAMES = Array.from({ length: 14 }, (_, i) => `H${String(i + 1).padStart(2, '0')}`);
const HEROES = NAMES.map(hero);

const career = (id: string, text: string, steps: number[], value: number, done: boolean, shards: number, more: Partial<AchievementView> = {}): AchievementView =>
  ({ id, text, kind: 'career', steps, value, done, shards, ...more });
const feat = (id: string, text: string, kind: 'hard' | 'very_hard', done: boolean, more: Partial<AchievementView> = {}): AchievementView =>
  ({ id, text, kind, done, shards: kind === 'hard' ? 60 : 120, ...more });

// 19, 40 and 7 entries as the server sends them. The ones the tests read come first, so they are on the first spread.
const GENERAL: AchievementView[] = [
  career('g_wins', 'Win battles', [10, 50, 200, 1000], 63, false, 40),
  career('g_second', 'Win going second', [10, 50], 60, true, 0),
  ...Array.from({ length: 17 }, (_, i) => career(`g_more${i}`, `More ${i}`, [10, 50, 200], 0, false, 10)),
];
const HERO_LINES: AchievementView[] = [
  feat('h_monk', 'Deflect 2 attacks in one battle', 'hard', false, { hero: 'Monk', owned: true }),
  feat('h_wizard', 'Defeat 2 heroes with one Fireball', 'hard', true, { hero: 'Wizard', owned: true }),
  feat('h_pyromancer', 'Defeat 2 heroes with one Incinerate', 'very_hard', false, { hero: 'Pyromancer', owned: true }),
  career('h_assassin', 'Give Poison with Poison Strike', [15, 75, 300], 0, false, 10, { hero: 'Assassin', owned: false }),
  ...Array.from({ length: 36 }, (_, i) => career(`h_more${i}`, `More ${i}`, [5, 25, 100], 0, false, 10, { hero: `Hero ${i}`, owned: true })),
];
const RARE: AchievementView[] = [
  feat('r_all_alive', 'Win with all three heroes alive', 'hard', true),
  feat('r_three_one_action', 'Defeat all 3 enemies with one action', 'very_hard', false),
  ...Array.from({ length: 5 }, (_, i) => feat(`r_more${i}`, `More ${i}`, 'hard', false)),
];
const BOOK: AchievementsView = {
  tabs: { general: GENERAL, heroes: HERO_LINES, rare: RARE }, stepsDone: 12, stepsTotal: 166, shardsEarned: 340,
};

const reply = (body: unknown, status = 200) =>
  Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response);

// achievements: 'ok' answers the book, 'old' is an old server with no route (404)
function stubFetch(achievements: 'ok' | 'old' = 'ok') {
  const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
    if (url.startsWith(`${API}/api/heroes`)) return reply(HEROES);
    if (url === `${API}/api/favorite-heroes/7`) return reply({ favoriteHeroes: [] });
    if (url === `${API}/api/user/7`) return reply({ success: true, user: { available_heroes: NAMES, holo_heroes: [], shards: 140 } });
    if (url === `${API}/api/achievements`) {
      return achievements === 'old' ? reply({ error: 'Not found' }, 404) : reply({ success: true, ...BOOK });
    }
    return Promise.reject(new Error(`unexpected request ${url}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const achievementRequests = (fetchMock: ReturnType<typeof stubFetch>) =>
  fetchMock.mock.calls.filter(([url]) => url === `${API}/api/achievements`);

// null opens it signed out (an undefined argument would take the default, a signed-in player)
async function openBinder(userId: number | null = 7) {
  const root = render(<HeroCollection onClose={() => {}} userId={userId ?? undefined} />);
  await settle();
  return root;
}

async function openAchievements(root: HTMLElement) {
  click(buttonByText(root, 'Achievements'));
  // The request, its reply and the reply's body each take a turn of the queue
  await settle();
  await settle();
}

const entry = (root: ParentNode, id: string) => root.querySelector(`.ae[data-id="${id}"]`) as HTMLElement;
const text = (el: Element | null) => el?.textContent ?? null;
const status = (root: ParentNode) => text(root.querySelector('.binder-status'));
const pressed = (root: ParentNode, label: string) => buttonByText(root, label)?.getAttribute('aria-pressed');

describe('the achievements book', () => {
  let consoleError: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    stubBrowserApis();
    setAuthToken('token-7');
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    for (const [first] of consoleError.mock.calls) expect(String(first)).toMatch(/^Error fetching/);
    cleanup();
    setAuthToken(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("Cards and Achievements switch the Binder's side", async () => {
    const fetchMock = stubFetch();
    const root = await openBinder();
    // The binder opens on its Cards, and the achievements are not asked for yet
    expect(pressed(root, 'Cards')).toBe('true');
    expect(pressed(root, 'Achievements')).toBe('false');
    expect(root.querySelectorAll('.binder-pocket')).toHaveLength(12);
    expect(root.querySelector('.abook')).toBeNull();
    expect(achievementRequests(fetchMock)).toHaveLength(0);

    await openAchievements(root);
    expect(pressed(root, 'Cards')).toBe('false');
    expect(pressed(root, 'Achievements')).toBe('true');
    expect(root.querySelectorAll('.binder-pocket')).toHaveLength(0);
    expect(root.querySelectorAll('.ae')).toHaveLength(8); // 4 a side on a phone
    expect(root.querySelector('.binder-shards b')?.textContent).toBe('140');
    const requests = achievementRequests(fetchMock);
    expect(requests).toHaveLength(1);
    expect((requests[0][1]?.headers as Record<string, string>).Authorization).toBe('Bearer token-7');

    click(buttonByText(root, 'Cards'));
    expect(root.querySelector('.abook')).toBeNull();
    expect(root.querySelectorAll('.binder-pocket')).toHaveLength(12);
    expect(root.querySelector('.binder-shards b')?.textContent).toBe('140');

    // Back again: the book is already loaded
    await openAchievements(root);
    expect(root.querySelectorAll('.ae')).toHaveLength(8);
    expect(achievementRequests(fetchMock)).toHaveLength(1);
  });

  it('tabs show their counts', async () => {
    stubFetch();
    const root = await openBinder();
    await openAchievements(root);
    const tabs = Array.from(root.querySelectorAll('.abook-tab'));
    expect(tabs.map(t => t.textContent)).toEqual(['General 19', 'Heroes 40', 'Rare feats 7']);
    expect(tabs.map(t => t.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
    click(tabs[2]);
    expect(Array.from(root.querySelectorAll('.abook-tab')).map(t => t.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true']);
    expect(root.querySelectorAll('.ae.rare')).toHaveLength(4); // 2 a side
  });

  it("a career shows its reached steps and the next step's shards", async () => {
    stubFetch();
    const root = await openBinder();
    await openAchievements(root);
    const wins = entry(root, 'g_wins');
    expect(Array.from(wins.querySelectorAll('.ae-pip')).map(p => p.textContent)).toEqual(['10', '50', '200', '1,000']);
    expect(Array.from(wins.querySelectorAll('.ae-pip.on')).map(p => p.textContent)).toEqual(['10', '50']);
    expect(wins.querySelectorAll('.ae-pip.on .ae-tick')).toHaveLength(2);
    expect(text(wins.querySelector('.ae-num'))).toBe('63 / 200');
    expect(text(wins.querySelector('.ae-pay'))).toBe('40');
    expect(wins.className).not.toMatch(/is-done/);
  });

  it('a done career says Done', async () => {
    stubFetch();
    const root = await openBinder();
    await openAchievements(root);
    const second = entry(root, 'g_second');
    expect(text(second.querySelector('.ae-num'))).toBe('Done');
    expect(second.className).toMatch(/is-done/);
    expect(second.querySelectorAll('.ae-pip.on')).toHaveLength(2);
    expect(second.querySelector('.ae-pay .shard-icon')).toBeNull();
  });

  it('a feat says Hard feat and Not done yet, or Done · 60 shards earned', async () => {
    stubFetch();
    const root = await openBinder();
    await openAchievements(root);
    click(buttonByText(root, 'Heroes'));
    const monk = entry(root, 'h_monk');
    expect(text(monk.querySelector('.ae-kind'))).toBe('Hard feat');
    expect(text(monk.querySelector('.ae-state'))).toBe('Not done yet');
    expect(text(monk.querySelector('.ae-pay'))).toBe('60');
    expect(monk.className).toMatch(/ae--hard/);
    const wizard = entry(root, 'h_wizard');
    expect(text(wizard.querySelector('.ae-kind'))).toBe('Hard feat');
    expect(text(wizard.querySelector('.ae-state'))).toBe('Done · 60 shards earned');
    expect(wizard.className).toMatch(/is-done/);
  });

  it('a very hard hero feat says Very hard feat', async () => {
    stubFetch();
    const root = await openBinder();
    await openAchievements(root);
    click(buttonByText(root, 'Heroes'));
    const pyromancer = entry(root, 'h_pyromancer');
    expect(text(pyromancer.querySelector('.ae-hero'))).toBe('Pyromancer');
    expect(text(pyromancer.querySelector('.ae-kind'))).toBe('Very hard feat');
    expect(text(pyromancer.querySelector('.ae-state'))).toBe('Not done yet');
    expect(text(pyromancer.querySelector('.ae-pay'))).toBe('120');
    expect(pyromancer.className).toMatch(/ae--very-hard/);
  });

  it('a hero not owned is greyed and says Locked', async () => {
    stubFetch();
    const root = await openBinder();
    await openAchievements(root);
    click(buttonByText(root, 'Heroes'));
    const assassin = entry(root, 'h_assassin');
    expect(assassin.className).toMatch(/is-unowned/);
    expect(text(assassin.querySelector('.ae-unowned'))).toBe('Locked');
    const monk = entry(root, 'h_monk');
    expect(monk.className).not.toMatch(/is-unowned/);
    expect(monk.querySelector('.ae-unowned')).toBeNull();
  });

  it('a rare feat not done has a dark medal; done, a lit one', async () => {
    stubFetch();
    const root = await openBinder();
    await openAchievements(root);
    click(buttonByText(root, 'Rare feats'));
    const done = entry(root, 'r_all_alive').querySelector('.ae-medal')!;
    expect(done.className).toMatch(/is-lit/);
    expect(done.className).not.toMatch(/is-dark/);
    const notDone = entry(root, 'r_three_one_action').querySelector('.ae-medal')!;
    expect(notDone.className).toMatch(/is-dark/);
    expect(notDone.className).not.toMatch(/is-lit/);
    // Each medal is drawn, and the hero lists have none
    expect(root.querySelectorAll('.ae.rare .ae-medal svg')).toHaveLength(4);
    click(buttonByText(root, 'Heroes'));
    expect(root.querySelector('.ae-medal')).toBeNull();
  });

  it('the status line counts steps and shards earned', async () => {
    stubFetch();
    const root = await openBinder();
    await openAchievements(root);
    expect(status(root)).toBe('Page 1 of 3 · 12 steps done · 340 shards earned from achievements');

    // A turn: the leaf is laid on, moves two frames later, and lands when its front face's animation ends
    click(root.querySelector('.binder-arrow--next'));
    expect(root.querySelectorAll('.binder-leaf--front, .binder-leaf--back')).toHaveLength(2);
    await act(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(root.querySelector('.abook')!.className).toMatch(/binder-book--turning/);
    const entries = Array.from(root.querySelectorAll('.ae'));
    act(() => { root.querySelector('.binder-leaf--front')!.dispatchEvent(new Event('animationend', { bubbles: true })); });
    expect(root.querySelector('.binder-leaf')).toBeNull();
    expect(status(root)).toBe('Page 2 of 3 · 12 steps done · 340 shards earned from achievements');
    // The entries now showing are the very elements laid out before the leaf moved
    Array.from(root.querySelectorAll('.ae')).forEach(el => expect(entries).toContain(el));
    expect(entry(root, 'g_more6')).not.toBeNull();

    click(buttonByText(root, 'Heroes'));
    expect(status(root)).toBe('Page 1 of 5 · 12 steps done · 340 shards earned from achievements');
  });

  it('a 404 shows "Achievements aren\'t available right now."', async () => {
    stubFetch('old');
    const root = await openBinder();
    await openAchievements(root);
    expect(text(root.querySelector('.binder-error p'))).toBe("Achievements aren't available right now.");
    expect(root.querySelector('.abook')).toBeNull();
    // The Cards are still there
    click(buttonByText(root, 'Cards'));
    expect(root.querySelectorAll('.binder-pocket')).toHaveLength(12);
  });

  it('a request with no answer gives up after 15 s and offers Try again', async () => {
    expect(ACHIEVEMENTS_TIMEOUT_MS).toBe(15000);
    vi.useFakeTimers();
    const server = stubFetch();
    // The book's request never answers; it fails only when the site gives up on it
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (url !== `${API}/api/achievements`) return server(url, init);
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }));
    try {
      const root = await openBinder();
      await openAchievements(root);
      expect(text(root.querySelector('.binder-loading'))).toBe('Loading achievements');
      act(() => { vi.advanceTimersByTime(ACHIEVEMENTS_TIMEOUT_MS - 1); });
      await settle();
      expect(text(root.querySelector('.binder-loading'))).toBe('Loading achievements');
      act(() => { vi.advanceTimersByTime(1); });
      await settle();
      expect(root.querySelector('.binder-loading')).toBeNull();
      expect(text(root.querySelector('.binder-error p'))).toBe(ACHIEVEMENTS_FAILED);
      expect(buttonByText(root, 'Try again')).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('signed out, there is no Achievements button', async () => {
    const fetchMock = stubFetch();
    const root = await openBinder(null);
    expect(buttonByText(root, 'Achievements')).toBeUndefined();
    expect(buttonByText(root, 'Cards')).toBeUndefined();
    expect(root.querySelector('.binder-switch')).toBeNull();
    expect(root.querySelectorAll('.binder-pocket')).toHaveLength(12);
    expect(achievementRequests(fetchMock)).toHaveLength(0);
  });
});

describe('the Legacies tab', () => {
  const LEGACIES: LegacyAchievementView[] = [
    {
      id: 'l_veteran', kind: 'legacy', legacy: 'veteran', name: 'Veteran', text: 'Win 10 battles with one hero', target: 10, heroes: null,
      progress: [
        { hero: 'H01', value: 12, done: true }, { hero: 'H02', value: 7, done: false }, { hero: 'H03', value: 3, done: false },
        { hero: 'H04', value: 1, done: false }, { hero: 'H05', value: 0, done: false }, { hero: 'H06', value: 0, done: false },
      ],
      unlocked: 1, done: true,
    },
    {
      id: 'l_venomous', kind: 'legacy', legacy: 'venomous', name: 'Venomous', text: 'Give 50 Poison with one hero', target: 50,
      heroes: ['Assassin', 'Plague Spreader', 'Shroomguard'], progress: [], unlocked: 0, done: false,
    },
  ];
  beforeEach(() => {
    stubBrowserApis();
    setAuthToken('token-7');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.startsWith(`${API}/api/heroes`)) return reply(HEROES);
      if (url === `${API}/api/favorite-heroes/7`) return reply({ favoriteHeroes: [] });
      if (url === `${API}/api/user/7`) return reply({ success: true, user: { available_heroes: NAMES, holo_heroes: [], shards: 140 } });
      if (url === `${API}/api/achievements`) return reply({ success: true, ...BOOK, tabs: { ...BOOK.tabs, legacies: LEGACIES } });
      return Promise.reject(new Error(`unexpected request ${url}`));
    }));
  });
  afterEach(() => {
    cleanup();
    setAuthToken(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('lists each legacy with its reward and each hero\'s progress toward it', async () => {
    const root = await openBinder();
    await openAchievements(root);
    expect(buttonByText(root, 'Legacies')?.textContent).toBe('Legacies 2');
    click(buttonByText(root, 'Legacies'));
    const veteran = entry(root, 'l_veteran');
    expect(veteran.className).toMatch(/ae--legacy ae-legacy-veteran is-done/);
    expect(text(veteran.querySelector('.ae-legacy-plaque'))).toBe('Veteran');
    expect(text(veteran.querySelector('.ae-name'))).toBe('Win 10 battles with one hero');
    expect(text(veteran.querySelector('.ae-legacy-reward'))).toBe('Reward: the Veteran legacy on that hero · unlocked on 1 hero');
    // Four heroes by name, the unlocked one first, then the rest counted
    const rows = Array.from(veteran.querySelectorAll('.ae-legacy-heroes li'));
    expect(rows.map(li => li.querySelector('b')?.textContent ?? li.textContent)).toEqual(['H01', 'H02', 'H03', 'H04', 'and 2 more heroes']);
    expect(rows[0].className).toBe('is-done');
    expect(text(rows[1].querySelector('.ae-legacy-num'))).toBe('7 / 10');
    // A legacy only some heroes can earn, and the player owns none of them
    expect(text(entry(root, 'l_venomous').querySelector('.ae-state'))).toBe('Only Assassin, Plague Spreader and Shroomguard can earn this.');
  });

  it('an older server with no legacies shows no Legacies tab', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.startsWith(`${API}/api/heroes`)) return reply(HEROES);
      if (url === `${API}/api/favorite-heroes/7`) return reply({ favoriteHeroes: [] });
      if (url === `${API}/api/user/7`) return reply({ success: true, user: { available_heroes: NAMES, holo_heroes: [], shards: 140 } });
      if (url === `${API}/api/achievements`) return reply({ success: true, ...BOOK });
      return Promise.reject(new Error(`unexpected request ${url}`));
    }));
    const root = await openBinder();
    await openAchievements(root);
    expect(buttonByText(root, 'Legacies')).toBeUndefined();
    expect(buttonByText(root, 'Rare feats')).toBeDefined();
  });
});
