import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../config', () => ({ default: { IMAGE_BASE_URL: 'http://img.test', API_BASE_URL: '', SOCKET_URL: '' } }));
vi.mock('../battleAnimations', () => ({
  getAnimSpeed: () => 'off',
  startClockSound: () => () => {},
  getQuickDice: () => false,
  hurryFx: () => {},
  setQuickDice: () => {},
  onQuickDiceChange: () => () => {},
}));
vi.mock('./BattleFX', () => ({ default: () => null }));
vi.mock('../socketService', () => ({
  socketService: { selectTarget: vi.fn(), basicAttack: vi.fn(), useAbility: vi.fn(), activateSpecial: vi.fn(), endTurn: vi.fn() },
}));

import BattlePhase from './BattlePhase';
import type { GameState, Hero, Player } from '../types';

// The end screen of a match sudden death ended with nobody standing (the server's suddenDeathResult)
const hero = (name: string): Hero => ({
  name, HP: 20, currentHP: 0, Defense: 8, Accuracy: '+2', BasicAttack: '1D6', Ability: [], Special: [],
} as Hero);
const player = (id: string, name: string, names: string[]): Player => ({
  id, name, connected: true, team: names.map(hero), attackOrder: names,
  currentHeroIndex: 0, hasUsedAttack: false, hasUsedAbility: false, selectedTarget: null,
} as Player);

function screen(view: 'me' | 'them' | 'spectator', winner: string, result: GameState['suddenDeathResult']): string {
  const ana = player('ana', 'Ana', ['Medic', 'Druid', 'Monk']);
  const bo = player('bo', 'Bo', ['Arcane Archer', 'Cleric', 'Ninja']);
  const gameState = {
    id: 'g1', phase: 'ended', players: [ana, bo], currentTurn: 0, activeHero: null, currentDraftPhase: 0,
    draftTurn: 0, winner, suddenDeathResult: result,
  } as GameState;
  const me = view === 'them' ? bo : ana;
  const other = view === 'them' ? ana : bo;
  return renderToStaticMarkup(
    <BattlePhase gameState={gameState} currentPlayer={me} opponent={other} playerId={view === 'spectator' ? 'watcher' : me.id}
      isSpectating={view === 'spectator'} onReturnToLobby={() => {}} onStopSpectating={() => {}} />,
  ).replace(/<!-- -->/g, '').replace(/&#x27;/g, "'");
}

describe('BattlePhase end screen after sudden death', () => {
  const won = { health: [12, 9] as [number, number], winnerSide: 0 };

  it('the winner reads why they won', () => {
    const html = screen('me', 'ana', won);
    expect(html).toContain('>Victory<');
    expect(html).toContain('Both teams fell. You had more health (12 to 9) and win.');
  });

  it('the other player reads who had more health', () => {
    const html = screen('them', 'ana', won);
    expect(html).toContain('>Defeat<');
    expect(html).toContain('Both teams fell. Ana had more health (12 to 9) and wins.');
  });

  it('a spectator reads it too', () => {
    const html = screen('spectator', 'ana', won);
    expect(html).toContain('>Ana wins<');
    expect(html).toContain('Both teams fell. Ana had more health (12 to 9) and wins.');
  });

  it('equal health: the tie screen gives the count', () => {
    const html = screen('me', 'TIE', { health: [3, 3], winnerSide: null });
    expect(html).toContain('>Tie<');
    expect(html).toContain('Both teams fell with the same health (3 to 3).');
    expect(screen('spectator', 'TIE', { health: [3, 3], winnerSide: null })).toContain('Both teams fell with the same health (3 to 3).');
  });

  it('a plain win is its title alone; a tie still says why', () => {
    expect(screen('me', 'ana', null)).toContain('>Victory<');
    expect(screen('me', 'ana', null)).not.toContain('be-message');
    expect(screen('me', 'TIE', null)).toContain('Both teams fell at the same time. Nobody wins this one.');
  });
});
