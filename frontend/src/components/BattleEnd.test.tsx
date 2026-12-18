// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// "Battle animations" setting: 'off' is the still version (it also follows reduced motion)
const motion = vi.hoisted(() => ({ speed: 'normal' as 'off' | 'fast' | 'normal' }));
vi.mock('../battleAnimations', () => ({
  getAnimSpeed: () => motion.speed,
  speedFactor: (speed: string) => (speed === 'fast' ? 0.6 : 1),
}));
vi.mock('../config', () => ({ default: { IMAGE_BASE_URL: 'http://img.test', API_BASE_URL: '', SOCKET_URL: '' } }));

import BattleEnd from './BattleEnd';
import type { EndRewards } from '../battle/battleEnd';
import { cleanup, click, render } from '../testing/dom';

const TEAM = [{ name: 'Swordsman', alive: true }, { name: 'Angel', alive: false }, { name: 'Dragon Rider', alive: true }];
const LINES = [
  { label: 'Win, 2 heroes alive', coins: 4, bonus: false },
  { label: 'First win of the day', coins: 5, bonus: true },
  { label: '3 wins in a row', coins: 2, bonus: true },
];
const WIN: EndRewards = {
  oldXP: 95, newXP: 105, xpGained: 10, oldLevel: 7, newLevel: 7, leveledUp: false,
  oldVictoryPoints: 135, newVictoryPoints: 146, victoryPointsGained: 11, coinLines: LINES,
};
const LEVEL: EndRewards = { ...WIN, oldXP: 168, newXP: 3, newLevel: 8, leveledUp: true, newVictoryPoints: 166, victoryPointsGained: 31 };

// Time passes in small slices, so React draws between timers as it does on a real screen
const wait = (ms: number) => {
  for (let t = 0; t < ms; t += 50) act(() => { vi.advanceTimersByTime(Math.min(50, ms - t)); });
};
const plaques = (root: HTMLElement) => Array.from(root.querySelectorAll('.be-plaque')).map(el => ({
  text: el.textContent?.replace(/\s+/g, ' ').trim(),
  bonus: el.classList.contains('bonus'),
  shown: el.classList.contains('in'),
}));
const coins = (root: HTMLElement) => Number(root.querySelector('.be-purse-n')?.textContent);
const paid = (root: HTMLElement) => Array.from(root.querySelectorAll('.be-slot')).map(el => el.classList.contains('pay'));
const button = (root: HTMLElement) => root.querySelector('.be-btns');

