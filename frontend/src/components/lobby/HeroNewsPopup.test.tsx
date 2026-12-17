// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config', () => ({ default: { IMAGE_BASE_URL: 'http://img.test', API_BASE_URL: '', SOCKET_URL: '' } }));
const animSpeed = vi.hoisted(() => ({ value: 'normal' }));
vi.mock('../../battleAnimations', async original => ({
  ...(await original<typeof import('../../battleAnimations')>()),
  getAnimSpeed: () => animSpeed.value,
}));

import { act } from 'react';
import HeroNewsPopup, { heroNewsEntranceMs } from './HeroNewsPopup';
import { newsPages, type NewsPage, type NewsRelease } from '../../lobby/heroNews';
import type { Hero } from '../../types';
import { buttonByText, cleanup, click, render, stubBrowserApis } from '../../testing/dom';

const hero = (name: string, extra: Partial<Hero> = {}): Hero => ({
  name, HP: 16, Defense: 6, Accuracy: '+1', BasicAttack: '1D6',
  Ability: [{ name: 'Strike', description: 'Deal 1D6 damage to the target.' }],
  Special: [{ name: 'Grit', description: 'Below 10 HP, it can attack twice per turn.' }],
  ...extra,
} as Hero);

const HEROES = ['Crusher', 'Planar', 'Ranger', 'Angel', 'Paladin', 'Berserker'].map(name => hero(name));

const fiveNew: NewsRelease = { id: 'a', newHeroes: ['Crusher', 'Planar', 'Ranger', 'Angel', 'Paladin'], changes: [] };
const twoNew: NewsRelease = { id: 'b', newHeroes: ['Crusher', 'Planar'], changes: [] };
// Planar was weaker before (a buff); Berserker was stronger before (a nerf)
const buff: NewsRelease = {
  id: 'c', newHeroes: [], changes: [{
    hero: 'Planar', text: 'buff',
    before: { HP: 14, Defense: 6, Accuracy: '+0', BasicAttack: '1D4', Ability: [{ name: 'Strike', description: 'Deal 1D4 damage to the target.' }], Special: HEROES[1].Special },
  }],
};
const nerf: NewsRelease = {
  id: 'd', newHeroes: [], changes: [{
    hero: 'Berserker', text: 'nerf',
    before: { HP: 18, Defense: 6, Accuracy: '+1', BasicAttack: '1D6', Ability: HEROES[5].Ability, Special: [{ name: 'Grit', description: 'Below 12 HP, it can attack twice per turn.' }] },
  }],
};
const pagesOf = (...releases: NewsRelease[]): NewsPage[] => newsPages(releases, HEROES);

const reduceMotion = () => vi.stubGlobal('matchMedia', (query: string) => ({
  matches: query.includes('prefers-reduced-motion'), media: query, addEventListener: () => {}, removeEventListener: () => {},
}));
const names = (root: ParentNode) => Array.from(root.querySelectorAll('.card-hero-name')).map(el => el.textContent);
const title = (root: ParentNode) => root.querySelector('.hero-news__title')?.textContent;
const button = (root: ParentNode) => root.querySelector('.hero-news__btn') as HTMLButtonElement;

