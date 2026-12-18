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

const hero = (name: string, hp = 20): Hero => ({
  name, HP: 20, currentHP: hp, Defense: 8, Accuracy: '+2', BasicAttack: '1D6', Ability: [], Special: [],
} as Hero);

const player = (id: string, names: string[], hp = 20): Player => ({
  id, name: id, connected: true, team: names.map(n => hero(n, hp)), attackOrder: names,
  currentHeroIndex: 0, hasUsedAttack: false, hasUsedAbility: false, selectedTarget: null,
} as Player);

const REWARDS = {
  oldXP: 0, newXP: 10, xpGained: 10, oldLevel: 1, newLevel: 1,
  oldVictoryPoints: 40, newVictoryPoints: 45, victoryPointsGained: 5, leveledUp: false,
};

// A battle the player just won, in its 'ended' phase
function ended(isSurvivalMode: boolean): string {
  const me = player('me', ['Ace', 'Bard', 'Cleric']);
  const them = player('them', ['Druid', 'Monk', 'Ninja'], 0);
  const gameState = {
    id: 'g1', phase: 'ended', players: [me, them], currentTurn: 0,
    activeHero: { name: 'Ace', playerIndex: 0, heroIndex: 0 }, currentDraftPhase: 0, draftTurn: 0, winner: 'me',
  } as GameState;
  return renderToStaticMarkup(
    <BattlePhase gameState={gameState} currentPlayer={me} opponent={them} playerId="me"
      isSurvivalMode={isSurvivalMode} rewardsData={REWARDS} onReturnToLobby={() => {}} />,
  );
}

describe('BattlePhase end screen', () => {
  it('in Survival shows no end screen: no Return to Survival, no rewards box (the table plays the result)', () => {
    const html = ended(true);
    expect(html).not.toContain('Return to Survival');
    expect(html).not.toContain('game-over-overlay');
    expect(html).not.toContain('be-purse');
  });

  it('outside Survival still shows the end screen with its rewards and Return to Lobby', () => {
    const html = ended(false);
    expect(html).toContain('game-over-overlay');
    expect(html).toContain('>Victory<');
    expect(html).toContain('Return to Lobby');
    expect(html).toContain('be-purse');
    expect(html).not.toContain('Play again');
  });
});