describe('BattleEnd', () => {
  beforeEach(() => { vi.useFakeTimers(); motion.speed = 'normal'; });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('lines the team up with only each picture and name; the fallen are marked', () => {
    motion.speed = 'off';
    const root = render(<BattleEnd tone="win" title="Victory" team={TEAM} rewards={WIN} mode="random" />);
    const slots = Array.from(root.querySelectorAll('.be-slot'));
    expect(slots.map(el => el.classList.contains('alive'))).toEqual([true, false, true]);
    expect(slots.map(el => el.querySelector('.be-card')?.textContent)).toEqual(['Swordsman', 'Angel', 'Dragon Rider']);
    expect(slots[0].querySelector('img')?.getAttribute('src')).toMatch(/^http:\/\/img\.test\/hero-images\/swordsman\.webp/);
    expect(root.querySelector('.be-title')?.textContent).toBe('Victory');
  });

  it('the only button goes back to the lobby', () => {
    motion.speed = 'off';
    const onReturn = vi.fn();
    const root = render(<BattleEnd tone="win" title="Victory" team={TEAM} rewards={WIN} onReturn={onReturn} />);
    const buttons = Array.from(root.querySelectorAll('button'));
    expect(buttons.map(b => b.textContent)).toEqual(['Return to Lobby']);
    click(buttons[0]);
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it('animations off: every plaque, each hero coin, the true balance and the button show at once', () => {
    motion.speed = 'off';
    const root = render(<BattleEnd tone="win" title="Victory" team={TEAM} rewards={WIN} mode="random" />);
    expect(root.querySelector('.battle-end')?.classList.contains('battle-end--still')).toBe(true);
    expect(plaques(root)).toEqual([
      { text: 'Win+2', bonus: false, shown: true },
      { text: 'First win of the day+5', bonus: true, shown: true },
      { text: '3 wins in a row+2', bonus: true, shown: true },
    ]);
    expect(paid(root)).toEqual([true, false, true]);
    expect(root.querySelectorAll('.be-plus')).toHaveLength(2);
    expect(coins(root)).toBe(146);
    expect(root.querySelector('.be-xp-num')?.textContent).toBe('105/175 XP');
    expect(button(root)?.classList.contains('in')).toBe(true);
  });

  it('plays in order: the win plaque, each living hero, the bonuses, the XP bar, then the button', () => {
    const root = render(<BattleEnd tone="win" title="Victory" team={TEAM} rewards={WIN} mode="random" />);
    expect(coins(root)).toBe(135);
    expect(plaques(root).map(p => p.shown)).toEqual([false, false, false]);
    expect(button(root)?.classList.contains('in')).toBe(false);

    wait(2050); // the title and the team are in; the win plaque comes
    expect(root.querySelectorAll('.be-slot.in')).toHaveLength(3);
    expect(plaques(root).map(p => p.shown)).toEqual([true, false, false]);
    expect(paid(root)).toEqual([false, false, false]);
    wait(500); // its coins have landed, and the first living hero pays
    expect(coins(root)).toBe(137);
    expect(paid(root)).toEqual([true, false, false]);
    wait(900); // both living heroes have paid their coin
    expect(paid(root)).toEqual([true, false, true]);
    expect(coins(root)).toBe(139);
    expect(plaques(root).map(p => p.shown)).toEqual([true, false, false]);
    wait(3000); // the bonuses are stamped
    expect(plaques(root).map(p => p.shown)).toEqual([true, true, true]);
    expect(coins(root)).toBe(146);
    wait(3000);
    expect(root.querySelector('.be-xp-num')?.textContent).toBe('105/175 XP');
    expect(button(root)?.classList.contains('in')).toBe(true);
    expect(root.querySelector('.battle-end')?.classList.contains('battle-end--still')).toBe(false);
  });

  it('the coin pill never goes down on the way', () => {
    const root = render(<BattleEnd tone="win" title="Victory" team={TEAM} rewards={LEVEL} mode="random" />);
    let last = coins(root);
    for (let t = 0; t < 14000; t += 50) {
      wait(50);
      expect(coins(root)).toBeGreaterThanOrEqual(last);
      last = coins(root);
    }
    expect(last).toBe(166);
  });

  it('a level up: the ribbon names the new level and its coins', () => {
    const root = render(<BattleEnd tone="win" title="Victory" team={TEAM} rewards={LEVEL} mode="random" />);
    expect(root.querySelector('.be-ribbon')).toBeNull();
    expect(root.querySelector('.be-xp-level')?.textContent).toBe('Level 7');
    wait(14000);
    expect(root.querySelector('.be-ribbon')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Level 8!+20');
    expect(root.querySelector('.be-xp-level')?.textContent).toBe('Level 8');
    expect(root.querySelector('.be-xp-num')?.textContent).toBe('3/200 XP');
    expect(coins(root)).toBe(166);
  });

  it('a tap ends the motion with everything at its true value', () => {
    const root = render(<BattleEnd tone="win" title="Victory" team={TEAM} rewards={LEVEL} mode="random" />);
    wait(600);
    click(root.querySelector('.battle-end'));
    expect(root.querySelector('.battle-end')?.classList.contains('battle-end--still')).toBe(true);
    expect(plaques(root).map(p => p.shown)).toEqual([true, true, true]);
    expect(paid(root)).toEqual([true, false, true]);
    expect(coins(root)).toBe(166);
    expect(root.querySelector('.be-xp-num')?.textContent).toBe('3/200 XP');
    expect(button(root)?.classList.contains('in')).toBe(true);
  });

  it('a loss: one plaque, no hero pays', () => {
    const loss: EndRewards = { ...WIN, newXP: 100, xpGained: 5, newVictoryPoints: 137, victoryPointsGained: 2, coinLines: [{ label: 'Good fight', coins: 2, bonus: false }] };
    const root = render(<BattleEnd tone="loss" title="Defeat" team={TEAM.map(h => ({ ...h, alive: false }))} rewards={loss} mode="random" />);
    wait(9000);
    expect(root.querySelector('.battle-end')?.classList.contains('battle-end--loss')).toBe(true);
    expect(plaques(root)).toEqual([{ text: 'Good fight+2', bonus: false, shown: true }]);
    expect(root.querySelectorAll('.be-plus')).toHaveLength(0);
    expect(coins(root)).toBe(137);
  });

  it('no rewards (a spectator, or none came): the title, its reason, the team and the button', () => {
    const root = render(<BattleEnd tone="plain" title="Ana wins" message="Bo disconnected and did not come back in time." team={TEAM} />);
    expect(root.querySelector('.be-message')?.textContent).toBe('Bo disconnected and did not come back in time.');
    expect(root.querySelector('.be-purse')).toBeNull();
    expect(root.querySelector('.be-xpbox')).toBeNull();
    expect(button(root)?.classList.contains('in')).toBe(false);
    wait(3000);
    expect(button(root)?.classList.contains('in')).toBe(true);
  });

  it('rewards that arrive late still play; lines that join while they play land on the true values', () => {
    const xpOnly: EndRewards = { ...LEVEL, oldVictoryPoints: 135, newVictoryPoints: 155, victoryPointsGained: 20, coinLines: undefined };
    const root = render(<Late first={null} then={xpOnly} last={LEVEL} />);
    wait(4000); // nothing yet: the button is there
    expect(button(root)?.classList.contains('in')).toBe(true);
    click(root.querySelector('[data-next]'));
    wait(700); // the XP's own rewards start playing
    expect(plaques(root)).toEqual([{ text: '+20', bonus: false, shown: true }]);
    click(root.querySelector('[data-next]'));
    wait(50); // the coin lines joined: straight to the end
    expect(plaques(root).map(p => p.text)).toEqual(['Win+2', 'First win of the day+5', '3 wins in a row+2']);
    expect(coins(root)).toBe(166);
  });
});


function Late({ first, then, last }: { first: EndRewards | null; then: EndRewards; last: EndRewards }) {
  const [step, setStep] = useState(0);
  return (
    <>
      <button data-next onClick={() => setStep(s => s + 1)} />
      <BattleEnd tone="win" title="Victory" team={TEAM} rewards={[first, then, last][Math.min(step, 2)]} mode="random" />
    </>
  );
}
