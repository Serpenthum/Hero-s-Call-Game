// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config', () => ({ default: { IMAGE_BASE_URL: 'http://img.test', API_BASE_URL: '', SOCKET_URL: '' } }));

import { AbandonPopup, RunEndPopup, SurvivalPrizePacks, prizePackResult } from './SurvivalPopups';
import type { Hero, SurvivalPackCard, SurvivalSettlement } from '../../types';
import { buttonByText, cleanup, click, render, stubBrowserApis } from '../../testing/dom';

const hero = (name: string): Hero => ({ name, HP: 18, Defense: 8, Accuracy: '+2', BasicAttack: '1D6', Ability: [], Special: [] });
const holo = (name: string, kind: 'holo' | 'holo_upgrade' = 'holo'): SurvivalPackCard => ({ name, kind, holo: true, hero: hero(name) });
const SHARDS: SurvivalPackCard = { name: null, kind: 'shards', holo: false, hero: null };
const settlement = (over: Partial<SurvivalSettlement> = {}): SurvivalSettlement =>
  ({ wins: 7, coins: 80, packs: [holo('Monk'), holo('Ninja')], shards: 0, newBalance: 144, bestRun: 7, perfectRuns: 4, newBest: false, ...over });
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const noop = () => {};

describe('Survival pop-ups', () => {
  beforeEach(() => {
    stubBrowserApis();
    localStorage.setItem('heroscall.animSpeed', 'off');
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('Abandon run? has no sentence, only what abandoning pays, and its two buttons', () => {
    const onAbandon = vi.fn();
    const onKeep = vi.fn();
    const root = render(<AbandonPopup wins={4} losses={1} onAbandon={onAbandon} onKeep={onKeep} />);
    const panel = root.querySelector('[role="dialog"]')!;
    expect(text(panel.querySelector('h3'))).toBe('Abandon run?');
    expect(panel.querySelector('p')).toBeNull();
    expect(panel.querySelectorAll('.sv-pay > div')).toHaveLength(1);
    expect(text(panel.querySelector('.sv-pay'))).toBe('You get 30');
    expect(panel.querySelector('.sv-pay img')).toBeNull();
    expect(panel.querySelectorAll('.sv-pip--win')).toHaveLength(4);
    expect(panel.querySelectorAll('.sv-pip--lost')).toHaveLength(1);
    // The other choice on the left, the gold main button on the right
    expect(Array.from(panel.querySelectorAll('button')).map(text)).toEqual(['Abandon run', 'Keep playing']);
    click(buttonByText(panel, 'Keep playing'));
    expect(onKeep).toHaveBeenCalledTimes(1);
    click(buttonByText(panel, 'Abandon run'));
    expect(onAbandon).toHaveBeenCalledTimes(1);
  });

  it('Abandon run? at 6 wins shows the special pack picture, still with no sentence', () => {
    const root = render(<AbandonPopup wins={6} losses={0} onAbandon={noop} onKeep={noop} />);
    const panel = root.querySelector('[role="dialog"]')!;
    expect(panel.querySelector('p')).toBeNull();
    expect(panel.querySelectorAll('.sv-pay > div')).toHaveLength(2);
    expect(panel.querySelectorAll('.sv-pay img')).toHaveLength(1);
    expect(text(panel.querySelector('.sv-pay'))).toBe('You get 60Special pack');
  });

  it('Run complete at 7 shows the trophy, the sentence, two pack pictures and Open packs', () => {
    const onOpen = vi.fn();
    const root = render(
      <RunEndPopup wins={7} losses={1} settlement={settlement()} packsWaiting onLobby={noop} onOpenPacks={onOpen} onNewRun={noop} />,
    );
    const panel = root.querySelector('[role="dialog"]')!;
    expect(panel.getAttribute('aria-label')).toBe('Run complete');
    expect(panel.querySelector('.sv-cup')).not.toBeNull();
    expect(text(panel.querySelector('h3'))).toBe('Run complete!');
    expect(text(panel.querySelector('p'))).toBe('Seven wins! Your 4th perfect run.');
    expect(panel.querySelectorAll('.sv-pay img')).toHaveLength(2);
    expect(text(panel.querySelector('.sv-pay'))).toBe('Run prize 80Special packs × 2');
    expect(text(panel)).not.toContain('XP');
    expect(text(panel).toLowerCase()).not.toContain('holographic');
    expect(buttonByText(panel, 'New run')).toBeUndefined();
    click(buttonByText(panel, 'Open packs'));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('Run over shows the sentence, the prize, Back to lobby and New run · 20', () => {
    const onLobby = vi.fn();
    const onNewRun = vi.fn();
    const root = render(
      <RunEndPopup wins={4} losses={3} settlement={settlement({ wins: 4, coins: 30, packs: [], newBest: true })}
        packsWaiting={false} onLobby={onLobby} onOpenPacks={noop} onNewRun={onNewRun} />,
    );
    const panel = root.querySelector('[role="dialog"]')!;
    expect(panel.getAttribute('aria-label')).toBe('Run over');
    expect(panel.querySelector('.sv-cup')).toBeNull();
    expect(text(panel.querySelector('h3'))).toBe('Run over');
    expect(text(panel.querySelector('p'))).toBe('Your lives ran out after 4 wins. New best run.');
    expect(text(panel.querySelector('.sv-pay'))).toBe('Run prize 30');
    expect(panel.querySelectorAll('.sv-pip--lost')).toHaveLength(3);
    expect(Array.from(panel.querySelectorAll('button')).map(text)).toEqual(['Back to lobby', 'New run · 20']);
    click(buttonByText(panel, 'Back to lobby'));
    expect(onLobby).toHaveBeenCalledTimes(1);
    click(buttonByText(panel, 'New run'));
    expect(onNewRun).toHaveBeenCalledTimes(1);
  });

  it('Run over at 6 wins shows one pack picture and Open pack; one win reads "1 win"', () => {
    const root = render(
      <RunEndPopup wins={6} losses={3} settlement={settlement({ wins: 6, coins: 60, packs: [holo('Monk')] })}
        packsWaiting onLobby={noop} onOpenPacks={noop} onNewRun={noop} />,
    );
    const panel = root.querySelector('[role="dialog"]')!;
    expect(panel.querySelectorAll('.sv-pay img')).toHaveLength(1);
    expect(text(panel.querySelector('.sv-pay'))).toBe('Run prize 60Special pack');
    expect(text(buttonByText(panel, 'Open pack'))).toBe('Open pack');
    cleanup();
    const one = render(
      <RunEndPopup wins={1} losses={3} settlement={settlement({ wins: 1, coins: 5, packs: [] })}
        packsWaiting={false} onLobby={noop} onOpenPacks={noop} onNewRun={noop} />,
    );
    expect(text(one.querySelector('[role="dialog"] p'))).toBe('Your lives ran out after 1 win.');
  });

  it('prizePackResult keeps the holographic cards and turns each shards card into 200 shards', () => {
    const result = prizePackResult([holo('Monk', 'holo_upgrade'), SHARDS], 90);
    expect(result.cards.map(c => [c.name, c.kind, c.holo])).toEqual([['Monk', 'holo_upgrade', true]]);
    expect(result.shardsGained).toBe(200);
    expect(result.newVP).toBe(90);
    expect(prizePackResult([SHARDS, SHARDS], 0).shardsGained).toBe(400);
  });

  it('the prize opening has no Buy another, shows the shards as a line, and Done closes it', () => {
    const onDone = vi.fn();
    const root = render(<SurvivalPrizePacks cards={[holo("Monk"), SHARDS]} onDone={onDone} />);
    click(root.querySelector('.pack-opening__pack'));
    expect(root.querySelector('[data-name="Monk"]')).not.toBeNull();
    expect(buttonByText(root, 'Buy another')).toBeUndefined();
    expect(text(root.querySelector('.pack-opening__shards'))).toBe('+200 shards');
    click(buttonByText(root, 'Done'));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('the same cards arriving again (a reconnect) do not start the opening again', () => {
    let again: () => void = () => {};
    const Wrap = () => {
      const [cards, setCards] = useState([holo('Monk')]);
      again = () => setCards([holo('Monk')]);
      return <SurvivalPrizePacks cards={cards} onDone={noop} />;
    };
    const root = render(<Wrap />);
    click(root.querySelector('.pack-opening__pack'));
    expect(root.querySelector('[data-stage]')?.getAttribute('data-stage')).toBe('cards');
    act(() => again());
    expect(root.querySelector('[data-stage]')?.getAttribute('data-stage')).toBe('cards');
  });

  it('a prize of shards only shows the shards line and Done, with no card', () => {
    const root = render(<SurvivalPrizePacks cards={[SHARDS]} onDone={noop} />);
    click(root.querySelector('.pack-opening__pack'));
    expect(root.querySelectorAll('[data-kind]')).toHaveLength(0);
    expect(text(root.querySelector('.pack-opening__shards'))).toBe('+200 shards');
    expect(buttonByText(root, 'Turn all over')).toBeUndefined();
    expect(buttonByText(root, 'Done')).toBeDefined();
  });
});