describe('HeroNewsPopup', () => {
  beforeEach(() => { stubBrowserApis(); animSpeed.value = 'off'; });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('Next pages through the screens, and the last one says Got it and closes', () => {
    const onClose = vi.fn();
    const root = render(<HeroNewsPopup pages={pagesOf(fiveNew, nerf)} onClose={onClose} />);
    expect(title(root)).toBe('New Heroes');
    expect(names(root)).toEqual(['Crusher', 'Planar', 'Ranger']);
    expect(button(root).textContent).toBe('Next');
    expect(root.querySelector('.hero-news__count')?.textContent).toBe('1 / 3');

    click(buttonByText(root, 'Next'));
    expect(names(root)).toEqual(['Angel', 'Paladin']);
    expect(root.querySelector('.hero-news__count')?.textContent).toBe('2 / 3');
    expect(button(root).textContent).toBe('Next');

    click(buttonByText(root, 'Next'));
    expect(title(root)).toBe('Hero Changes');
    expect(names(root)).toEqual(['Berserker', 'Berserker']);
    expect(root.querySelector('.hero-news__count')?.textContent).toBe('3 / 3');
    expect(button(root).textContent).toBe('Got it');
    expect(onClose).not.toHaveBeenCalled();

    click(buttonByText(root, 'Got it'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('one screen: Got it at once, no page count, and no other control or words', () => {
    const onClose = vi.fn();
    const root = render(<HeroNewsPopup pages={pagesOf(twoNew)} onClose={onClose} />);
    expect(root.querySelector('.hero-news__count')).toBeNull();
    expect(root.querySelectorAll('button')).toHaveLength(1);
    expect(button(root).textContent).toBe('Got it');
    click(button(root));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('is a modal dialog named by its title, with the focus on the button', () => {
    const root = render(<HeroNewsPopup pages={pagesOf(fiveNew)} onClose={() => {}} />);
    const dialog = root.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('New Heroes');
    expect(document.activeElement).toBe(button(root));
    click(button(root));
    expect(document.activeElement).toBe(button(root));
    expect(button(root).textContent).toBe('Got it');
  });

  it('a buff: the old card unmarked, the new card with green rings, up pills and marked words', () => {
    const root = render(<HeroNewsPopup pages={pagesOf(buff)} onClose={() => {}} />);
    expect(Array.from(root.querySelectorAll('.hero-news__tag')).map(el => el.textContent)).toEqual(['Before', 'Now']);
    expect(root.querySelector('.hero-news__arrow')).not.toBeNull();
    const [old, now] = Array.from(root.querySelectorAll('.hero-card'));
    expect(old.closest('.hero-news__slot')?.classList.contains('hero-news__slot--old')).toBe(true);
    expect(old.querySelector('.card-gem--buff, .card-gem--nerf, .card-gem-delta, .card-chg')).toBeNull();
    expect(old.querySelector('.card-gem-hp .card-gem-value')?.textContent).toBe('14/14');
    expect(old.querySelector('.card-details')?.textContent).toContain('Deal 1D4 damage');

    const hp = now.querySelector('.card-gem-hp')!;
    expect(hp.classList.contains('card-gem--buff')).toBe(true);
    expect(hp.querySelector('.card-gem-delta')?.textContent).toBe('2');
    expect(hp.querySelector('.card-gem-delta')?.getAttribute('aria-label')).toBe('Up 2');
    // The triangle points up
    expect(hp.querySelector('.card-gem-delta .card-chg-tri path')?.getAttribute('d')).toBe('M5 .8l4.6 8.4H.4z');
    expect(now.querySelector('.card-gem-accuracy')?.classList.contains('card-gem--buff')).toBe(true);
    expect(now.querySelector('.card-gem-attack .card-gem-delta')?.textContent).toBe('1D4 → 1D6');
    // Defense did not change
    expect(now.querySelector('.card-gem-defense')?.className).toBe('card-gem card-gem-defense');
    expect(now.querySelector('.card-gem--nerf, .card-chg--nerf')).toBeNull();

    const words = Array.from(now.querySelectorAll('.card-chg'));
    expect(words.map(el => el.textContent)).toEqual(['1D6']);
    expect(words[0].classList.contains('card-chg--buff')).toBe(true);
    expect(words[0].querySelector('.card-chg-tri')).not.toBeNull();
    expect(now.querySelector('.card-details')?.textContent).toContain('Deal 1D6 damage to the target.');
  });

  it('a nerf: red rings, down pills and dashed marked words', () => {
    const root = render(<HeroNewsPopup pages={pagesOf(nerf)} onClose={() => {}} />);
    const now = root.querySelectorAll('.hero-card')[1];
    const hp = now.querySelector('.card-gem-hp')!;
    expect(hp.classList.contains('card-gem--nerf')).toBe(true);
    expect(hp.querySelector('.card-gem-delta')?.textContent).toBe('2');
    expect(hp.querySelector('.card-gem-delta')?.getAttribute('aria-label')).toBe('Down 2');
    // The triangle points down
    expect(hp.querySelector('.card-gem-delta .card-chg-tri path')?.getAttribute('d')).toBe('M5 9.2L.4.8h9.2z');
    const words = Array.from(now.querySelectorAll('.card-chg'));
    expect(words.map(el => el.textContent)).toEqual(['10']);
    expect(words[0].classList.contains('card-chg--nerf')).toBe(true);
    expect(now.querySelector('.card-gem--buff, .card-chg--buff')).toBeNull();
  });

  it('plays the entrance: cards face down first, a tap only finishes it, and it ends by itself', () => {
    animSpeed.value = 'normal';
    vi.useFakeTimers();
    const onClose = vi.fn();
    const root = render(<HeroNewsPopup pages={pagesOf(fiveNew)} onClose={onClose} />);
    const popup = root.querySelector('.hero-news')!;
    expect(popup.classList.contains('hero-news--still')).toBe(false);
    expect(popup.classList.contains('hero-news--settled')).toBe(false);
    expect(root.querySelectorAll('.hero-news__back')).toHaveLength(3);
    expect(root.querySelectorAll('.hero-news__glow')).toHaveLength(3);

    // A tap during the entrance shows the screen; it does not go on to the next
    click(button(root));
    expect(popup.classList.contains('hero-news--settled')).toBe(true);
    expect(names(root)).toEqual(['Crusher', 'Planar', 'Ranger']);

    // The next screen has its own entrance, which ends by itself
    click(button(root));
    expect(names(root)).toEqual(['Angel', 'Paladin']);
    expect(popup.classList.contains('hero-news--settled')).toBe(false);
    act(() => { vi.advanceTimersByTime(heroNewsEntranceMs(2, false) - 10); });
    expect(popup.classList.contains('hero-news--settled')).toBe(false);
    act(() => { vi.advanceTimersByTime(20); });
    expect(popup.classList.contains('hero-news--settled')).toBe(true);
    click(button(root));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('reduced motion: everything is shown at once, with no card backs, and the button acts on the first press', () => {
    animSpeed.value = 'normal';
    reduceMotion();
    const root = render(<HeroNewsPopup pages={pagesOf(fiveNew)} onClose={() => {}} />);
    const popup = root.querySelector('.hero-news')!;
    expect(popup.classList.contains('hero-news--still')).toBe(true);
    expect(popup.classList.contains('hero-news--settled')).toBe(true);
    expect(root.querySelector('.hero-news__back, .hero-news__flash')).toBeNull();
    expect(names(root)).toEqual(['Crusher', 'Planar', 'Ranger']);
    click(button(root));
    expect(names(root)).toEqual(['Angel', 'Paladin']);
    expect(popup.classList.contains('hero-news--settled')).toBe(true);
  });

  it('animations off is still too', () => {
    const root = render(<HeroNewsPopup pages={pagesOf(twoNew)} onClose={() => {}} />);
    expect(root.querySelector('.hero-news')?.classList.contains('hero-news--still')).toBe(true);
    expect(root.querySelector('.hero-news__back')).toBeNull();
  });
});
