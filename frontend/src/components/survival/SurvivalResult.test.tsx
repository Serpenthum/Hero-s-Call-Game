// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config', () => ({ default: { IMAGE_BASE_URL: 'http://img.test', API_BASE_URL: '', SOCKET_URL: '' } }));
const anim = vi.hoisted(() => ({ speed: 'normal' as 'normal' | 'off' }));
vi.mock('../../battleAnimations', () => ({ getAnimSpeed: () => anim.speed }));

import SurvivalResult, { RESULT_MS, STILL_MS } from './SurvivalResult';
import SurvivalTable from './SurvivalTable';
import type { SurvivalRun, SurvivalResult as Result } from '../../survival/useSurvivalRun';
import type { Hero, SurvivalPackCard, SurvivalRunState, SurvivalSettlement } from '../../types';
import { buttonByText, cleanup, click, render, settle, stubBrowserApis } from '../../testing/dom';

const hero = (name: string): Hero => ({
  name, HP: 18, Defense: 8, Accuracy: '+2', BasicAttack: '1D6',
  Ability: [{ name: `${name} move`, description: `${name} rules` } as any], Special: [],
});
const FIVE = ['Ace', 'Bard', 'Cleric', 'Druid', 'Monk'].map(hero);
const TEAM = ['Ace', 'Bard', 'Cleric'];

const runState = (over: Partial<SurvivalRunState> = {}): SurvivalRunState =>
  ({ wins: 0, losses: 0, usedHeroes: [], isActive: true, paid: true, run: 3, ...over });
const XP = { xpGained: 10, newXP: 105, newLevel: 7, leveledUp: false };
const settlement = (over: Partial<SurvivalSettlement> = {}): SurvivalSettlement =>
  ({ wins: 7, coins: 80, packs: [], shards: 0, newBalance: 144, bestRun: 7, perfectRuns: 4, newBest: false, ...over });
const holoCard = (name: string): SurvivalPackCard => ({ name, kind: 'holo_upgrade', holo: true, hero: hero(name) });

const win = (over: Partial<Result> = {}): Result => ({
  type: 'win',
  before: runState({ wins: 3, losses: 1 }),
  after: runState({ wins: 4, losses: 1, usedHeroes: TEAM }),
  xp: XP,
  runEnded: false,
  ...over,
});
const loss = (losses: number, over: Partial<Result> = {}): Result => ({
  type: 'loss',
  before: runState({ wins: 3, losses: losses - 1 }),
  after: runState({ wins: 3, losses }),
  xp: { ...XP, xpGained: 5, newXP: 100 },
  runEnded: false,
  ...over,
});
const tie = (): Result => ({ type: 'tie', before: runState({ wins: 3 }), after: runState({ wins: 3 }), xp: XP, runEnded: false });

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

