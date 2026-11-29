// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HeroCollection from '../HeroCollection';
import { LAND_MS, OPENING_MS } from '../BinderOpening';
import { FORGE_DONE_MS, FORGE_END_MS, FORGE_HIT_MS, FORGE_LAND_MS, FORGE_SHARDS } from './craftForge';
import { DEFAULT_VIEW } from './binderRules';
import type { BinderHero } from './binderRules';
import { buttonByText, cleanup, click, render, settle, stubBrowserApis } from '../../testing/dom';
import config from '../../config';

const API = config.API_BASE_URL;
// The opening's stylesheet, read as text (vitest hands CSS imports over empty)
const openingCss = readFileSync(resolve(__dirname, '../../styles/Binder.css'), 'utf8');

// H01..H30 are enabled (HP rises with the number), Golem is disabled.
const hero = (name: string, HP: number, disabled = false): BinderHero => ({
  name, HP, Defense: 7, Accuracy: '+1', BasicAttack: '1D6', Ability: [], Special: null, disabled,
});
const NAMES = Array.from({ length: 30 }, (_, i) => `H${String(i + 1).padStart(2, '0')}`);
const HEROES = [...NAMES.map((n, i) => hero(n, i + 1)), hero('Golem', 40, true)];
const OWNED = NAMES.slice(0, 10);
const HOLO = ['H01', 'H02', 'H20']; // H20 is not owned, so it doesn't count
const FAVOURITES = ['H03', 'H25'];

const reply = (body: unknown, ok = true, status = ok ? 200 : 500) =>
  Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response);

type CraftReplyBody = { success?: boolean; available_heroes?: string[]; holo_heroes?: string[]; shards?: number; gilded_heroes?: string[] };

