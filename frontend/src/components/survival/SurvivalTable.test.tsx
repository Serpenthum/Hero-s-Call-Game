// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config', () => ({ default: { IMAGE_BASE_URL: 'http://img.test', API_BASE_URL: '', SOCKET_URL: '' } }));
vi.mock('../../battleAnimations', () => ({ getAnimSpeed: () => 'off' }));

import SurvivalTable, { type SurvivalTableProps } from './SurvivalTable';
import type { SurvivalRun, SurvivalResult } from '../../survival/useSurvivalRun';
import type { Hero, SurvivalRunState } from '../../types';
import { buttonByText, cleanup, click, render, settle, stubBrowserApis } from '../../testing/dom';

const hero = (name: string): Hero => ({
  name, HP: 18, Defense: 8, Accuracy: '+2', BasicAttack: '1D6',
  Ability: [{ name: `${name} move`, description: `${name} rules` } as any], Special: [],
});
const FIVE = ['Ace', 'Bard', 'Cleric', 'Druid', 'Monk'].map(hero);
const EIGHT = [...FIVE, ...['Ninja', 'Rogue', 'Wizard'].map(hero)];

const runState = (over: Partial<SurvivalRunState> = {}): SurvivalRunState =>
  ({ wins: 0, losses: 0, usedHeroes: [], isActive: true, paid: true, run: 3, ...over });
const fakeRun = (state: SurvivalRunState | null, over: Partial<SurvivalRun> = {}): SurvivalRun => ({
  state, pending: null, packReveal: [], startError: null,
  start: vi.fn(), abandon: vi.fn(), ackResult: vi.fn(), ackPacks: vi.fn(), ...over,
});
const user = (coins = 64) => ({ id: 7, username: 'Sam', victory_points: coins, favorite_heroes: [], holo_heroes: [] });

let heroes: Hero[] = FIVE;
const show = async (props: Partial<SurvivalTableProps> = {}) => {
  const root = render(
    <SurvivalTable
      user={user()}
      run={fakeRun(runState())}
      searching={false}
      onFindBattle={() => {}}
      onCancelSearch={() => {}}
      onReturnToLobby={() => {}}
      {...props}
    />,
  );
  await settle();
  return root;
};

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const mainButton = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('.sv-act')!;
const handNames = (root: HTMLElement) =>
  Array.from(root.querySelectorAll('.sv-gcard')).map(c => c.getAttribute('data-name'));
const tapHand = (root: HTMLElement, name: string) =>
  click(root.querySelector(`.sv-gcard[data-name="${name}"] .hero-card`));

// A pointer event as the browser sends it (jsdom has no PointerEvent)
const pointer = (type: string, x: number, y: number, pointerType = 'mouse') => {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1 });
  Object.defineProperties(ev, { pointerId: { value: 1 }, pointerType: { value: pointerType } });
  return ev;
};
// Drags a card by the mouse and lets go over `target` (jsdom lays nothing out: elementFromPoint is told what is there)
const dragOnto = (card: Element, target: Element, pointerType = 'mouse') => {
  Object.defineProperty(document, 'elementFromPoint', { value: () => target, configurable: true });
  act(() => { card.dispatchEvent(pointer('pointerdown', 10, 10, pointerType)); });
  act(() => { window.dispatchEvent(pointer('pointermove', 40, 40, pointerType)); });
  act(() => { window.dispatchEvent(pointer('pointerup', 40, 40, pointerType)); });
  // A mouse drop is followed by a click, as in a browser (a finger drag sends none)
  if (pointerType === 'mouse') click(card);
};
const slotNamesOf = (root: HTMLElement) =>
  Array.from(root.querySelectorAll('.sv-team .sv-tslot')).map(s => s.getAttribute('data-name') ?? '-');