describe('SurvivalResult (the banner and its timeline)', () => {
  beforeEach(() => {
    stubBrowserApis();
    anim.speed = 'normal';
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a win reads Victory, Win N of 7 and +10 XP with the level line, and steps through the timeline', () => {
    const steps: string[] = [];
    const onDone = vi.fn();
    const root = render(<SurvivalResult result={win()} onDone={onDone} onStep={s => steps.push(s)} />);
    const banner = root.querySelector('.sv-result')!;
    expect(text(banner.querySelector('h3'))).toBe('Victory');
    expect(text(banner.querySelector('p'))).toBe('Win 4 of 7');
    expect(text(banner.querySelector('.sv-res-xp-gain'))).toBe('+10 XP');
    expect(text(banner.querySelector('.sv-res-xp-lvl'))).toBe('Level 7 · 105 / 175');
    expect(banner.querySelector('.sv-res-xp-fill')).not.toBeNull();

    tick(RESULT_MS.mark - 1);
    expect(steps).not.toContain('mark');
    tick(1);
    expect(steps).toContain('mark');
    tick(RESULT_MS.stamp - RESULT_MS.mark);
    expect(steps).toContain('stamp');
    tick(RESULT_MS.fly - RESULT_MS.stamp);
    expect(steps).toContain('fly');
    tick(RESULT_MS.count - RESULT_MS.fly);
    expect(steps).toContain('count');
    tick(RESULT_MS.out - RESULT_MS.count);
    expect(root.querySelector('.sv-result')!.classList.contains('sv-result--out')).toBe(true);
    expect(onDone).not.toHaveBeenCalled();
    tick(RESULT_MS.done - RESULT_MS.out);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('the timeline is the mockup\'s', () => {
    expect(RESULT_MS).toMatchObject({ mark: 700, stamp: 1400, kept: 1500, fly: 2500, count: 3300, out: 3600, done: 3900 });
  });

  it('a loss reads Defeat and "1 life left" when one life is left, "2 lives left" otherwise, with +5 XP', () => {
    const root = render(<SurvivalResult result={loss(2)} onDone={() => {}} />);
    const banner = root.querySelector('.sv-result')!;
    expect(banner.classList.contains('sv-result--loss')).toBe(true);
    expect(text(banner.querySelector('h3'))).toBe('Defeat');
    expect(text(banner.querySelector('p'))).toBe('1 life left');
    expect(text(banner.querySelector('.sv-res-xp-gain'))).toBe('+5 XP');
    cleanup();
    const two = render(<SurvivalResult result={loss(1)} onDone={() => {}} />);
    expect(text(two.querySelector('.sv-result p'))).toBe('2 lives left');
  });

  it('the 3rd loss reads "No lives left", not "0 lives left", and keeps the level line', () => {
    const root = render(<SurvivalResult result={loss(3, { runEnded: true })} onDone={() => {}} />);
    const banner = root.querySelector('.sv-result')!;
    expect(text(banner.querySelector('h3'))).toBe('Defeat');
    expect(text(banner.querySelector('p'))).toBe('No lives left');
    expect(text(banner.querySelector('.sv-res-xp-lvl'))).toBe('Level 7 · 100 / 175');
  });

  it('a tie reads Tie and +10 XP and nothing else, and changes no mark', () => {
    const steps: string[] = [];
    const onDone = vi.fn();
    const root = render(<SurvivalResult result={tie()} onDone={onDone} onStep={s => steps.push(s)} />);
    const banner = root.querySelector('.sv-result')!;
    expect(banner.classList.contains('sv-result--tie')).toBe(true);
    expect(text(banner.querySelector('h3'))).toBe('Tie');
    expect(banner.querySelector('p')).toBeNull();
    expect(text(banner.querySelector('.sv-res-xp-gain'))).toBe('+10 XP');
    // Only "Tie", "+10 XP" and the bar: no level line (ruling R12)
    expect(banner.querySelector('.sv-res-xp-lvl')).toBeNull();
    expect(banner.querySelector('.sv-res-xp-fill')).not.toBeNull();
    expect(text(banner)).toBe('Tie+10 XP');
    tick(RESULT_MS.done);
    expect(steps.filter(s => s !== 'banner' && s !== 'out')).toEqual([]);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('a tie that levels up still shows "Level N!"', () => {
    const root = render(
      <SurvivalResult result={{ ...tie(), xp: { xpGained: 10, newXP: 4, newLevel: 8, leveledUp: true } }} onDone={() => {}} />,
    );
    expect(text(root.querySelector('.sv-result'))).toBe('Tie+10 XPLevel 8!');
  });

  it('a level-up shows "Level N!"', () => {
    const root = render(
      <SurvivalResult result={win({ xp: { xpGained: 10, newXP: 4, newLevel: 8, leveledUp: true } })} onDone={() => {}} />,
    );
    expect(text(root.querySelector('.sv-res-xp-lvl'))).toBe('Level 8!');
    expect(text(root.querySelector('.sv-result'))).not.toContain('coin');
  });

  it('with animations off the banner still shows, standing still, for about 2 s, then onDone', () => {
    anim.speed = 'off';
    const steps: string[] = [];
    const onDone = vi.fn();
    const root = render(
      <SurvivalResult result={win({ xp: { xpGained: 10, newXP: 4, newLevel: 8, leveledUp: true } })} onDone={onDone} onStep={s => steps.push(s)} />,
    );
    const banner = root.querySelector('.sv-result')!;
    expect(banner.classList.contains('sv-result--still')).toBe(true);
    expect(text(banner.querySelector('h3'))).toBe('Victory');
    expect(text(banner.querySelector('p'))).toBe('Win 4 of 7');
    expect(text(banner.querySelector('.sv-res-xp-gain'))).toBe('+10 XP');
    expect(text(banner.querySelector('.sv-res-xp-lvl'))).toBe('Level 8!');
    expect(root.querySelector('.sv-result-veil')).toBeNull();
    expect(STILL_MS).toBe(2000);
    tick(STILL_MS - 1);
    expect(onDone).not.toHaveBeenCalled();
    tick(1);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(steps).toEqual([]);
  });

  it('with animations off a tap ends the banner early', () => {
    anim.speed = 'off';
    const onDone = vi.fn();
    render(<SurvivalResult result={tie()} onDone={onDone} />);
    tick(300);
    act(() => { window.dispatchEvent(new Event('pointerdown')); });
    expect(onDone).toHaveBeenCalledTimes(1);
    tick(STILL_MS);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('with animations off Enter or Space ends the banner and is used up: the control under it does not get it', () => {
    anim.speed = 'off';
    for (const key of ['Enter', ' ']) {
      const onDone = vi.fn();
      const root = render(<><button type="button" className="under">Start run</button><SurvivalResult result={tie()} onDone={onDone} /></>);
      const button = root.querySelector<HTMLButtonElement>('.under')!;
      const seen = vi.fn();
      button.addEventListener('keydown', seen);
      button.addEventListener('keyup', seen);
      button.focus();
      const down = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      act(() => { button.dispatchEvent(down); });
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(down.defaultPrevented).toBe(true);
      // The key's release is used up too (a button answers Space when it is let go), even with the banner gone
      const up = new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true });
      act(() => { button.dispatchEvent(up); });
      expect(up.defaultPrevented).toBe(true);
      expect(seen).not.toHaveBeenCalled();
      // ...and only that once
      const later = new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true });
      button.dispatchEvent(later);
      expect(later.defaultPrevented).toBe(false);
      cleanup();
    }
  });

  it('only a win blocks taps, and only over the band and the hand', () => {
    const root = render(<SurvivalResult result={win()} onDone={() => {}} />);
    expect(root.querySelector('.sv-result-veil')).not.toBeNull();
    cleanup();
    expect(render(<SurvivalResult result={loss(1)} onDone={() => {}} />).querySelector('.sv-result-veil')).toBeNull();
    cleanup();
    expect(render(<SurvivalResult result={tie()} onDone={() => {}} />).querySelector('.sv-result-veil')).toBeNull();
  });
});

// The table with a run that answers ackResult / ackPacks / abandon as the real hook does
interface Live { run: SurvivalRun; set(next: Partial<SurvivalRun>): void }
const spies = { ackResult: vi.fn(), ackPacks: vi.fn(), abandon: vi.fn(), start: vi.fn(), lobby: vi.fn(), packsOpened: vi.fn(), find: vi.fn() };
const live: Live = { run: null as unknown as SurvivalRun, set: () => {} };
const Harness = ({ first }: { first: Partial<SurvivalRun> }) => {
  const [run, setRun] = useState<Partial<SurvivalRun>>(first);
  live.set = next => act(() => setRun(prev => ({ ...prev, ...next })));
  live.run = {
    state: null, pending: null, packReveal: [], startError: null,
    start: spies.start,
    abandon: spies.abandon,
    ackResult: () => { spies.ackResult(); setRun(prev => ({ ...prev, pending: null })); },
    ackPacks: () => { spies.ackPacks(); setRun(prev => ({ ...prev, packReveal: [] })); },
    ...run,
  };
  return (
    <SurvivalTable
      user={{ id: 7, victory_points: 64, favorite_heroes: [], holo_heroes: [] }}
      run={live.run}
      searching={false}
      onFindBattle={spies.find}
      onCancelSearch={() => {}}
      onReturnToLobby={spies.lobby}
      onPacksOpened={spies.packsOpened}
    />
  );
};
const show = async (first: Partial<SurvivalRun>) => {
  const root = render(<Harness first={first} />);
  await settle();
  return root;
};
const filled = (root: HTMLElement) =>
  Array.from(root.querySelectorAll('.sv-tslot:not(.sv-tslot--empty)')).map(s => s.getAttribute('data-name'));
const handNames = (root: HTMLElement) => Array.from(root.querySelectorAll('.sv-hcard')).map(c => c.getAttribute('data-name'));
const tapHand = (root: HTMLElement, name: string) => click(root.querySelector(`.sv-hcard[data-name="${name}"] .hero-card`));
const mainButton = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('.sv-foot .sv-act')!;
const dialog = (root: HTMLElement) => root.querySelector<HTMLElement>('[role="dialog"]');

describe('SurvivalTable after a battle', () => {
  beforeEach(() => {
    stubBrowserApis();
    anim.speed = 'normal';
    Object.values(spies).forEach(spy => spy.mockClear());
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => FIVE })));
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('a win fills the mark, stamps the team Used, moves the counts and ends with empty team spots', async () => {
    const result = win();
    const root = await show({ state: result.after, pending: result });
    expect(text(root.querySelector('.sv-result h3'))).toBe('Victory');
    // The heroes that fought show in the team spots while the result plays
    expect(filled(root)).toEqual(TEAM);
    expect(root.querySelectorAll('.sv-pip--win')).toHaveLength(3);
    expect(text(root.querySelector('.sv-n-used'))).toBe('0');

    tick(RESULT_MS.mark);
    expect(root.querySelectorAll('.sv-pip--win')).toHaveLength(4);
    expect(root.querySelector('.sv-pip[data-w="3"]')!.classList.contains('sv-pip--pop')).toBe(true);
    expect(root.querySelector('.sv-tslot-stamp')).toBeNull();

    tick(RESULT_MS.stamp - RESULT_MS.mark);
    expect(root.querySelectorAll('.sv-tslot-stamp')).toHaveLength(3);
    expect(text(root.querySelector('.sv-tslot-stamp'))).toBe('Used');
    expect(root.querySelector('.sv-tslot .sv-x:not(.sv-x--gone)')).toBeNull();

    tick(RESULT_MS.fly - RESULT_MS.stamp);
    expect(root.querySelectorAll('.sv-tslot--fly')).toHaveLength(3);

    tick(RESULT_MS.count - RESULT_MS.fly);
    expect(text(root.querySelector('.sv-n-used'))).toBe('3');
    expect(text(root.querySelector('.sv-n-left'))).toBe('2');
    expect(root.querySelector('.sv-n-used')!.classList.contains('sv-count-bump')).toBe(true);
    expect(spies.ackResult).not.toHaveBeenCalled();

    tick(RESULT_MS.done - RESULT_MS.count);
    expect(spies.ackResult).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.sv-result')).toBeNull();
    expect(filled(root)).toEqual([]);
    expect(root.querySelectorAll('.sv-tslot--empty')).toHaveLength(3);
    expect(handNames(root)).toEqual(['Druid', 'Monk']);
    expect(text(mainButton(root))).toBe('Pick 3 more');
    expect(dialog(root)).toBeNull();
  });

  it('a loss cracks a life mark, shows "1 life left" at two losses and keeps the team picked', async () => {
    const root = await show({ state: runState({ wins: 3, losses: 1 }) });
    TEAM.forEach(name => tapHand(root, name));
    const result = loss(2);
    live.set({ state: result.after, pending: result });
    expect(text(root.querySelector('.sv-result p'))).toBe('1 life left');
    expect(root.querySelectorAll('.sv-pip--lost')).toHaveLength(1);

    tick(RESULT_MS.mark);
    expect(root.querySelectorAll('.sv-pip--lost')).toHaveLength(2);
    expect(root.querySelector('.sv-pip[data-l="1"]')!.classList.contains('sv-pip--crack')).toBe(true);
    expect(root.querySelector('.sv-track')!.classList.contains('sv-track--shake')).toBe(true);

    tick(RESULT_MS.kept - RESULT_MS.mark);
    expect(root.querySelector('.sv-team')!.classList.contains('sv-team--kept')).toBe(true);

    tick(RESULT_MS.done - RESULT_MS.kept);
    expect(spies.ackResult).toHaveBeenCalledTimes(1);
    expect(filled(root)).toEqual(TEAM);
    expect(root.querySelector('.sv-tslot-stamp')).toBeNull();
    expect(text(mainButton(root))).toBe('Find battle');
  });

  it('while a win plays the main button already reads Pick 3 more and sends no team', async () => {
    const root = await show({ state: runState({ wins: 3, losses: 1 }) });
    TEAM.forEach(name => tapHand(root, name));
    expect(text(mainButton(root))).toBe('Find battle');
    const result = win();
    live.set({ state: result.after, pending: result });
    for (const at of [0, RESULT_MS.mark, RESULT_MS.stamp - RESULT_MS.mark, RESULT_MS.fly - RESULT_MS.stamp]) {
      tick(at);
      expect(text(mainButton(root))).toBe('Pick 3 more');
      expect(mainButton(root).disabled).toBe(true);
      click(mainButton(root));
    }
    expect(spies.find).not.toHaveBeenCalled();
    expect(spies.ackResult).not.toHaveBeenCalled();
    // The team still shows in its spots, being stamped; Abandon and the way out stay live
    expect(filled(root)).toEqual(TEAM);
    expect(buttonByText(root.querySelector('.sv-foot')!, 'Abandon run')!.disabled).toBe(false);
  });

  it('the way out works while a result plays', async () => {
    const result = win();
    const root = await show({ state: result.after, pending: result });
    tick(RESULT_MS.mark);
    // The veil sits inside the table, between the top bar and the foot
    expect(root.querySelector('.sv > .sv-result-veil')).not.toBeNull();
    expect(root.querySelector('.sv-bar .sv-result-veil, .sv-foot .sv-result-veil')).toBeNull();
    click(root.querySelector('.sv-leave'));
    expect(spies.lobby).toHaveBeenCalledTimes(1);
  });

  it('Find battle works straight after a loss, and takes the result as played', async () => {
    const root = await show({ state: runState({ wins: 3, losses: 1 }) });
    TEAM.forEach(name => tapHand(root, name));
    const result = loss(2);
    live.set({ state: result.after, pending: result });
    tick(RESULT_MS.mark);
    expect(root.querySelector('.sv-result-veil')).toBeNull();
    click(mainButton(root));
    expect(spies.find).toHaveBeenCalledTimes(1);
    expect(spies.ackResult).toHaveBeenCalledTimes(1);
  });

  it('with animations off the table is at its end state under the still banner', async () => {
    anim.speed = 'off';
    const result = win();
    const root = await show({ state: result.after, pending: result });
    expect(text(root.querySelector('.sv-result h3'))).toBe('Victory');
    expect(root.querySelectorAll('.sv-pip--win')).toHaveLength(4);
    expect(root.querySelector('.sv-pip--pop')).toBeNull();
    expect(filled(root)).toEqual([]);
    expect(text(root.querySelector('.sv-n-used'))).toBe('3');
    expect(handNames(root)).toEqual(['Druid', 'Monk']);
    expect(spies.ackResult).not.toHaveBeenCalled();
    tick(STILL_MS);
    expect(spies.ackResult).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.sv-result')).toBeNull();
    expect(filled(root)).toEqual([]);
  });

  it('a tie changes no mark and keeps the team', async () => {
    const root = await show({ state: runState({ wins: 3 }) });
    TEAM.forEach(name => tapHand(root, name));
    live.set({ pending: tie() });
    expect(text(root.querySelector('.sv-result h3'))).toBe('Tie');
    tick(RESULT_MS.done);
    expect(root.querySelectorAll('.sv-pip--win')).toHaveLength(3);
    expect(root.querySelectorAll('.sv-pip--lost')).toHaveLength(0);
    expect(filled(root)).toEqual(TEAM);
    expect(spies.ackResult).toHaveBeenCalledTimes(1);
  });

  it('the 7th win opens Run complete after the animation; Open packs plays the prize opening once', async () => {
    const packs = [holoCard('Druid'), holoCard('Monk')];
    const result = win({
      before: runState({ wins: 6, losses: 1 }),
      after: runState({ wins: 7, losses: 1, usedHeroes: TEAM, paid: false }),
      runEnded: true,
      settlement: settlement({ packs }),
    });
    const root = await show({ state: result.after, pending: result, packReveal: packs });
    expect(dialog(root)).toBeNull();
    expect(root.querySelector('.pack-opening')).toBeNull();
    tick(RESULT_MS.done);
    expect(dialog(root)?.getAttribute('aria-label')).toBe('Run complete');
    expect(text(dialog(root)!.querySelector('h3'))).toBe('Run complete!');
    expect(dialog(root)!.querySelectorAll('.sv-pay img')).toHaveLength(2);
    expect(root.querySelector('.pack-opening')).toBeNull();

    click(buttonByText(dialog(root)!, 'Open packs'));
    expect(dialog(root)).toBeNull();
    expect(root.querySelector('.pack-opening')).not.toBeNull();
    expect(buttonByText(root, 'Buy another')).toBeUndefined();
    expect(spies.ackPacks).not.toHaveBeenCalled();
  });

  it('the 3rd loss opens Run over: Back to lobby leaves, New run starts a run', async () => {
    const result = loss(3, {
      after: runState({ wins: 3, losses: 3, paid: false }),
      runEnded: true,
      settlement: settlement({ wins: 3, coins: 20, perfectRuns: 0 }),
    });
    const root = await show({ state: result.after, pending: result });
    tick(RESULT_MS.done);
    expect(text(dialog(root)!.querySelector('h3'))).toBe('Run over');
    click(buttonByText(dialog(root)!, 'New run'));
    expect(spies.start).toHaveBeenCalledTimes(1);
    expect(dialog(root)).toBeNull();

    cleanup();
    const again = await show({ state: result.after, pending: result });
    tick(RESULT_MS.done);
    click(buttonByText(dialog(again)!, 'Back to lobby'));
    expect(spies.lobby).toHaveBeenCalledTimes(1);
  });

  it('Abandon run asks first: Keep playing closes, Abandon run abandons', async () => {
    const root = await show({ state: runState({ wins: 2 }) });
    click(buttonByText(root.querySelector('.sv-foot')!, 'Abandon run'));
    expect(text(dialog(root)!.querySelector('h3'))).toBe('Abandon run?');
    expect(spies.abandon).not.toHaveBeenCalled();
    click(buttonByText(dialog(root)!, 'Keep playing'));
    expect(dialog(root)).toBeNull();
    expect(spies.abandon).not.toHaveBeenCalled();

    click(buttonByText(root.querySelector('.sv-foot')!, 'Abandon run'));
    click(buttonByText(dialog(root)!, 'Abandon run'));
    expect(spies.abandon).toHaveBeenCalledTimes(1);
    expect(dialog(root)).toBeNull();
  });

  it('special packs not opened yet open on the Survival screen, and Done marks them seen', async () => {
    anim.speed = 'off';
    const root = await show({ state: runState({ paid: false }), packReveal: [holoCard('Druid')] });
    expect(root.querySelector('.pack-opening')).not.toBeNull();
    click(root.querySelector('.pack-opening__pack'));
    expect(root.querySelector('.pack-opening [data-name="Druid"]')).not.toBeNull();
    click(buttonByText(root, 'Done'));
    expect(spies.ackPacks).toHaveBeenCalledTimes(1);
    // The player is fetched again (new holographics, shards): once
    expect(spies.packsOpened).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.pack-opening')).toBeNull();
    expect(root.querySelectorAll('.sv-lad')).toHaveLength(8);
  });
});
