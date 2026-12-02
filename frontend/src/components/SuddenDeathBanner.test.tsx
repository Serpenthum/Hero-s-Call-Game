// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import SidebarBattleInfo from './SidebarBattleInfo';
import { SuddenDeathAnnouncement } from './SuddenDeathBanner';
import { resetAnnounced, suddenDeathStage, warningText, type SuddenDeathState } from '../battle/suddenDeath';
import { RULE_BOXES } from '../rules/howToPlayText';

// The field as the server sends it at a given turn (backend/gameManager.js suddenDeathState)
const at = (turn: number): SuddenDeathState => ({
  startsAtTurn: 40, warningAtTurn: 35, turn,
  warning: turn >= 35 && turn < 40, active: turn >= 40,
  turnsLeft: Math.max(0, 40 - turn), nextLoss: turn >= 40 ? turn - 39 : 0,
});

const sidebar = (sd: SuddenDeathState | null | undefined, extra: Partial<Parameters<typeof SidebarBattleInfo>[0]> = {}) =>
  renderToStaticMarkup(
    <SidebarBattleInfo phase="battle" isMyTurn isSpectating={false} activePlayerName="Ana" hasPlayers suddenDeath={sd} {...extra} />
  ).replace(/<!-- -->/g, '');

describe('sudden death in the sidebar', () => {
  it('says nothing before turn 35, or with an old server', () => {
    expect(sidebar(at(34))).not.toContain('Sudden death');
    expect(sidebar(undefined)).not.toContain('Sudden death');
    expect(sidebar(null)).not.toContain('Sudden death');
  });

  it('counts down from turn 35', () => {
    expect(sidebar(at(35))).toContain('Sudden death in 5 turns');
    expect(sidebar(at(39))).toContain('Sudden death in 1 turn<');
  });

  it('stays from turn 40 with the rule and what this turn takes', () => {
    const html = sidebar(at(40));
    expect(html).toContain('Sudden death:');
    expect(html).toContain('every hero loses health at the end of each turn, more each time');
    expect(html).toContain('This turn: every hero loses 1 health');
    expect(sidebar(at(43))).toContain('This turn: every hero loses 4 health');
  });

  it('has the short standing line a sideways phone shows instead', () => {
    expect(sidebar(at(42))).toContain('<span class="sudden-death-line__short">Sudden death: −3 health this turn</span>');
  });

  it('shows the same to a spectator, and to a player back from a reconnect (state alone)', () => {
    expect(sidebar(at(41), { isSpectating: true })).toContain('This turn: every hero loses 2 health');
    expect(sidebar(at(41), { isMyTurn: false })).toContain('Sudden death:');
  });

  it('does not show in the starting roll', () => {
    expect(sidebar(at(40), { phase: 'initiative' })).not.toContain('Sudden death');
  });

  it('reads the stage from the server field only', () => {
    expect(suddenDeathStage(at(1))).toBe(null);
    expect(suddenDeathStage(at(35))).toBe('warning');
    expect(suddenDeathStage(at(40))).toBe('active');
    expect(warningText(at(37))).toBe('Sudden death in 3 turns');
  });
});

describe('the announcement over the board', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    resetAnnounced();
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });
  const show = (sd: SuddenDeathState, gameId = 'g1') =>
    act(() => root.render(<SuddenDeathAnnouncement key={gameId} suddenDeath={sd} gameId={gameId} />));

  it('announces the warning at turn 35 and the start at turn 40, each once, then goes away', () => {
    show(at(34));
    expect(host.textContent).toBe('');
    show(at(35));
    expect(host.textContent).toBe('Sudden death in 5 turns');
    act(() => { vi.advanceTimersByTime(6100); });
    expect(host.textContent).toBe('');
    show(at(36));
    expect(host.textContent).toBe(''); // not again for the same stage
    show(at(40));
    expect(host.textContent).toContain('Sudden death: every hero loses health at the end of each turn, more each time');
    act(() => { vi.advanceTimersByTime(6100); });
    show(at(41));
    expect(host.textContent).toBe('');
  });

  it('announces sudden death to someone who arrives in the middle of it (reconnect, late spectator)', () => {
    show(at(42));
    expect(host.textContent).toContain('Sudden death:');
  });

  it('a rebuilt sidebar does not show it again; another game does', () => {
    show(at(40));
    act(() => { vi.advanceTimersByTime(4000); });
    act(() => root.unmount());
    root = createRoot(host);
    show(at(40));
    expect(host.textContent).toContain('Sudden death:'); // the 2 seconds it had left
    act(() => { vi.advanceTimersByTime(2100); });
    expect(host.textContent).toBe('');
    act(() => root.unmount());
    root = createRoot(host);
    show(at(41));
    expect(host.textContent).toBe('');
    show(at(41), 'g2');
    expect(host.textContent).toContain('Sudden death:');
  });
});

describe('How to play', () => {
  it('has a Sudden death entry', () => {
    const text = RULE_BOXES.flatMap(b => b.paragraphs || []).map(p => p.map(x => (typeof x === 'string' ? x : x.bold)).join(''));
    expect(text).toContain('Long matches go to sudden death: every hero loses health at the end of each turn, more each time. You get a warning 5 turns before. If both teams fall together, the one with more health wins.');
    expect(text.join(' ')).not.toMatch(/turn 40/);
  });
});
