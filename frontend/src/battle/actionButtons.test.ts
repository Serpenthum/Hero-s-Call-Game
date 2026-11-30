import { describe, expect, it } from 'vitest';
import type { GameState, Hero, Player } from '../types';
import { abilityButton, actionAllowed, attackButton, type ActorSeat, type Press } from './actionButtons';

function hero(name: string, extra: Partial<Hero> = {}): Hero {
  return {
    name,
    HP: 12,
    currentHP: 12,
    Defense: 10,
    Accuracy: '+2',
    BasicAttack: '1D6',
    Ability: [{ name: 'Fireball' }, { name: 'Heal' }],
    Special: [],
    ...extra,
  } as Hero;
}

function player(id: string, team: Hero[], extra: Partial<Player> = {}): Player {
  return {
    id,
    name: id,
    connected: true,
    team,
    attackOrder: team.map(h => h.name),
    currentHeroIndex: 0,
    hasUsedAttack: false,
    hasUsedAbility: false,
    ...extra,
  };
}

// My turn (p0), my Sorcerer (slot 0) acting, focus on the enemy Warlock
function battle(opts: { me?: Partial<Player>; mine?: Partial<Hero>; state?: Partial<GameState> } = {}): GameState {
  const me = player('me', [hero('Sorcerer', opts.mine), hero('Knight')], { selectedTarget: 'Warlock', ...opts.me });
  const them = player('them', [hero('Warlock'), hero('Ranger')]);
  return {
    id: 'g1',
    phase: 'battle',
    players: [me, them],
    currentTurn: 0,
    activeHero: { name: 'Sorcerer', playerIndex: 0, heroIndex: 0 },
    currentDraftPhase: 0,
    draftTurn: 0,
    winner: null,
    ...opts.state,
  } as GameState;
}

const ACTOR: ActorSeat = { playerIndex: 0, heroIndex: 0, name: 'Sorcerer' };
const ATTACK: Press = { action: 'attack' };
const FIREBALL: Press = { action: 'ability', index: 0, name: 'Fireball' };
const END_TURN: Press = { action: 'end-turn' };
const allowed = (gs: GameState, press: Press, actor: ActorSeat = ACTOR) => actionAllowed(gs, 'me', press, actor);

describe('actionAllowed', () => {
  it('attack used: not allowed', () => {
    const gs = battle({ me: { hasUsedAttack: true } });
    expect(attackButton(gs, 'me')).toEqual({ show: true, disabled: true, label: 'Attack (1D6) (Used)' });
    expect(allowed(gs, ATTACK)).toBe(false);
    expect(allowed(gs, FIREBALL)).toBe(true);
  });

  it('Silenced: ability not allowed, attack allowed', () => {
    const gs = battle({ mine: { statusEffects: { silenced: true } as Hero['statusEffects'] } });
    expect(abilityButton(gs, 'me', 0)).toEqual({ disabled: true, label: 'Fireball (Silenced)', needsAllyPick: false });
    expect(allowed(gs, FIREBALL)).toBe(false);
    expect(allowed(gs, ATTACK)).toBe(true);
  });

  it('Stunned: neither', () => {
    const gs = battle({ mine: { statusEffects: { stun: { active: true } } as Hero['statusEffects'] } });
    expect(attackButton(gs, 'me').label).toBe('Attack (1D6) (Stunned)');
    expect(abilityButton(gs, 'me', 0).label).toBe('Fireball (Stunned)');
    expect(allowed(gs, ATTACK)).toBe(false);
    expect(allowed(gs, FIREBALL)).toBe(false);
  });

  it('Disarmed: attack not allowed', () => {
    const gs = battle({ mine: { statusEffects: { disableAttack: { active: true } } as Hero['statusEffects'] } });
    expect(attackButton(gs, 'me').label).toBe('Attack (1D6) (Disarmed)');
    expect(allowed(gs, ATTACK)).toBe(false);
    expect(allowed(gs, FIREBALL)).toBe(true);
  });

  it('another hero now acting: nothing allowed', () => {
    const gs = battle({ state: { activeHero: { name: 'Knight', playerIndex: 0, heroIndex: 1 } } });
    expect(allowed(gs, ATTACK)).toBe(false);
    expect(allowed(gs, FIREBALL)).toBe(false);
    expect(allowed(gs, END_TURN)).toBe(false);
    // The Knight itself may act
    expect(allowed(gs, ATTACK, { playerIndex: 0, heroIndex: 1, name: 'Knight' })).toBe(true);
  });

  it('not my turn: nothing allowed', () => {
    const gs = battle({ state: { currentTurn: 1 } });
    expect(allowed(gs, ATTACK)).toBe(false);
    expect(allowed(gs, FIREBALL)).toBe(false);
    expect(allowed(gs, END_TURN)).toBe(false);
  });

  it('battle over: nothing allowed', () => {
    for (const state of [{ winner: 'me' }, { phase: 'ended' as const }]) {
      const gs = battle({ state });
      expect(allowed(gs, ATTACK)).toBe(false);
      expect(allowed(gs, FIREBALL)).toBe(false);
      expect(allowed(gs, END_TURN)).toBe(false);
    }
  });

  it('ability matched by name at its index', () => {
    const gs = battle();
    expect(allowed(gs, FIREBALL)).toBe(true);
    expect(allowed(gs, { action: 'ability', index: 1, name: 'Heal' })).toBe(true);
    // The name no longer at that index (or no ability there): not allowed
    expect(allowed(gs, { action: 'ability', index: 1, name: 'Fireball' })).toBe(false);
    expect(allowed(gs, { action: 'ability', index: 2, name: 'Fireball' })).toBe(false);
  });

  it('end turn allowed on my turn, not while controlling', () => {
    expect(allowed(battle(), END_TURN)).toBe(true);
    // My Hacker (my slot 1) controls their Warlock (their slot 0), which is acting now
    const me = player('me', [hero('Sorcerer'), hero('Hacker')], { selectedTarget: 'Ranger' });
    const them = player('them', [hero('Warlock'), hero('Ranger')]);
    const gs = battle({
      state: {
        players: [me, them],
        activeHero: { name: 'Warlock', playerIndex: 1, heroIndex: 0, controlled: true },
        control: { by: { side: 0, slot: 1, name: 'Hacker' }, hero: { side: 1, slot: 0, name: 'Warlock' } },
      } as Partial<GameState>,
    });
    expect(allowed(gs, END_TURN, { playerIndex: 1, heroIndex: 0, name: 'Warlock' })).toBe(false);
  });
});