describe('SurvivalTable', () => {
  beforeEach(() => {
    stubBrowserApis();
    heroes = FIVE;
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => heroes })));
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('fetches the player\'s heroes', async () => {
    const root = await show();
    expect(fetch).toHaveBeenCalledWith('/api/heroes?userId=7');
    expect(handNames(root)).toEqual(['Ace', 'Bard', 'Cleric', 'Druid', 'Monk']);
  });

  it('with no paid run shows the prize ladder and Start run · 20, which starts the run', async () => {
    const run = fakeRun(runState({ paid: false, isActive: false }));
    const root = await show({ run });
    expect(root.querySelectorAll('.sv-lad')).toHaveLength(8);
    expect(text(root.querySelector('.sv-ladder-head'))).toContain('Prize by wins');
    expect(text(root.querySelector('.sv-ladder-head'))).toContain(
      'Win 7 before you lose 3. You get back your 20 coins at 3 wins.',
    );
    expect(root.querySelector('.sv-tslot')).toBeNull();
    expect(text(mainButton(root))).toBe('Start run · 20');
    expect(text(root.querySelector('.sv-wallet'))).toBe('You have 64');
    click(mainButton(root));
    expect(run.start).toHaveBeenCalledTimes(1);
  });

  it('with 19 coins the start button reads Need 20 coins, is disabled, and a tap says coins are short', async () => {
    const run = fakeRun(runState({ paid: false, isActive: false }));
    const root = await show({ run, user: user(19) });
    const button = mainButton(root);
    expect(text(button)).toBe('Need 20 coins');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    click(button);
    expect(run.start).not.toHaveBeenCalled();
    expect(text(root.querySelector('.sv-note'))).toBe("You don't have enough coins.");
  });

  it('in a paid run, one pick reads Pick 2 more (disabled); three picks read Find battle', async () => {
    const onFindBattle = vi.fn();
    const root = await show({ onFindBattle });
    expect(root.querySelectorAll('.sv-tslot')).toHaveLength(3);
    expect(text(mainButton(root))).toBe('Pick 3 more');
    tapHand(root, 'Bard');
    expect(text(mainButton(root))).toBe('Pick 2 more');
    expect(mainButton(root).disabled).toBe(true);
    expect(root.querySelector('.sv-tslot[data-name="Bard"]')).not.toBeNull();
    tapHand(root, 'Ace');
    tapHand(root, 'Monk');
    expect(text(mainButton(root))).toBe('Find battle');
    expect(mainButton(root).disabled).toBe(false);
    click(mainButton(root));
    expect(onFindBattle).toHaveBeenCalledWith([expect.objectContaining({ name: 'Bard' }), expect.objectContaining({ name: 'Ace' }), expect.objectContaining({ name: 'Monk' })]);
  });

  it('a card dragged onto a team spot goes there; spots dragged onto each other swap; a spot dragged to the grid comes off', async () => {
    const root = await show();
    tapHand(root, 'Ace');
    tapHand(root, 'Bard');
    // Onto a taken spot: Cleric takes spot 1, Ace goes back to the grid
    dragOnto(root.querySelector('.sv-gcard[data-name="Cleric"]')!, root.querySelector('[data-slot="0"]')!);
    expect(slotNamesOf(root)).toEqual(['Cleric', 'Bard', '-']);
    // Onto an empty spot: the next free one
    dragOnto(root.querySelector('.sv-gcard[data-name="Monk"]')!, root.querySelector('[data-slot="2"]')!);
    expect(slotNamesOf(root)).toEqual(['Cleric', 'Bard', 'Monk']);
    // Spot onto spot: they swap
    dragOnto(root.querySelector('[data-slot="0"]')!, root.querySelector('[data-slot="2"]')!);
    expect(slotNamesOf(root)).toEqual(['Monk', 'Bard', 'Cleric']);
    // A spot back onto the grid: it comes off
    dragOnto(root.querySelector('[data-slot="1"]')!, root.querySelector('.sv-grid')!);
    expect(slotNamesOf(root)).toEqual(['Monk', 'Cleric', '-']);
    // Dropped nowhere: nothing changes
    dragOnto(root.querySelector('[data-slot="0"]')!, root.querySelector('.sv-bar')!);
    expect(slotNamesOf(root)).toEqual(['Monk', 'Cleric', '-']);
  });

  it('the spot that glows under a dragged card is the one it will land in', async () => {
    const root = await show();
    tapHand(root, 'Ace');
    Object.defineProperty(document, 'elementFromPoint', { value: () => root.querySelector('[data-slot="2"]'), configurable: true });
    act(() => { root.querySelector('.sv-gcard[data-name="Bard"]')!.dispatchEvent(pointer('pointerdown', 10, 10)); });
    act(() => { window.dispatchEvent(pointer('pointermove', 40, 40)); });
    // Over empty spot 3 with one hero picked: spot 2 glows (no gaps)
    expect(root.querySelector('[data-slot="1"]')!.classList.contains('sv-tslot--over')).toBe(true);
    expect(root.querySelector('[data-slot="2"]')!.classList.contains('sv-tslot--over')).toBe(false);
    // On a computer the card that follows the pointer is the full card, as in the grid
    expect(document.querySelector('.sv-ghost .hero-card')?.classList.contains('card-tiny')).toBe(false);
    act(() => { window.dispatchEvent(pointer('pointerup', 40, 40)); });
    expect(document.querySelector('.sv-ghost')).toBeNull();
  });

  it('a drag drops nothing when the window loses focus mid-drag, and the next press works', async () => {
    const root = await show();
    Object.defineProperty(document, 'elementFromPoint', { value: () => root.querySelector('[data-slot="0"]'), configurable: true });
    act(() => { root.querySelector('.sv-gcard[data-name="Bard"]')!.dispatchEvent(pointer('pointerdown', 10, 10)); });
    act(() => { window.dispatchEvent(pointer('pointermove', 40, 40)); });
    expect(document.querySelector('.sv-ghost')).not.toBeNull();
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(document.querySelector('.sv-ghost')).toBeNull();
    act(() => { window.dispatchEvent(pointer('pointerup', 40, 40)); });
    expect(slotNamesOf(root)).toEqual(['-', '-', '-']);
    dragOnto(root.querySelector('.sv-gcard[data-name="Cleric"]')!, root.querySelector('[data-slot="0"]')!);
    expect(slotNamesOf(root)).toEqual(['Cleric', '-', '-']);
  });

  it('the browser never starts its own picture drag on the table', async () => {
    const root = await show();
    const ev = new Event('dragstart', { bubbles: true, cancelable: true });
    root.querySelector('.sv-gcard img')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('after a finger drag the next tap is not swallowed', async () => {
    const root = await show();
    tapHand(root, 'Ace');
    tapHand(root, 'Bard');
    // A finger on a team spot drags at once (no hold); it sends no click after the drop
    dragOnto(root.querySelector('[data-slot="0"]')!, root.querySelector('[data-slot="1"]')!, 'touch');
    expect(slotNamesOf(root)).toEqual(['Bard', 'Ace', '-']);
    tapHand(root, 'Cleric');
    expect(slotNamesOf(root)).toEqual(['Bard', 'Ace', 'Cleric']);
  });

  it('a drag while searching cancels the search, as a tap does', async () => {
    const onCancelSearch = vi.fn();
    const root = await show({ searching: true, onCancelSearch });
    dragOnto(root.querySelector('.sv-gcard[data-name="Ace"]')!, root.querySelector('[data-slot="0"]')!);
    expect(onCancelSearch).toHaveBeenCalledTimes(1);
  });

  it('tapping a picked card, in the hand or on the team, takes it off', async () => {
    const root = await show();
    tapHand(root, 'Bard');
    tapHand(root, 'Ace');
    tapHand(root, 'Bard');
    expect(text(mainButton(root))).toBe('Pick 2 more');
    click(root.querySelector('.sv-tslot[data-name="Ace"]'));
    expect(text(mainButton(root))).toBe('Pick 3 more');
  });

  it('searching turns the same button into Cancel search with Searching… beside it', async () => {
    const onCancelSearch = vi.fn();
    const Harness = () => {
      const [searching, setSearching] = useState(false);
      return (
        <SurvivalTable user={user()} run={fakeRun(runState())} searching={searching}
          onFindBattle={() => setSearching(true)} onCancelSearch={onCancelSearch} onReturnToLobby={() => {}} />
      );
    };
    const root = render(<Harness />);
    await settle();
    ['Ace', 'Bard', 'Cleric'].forEach(n => tapHand(root, n));
    const before = mainButton(root);
    expect(root.querySelector('.sv-searching')).toBeNull();
    click(before);
    const after = mainButton(root);
    expect(after).toBe(before);
    expect(text(after)).toBe('Cancel search');
    expect(text(root.querySelector('.sv-searching'))).toBe('Searching…');
    click(after);
    expect(onCancelSearch).toHaveBeenCalledTimes(1);
  });

  it('changing the team while searching cancels the search', async () => {
    const onCancelSearch = vi.fn();
    const root = await show({ searching: true, onCancelSearch });
    tapHand(root, 'Ace');
    expect(onCancelSearch).toHaveBeenCalledTimes(1);
  });

  it('Return to lobby while searching cancels the search first, so the player leaves the queue', async () => {
    const calls: string[] = [];
    const root = await show({ searching: true, onCancelSearch: () => calls.push('cancel'), onReturnToLobby: () => calls.push('lobby') });
    click(root.querySelector('.sv-leave'));
    expect(calls).toEqual(['cancel', 'lobby']);
  });

  it('Return to lobby when not searching cancels nothing', async () => {
    const onCancelSearch = vi.fn();
    const onReturnToLobby = vi.fn();
    const root = await show({ onCancelSearch, onReturnToLobby });
    click(root.querySelector('.sv-leave'));
    expect(onCancelSearch).not.toHaveBeenCalled();
    expect(onReturnToLobby).toHaveBeenCalledTimes(1);
  });

  it('the way out reads Return to lobby on a computer and Lobby at 640 wide', async () => {
    const onReturnToLobby = vi.fn();
    const root = await show({ onReturnToLobby });
    expect(text(root.querySelector('.sv-leave'))).toBe('Return to lobby');
    click(root.querySelector('.sv-leave'));
    expect(onReturnToLobby).toHaveBeenCalledTimes(1);
    cleanup();

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      { width: 640, height: 360, top: 0, left: 0, right: 640, bottom: 360, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
    );
    const phone = await show();
    expect(text(phone.querySelector('.sv-leave'))).toBe('Lobby');
    expect(phone.querySelector('.sv')?.classList.contains('sv--focus')).toBe(true);
  });

  it('hides used heroes until Show used heroes is on, then shows them in their place with a Used banner, not pickable', async () => {
    const root = await show({ run: fakeRun(runState({ usedHeroes: ['Bard'] })) });
    expect(handNames(root)).toEqual(['Ace', 'Cleric', 'Druid', 'Monk']);
    const toggle = root.querySelector('.sv-used-btn')!;
    expect(text(toggle)).toBe('Show used heroes (1)');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    click(toggle);
    expect(text(toggle)).toBe('Hide used heroes (1)');
    expect(handNames(root)).toEqual(['Ace', 'Bard', 'Cleric', 'Druid', 'Monk']);
    const bard = root.querySelector('.sv-gcard[data-name="Bard"]')!;
    expect(bard.classList.contains('sv-gcard--used')).toBe(true);
    expect(text(bard.querySelector('.sv-used-band'))).toBe('Used');
    tapHand(root, 'Bard');
    expect(text(mainButton(root))).toBe('Pick 3 more');
  });

  it('shows heroes left and used this run in the band', async () => {
    const root = await show({ run: fakeRun(runState({ usedHeroes: ['Ace', 'Bard'] })) });
    const lines = Array.from(root.querySelectorAll('.sv-band-counts > span')).map(text);
    expect(lines).toEqual(['3 heroes left', '2 used this run']);
  });

  it('shows every hero in one grid, with no pages', async () => {
    heroes = EIGHT;
    const root = await show();
    expect(handNames(root)).toEqual(['Ace', 'Bard', 'Cleric', 'Druid', 'Monk', 'Ninja', 'Rogue', 'Wizard']);
    expect(root.querySelector('.sv-pager, .sv-side-arrow, .sv-filter-btn')).toBeNull();
  });

  it('with animations off (as here) a waiting result shows the run as it is now, under the still banner', async () => {
    const before = runState({ wins: 3, losses: 1 });
    const after = runState({ wins: 4, losses: 1, usedHeroes: ['Ace', 'Bard', 'Cleric'] });
    const pending: SurvivalResult = { type: 'win', before, after, runEnded: false };
    const root = await show({ run: fakeRun(after, { pending }) });
    // SurvivalResult.test.tsx covers the played result, which starts from the state before it
    expect(root.querySelector('.sv-track')?.getAttribute('aria-label')).toBe('4 wins, 1 loss');
    expect(root.querySelectorAll('.sv-pip--win')).toHaveLength(4);
    expect(root.querySelectorAll('.sv-pip--lost')).toHaveLength(1);
    expect(handNames(root)).not.toContain('Ace');
    expect(root.querySelector('.sv-result')).not.toBeNull();
  });

  describe('the team just fought with (initialTeam)', () => {
    const slotNames = (root: HTMLElement) =>
      Array.from(root.querySelectorAll('.sv-tslot[data-name]')).map(s => s.getAttribute('data-name'));
    const FOUGHT = ['Ace', 'Bard', 'Cleric'];

    it('after a loss stays picked, and the main button is Find battle', async () => {
      const before = runState({ wins: 1, losses: 0 });
      const after = runState({ wins: 1, losses: 1 });
      const pending: SurvivalResult = { type: 'loss', before, after, runEnded: false };
      const root = await show({ run: fakeRun(after, { pending }), initialTeam: FOUGHT });
      expect(slotNames(root)).toEqual(FOUGHT);
      expect(text(mainButton(root))).toBe('Find battle');
    });

    it('after a tie stays picked', async () => {
      const same = runState({ wins: 2 });
      const pending: SurvivalResult = { type: 'tie', before: same, after: same, runEnded: false };
      const root = await show({ run: fakeRun(same, { pending }), initialTeam: FOUGHT });
      expect(slotNames(root)).toEqual(FOUGHT);
    });

    it('after a win is not picked again once the result has played', async () => {
      const before = runState({ wins: 3 });
      const after = runState({ wins: 4, usedHeroes: FOUGHT });
      const pending: SurvivalResult = { type: 'win', before, after, runEnded: false };
      let setRun: (r: SurvivalRun) => void = () => {};
      const Harness = () => {
        const [run, set] = useState<SurvivalRun>(fakeRun(after, { pending }));
        setRun = set;
        return <SurvivalTable user={user()} run={run} searching={false} initialTeam={FOUGHT}
          onFindBattle={() => {}} onCancelSearch={() => {}} onReturnToLobby={() => {}} />;
      };
      const root = render(<Harness />);
      await settle();
      expect(slotNames(root)).toEqual([]);
      act(() => setRun(fakeRun(after)));
      await settle();
      expect(slotNames(root)).toEqual([]);
      expect(text(mainButton(root))).toBe('Pick 3 more');
    });

    it('with no result waiting is picked when none of its heroes is used', async () => {
      const root = await show({ run: fakeRun(runState({ usedHeroes: ['Monk'] })), initialTeam: FOUGHT });
      expect(slotNames(root)).toEqual(FOUGHT);
    });

    it('with no result waiting is not picked when one of its heroes is used (the win came first)', async () => {
      const root = await show({ run: fakeRun(runState({ usedHeroes: FOUGHT })), initialTeam: FOUGHT });
      expect(slotNames(root)).toEqual([]);
    });

    it('is picked once the run has loaded, if it was still loading', async () => {
      let setRun: (r: SurvivalRun) => void = () => {};
      const Harness = () => {
        const [run, set] = useState<SurvivalRun>(fakeRun(null));
        setRun = set;
        return <SurvivalTable user={user()} run={run} searching={false} initialTeam={FOUGHT}
          onFindBattle={() => {}} onCancelSearch={() => {}} onReturnToLobby={() => {}} />;
      };
      const root = render(<Harness />);
      await settle();
      act(() => setRun(fakeRun(runState({ wins: 1, losses: 1 }))));
      await settle();
      expect(slotNames(root)).toEqual(FOUGHT);
    });
  });

  it('Abandon run sits in the band in a paid run (no foot) and abandons once confirmed', async () => {
    const run = fakeRun(runState({ wins: 2 }));
    const root = await show({ run });
    expect(root.querySelector('.sv-band .sv-abandon')).not.toBeNull();
    expect(root.querySelector('.sv-foot')).toBeNull();
    click(buttonByText(root, 'Abandon run'));
    // It asks first (SurvivalResult.test.tsx covers the pop-up)
    expect(run.abandon).not.toHaveBeenCalled();
    click(buttonByText(root.querySelector('[role="dialog"]')!, 'Abandon run'));
    expect(run.abandon).toHaveBeenCalledTimes(1);
    cleanup();
    const unpaid = await show({ run: fakeRun(runState({ paid: false })) });
    expect(buttonByText(unpaid, 'Abandon')).toBeUndefined();
  });
  it('in the big-card layout the first card of the grid shows big until a card is tapped, which also picks it', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      { width: 1256, height: 628, top: 0, left: 0, right: 1256, bottom: 628, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
    );
    const root = await show();
    expect(root.querySelector('.sv')?.classList.contains('sv--focus')).toBe(true);
    expect(root.querySelector('.sv-big-card')?.getAttribute('data-name')).toBe('Ace');
    expect(root.querySelector('.sv-big-empty')).toBeNull();
    tapHand(root, 'Cleric');
    expect(root.querySelector('.sv-big-card')?.getAttribute('data-name')).toBe('Cleric');
    expect(root.querySelector('.sv-tslot[data-name="Cleric"]')).not.toBeNull();
  });

  it('while the run is loading shows neither the ladder nor the team, and a blank disabled main button', async () => {
    const root = await show({ run: fakeRun(null) });
    expect(root.querySelector('.sv-lad')).toBeNull();
    expect(root.querySelector('.sv-tslot')).toBeNull();
    expect(root.querySelector('.sv-band--loading')).not.toBeNull();
    expect(mainButton(root).disabled).toBe(true);
    expect(text(mainButton(root))).toBe('');
    expect(root.querySelector('.sv-wallet')).toBeNull();
  });

  it('says so when the heroes could not be loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })));
    const root = await show();
    expect(text(root.querySelector('.sv-hand-error'))).toBe('Could not load your heroes.');
    expect(handNames(root)).toEqual([]);
  });
});
