// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config', () => ({ default: { IMAGE_BASE_URL: 'http://img.test', API_BASE_URL: '', SOCKET_URL: '' } }));

import { act, type ComponentProps, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import HeroCard from './HeroCard';
import type { Hero, StatusEffects } from '../types';
import type { Badge } from '../battle/badges';
import { cleanup, click, render, stubBrowserApis } from '../testing/dom';
import { expectFlight, landFlight, resetFlights } from '../battle/hpImpact';

const monk: Hero = { name: 'Monk', HP: 18, Defense: 8, Accuracy: '+2', BasicAttack: '1D6', Ability: [], Special: [] };

describe('HeroCard tiny', () => {
  beforeEach(() => { stubBrowserApis(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  // jsdom applies no container queries, so this checks the class the tiny-mode CSS keys on, not computed styles.
  it('tiny adds card-tiny and keeps no rules text in the DOM flow', () => {
    const tiny = render(<HeroCard hero={monk} tiny readable="none" disableHPAnimations />);
    expect(tiny.querySelector('.hero-card')?.classList.contains('card-tiny')).toBe(true);

    const full = render(<HeroCard hero={monk} readable="none" disableHPAnimations />);
    expect(full.querySelector('.hero-card')?.classList.contains('card-tiny')).toBe(false);
  });

  // Rules-text fitting does style writes and forced layouts; a tiny card shows no rules text, so it skips them.
  // jsdom has no layout, so give every element a height to let the fitting run.
  it('tiny skips rules-text fitting; a full card still fits its text', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
    try {
      const tiny = render(<HeroCard hero={monk} tiny readable="none" disableHPAnimations />);
      expect((tiny.querySelector('.hero-card') as HTMLElement).style.getPropertyValue('--card-text-size')).toBe('');

      const full = render(<HeroCard hero={monk} readable="none" disableHPAnimations />);
      expect((full.querySelector('.hero-card') as HTMLElement).style.getPropertyValue('--card-text-size')).not.toBe('');
    } finally {
      height.mockRestore();
    }
  });
});

describe('HeroCard badge tokens', () => {
  beforeEach(() => { stubBrowserApis(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  const effects = (extra: Partial<StatusEffects>): StatusEffects =>
    ({ poison: 0, taunt: null, silenced: false, disableAttack: false, untargetable: false, ...extra }) as StatusEffects;
  const poisoned: Hero = { ...monk, currentHP: 18, statusEffects: effects({ poison: 3 }) };
  const busy: Hero = { ...monk, currentHP: 18, statusEffects: effects({ poison: 3, untargetable: true }) };
  const tokens = (root: ParentNode) => Array.from(root.querySelectorAll('.card-status > .badge-token'));
  const tip = (root: ParentNode) => root.querySelector('.badge-tip');
  const btn = (root: ParentNode, key: string) => root.querySelector(`.badge-token[data-badge="${key}"] .badge-token-btn`) as HTMLElement;

  it('a poisoned hero shows one poison token and no emoji pill', () => {
    const root = render(<HeroCard hero={poisoned} readable="none" disableHPAnimations />);
    expect(tokens(root).map(t => t.getAttribute('data-badge'))).toEqual(['poison']);
    expect(root.querySelector('.status-effect, .status-effect-tooltip, .status-effects-buffs, .status-effects-debuffs')).toBeNull();
    expect(root.querySelector('.card-status')!.textContent).not.toMatch(/☠|🍄|✨/u);
  });

  it('tapping a token opens its tip and does not call onClick or onInspect', () => {
    const onClick = vi.fn();
    const onInspect = vi.fn();
    const outerClick = vi.fn();
    const outerDown = vi.fn();
    const outerUp = vi.fn();
    const outerMenu = vi.fn();
    const root = render(
      <div onClick={outerClick} onPointerDown={outerDown} onPointerUp={outerUp} onContextMenu={outerMenu}>
        <HeroCard hero={poisoned} isEnemy onInspect={onInspect} disableHPAnimations />
        <HeroCard hero={poisoned} isSelectable onClick={onClick} disableHPAnimations />
      </div>
    );
    expect(root.querySelectorAll('.badge-token-btn')).toHaveLength(2);
    root.querySelectorAll('.badge-token-btn').forEach(b => {
      act(() => {
        b.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        b.dispatchEvent(new Event('pointerup', { bubbles: true }));
        b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      });
      click(b);
      expect(b.closest('.badge-token')!.querySelector('.badge-tip')).not.toBeNull();
    });
    expect(onInspect).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
    expect(outerClick).not.toHaveBeenCalled();
    expect(outerDown).not.toHaveBeenCalled();
    expect(outerUp).not.toHaveBeenCalled();
    expect(outerMenu).not.toHaveBeenCalled();
    // A tap on the card itself still reaches it
    click(root.querySelector('.hero-card .card-art'));
    expect(onInspect).toHaveBeenCalledTimes(1);
  });

  it('tapping another token closes the first', () => {
    const root = render(<HeroCard hero={busy} readable="none" disableHPAnimations />);
    click(btn(root, 'poison'));
    click(btn(root, 'hidden'));
    expect(root.querySelectorAll('.badge-tip')).toHaveLength(1);
    expect(btn(root, 'hidden').getAttribute('aria-expanded')).toBe('true');
  });

  it('tapping outside closes it', () => {
    const root = render(<HeroCard hero={poisoned} readable="none" disableHPAnimations />);
    click(btn(root, 'poison'));
    expect(tip(root)).not.toBeNull();
    click(root.querySelector('.card-art'));
    expect(tip(root)).toBeNull();
  });

  it('Escape closes it', () => {
    const root = render(<HeroCard hero={poisoned} readable="none" disableHPAnimations />);
    click(btn(root, 'poison'));
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(tip(root)).toBeNull();
  });

  it('the tip closes when the turn changes', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const show = (turn: string) => act(() => {
      root.render(<HeroCard hero={poisoned} readable="none" disableHPAnimations badgeResetKey={turn} />);
    });
    show('0:0:0');
    click(btn(container, 'poison'));
    show('0:0:0');
    expect(tip(container)).not.toBeNull();
    show('1:1:0');
    expect(tip(container)).toBeNull();
    act(() => root.unmount());
  });

  it('the tip closes when its badge goes away', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const show = (hero: Hero) => act(() => { root.render(<HeroCard hero={hero} readable="none" disableHPAnimations />); });
    show(busy);
    click(btn(container, 'poison'));
    show({ ...busy, statusEffects: effects({ untargetable: true }) });
    expect(tip(container)).toBeNull();
    // ...and does not come back by itself when the badge returns
    show(busy);
    expect(tip(container)).toBeNull();
    act(() => root.unmount());
  });

  it('a fallen hero shows no tokens', () => {
    expect(tokens(render(<HeroCard hero={poisoned} readable="none" disableHPAnimations />))).toHaveLength(1);
    const root = render(<HeroCard hero={{ ...poisoned, currentHP: 0 }} readable="none" disableHPAnimations />);
    expect(tokens(root)).toHaveLength(0);
  });

  it('tokens are reachable by Tab and have an accessible name', () => {
    const root = render(<HeroCard hero={busy} readable="none" disableHPAnimations />);
    const buttons = tokens(root).map(t => t.querySelector('.badge-token-btn') as HTMLButtonElement);
    expect(buttons).toHaveLength(2);
    buttons.forEach(b => {
      expect(b.tagName).toBe('BUTTON');
      expect(b.tabIndex).toBe(0);
      expect(b.disabled).toBe(false);
      expect(b.getAttribute('aria-label')).toMatch(/\S+\. \S+/);
    });
    expect(buttons.map(b => b.getAttribute('aria-label'))).toEqual([expect.stringMatching(/^Hidden\. /), expect.stringMatching(/^Poison 3\. /)]);
  });

  it('shows the badges it is given instead of working them out', () => {
    const given = [{ key: 'tauntComing', symbol: 'i-taunt', rim: 'debuff', dashed: true, short: 'Taunt coming', full: 'x.' }] as Badge[];
    const root = render(<HeroCard hero={poisoned} badges={given} readable="none" disableHPAnimations />);
    expect(tokens(root).map(t => t.getAttribute('data-badge'))).toEqual(['tauntComing']);
  });
});

describe('HeroCard: a special lost to System Failure', () => {
  beforeEach(() => { stubBrowserApis(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  const paladin: Hero = {
    name: 'Paladin', HP: 20, Defense: 8, Accuracy: '+2', BasicAttack: '1D6',
    Ability: [{ name: 'Divine Smite', description: 'Hit', effects: [] }],
    Special: [{ name: 'Shield of Faith', description: 'Taunt', effects: [] }],
  };

  it('greys and strikes the special, and says it was lost', () => {
    const root = render(<HeroCard hero={{ ...paladin, specialLost: { by: '0-0', special: 'Shield of Faith' } }} readable="none" disableHPAnimations />);
    const special = root.querySelector('.card-special');
    expect(special?.classList.contains('special-lost')).toBe(true);
    expect(special?.querySelector('.special-lost-line')?.textContent).toBe('Lost to System Failure');
    // The ability is untouched
    expect(root.querySelectorAll('.special-lost')).toHaveLength(1);
  });

  it('draws the special as before while it is on', () => {
    const root = render(<HeroCard hero={paladin} readable="none" disableHPAnimations />);
    expect(root.querySelector('.special-lost, .special-lost-line')).toBeNull();
  });
});

// Battle-board cards (an animKey, HP animations on) wait for the flying number (battle/hpImpact.ts).
describe('HeroCard health waits for the number', () => {
  const KEY = 'p1:0';
  let container: HTMLElement;
  let root: ReturnType<typeof createRoot>;
  const show = (el: ReactElement) => act(() => { root.render(el); });
  const battle = (hp: number, extra: Partial<ComponentProps<typeof HeroCard>> = {}) =>
    show(<HeroCard hero={{ ...monk, currentHP: hp }} animKey={KEY} readable="none" {...extra} />);
  const hpText = () => container.querySelector('.card-gem-hp .card-gem-value')!.textContent;
  const gem = () => container.querySelector('.card-gem-hp')!;
  const card = () => container.querySelector('.hero-card')!;
  const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

  beforeEach(() => {
    vi.useFakeTimers();
    stubBrowserApis();
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    resetFlights();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a card without an animKey counts at once with an inline colour, as before', () => {
    show(<HeroCard hero={{ ...monk, currentHP: 18 }} readable="none" />);
    show(<HeroCard hero={{ ...monk, currentHP: 15 }} readable="none" />);
    expect(hpText()).toBe('17/18');
    expect((container.querySelector('.card-gem-hp .card-gem-value span') as HTMLElement).style.color).not.toBe('');
    expect(gem().classList.contains('hp-down')).toBe(false);
  });

  it('waits while a number is on its way, then counts down in red from the landing', () => {
    battle(18);
    const id = expectFlight(KEY);
    battle(15);
    expect(hpText()).toBe('18/18');
    expect(gem().classList.contains('hp-down')).toBe(false);
    act(() => landFlight(KEY, id, 15, 'hit'));
    expect(gem().classList.contains('hp-down')).toBe(true);
    expect(gem().classList.contains('hp-bump')).toBe(true);
    wait(600);
    expect(hpText()).toBe('15/18');
    expect(gem().classList.contains('hp-bump')).toBe(false);
    wait(800);
    expect(gem().classList.contains('hp-down')).toBe(false);
    expect((container.querySelector('.card-gem-hp .card-gem-value span') as HTMLElement).style.color).toBe('');
  });

  it('a change with no number counts at once, up in green, within 0.6 s whatever the amount', () => {
    battle(1);
    battle(18);
    expect(gem().classList.contains('hp-up')).toBe(true);
    wait(600);
    expect(hpText()).toBe('18/18');
    show(<HeroCard hero={{ ...monk, HP: 200, currentHP: 200 }} animKey={KEY} readable="none" />);
    wait(600);
    expect(hpText()).toBe('200/200');
    show(<HeroCard hero={{ ...monk, HP: 200, currentHP: 20 }} animKey={KEY} readable="none" />);
    wait(600);
    expect(hpText()).toBe('20/200');
  });

  it('falls when the number lands; choosing uses the real health', () => {
    const onClick = vi.fn();
    battle(4, { isSelectable: true, onClick });
    const id = expectFlight(KEY);
    battle(0, { isSelectable: true, onClick });
    expect(card().classList.contains('dead')).toBe(false);
    click(card());
    expect(onClick).not.toHaveBeenCalled();
    act(() => landFlight(KEY, id, 0, 'hit'));
    wait(600);
    expect(hpText()).toBe('0/18');
    expect(card().classList.contains('dead')).toBe(true);
  });

  it('a lost number snaps to the real health after 2.5 s', () => {
    battle(18);
    expectFlight(KEY);
    battle(12);
    wait(2499);
    expect(hpText()).toBe('18/18');
    wait(1 + 600);
    expect(hpText()).toBe('12/18');
  });

  it('with more numbers on their way a landing counts to its own amount, the last to the real health', () => {
    battle(18);
    const a = expectFlight(KEY);
    const b = expectFlight(KEY);
    battle(10);
    act(() => landFlight(KEY, a, 14, 'hit'));
    wait(600);
    expect(hpText()).toBe('14/18');
    act(() => landFlight(KEY, b, 99, 'hit'));
    wait(600);
    expect(hpText()).toBe('10/18');
  });

  it('a revive number counts from 0 at landing', () => {
    battle(0);
    const id = expectFlight(KEY);
    show(<HeroCard hero={{ ...monk, currentHP: 9, resurrected: true }} animKey={KEY} readable="none" />);
    expect(hpText()).toBe('0/18');
    act(() => landFlight(KEY, id, 9, 'heal'));
    expect(gem().classList.contains('hp-up')).toBe(true);
    wait(600);
    expect(hpText()).toBe('9/18');
  });

  it('a revive with no number keeps the resurrection animation', () => {
    battle(0);
    show(<HeroCard hero={{ ...monk, currentHP: 3, resurrected: true }} animKey={KEY} readable="none" />);
    expect(hpText()).toBe('0/18');
    wait(500);
    expect(gem().classList.contains('hp-up')).toBe(true);
    wait(200);
    expect(hpText()).toBe('3/18');
  });

  it('an unmounted card stops listening and leaves no timers', () => {
    battle(18);
    const id = expectFlight(KEY);
    battle(15);
    act(() => landFlight(KEY, id, 15, 'hit'));
    act(() => root.unmount());
    root = createRoot(container);
    const id2 = expectFlight(KEY);
    landFlight(KEY, id2, 10, 'hit');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('with animations Off the card still counts, at once', () => {
    localStorage.setItem('heroscall.animSpeed', 'off');
    battle(18);
    battle(16);
    expect(gem().classList.contains('hp-down')).toBe(true);
    wait(600);
    expect(hpText()).toBe('16/18');
  });
});