// shards: the player's balance (140), or null for an old server that sends none.
// craft / craftHolo: answers the craft (or holographic craft) request instead of the server's success.
function stubFetch(opts: {
  failHeroes?: boolean; shards?: number | null;
  craft?: (heroName: string) => Promise<Response>; craftHolo?: (heroName: string) => Promise<Response>;
  look?: (body: Record<string, string>) => Promise<Response>; // answers a saved look instead of the server's yes
} = {}) {
  let gilded: string[] = [];
  let looks: Record<string, Record<string, string>> = {};
  let favourites = [...FAVOURITES];
  let owned = [...OWNED];
  let holo = [...HOLO];
  let shards = opts.shards === undefined ? 140 : opts.shards;
  let failHeroes = !!opts.failHeroes;
  // A craft answered by the test changes the account as its yes says, so reading the account again shows it
  const asAnswered = (answer: Promise<Response>) => answer.then(response => {
    void response.json().then((body: CraftReplyBody | null) => {
      if (!body?.success) return;
      if (Array.isArray(body.available_heroes)) owned = body.available_heroes;
      if (Array.isArray(body.holo_heroes)) holo = body.holo_heroes;
      if (Array.isArray(body.gilded_heroes)) gilded = body.gilded_heroes;
      if (typeof body.shards === 'number') shards = body.shards;
    }, () => undefined);
    return response;
  });
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url.startsWith(`${API}/api/heroes`)) {
      if (failHeroes) { failHeroes = false; return reply({}, false); }
      return reply(HEROES);
    }
    if (url === `${API}/api/favorite-heroes/7`) return reply({ favoriteHeroes: favourites });
    if (url === `${API}/api/user/7`) {
      return reply({ success: true, user: {
        available_heroes: owned, holo_heroes: holo, gilded_heroes: gilded, hero_looks: looks, ...(shards === null ? {} : { shards }),
      } });
    }
    if (url === `${API}/api/shop/craft-holo` && init?.method === 'POST') {
      const { heroName } = JSON.parse(String(init.body)) as { heroName: string };
      if (opts.craftHolo) return asAnswered(opts.craftHolo(heroName));
      holo = [...holo, heroName];
      shards = (shards ?? 0) - 200;
      return reply({ success: true, heroName, hero: HEROES.find(h => h.name === heroName), shards, holo_heroes: holo, available_heroes: owned });
    }
    if (url === `${API}/api/shop/craft-gilded` && init?.method === 'POST') {
      const { heroName } = JSON.parse(String(init.body)) as { heroName: string };
      gilded = [...gilded, heroName];
      looks = { ...looks, [heroName]: { ...looks[heroName], border: 'gilded' } };
      shards = (shards ?? 0) - 300;
      return reply({ success: true, heroName, shards, gilded_heroes: gilded, hero_looks: looks });
    }
    if (url === `${API}/api/shop/look` && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, string>;
      if (opts.look) return opts.look(body);
      const { heroName, ...look } = body;
      looks = { ...looks, [heroName]: look };
      return reply({ success: true, heroName, hero_looks: looks });
    }
    if (url === `${API}/api/shop/craft` && init?.method === 'POST') {
      const { heroName } = JSON.parse(String(init.body)) as { heroName: string };
      if (opts.craft) return asAnswered(opts.craft(heroName));
      owned = [...owned, heroName];
      shards = (shards ?? 0) - 100;
      return reply({ success: true, heroName, hero: HEROES.find(h => h.name === heroName), shards, available_heroes: owned, heroCount: owned.length });
    }
    if (url === `${API}/api/toggle-favorite-hero` && init?.method === 'POST') {
      const { heroName } = JSON.parse(String(init.body)) as { heroName: string };
      favourites = favourites.includes(heroName) ? favourites.filter(n => n !== heroName) : [...favourites, heroName];
      return reply({ favoriteHeroes: favourites });
    }
    return Promise.reject(new Error(`unexpected request ${url}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function openBinder(props: Partial<React.ComponentProps<typeof HeroCollection>> = {}) {
  const root = render(<HeroCollection onClose={() => {}} userId={7} {...props} />);
  await settle();
  return root;
}

const pocketNames = (root: ParentNode) =>
  Array.from(root.querySelectorAll('.binder-pocket:not(.binder-pocket--empty)')).map(p => p.getAttribute('aria-label'));
const status = (root: ParentNode) => root.querySelector('.binder-status')?.textContent;
const panel = (root: ParentNode) => root.querySelector('.binder-panel') as HTMLElement | null;

function openPanel(root: ParentNode) {
  if (!panel(root)) click(root.querySelector('.binder-filter-btn'));
  return panel(root)!;
}

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function pressEscape() {
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
}

// Taps an arrow and sees the turn through: the leaf is laid on still, moves two frames later, and lands when its
// front face's animation ends. No card is made or dropped while it moves.
async function turnPage(root: ParentNode, arrow: '.binder-arrow--next' | '.binder-arrow--prev') {
  click(root.querySelector(arrow));
  expect(root.querySelector('.binder-book')!.className).toMatch(/binder-book--leafed/);
  expect(root.querySelector('.binder-book')!.className).not.toMatch(/binder-book--turning/);
  expect(root.querySelectorAll('.binder-leaf--front, .binder-leaf--back')).toHaveLength(2);
  await act(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
  expect(root.querySelector('.binder-book')!.className).toMatch(/binder-book--turning/);
  const cards = Array.from(root.querySelectorAll('.binder-card'));
  act(() => { root.querySelector('.binder-leaf--front')!.dispatchEvent(new Event('animationend', { bubbles: true })); });
  expect(root.querySelector('.binder-leaf, .binder-cast, .binder-shade')).toBeNull();
  expect(root.querySelector('.binder-book')!.className).toBe('binder-book');
  // The cards now showing are the very elements that were on the leaf's back and under its front
  Array.from(root.querySelectorAll('.binder-card')).forEach(card => expect(cards).toContain(card));
}

const pocket = (root: ParentNode, name: string) => root.querySelector(`.binder-pocket[aria-label="${name}"]`) as HTMLElement | null;

describe('the binder', () => {
  let consoleError: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    stubBrowserApis();
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    // Only the data hook's failure logs are expected; React warnings would show up here too.
    for (const [first] of consoleError.mock.calls) expect(String(first)).toMatch(/^Error (fetching heroes|crafting hero|saving look)/);
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens on All, sorted by name, with 12 pockets and the status line', async () => {
    stubFetch();
    const root = await openBinder();
    expect(root.querySelectorAll('.binder-pocket')).toHaveLength(12);
    expect(pocketNames(root)).toEqual(NAMES.slice(0, 12));
    expect(root.querySelectorAll('.binder-side--left .binder-pocket')).toHaveLength(6);
    expect(root.querySelectorAll('.binder-side--right .binder-pocket')).toHaveLength(6);
    expect(status(root)).toBe('Page 1 of 3 · 10 of 30 heroes · 2 holographic');
    expect(root.querySelector('.binder-filter-label')?.textContent).toBe('All · by name');
    expect(root.querySelector('.binder-filter-dot')).toBeNull();
    // Owned cards plain, unowned ones locked, favourites starred
    expect(pocket(root, 'H01')!.querySelector('.binder-card')!.className).not.toMatch(/binder-card--locked/);
    expect(pocket(root, 'H11')!.querySelector('.binder-card')!.className).toMatch(/binder-card--locked/);
    expect(pocket(root, 'H03')!.querySelector('.card-fav-star')).not.toBeNull();
    expect(pocket(root, 'H04')!.querySelector('.card-fav-star')).toBeNull();
    expect(root.querySelector('.coin, .victory-points')).toBeNull();
  });

  it('the filter panel changes the filter, sort and search, and resets to spread 0', async () => {
    stubFetch();
    const root = await openBinder();
    await turnPage(root, '.binder-arrow--next');
    expect(status(root)).toMatch(/^Page 2 of 3/);

    const btn = root.querySelector('.binder-filter-btn')!;
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    const p = openPanel(root);
    expect(btn.getAttribute('aria-expanded')).toBe('true');

    click(buttonByText(p, 'Owned'));
    expect(buttonByText(panel(root)!, 'Owned')!.getAttribute('aria-pressed')).toBe('true');
    expect(buttonByText(panel(root)!, 'All')!.getAttribute('aria-pressed')).toBe('false');
    expect(pocketNames(root)).toEqual(OWNED);
    expect(status(root)).toBe('Owned · Page 1 of 1 · 10 of 30 heroes · 2 holographic');
    expect(root.querySelector('.binder-filter-label')?.textContent).toBe('Owned · by name');
    expect(root.querySelector('.binder-filter-dot')).not.toBeNull();

    click(buttonByText(panel(root)!, 'HP'));
    expect(pocketNames(root)[0]).toBe('H10');
    expect(root.querySelector('.binder-filter-label')?.textContent).toBe('Owned · by HP');

    click(buttonByText(panel(root)!, 'All'));
    click(buttonByText(panel(root)!, 'Name'));
    await turnPage(root, '.binder-arrow--next');
    expect(status(root)).toMatch(/^Page 2 of 3/);
    type(panel(root)!.querySelector('input[type=search]') as HTMLInputElement, 'H2');
    expect(pocketNames(root)).toEqual(['H20', 'H21', 'H22', 'H23', 'H24', 'H25', 'H26', 'H27', 'H28', 'H29']);
    expect(status(root)).toMatch(/^Page 1 of 1/);

    pressEscape();
    expect(panel(root)).toBeNull();
  });

  it('signed out: no Favourites or Holographic filter and no favourite button', async () => {
    stubFetch();
    const root = await openBinder({ userId: undefined });
    const p = openPanel(root);
    expect(buttonByText(p, 'All')).toBeDefined();
    expect(buttonByText(p, 'Not owned')).toBeDefined();
    expect(buttonByText(p, 'Favourites')).toBeUndefined();
    expect(buttonByText(p, 'Holographic')).toBeUndefined();
    pressEscape();
    click(pocket(root, 'H01'));
    expect(root.querySelector('.binder-large')).not.toBeNull();
    expect(buttonByText(root, 'Add to favourites')).toBeUndefined();
    expect(buttonByText(root, 'Remove from favourites')).toBeUndefined();
  });

  it('the next arrow shows spread 2; prev from spread 1 wraps to the last', async () => {
    stubFetch();
    const root = await openBinder();
    await turnPage(root, '.binder-arrow--next');
    expect(status(root)).toMatch(/^Page 2 of 3/);
    expect(pocketNames(root)).toEqual(NAMES.slice(12, 24));
    await turnPage(root, '.binder-arrow--prev');
    expect(status(root)).toMatch(/^Page 1 of 3/);
    await turnPage(root, '.binder-arrow--prev');
    expect(status(root)).toMatch(/^Page 3 of 3/);
    expect(pocketNames(root)).toEqual(NAMES.slice(24));
    expect(root.querySelectorAll('.binder-pocket--empty')).toHaveLength(6);
  });

  it('shows No heroes match and hides the arrows', async () => {
    stubFetch();
    const root = await openBinder();
    type(openPanel(root).querySelector('input[type=search]') as HTMLInputElement, 'zzz');
    expect(root.querySelector('.binder-book')?.textContent).toContain('No heroes match');
    expect(pocketNames(root)).toEqual([]);
    expect(root.querySelector('.binder-arrow--prev')).toBeNull();
    expect(root.querySelector('.binder-arrow--next')).toBeNull();
  });

  it('tapping a pocket opens the large view; Escape closes it', async () => {
    stubFetch();
    const root = await openBinder();
    click(pocket(root, 'H11'));
    const large = root.querySelector('.binder-large')!;
    expect(large.getAttribute('role')).toBe('dialog');
    expect(large.getAttribute('aria-label')).toBe('H11');
    expect(large.querySelector('.hero-card')?.getAttribute('data-min-text-px')).toBe('12');
    // Any hero can be favourited, owned or not
    expect(buttonByText(large, 'Add to favourites')).toBeDefined();
    pressEscape();
    expect(root.querySelector('.binder-large')).toBeNull();
  });

  it('the large view stays on the hero after unfavouriting under the Favourites filter', async () => {
    stubFetch();
    const root = await openBinder();
    click(buttonByText(openPanel(root), 'Favourites'));
    pressEscape();
    expect(pocketNames(root)).toEqual(['H03', 'H25']);
    click(pocket(root, 'H03'));
    // An owned hero: the favourite star sits in the customize window's header
    const fav = () => root.querySelector('.binder-large .custom-fav') as HTMLButtonElement;
    expect(fav().getAttribute('aria-label')).toBe('Remove from favourites');
    expect(fav().getAttribute('aria-pressed')).toBe('true');
    click(fav());
    await settle();
    expect(pocketNames(root)).toEqual(['H25']);
    const large = root.querySelector('.binder-large')!;
    expect(large.getAttribute('aria-label')).toBe('H03');
    expect(fav().getAttribute('aria-label')).toBe('Add to favourites');
    expect(fav().getAttribute('aria-pressed')).toBe('false');
  });

  it('opens on initialHero\'s spread and lights its pocket', async () => {
    stubFetch();
    const root = await openBinder({ initialHero: 'H20' });
    expect(status(root)).toBe('Page 2 of 3 · 10 of 30 heroes · 2 holographic');
    expect(pocket(root, 'H20')!.className).toMatch(/binder-pocket--spotlight/);
    expect(pocket(root, 'H19')!.className).not.toMatch(/binder-pocket--spotlight/);
  });

  it('the X is over the closed binder and closes the binder without opening it', async () => {
    stubFetch();
    const onClose = vi.fn();
    const root = await openBinder({ onClose });
    expect(root.querySelector('.binder-opening')).not.toBeNull();
    // binder--unopened lifts the X over the opening (Binder.css)
    expect(root.querySelector('.binder')!.className).toMatch(/binder--unopened/);
    click(root.querySelector('.binder-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect((root.querySelector('.binder-opening') as HTMLElement).dataset.stage).toBe('closed');
  });

  it('Escape closes the binder while it sits closed', async () => {
    stubFetch();
    const onClose = vi.fn();
    const root = await openBinder({ onClose });
    expect(root.querySelector('.binder-opening')).not.toBeNull();
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('once the binder is open, the X is no longer lifted and Escape does not close the binder', async () => {
    stubFetch();
    const onClose = vi.fn();
    vi.useFakeTimers();
    try {
      const root = await openBinder({ onClose });
      click(root.querySelector('.binder-opening'));
      act(() => { vi.advanceTimersByTime(OPENING_MS); });
      expect(root.querySelector('.binder')!.className).not.toMatch(/binder--unopened/);
      act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  // jsdom does no hit-testing, so this checks the opening's own stylesheet: while it opens by itself, the overlay
  // keeps catching taps (a tap must not reach a hidden pocket or arrow under it), and a tap on it skips to the book.
  it('a tap during the opening is caught by the overlay and skips to the book', async () => {
    stubFetch();
    const style = document.head.appendChild(document.createElement('style'));
    style.textContent = openingCss;
    vi.useFakeTimers();
    try {
      const root = await openBinder();
      const opening = () => root.querySelector('.binder-opening') as HTMLElement;
      act(() => { vi.advanceTimersByTime(LAND_MS); });
      let elapsed = 0;
      for (const at of [1, OPENING_MS / 2, OPENING_MS - 1]) {
        act(() => { vi.advanceTimersByTime(at - elapsed); });
        elapsed = at;
        expect(opening().dataset.stage).toBe('opening');
        expect(getComputedStyle(opening()).pointerEvents).not.toBe('none');
      }
      click(opening());
      expect(root.querySelector('.binder-opening')).toBeNull();
      expect(root.querySelector('.binder-large')).toBeNull();
      expect(status(root)).toBe('Page 1 of 3 · 10 of 30 heroes · 2 holographic');
    } finally {
      vi.useRealTimers();
      style.remove();
    }
  });

  it('the lit pocket stays lit until the binder has opened by itself, then goes out', async () => {
    stubFetch();
    vi.useFakeTimers();
    try {
      const root = await openBinder({ initialHero: 'H20' });
      const lit = () => /binder-pocket--spotlight/.test(pocket(root, 'H20')!.className);
      act(() => { vi.advanceTimersByTime(LAND_MS); }); // the cover starts to open by itself
      expect(lit()).toBe(true);
      act(() => { vi.advanceTimersByTime(OPENING_MS - 1); });
      expect(root.querySelector('.binder-opening')).not.toBeNull();
      expect(lit()).toBe(true);
      act(() => { vi.advanceTimersByTime(1); });
      expect(root.querySelector('.binder-opening')).toBeNull();
      expect(lit()).toBe(true);
      act(() => { vi.advanceTimersByTime(1599); });
      expect(lit()).toBe(true);
      act(() => { vi.advanceTimersByTime(1); });
      expect(lit()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens on a disabled hero\'s spread', async () => {
    stubFetch();
    const root = await openBinder({ initialHero: 'Golem' });
    expect(root.querySelector('.binder-filter-label')?.textContent).toBe('Disabled · by name');
    expect(pocketNames(root)).toEqual(['Golem']);
    expect(pocket(root, 'Golem')!.querySelector('.binder-card')!.className).toMatch(/binder-card--disabled/);
    expect(pocket(root, 'Golem')!.className).toMatch(/binder-pocket--spotlight/);
  });

  it('a failed load shows Couldn\'t load the heroes. and Try again refetches', async () => {
    const fetchMock = stubFetch({ failHeroes: true });
    const root = await openBinder();
    expect(root.textContent).toContain("Couldn't load the heroes.");
    expect(root.querySelector('.binder-book')).toBeNull();
    const heroCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).startsWith(`${API}/api/heroes`)).length;
    expect(heroCalls()).toBe(1);
    click(buttonByText(root, 'Try again'));
    await settle();
    expect(heroCalls()).toBe(2);
    expect(root.textContent).not.toContain("Couldn't load the heroes.");
    expect(pocketNames(root)).toEqual(NAMES.slice(0, 12));
  });

  describe('shards and crafting', () => {
    const balance = (root: ParentNode) => root.querySelector('.binder-shards');
    const said = (root: ParentNode) => balance(root)?.querySelector('[role=status]')?.textContent;
    const shown = (root: ParentNode) => Number(balance(root)?.querySelector('b')?.textContent);
    const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
    const animationsOff = () => localStorage.setItem('heroscall.animSpeed', 'off');
    afterEach(() => {
      vi.useRealTimers();
      localStorage.clear();
    });
    const large = (root: ParentNode) => root.querySelector('.binder-large') as HTMLElement | null;
    const craftButton = (root: ParentNode) => buttonByText(large(root)!, 'Craft');
    const craftCalls = (fetchMock: ReturnType<typeof stubFetch>) =>
      fetchMock.mock.calls.filter(([url]) => url === `${API}/api/shop/craft`);
    // Opens H11 (not owned), taps Craft and, if asked, Yes, craft
    function startCraft(root: ParentNode, confirm = true) {
      click(pocket(root, 'H11'));
      click(craftButton(root));
      if (confirm) click(buttonByText(large(root)!, 'Yes, craft'));
    }

    it('the binder shows the shard balance', async () => {
      stubFetch();
      const root = await openBinder();
      // The crystal and the number show; a screen reader hears "140 shards", and again when it changes
      expect(balance(root)?.querySelector('svg.shard-icon')).not.toBeNull();
      expect(balance(root)?.querySelector('b')?.textContent).toBe('140');
      expect(balance(root)?.querySelector('b')?.getAttribute('aria-hidden')).toBe('true');
      expect(said(root)).toBe('140 shards');
    });

    it('signed out: no shard balance and no Craft button', async () => {
      stubFetch();
      const root = await openBinder({ userId: undefined });
      expect(balance(root)).toBeNull();
      click(pocket(root, 'H11'));
      expect(craftButton(root)).toBeUndefined();
    });

    it('no shards field shows 0', async () => {
      stubFetch({ shards: null });
      const root = await openBinder();
      expect(said(root)).toBe('0 shards');
    });

    it('a locked card\'s large view shows Craft with 100 shards', async () => {
      stubFetch();
      const root = await openBinder();
      click(pocket(root, 'H11'));
      const view = large(root)!;
      // The picture is grey with a padlock until the card is owned
      expect(view.querySelector('.binder-large-card')!.className).toMatch(/is-locked/);
      expect(view.querySelector('.binder-lock-tag')!.getAttribute('title')).toBe('Locked');
      expect(view.querySelector('.binder-craft-state')!.textContent!.trim()).toBe('Locked');
      expect(view.textContent).not.toContain('Not owned');
      // It simply shows the price: nothing about the normal card or its holographic
      expect(view.querySelector('.binder-craft-fine')).toBeNull();
      expect(view.textContent).not.toMatch(/holographic/i);
      const craft = craftButton(root)!;
      expect(craft.disabled).toBe(false);
      expect(craft.textContent).toBe('Craft100 shards');
      expect(craft.getAttribute('aria-label')).toBe('Craft H11 for 100 shards');
      expect(view.textContent).toContain('You have 140 shards. You will have 40 left.');
      expect(view.textContent).not.toMatch(/VP/);
    });

    it('an owned card\'s large view has no Craft button and no padlock', async () => {
      stubFetch();
      const root = await openBinder();
      click(pocket(root, 'H01'));
      expect(large(root)!.querySelector('.binder-craft-btn')).toBeNull();
      expect(large(root)!.querySelector('.binder-large-card')!.className).not.toMatch(/is-locked/);
      expect(large(root)!.querySelector('.binder-lock-tag')).toBeNull();
    });

    describe('the customize window', () => {
      const win = (root: ParentNode) => large(root)!;
      const rowNames = (root: ParentNode, row: string) =>
        Array.from(win(root).querySelectorAll(`[role=radiogroup][aria-label="${row}"] [role=radio] b`)).map(b => b.textContent);
      const checked = (root: ParentNode, row: string) =>
        win(root).querySelector(`[role=radiogroup][aria-label="${row}"] [role=radio][aria-checked=true] b`)?.textContent;
      const tile = (root: ParentNode, row: string, name: string) =>
        Array.from(win(root).querySelectorAll<HTMLButtonElement>(`[role=radiogroup][aria-label="${row}"] [role=radio]`))
          .find(b => b.querySelector('b')?.textContent === name)!;
      const face = (root: ParentNode) => win(root).querySelector('.binder-large-card')!;
      const lookCalls = (fetchMock: ReturnType<typeof stubFetch>) =>
        fetchMock.mock.calls.filter(([url]) => url === `${API}/api/shop/look`);

      it('an owned hero opens the window with only what it has: here Standard, Plain and Holographic, no legacy', async () => {
        stubFetch();
        const root = await openBinder();
        click(pocket(root, 'H01'));
        expect(win(root).className).toMatch(/binder-custom/);
        expect(win(root).querySelector('.custom-head small')!.textContent).toBe('Owned');
        expect(rowNames(root, 'Border')).toEqual(['Standard']);
        expect(rowNames(root, 'Rarity')).toEqual(['Plain', 'Holographic']);
        expect(rowNames(root, 'Legacy')).toEqual(['None']);
        // Nothing saved yet: the best finish it owns
        expect(checked(root, 'Rarity')).toBe('Holographic');
        expect(face(root).className).toMatch(/card-holo/);
        // A hero without a holographic lists Plain only
        click(win(root).querySelector('.binder-large-close'));
        click(pocket(root, 'H03'));
        expect(rowNames(root, 'Rarity')).toEqual(['Plain']);
      });

      it('tapping a tile equips it at once and saves the look', async () => {
        const fetchMock = stubFetch();
        const root = await openBinder();
        click(pocket(root, 'H01'));
        click(tile(root, 'Rarity', 'Plain'));
        expect(face(root).className).not.toMatch(/card-holo/);
        await settle();
        expect(lookCalls(fetchMock)).toHaveLength(1);
        expect(JSON.parse(String(lookCalls(fetchMock)[0][1]?.body))).toEqual({ heroName: 'H01', border: 'none', rarity: 'plain', legacy: 'none' });
        expect(checked(root, 'Rarity')).toBe('Plain');
        // The pocket shows the hero as equipped too
        expect(pocket(root, 'H01')!.querySelector('.binder-card')!.className).not.toMatch(/card-holo/);
      });

      it('a refused look puts the old one back and says so', async () => {
        stubFetch({ look: () => reply({ success: false, message: 'nope' }, false, 400) });
        const root = await openBinder();
        click(pocket(root, 'H01'));
        click(tile(root, 'Rarity', 'Plain'));
        await settle();
        expect(checked(root, 'Rarity')).toBe('Holographic');
        expect(face(root).className).toMatch(/card-holo/);
        expect(win(root).querySelector('[role=alert]')?.textContent).toBe("That couldn't be saved right now.");
      });

      it('Craft Gilded asks in a pop-up, previews the border, and once crafted lists and equips it', async () => {
        vi.useFakeTimers();
        animationsOff();
        const fetchMock = stubFetch({ shards: 400 });
        const root = await openBinder();
        click(pocket(root, 'H03'));
        expect(face(root).className).not.toMatch(/card-gilded/);
        click(buttonByText(win(root), 'Craft Gilded · 300'));
        const pop = win(root).querySelector('.custom-pop')!;
        expect(pop.querySelector('h4')!.textContent).toBe('Craft Gilded');
        expect(pop.textContent).toContain('Give H03 the gold-leaf Gilded border for 300 shards? You will have 100 left.');
        // The card behind shows the border as a preview
        expect(face(root).className).toMatch(/card-gilded/);
        expect(win(root).querySelector('.custom-preview-tag')).not.toBeNull();
        // Cancel: nothing spent, no border
        click(buttonByText(pop as HTMLElement, 'Cancel'));
        expect(face(root).className).not.toMatch(/card-gilded/);
        click(buttonByText(win(root), 'Craft Gilded · 300'));
        click(buttonByText(win(root).querySelector('.custom-pop') as HTMLElement, 'Yes, craft'));
        await settle();
        const calls = fetchMock.mock.calls.filter(([url]) => url === `${API}/api/shop/craft-gilded`);
        expect(calls).toHaveLength(1);
        expect(JSON.parse(String(calls[0][1]?.body))).toEqual({ heroName: 'H03' });
        expect(win(root).querySelector('.custom-pop')).toBeNull();
        expect(rowNames(root, 'Border')).toEqual(['Standard', 'Gilded']);
        expect(checked(root, 'Border')).toBe('Gilded');
        expect(face(root).className).toMatch(/card-gilded/);
        expect(buttonByText(win(root), 'Craft Gilded')).toBeUndefined();
        expect(win(root).querySelector('.custom-wallet')!.textContent).toBe('100');
      });

      it('the Gilded animation holds the border back until the gold has traced the frame', async () => {
        vi.useFakeTimers();
        stubFetch({ shards: 400 });
        const root = await openBinder();
        click(pocket(root, 'H03'));
        click(buttonByText(win(root), 'Craft Gilded · 300'));
        click(buttonByText(win(root).querySelector('.custom-pop') as HTMLElement, 'Yes, craft'));
        await settle();
        expect(win(root).className).toMatch(/gild-shards/);
        expect(face(root).className).not.toMatch(/card-gilded/);
        advance(650);
        expect(win(root).className).toMatch(/gild-trace/);
        expect(win(root).querySelector('.custom-gild-trace')).not.toBeNull();
        expect(face(root).className).not.toMatch(/card-gilded/);
        advance(1250);
        expect(win(root).className).toMatch(/gild-flash/);
        expect(face(root).className).toMatch(/card-gilded/);
        expect(face(root).className).toMatch(/is-just-gilded/);
        expect(win(root).querySelectorAll('.custom-gild-burst i').length).toBe(28);
        advance(1300);
        expect(win(root).className).not.toMatch(/gild-/);
        expect(face(root).className).toMatch(/card-gilded/);
      });

      it('with fewer than 300 shards the Gilded pop-up says how many more and cannot craft', async () => {
        const fetchMock = stubFetch({ shards: 140 });
        const root = await openBinder();
        click(pocket(root, 'H03'));
        click(buttonByText(win(root), 'Craft Gilded · 300'));
        const pop = win(root).querySelector('.custom-pop') as HTMLElement;
        expect(pop.textContent).toContain('You have 140: 160 more needed.');
        expect(buttonByText(pop, 'Yes, craft')!.disabled).toBe(true);
        await settle();
        expect(fetchMock.mock.calls.filter(([url]) => url === `${API}/api/shop/craft-gilded`)).toHaveLength(0);
      });
    });

    it('with 60 shards Craft is disabled and says 40 more are needed', async () => {
      const fetchMock = stubFetch({ shards: 60 });
      const root = await openBinder();
      click(pocket(root, 'H11'));
      const craft = craftButton(root)!;
      expect(craft.disabled).toBe(true);
      expect(large(root)!.textContent).toContain('40 more shards needed');
      expect(large(root)!.textContent).toContain('You have 60 of 100.');
      click(craft);
      expect(buttonByText(large(root)!, 'Yes, craft')).toBeUndefined();
      expect(craftCalls(fetchMock)).toHaveLength(0);
    });

    it('tapping Craft asks first; Cancel sends nothing and returns to the large view', async () => {
      const fetchMock = stubFetch();
      const root = await openBinder();
      startCraft(root, false);
      const view = large(root)!;
      expect(view.textContent).toContain('Craft H11 for 100 shards?');
      expect(view.textContent).toContain('You will have 40 shards left.');
      expect(craftButton(root)).toBeUndefined();
      click(buttonByText(view, 'Cancel'));
      expect(large(root)).not.toBeNull();
      expect(buttonByText(large(root)!, 'Yes, craft')).toBeUndefined();
      expect(craftButton(root)).toBeDefined();
      await settle();
      expect(craftCalls(fetchMock)).toHaveLength(0);
    });

    it('"Yes, craft" sends exactly one request, naming only the hero', async () => {
      const fetchMock = stubFetch();
      const root = await openBinder();
      startCraft(root);
      await settle();
      expect(craftCalls(fetchMock)).toHaveLength(1);
      expect(JSON.parse(String(craftCalls(fetchMock)[0][1]?.body))).toEqual({ heroName: 'H11' });
    });

    it('crafting plays the craft animation, then the card is owned', async () => {
      vi.useFakeTimers();
      stubFetch();
      const root = await openBinder();
      startCraft(root);
      await settle();
      // The server has said yes: the forge starts on the card, which is still grey in the large view and its pocket
      const view = large(root)!;
      expect(view.dataset.forge).toBe('shell');
      expect(view.querySelectorAll('.binder-forge-shell polygon')).toHaveLength(FORGE_SHARDS);
      expect(view.querySelector('.binder-forge-foil')).toBeNull(); // the foil ending is a holographic craft's only
      expect(view.querySelector('.binder-large-card')!.className).toMatch(/is-locked/);
      expect(pocket(root, 'H11')!.className).toMatch(/binder-pocket--locked/);
      expect(status(root)).toBe('Page 1 of 3 · 10 of 30 heroes · 2 holographic');
      // A screen reader hears the new balance once; the number on show counts down as the shards leave
      expect(said(root)).toBe('40 shards');
      expect(shown(root)).toBe(140);
      advance(700);
      expect(shown(root)).toBeLessThan(140);
      expect(shown(root)).toBeGreaterThan(40);
      // Nothing closes it while it plays
      pressEscape();
      click(large(root));
      click(large(root)!.querySelector('.binder-large-close'));
      expect(large(root)).not.toBeNull();
      advance(FORGE_HIT_MS - 700 - 1);
      expect(shown(root)).toBe(40);
      expect(large(root)!.dataset.forge).toBe('shell');
      // The strike: the shell is off and the card is in colour
      advance(1);
      expect(large(root)!.dataset.forge).toBe('struck');
      expect(large(root)!.querySelector('.binder-large-card')!.className).not.toMatch(/is-locked/);
      advance(FORGE_DONE_MS - FORGE_HIT_MS);
      expect(large(root)!.dataset.forge).toBe('done');
      expect(large(root)!.querySelector('.binder-craft-done')?.textContent).toBe('Crafted!H11 joins your binder.');
      // Home: the card lands in its pocket, which lights for a moment
      advance(FORGE_LAND_MS - FORGE_DONE_MS - 1);
      expect(large(root)).not.toBeNull();
      expect(pocket(root, 'H11')!.className).toMatch(/binder-pocket--locked/);
      advance(1);
      // The landing reads the account again: its answer arrives inside the test
      await settle();
      expect(large(root)).toBeNull();
      expect(pocket(root, 'H11')!.className).not.toMatch(/binder-pocket--locked/);
      expect(pocket(root, 'H11')!.className).toMatch(/binder-pocket--spotlight/);
      expect(pocket(root, 'H11')!.dataset.forge).toBeUndefined();
      expect(status(root)).toBe('Page 1 of 3 · 11 of 30 heroes · 2 holographic');
      advance(FORGE_END_MS - FORGE_LAND_MS);
      expect(pocket(root, 'H11')!.className).not.toMatch(/binder-pocket--spotlight/);
      expect(root.querySelector('.binder-fx')?.childElementCount).toBe(0);
      expect(shown(root)).toBe(40);
      // About five seconds from the tap to the pocket, as approved
      expect(FORGE_LAND_MS).toBeGreaterThan(4500);
      expect(FORGE_LAND_MS).toBeLessThan(5500);
    });

    it('crafting under the Not owned filter keeps the pocket there for the card to land in', async () => {
      vi.useFakeTimers();
      stubFetch();
      const root = await openBinder({ initialView: { ...DEFAULT_VIEW, filter: 'not-owned' } });
      startCraft(root);
      await settle();
      advance(FORGE_LAND_MS);
      expect(pocket(root, 'H11')!.className).toMatch(/binder-pocket--spotlight/);
      advance(FORGE_END_MS - FORGE_LAND_MS);
      expect(pocket(root, 'H11')).toBeNull(); // owned now, so it leaves the Not owned list
    });

    it('animation off makes it owned at once', async () => {
      vi.useFakeTimers();
      animationsOff();
      stubFetch();
      const root = await openBinder();
      startCraft(root);
      await settle();
      expect(large(root)).toBeNull();
      expect(pocket(root, 'H11')!.className).toBe('binder-pocket');
      expect(shown(root)).toBe(40);
      expect(said(root)).toBe('40 shards');
      expect(status(root)).toBe('Page 1 of 3 · 11 of 30 heroes · 2 holographic');
      expect(root.querySelector('.binder-fx')?.childElementCount).toBe(0);
      expect(root.querySelector('[data-forge]')).toBeNull();
      advance(FORGE_END_MS);
      expect(pocket(root, 'H11')!.className).toBe('binder-pocket');
    });

    it('a failed craft plays no animation', async () => {
      vi.useFakeTimers();
      let answer: (r: Response) => void = () => {};
      stubFetch({ craft: () => new Promise<Response>(resolve => { answer = resolve; }) });
      const root = await openBinder();
      startCraft(root);
      await settle();
      // Waiting for the server: a quiet line, no forge, and the large view cannot be closed from under the answer
      expect(large(root)!.querySelector('.binder-craft-wait')?.textContent).toBe('Crafting\u2026');
      expect(root.querySelector('[data-forge]')).toBeNull();
      advance(3000);
      expect(root.querySelector('[data-forge]')).toBeNull();
      expect(shown(root)).toBe(140);
      pressEscape();
      click(large(root));
      click(large(root)!.querySelector('.binder-large-close'));
      expect(large(root)).not.toBeNull();

      await act(async () => {
        answer({ ok: false, status: 400, json: () => Promise.resolve({ success: false, message: 'Not enough shards.' }) } as Response);
      });
      await settle();
      expect(large(root)!.querySelector('[role=alert]')?.textContent).toBe('Not enough shards.');
      expect(large(root)!.querySelector('.binder-craft-wait')).toBeNull();
      advance(FORGE_END_MS);
      expect(root.querySelector('[data-forge]')).toBeNull();
      expect(root.querySelector('.binder-fx')?.childElementCount).toBe(0);
      expect(large(root)!.querySelector('.binder-large-card')!.className).toMatch(/is-locked/);
      expect(pocket(root, 'H11')!.className).toMatch(/binder-pocket--locked/);
      expect(shown(root)).toBe(140);
      expect(said(root)).toBe('140 shards');
      // Settled, so it closes again
      pressEscape();
      expect(large(root)).toBeNull();
    });

    it('after a craft times out the large view can be closed', async () => {
      vi.useFakeTimers();
      // A stalled connection: no answer until the request is aborted
      const fetchMock = stubFetch({
        craft: () => new Promise<Response>((_, reject) => {
          const init = fetchMock.mock.calls[fetchMock.mock.calls.length - 1][1];
          init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
        }),
      });
      const root = await openBinder();
      startCraft(root);
      await settle();
      expect(large(root)!.querySelector('.binder-craft-wait')?.textContent).toBe('Crafting…');
      pressEscape();
      expect(large(root)).not.toBeNull();

      advance(15000);
      await settle();
      expect(large(root)!.querySelector('[role=alert]')?.textContent).toBe("Crafting isn't available right now.");
      expect(large(root)!.querySelector('.binder-craft-wait')).toBeNull();
      expect(large(root)!.querySelector('.binder-large-card')!.className).toMatch(/is-locked/);
      expect(pocket(root, 'H11')!.className).toMatch(/binder-pocket--locked/);
      expect(said(root)).toBe('140 shards');
      pressEscape();
      expect(large(root)).toBeNull();
    });

    it('a lobby refresh that throws after the server said yes still crafts: the forge plays and the card is owned', async () => {
      vi.useFakeTimers();
      stubFetch();
      const root = await openBinder({ onPurchaseComplete: () => { throw new Error('lobby refresh failed'); } });
      startCraft(root);
      await settle();
      expect(large(root)!.querySelector('[role=alert]')).toBeNull();
      expect(large(root)!.dataset.forge).toBe('shell');
      advance(FORGE_LAND_MS);
      // The landing reads the account again: its answer arrives inside the test
      await settle();
      expect(large(root)).toBeNull();
      expect(pocket(root, 'H11')!.className).not.toMatch(/binder-pocket--locked/);
      expect(status(root)).toBe('Page 1 of 3 · 11 of 30 heroes · 2 holographic');
      advance(FORGE_END_MS - FORGE_LAND_MS);
    });

    it('a craft that fails with everything offline keeps the binder as it was', async () => {
      stubFetch();
      const root = await openBinder();
      // The connection drops: the craft and the refresh after it both fail
      vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
      startCraft(root);
      await settle();
      expect(root.textContent).not.toContain("Couldn't load the heroes.");
      expect(large(root)!.querySelector('[role=alert]')?.textContent).toBe("Crafting isn't available right now.");
      expect(large(root)!.querySelector('.binder-large-card')!.className).toMatch(/is-locked/);
      expect(pocket(root, 'H01')!.className).not.toMatch(/binder-pocket--locked/);
      expect(pocket(root, 'H11')!.className).toMatch(/binder-pocket--locked/);
      expect(status(root)).toBe('Page 1 of 3 · 10 of 30 heroes · 2 holographic');
      expect(said(root)).toBe('140 shards');
    });

    it('after "You already have this hero." the binder reloads and shows the card owned', async () => {
      const fetchMock = stubFetch({ craft: () => reply({ success: false, message: 'You already have this hero.' }, false, 400) });
      const base = fetchMock.getMockImplementation()!;
      // Crafted from another tab: the server has the hero although this binder showed it locked
      let serverOwnsIt = false;
      vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
        if (url === `${API}/api/shop/craft`) serverOwnsIt = true;
        if (url === `${API}/api/user/7` && serverOwnsIt) {
          return reply({ success: true, user: { available_heroes: [...OWNED, 'H11'], holo_heroes: HOLO, shards: 140 } });
        }
        return base(url, init);
      }));
      const root = await openBinder();
      startCraft(root);
      await settle();
      expect(pocket(root, 'H11')!.className).not.toMatch(/binder-pocket--locked/);
      expect(large(root)!.querySelector('.binder-large-card')!.className).not.toMatch(/is-locked/);
      expect(status(root)).toBe('Page 1 of 3 · 11 of 30 heroes · 2 holographic');
    });

    it('focus goes to the large view\'s X while a craft is out, and to the crafted hero\'s pocket after', async () => {
      animationsOff();
      let answer: (r: Response) => void = () => {};
      stubFetch({ craft: () => new Promise<Response>(resolve => { answer = resolve; }) });
      const root = await openBinder();
      startCraft(root);
      await settle();
      expect(document.activeElement).toBe(large(root)!.querySelector('.binder-large-close'));
      await act(async () => {
        answer({ ok: true, status: 200, json: () => Promise.resolve({ success: true, heroName: 'H11', shards: 40, available_heroes: [...OWNED, 'H11'] }) } as Response);
      });
      await settle();
      expect(large(root)).toBeNull();
      expect(document.activeElement).toBe(pocket(root, 'H11'));
    });

    it('a refusal shows the server\'s message', async () => {
      stubFetch({ craft: () => reply({ success: false, message: 'You already have this hero.' }, false, 400) });
      const root = await openBinder();
      startCraft(root);
      await settle();
      const view = large(root)!;
      expect(view.querySelector('[role=alert]')?.textContent).toBe('You already have this hero.');
      expect(buttonByText(view, 'Yes, craft')).toBeUndefined(); // back to the large view
      expect(pocket(root, 'H11')!.className).toMatch(/binder-pocket--locked/);
      expect(said(root)).toBe('140 shards');
    });

    it('a 404 shows "Crafting isn\'t available right now."', async () => {
      stubFetch({ craft: () => reply({}, false, 404) });
      const root = await openBinder();
      startCraft(root);
      await settle();
      expect(large(root)!.querySelector('[role=alert]')?.textContent).toBe("Crafting isn't available right now.");
    });

    it('a second tap while crafting sends nothing', async () => {
      animationsOff();
      let answer: (r: Response) => void = () => {};
      const fetchMock = stubFetch({ craft: () => new Promise<Response>(resolve => { answer = resolve; }) });
      const root = await openBinder();
      startCraft(root);
      await settle();
      const yes = buttonByText(large(root)!, 'Yes, craft')!;
      expect(yes.disabled).toBe(true);
      // A tap the disabled button would swallow, sent straight to its handler
      act(() => { yes.disabled = false; yes.click(); });
      await settle();
      expect(craftCalls(fetchMock)).toHaveLength(1);
      await act(async () => {
        answer({ ok: true, status: 200, json: () => Promise.resolve({ success: true, heroName: 'H11', shards: 40, available_heroes: [...OWNED, 'H11'] }) } as Response);
      });
      await settle();
      expect(pocket(root, 'H11')!.className).not.toMatch(/binder-pocket--locked/);
    });

    it('a craft tells the lobby, so its user is current when the binder closes', async () => {
      stubFetch();
      const onPurchaseComplete = vi.fn();
      const root = await openBinder({ onPurchaseComplete });
      startCraft(root);
      await settle();
      expect(onPurchaseComplete).toHaveBeenCalledTimes(1);
    });

    describe('crafting a holographic', () => {
      // H04 is owned and not holographic; H01 is owned and holographic; H11 is not owned
      const holoButton = (root: ParentNode) => buttonByText(large(root)!, 'Craft Holographic') ?? null;
      const pop = (root: ParentNode) => large(root)!.querySelector('.custom-pop') as HTMLElement | null;
      const holoCalls = (fetchMock: ReturnType<typeof stubFetch>) =>
        fetchMock.mock.calls.filter(([url]) => url === `${API}/api/shop/craft-holo`);
      const rarities = (root: ParentNode) =>
        Array.from(large(root)!.querySelectorAll('[role=radiogroup][aria-label="Rarity"] [role=radio] b')).map(b => b.textContent);
      // Opens H04, taps Craft Holographic and, if asked, Yes, craft
      function startHolo(root: ParentNode, confirm = true) {
        click(pocket(root, 'H04'));
        click(holoButton(root));
        if (confirm) click(buttonByText(pop(root)!, 'Yes, craft'));
      }

      it('an owned card without its holographic offers Craft Holographic · 200 beside Rarity; one with it does not', async () => {
        const fetchMock = stubFetch({ shards: 260 });
        const root = await openBinder();
        click(pocket(root, 'H04'));
        expect(holoButton(root)!.textContent!.trim()).toBe('Craft Holographic · 200');
        click(holoButton(root));
        expect(pop(root)!.textContent).toContain('Add the holographic finish to H04 for 200 shards? You will have 60 left.');
        // The card behind previews the finish
        expect(large(root)!.querySelector('.binder-large-card')!.className).toMatch(/card-holo/);
        click(buttonByText(pop(root)!, 'Cancel'));
        expect(pop(root)).toBeNull();
        expect(large(root)!.querySelector('.binder-large-card')!.className).not.toMatch(/card-holo/);
        await settle();
        expect(holoCalls(fetchMock)).toHaveLength(0);
        click(large(root)!.querySelector('.binder-large-close'));
        click(pocket(root, 'H01'));
        expect(holoButton(root)).toBeNull();
      });

      it('with 150 shards the pop-up says 50 more are needed and Yes, craft is off', async () => {
        const fetchMock = stubFetch({ shards: 150 });
        const root = await openBinder();
        startHolo(root, false);
        expect(pop(root)!.textContent).toContain('You have 150: 50 more needed.');
        expect(pop(root)!.textContent).toContain('A hero you already own, pulled from a pack, gives 10 shards.');
        expect(buttonByText(pop(root)!, 'Yes, craft')!.disabled).toBe(true);
        await settle();
        expect(holoCalls(fetchMock)).toHaveLength(0);
      });

      it('crafting plays the forge on the card, ends on the holographic finish and lowers the balance', async () => {
        vi.useFakeTimers();
        const fetchMock = stubFetch({ shards: 260 });
        const onPurchaseComplete = vi.fn();
        const root = await openBinder({ onPurchaseComplete });
        startHolo(root);
        await settle();
        expect(holoCalls(fetchMock)).toHaveLength(1);
        expect(JSON.parse(String(holoCalls(fetchMock)[0][1]?.body))).toEqual({ heroName: 'H04' });
        expect(onPurchaseComplete).toHaveBeenCalledTimes(1);
        const face = () => large(root)!.querySelector('.binder-large-card')!;
        // The pop-up steps aside: the forge plays on the card, with the foil layer waiting over its face
        expect(pop(root)).toBeNull();
        expect(large(root)!.dataset.forge).toBe('shell');
        expect(large(root)!.querySelectorAll('.binder-forge-shell polygon')).toHaveLength(FORGE_SHARDS);
        expect(large(root)!.querySelectorAll('.binder-forge .binder-forge-foil')).toHaveLength(1);
        expect(face().className).not.toMatch(/card-holo/);
        expect(said(root)).toBe('60 shards');
        expect(shown(root)).toBe(260);
        advance(FORGE_HIT_MS);
        expect(large(root)!.dataset.forge).toBe('struck');
        expect(face().className).toMatch(/card-holo/);
        expect(shown(root)).toBe(60);
        advance(FORGE_DONE_MS - FORGE_HIT_MS);
        expect(large(root)!.querySelector('.binder-craft-done')?.textContent).toBe('Crafted!H04 is now holographic.');
        advance(FORGE_LAND_MS - FORGE_DONE_MS);
        await settle();
        expect(large(root)).toBeNull();
        expect(status(root)).toBe('Page 1 of 3 · 10 of 30 heroes · 3 holographic');
        expect(pocket(root, 'H04')!.querySelector('.binder-card')!.className).toMatch(/card-holo/);
        advance(FORGE_END_MS - FORGE_LAND_MS);
        expect(root.querySelector('.binder-fx')?.childElementCount).toBe(0);
        expect(root.querySelector('[data-forge]')).toBeNull();
        // Now holographic: listed and equipped, and the craft is gone
        click(pocket(root, 'H04'));
        expect(holoButton(root)).toBeNull();
        expect(rarities(root)).toEqual(['Plain', 'Holographic']);
      });

      it('after a craft the balance and the next craft follow the account, step shards the reply left out included', async () => {
        vi.useFakeTimers();
        const server = stubFetch({ shards: 380 });
        let crafted = false;
        const fetchMock = vi.fn((url: string, init?: RequestInit) => {
          if (url === `${API}/api/shop/craft-holo` && init?.method === 'POST') {
            crafted = true;
            // 380 - 200: the reply leaves out the 20 step shards this craft paid (Craft cards, Own holographics)
            return reply({ success: true, heroName: 'H04', shards: 180, holo_heroes: [...HOLO, 'H04'], available_heroes: OWNED });
          }
          if (url === `${API}/api/user/7` && crafted) {
            return reply({ success: true, user: { available_heroes: OWNED, holo_heroes: [...HOLO, 'H04'], shards: 200 } });
          }
          return server(url, init);
        });
        vi.stubGlobal('fetch', fetchMock);
        const userLoads = () => fetchMock.mock.calls.filter(([url]) => url === `${API}/api/user/7`).length;
        const root = await openBinder();
        expect(userLoads()).toBe(1);
        startHolo(root);
        await settle();
        expect(said(root)).toBe('180 shards');
        advance(FORGE_HIT_MS);
        advance(FORGE_DONE_MS - FORGE_HIT_MS);
        advance(FORGE_LAND_MS - FORGE_DONE_MS);
        expect(large(root)).toBeNull();
        expect(userLoads()).toBe(2);
        await settle();
        expect(said(root)).toBe('200 shards');
        advance(FORGE_END_MS - FORGE_LAND_MS);
        // A second card's holographic is affordable: no shortfall in its pop-up
        click(pocket(root, 'H05'));
        click(holoButton(root));
        expect(pop(root)!.textContent).toContain('You will have 0 left.');
        expect(buttonByText(pop(root)!, 'Yes, craft')!.disabled).toBe(false);
      });

      it('animations off: the card is holographic at once', async () => {
        vi.useFakeTimers();
        animationsOff();
        stubFetch({ shards: 260 });
        const root = await openBinder();
        startHolo(root);
        await settle();
        expect(large(root)).toBeNull();
        expect(root.querySelector('[data-forge]')).toBeNull();
        expect(pocket(root, 'H04')!.querySelector('.binder-card')!.className).toMatch(/card-holo/);
        expect(shown(root)).toBe(60);
        expect(status(root)).toBe('Page 1 of 3 · 10 of 30 heroes · 3 holographic');
        click(pocket(root, 'H04'));
        expect(large(root)!.querySelector('.binder-large-card')!.className).toMatch(/card-holo/);
        expect(holoButton(root)).toBeNull();
      });

      it('a failed holographic craft plays no forge and says why in the pop-up', async () => {
        vi.useFakeTimers();
        let answer: (r: Response) => void = () => {};
        const fetchMock = stubFetch({ shards: 260, craftHolo: () => new Promise<Response>(resolve => { answer = resolve; }) });
        const root = await openBinder();
        startHolo(root);
        await settle();
        // A second tap while the first is out sends nothing
        const yes = buttonByText(pop(root)!, 'Yes, craft')!;
        expect(yes.disabled).toBe(true);
        act(() => { yes.disabled = false; yes.click(); });
        await settle();
        expect(holoCalls(fetchMock)).toHaveLength(1);
        expect(pop(root)!.querySelector('.binder-craft-wait')?.textContent).toBe('Crafting…');
        await act(async () => {
          answer({ ok: false, status: 400, json: () => Promise.resolve({ success: false, message: 'Not enough shards.' }) } as Response);
        });
        await settle();
        expect(pop(root)!.querySelector('[role=alert]')?.textContent).toBe('Not enough shards.');
        advance(FORGE_END_MS);
        expect(root.querySelector('[data-forge]')).toBeNull();
        expect(root.querySelector('.binder-forge')).toBeNull();
        expect(shown(root)).toBe(260);
        expect(status(root)).toBe('Page 1 of 3 · 10 of 30 heroes · 2 holographic');
      });

      it('a 404 shows "Crafting isn\'t available right now."', async () => {
        stubFetch({ shards: 260, craftHolo: () => reply({}, false, 404) });
        const root = await openBinder();
        startHolo(root);
        await settle();
        expect(pop(root)!.querySelector('[role=alert]')?.textContent).toBe("Crafting isn't available right now.");
        expect(said(root)).toBe('260 shards');
      });

      it('a locked card still shows the 100-shard Craft only', async () => {
        stubFetch({ shards: 260 });
        const root = await openBinder();
        click(pocket(root, 'H11'));
        expect(holoButton(root)).toBeNull();
        const crafts = Array.from(large(root)!.querySelectorAll('.binder-craft-btn'));
        expect(crafts).toHaveLength(1);
        expect(crafts[0].textContent).toBe('Craft100 shards');
      });
    });
  });

  describe('the filter fade', () => {
    let animate: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      animate = vi.fn();
      (Element.prototype as { animate?: unknown }).animate = animate; // jsdom has no Web Animations
    });
    afterEach(() => {
      delete (Element.prototype as { animate?: unknown }).animate;
      localStorage.clear();
    });
    const fadedPages = () => animate.mock.instances.map(el => (el as Element).className);

    it('fades both pages in over 140 ms on a filter or sort change, and not on a page turn or while typing in search', async () => {
      stubFetch();
      const root = await openBinder();
      click(root.querySelector('.binder-arrow--next'));
      expect(animate).not.toHaveBeenCalled(); // nothing fades when the binder opens or a page turns

      click(buttonByText(openPanel(root), 'Owned'));
      expect(fadedPages()).toEqual(['binder-page', 'binder-page']);
      expect(animate.mock.calls[0]).toEqual([[{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' }]);

      click(buttonByText(panel(root)!, 'HP'));
      expect(animate).toHaveBeenCalledTimes(4);

      type(panel(root)!.querySelector('input[type=search]') as HTMLInputElement, 'H0');
      expect(pocketNames(root)).toHaveLength(9);
      expect(animate).toHaveBeenCalledTimes(4);
    });

    it('does not fade with battle animations off', async () => {
      localStorage.setItem('heroscall.animSpeed', 'off');
      stubFetch();
      const root = await openBinder();
      click(buttonByText(openPanel(root), 'Owned'));
      expect(pocketNames(root)).toEqual(OWNED);
      expect(animate).not.toHaveBeenCalled();
      expect(root.querySelector('.binder')!.className).toMatch(/binder--still/);
    });
  });
});
