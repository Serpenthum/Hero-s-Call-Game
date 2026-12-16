// @vitest-environment jsdom
// Hack (Hacker) on the battle screen: the controller's bar, Return control, and the stolen card over Hacker, for
// the controller, the opponent, a spectator and a reconnect (plan Task 9; Review Focus 1).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
  socketService: {
    selectTarget: vi.fn(),
    basicAttack: vi.fn(),
    useAbility: vi.fn(),
    activateSpecial: vi.fn(),
    endTurn: vi.fn(),
    returnControl: vi.fn(),
  },
}));

import BattlePhase from './BattlePhase';
import { socketService } from '../socketService';
import type { ControlState, GameState, Hero, Player } from '../types';
import type { AbilityTargeting } from '../battle/focus';
import { buttonByText, cleanup, click, render, stubBrowserApis } from '../testing/dom';

const ability = (name: string, extra: Record<string, unknown> = {}) => ({ name, description: `${name} rules`, effects: [], ...extra });
const HACK = ability('Hack', { primary_effects: [{ type: 'take_turn_as_enemy', target: 'chosen_enemy' }] });

const hero = (name: string, extra: Partial<Hero> = {}): Hero => ({
  name, HP: 20, currentHP: 20, Defense: 8, Accuracy: '+2', BasicAttack: '1D6', Ability: [], Special: [], ...extra,
} as Hero);

const HEROES: Record<string, (extra?: Partial<Hero>) => Hero> = {
  Hacker: e => hero('Hacker', { BasicAttack: '1D4', Ability: [HACK] as Hero['Ability'], ...e }),
  Cleric: e => hero('Cleric', { Ability: [ability('Guiding Bolt')] as Hero['Ability'], ...e }),
  Ranger: e => hero('Ranger', { Ability: [ability('Piercing Shot')] as Hero['Ability'], ...e }),
  Paladin: e => hero('Paladin', { Ability: [ability('Divine Smite')] as Hero['Ability'], ...e }),
  Druid: e => hero('Druid', { Ability: [ability('Wildshape')] as Hero['Ability'], ...e }),
  Mech: e => hero('Mech', {
    Ability: [ability('Charged Fist')] as Hero['Ability'],
    Special: [{ name: 'Self Destruct', description: 'Explode.', category: 'activated_aoe', effects: [] }] as Hero['Special'],
    ...e,
  }),
  Warlock: e => hero('Warlock', { Ability: [ability('Hex')] as Hero['Ability'], ...e }),
  Shroomguard: e => hero('Shroomguard', e),
  Timekeeper: e => hero('Timekeeper', { Ability: [ability('Chrono Shift')] as Hero['Ability'], ...e }),
};

const TARGETING: Record<string, AbilityTargeting[]> = {
  Hacker: [{ kind: 'enemy', damaging: false }],
  Paladin: [{ kind: 'enemy', damaging: true }],
  Druid: [{ kind: 'self', damaging: false }],
  Mech: [{ kind: 'enemy', damaging: true }],
  Timekeeper: [{ kind: 'enemy', damaging: true }],
};

const player = (id: string, team: Hero[], extra: Partial<Player> = {}): Player => ({
  id, name: id === 'me' ? 'Admin1' : 'Admin2', connected: true, team, attackOrder: team.map(h => h.name),
  currentHeroIndex: 0, hasUsedAttack: false, hasUsedAbility: false, selectedTarget: null, ...extra,
} as Player);

interface Setup {
  stolen?: string;            // the enemy hero my Hacker controls (slot 0 of their team); null control when absent
  stolenExtra?: Partial<Hero>;
  theirTeam?: string[];       // their team; the stolen hero is put first
  theirHP?: number;           // HP of their heroes other than the stolen one
  me?: Partial<Player>;       // my turn fields (the stolen hero's, while controlled)
  myTeam?: Hero[];
  chronoShiftBlocks?: { name: string; error: string; label: string | null }[];
}

// My Hacker (side 0, slot 0) controls their hero at side 1, slot 0. It is my turn throughout.
function state(s: Setup = {}): { gameState: GameState; me: Player; them: Player } {
  const stolenName = s.stolen ?? 'Paladin';
  const rest = (s.theirTeam ?? ['Warlock', 'Shroomguard']).map(n => HEROES[n]({ currentHP: s.theirHP ?? 20 }));
  const them = player('them', [HEROES[stolenName](s.stolenExtra), ...rest]);
  const me = player('me', s.myTeam ?? [HEROES.Hacker(), HEROES.Cleric(), HEROES.Ranger()], {
    selectedTarget: 'Warlock', focusLocked: true, ...s.me,
  });
  const controlled = s.stolen !== undefined;
  const control: ControlState | null = controlled
    ? { by: { side: 0, slot: 0, name: 'Hacker' }, hero: { side: 1, slot: 0, name: stolenName } }
    : null;
  const gameState = {
    id: 'g1', phase: 'battle', players: [me, them], currentTurn: 0,
    activeHero: controlled
      ? { name: stolenName, playerIndex: 1, heroIndex: 0, controlled: true, abilityTargeting: TARGETING[stolenName], ...(s.chronoShiftBlocks ? { chronoShiftBlocks: s.chronoShiftBlocks } : {}) }
      : { name: 'Hacker', playerIndex: 0, heroIndex: 0, abilityTargeting: TARGETING.Hacker },
    control,
    currentDraftPhase: 0, draftTurn: 0, winner: null,
  } as GameState;
  return { gameState, me, them };
}

type View = 'controller' | 'opponent' | 'spectator';
function show(s: Setup = {}, view: View = 'controller'): HTMLElement {
  const { gameState, me, them } = state(s);
  const mine = view !== 'opponent';
  return render(
    <BattlePhase
      gameState={gameState}
      currentPlayer={mine ? me : them}
      opponent={mine ? them : me}
      playerId={view === 'controller' ? 'me' : view === 'opponent' ? 'them' : 'watcher'}
      isSpectating={view === 'spectator'}
    />
  );
}

const bar = (root: HTMLElement) => root.querySelector('.action-bar') as HTMLElement;
const barText = (root: HTMLElement) => bar(root).textContent ?? '';
const button = (root: HTMLElement, label: string) => {
  const found = buttonByText(bar(root), label);
  if (!found) throw new Error(`no button "${label}" in: ${Array.from(bar(root).querySelectorAll('button')).map(b => b.textContent).join(' | ')}`);
  return found;
};

describe('BattlePhase under Hack control', () => {
  beforeEach(() => { stubBrowserApis(); vi.clearAllMocks(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("shows the stolen hero's attack and ability, and Return control instead of End Turn", () => {
    const root = show({ stolen: 'Paladin' });
    expect(barText(root)).toContain('Paladin · hacked by Hacker');
    expect(button(root, 'Attack (1D6)').disabled).toBe(false);
    expect(button(root, 'Divine Smite').disabled).toBe(false);
    expect(buttonByText(bar(root), 'Hack')).toBeUndefined();
    expect(buttonByText(bar(root), 'End Turn')).toBeUndefined();

    click(button(root, 'Return control'));
    expect(socketService.returnControl).toHaveBeenCalledTimes(1);
    expect(socketService.endTurn).not.toHaveBeenCalled();
  });

  it('offers Return control before the stolen hero has a focus', () => {
    const root = show({ stolen: 'Paladin', me: { selectedTarget: null, focusLocked: false } });
    expect(barText(root)).toContain('Paladin · hacked by Hacker');
    expect(barText(root)).toContain('Tap an enemy to focus');
    expect(button(root, 'Return control')).toBeTruthy();
    expect(buttonByText(bar(root), 'End Turn')).toBeUndefined();
  });

  it("after control returns, shows Hacker's own bar with Hack used and End Turn", () => {
    const root = show({ me: { hasUsedAbility: true, usedAbilities: ['Hack'] } });
    expect(button(root, 'Attack (1D4)').disabled).toBe(false);
    const hack = button(root, 'Hack');
    expect(hack.textContent).toBe('Hack (Used)');
    expect(hack.disabled).toBe(true);
    expect(button(root, 'End Turn')).toBeTruthy();
    expect(buttonByText(bar(root), 'Return control')).toBeUndefined();
    expect(root.querySelector('[data-hack-stack], [data-hack-empty]')).toBeNull();
  });

  it("a stolen Mech's used Self Destruct shows as used; a lost one shows (Lost)", () => {
    const used = show({ stolen: 'Mech', stolenExtra: { permanentDisables: { special: true } } });
    expect(button(used, 'Self Destruct').textContent).toBe('Self Destruct (Used)');
    expect(button(used, 'Self Destruct').disabled).toBe(true);
    cleanup();

    const lost = show({ stolen: 'Mech', stolenExtra: { specialLost: { by: '0-0', special: 'Self Destruct' } } });
    expect(button(lost, 'Self Destruct').textContent).toBe('Self Destruct (Lost)');
    expect(button(lost, 'Self Destruct').disabled).toBe(true);
    cleanup();

    const ready = show({ stolen: 'Mech' });
    expect(button(ready, 'Self Destruct').textContent).toBe('Self Destruct');
    expect(button(ready, 'Self Destruct').disabled).toBe(false);
  });

  it('a Disarmed stolen hero shows (Disarmed) on its attack', () => {
    const root = show({ stolen: 'Paladin', stolenExtra: { statusEffects: { poison: 0, disableAttack: true } as Hero['statusEffects'] } });
    expect(button(root, 'Attack').textContent).toBe('Attack (1D6) (Disarmed)');
    expect(button(root, 'Attack').disabled).toBe(true);
    expect(button(root, 'Divine Smite').disabled).toBe(false);
  });

  it('a Stunned stolen hero shows (Stunned) on both', () => {
    const root = show({
      stolen: 'Paladin',
      stolenExtra: { statusEffects: { poison: 0, stun: { active: true, duration: 1 } } as Hero['statusEffects'] },
    });
    expect(button(root, 'Attack').textContent).toBe('Attack (1D6) (Stunned)');
    expect(button(root, 'Divine Smite').textContent).toBe('Divine Smite (Stunned)');
    expect(button(root, 'Attack').disabled).toBe(true);
    expect(button(root, 'Divine Smite').disabled).toBe(true);
  });

  it('a stolen Hacker cannot Hack', () => {
    const root = show({ stolen: 'Hacker' });
    expect(button(root, 'Hack').textContent).toBe("Hack (Can't Hack while hacked)");
    expect(button(root, 'Hack').disabled).toBe(true);
  });

  it('with no one to Focus, only what needs no enemy can be used (C6b)', () => {
    // The stolen Druid is the last of its team: no focus, and none can be made
    const root = show({ stolen: 'Druid', theirHP: 0, me: { selectedTarget: null, focusLocked: false } });
    expect(button(root, 'Attack').textContent).toBe('Attack (1D6) (No one to Focus)');
    expect(button(root, 'Attack').disabled).toBe(true);
    expect(button(root, 'Wildshape').textContent).toBe('Wildshape');
    expect(button(root, 'Wildshape').disabled).toBe(false);
    click(button(root, 'Wildshape'));
    expect(socketService.useAbility).toHaveBeenCalledWith(0, '');
    expect(button(root, 'Return control')).toBeTruthy();
    cleanup();

    const paladin = show({ stolen: 'Paladin', theirHP: 0, me: { selectedTarget: null, focusLocked: false } });
    expect(button(paladin, 'Divine Smite').textContent).toBe('Divine Smite (No one to Focus)');
    expect(button(paladin, 'Divine Smite').disabled).toBe(true);
    cleanup();

    const mech = show({ stolen: 'Mech', theirHP: 0, me: { selectedTarget: null, focusLocked: false } });
    expect(button(mech, 'Self Destruct').disabled).toBe(false);
  });

  it('reconnect: a fresh screen from a state with control draws the stolen card over Hacker and its bar', () => {
    const root = show({ stolen: 'Paladin' });
    const stack = root.querySelector('.player-area [data-hack-stack="me:0"]');
    expect(stack).not.toBeNull();
    // Hacker's card under, the stolen card (its own key) over it
    expect(stack!.querySelector('.hero-card.hack-under[data-anim-key="me:0"]')).not.toBeNull();
    expect(stack!.querySelector('.hack-stolen [data-anim-key="them:0"]')).not.toBeNull();
    // Its old slot is the dashed "Hacked" outline, not a card
    const empty = root.querySelector('.opponent-area [data-hack-empty="them:0"]');
    expect(empty?.textContent).toBe('Hacked');
    expect(root.querySelector('.opponent-area [data-anim-key="them:0"]')).toBeNull();
    // Every other card in its place
    expect(root.querySelector('.opponent-area [data-anim-key="them:1"]')).not.toBeNull();
    expect(root.querySelector('.player-area [data-anim-key="me:1"]')).not.toBeNull();
    expect(button(root, 'Return control')).toBeTruthy();
  });

  it("the opponent sees their hero over the enemy Hacker, and gets no buttons", () => {
    const root = show({ stolen: 'Paladin' }, 'opponent');
    expect(root.querySelector('.opponent-area [data-hack-stack="me:0"] .hack-stolen [data-anim-key="them:0"]')).not.toBeNull();
    expect(root.querySelector('.player-area [data-hack-empty="them:0"]')?.textContent).toBe('Hacked');
    expect(bar(root).querySelectorAll('button')).toHaveLength(0);
    expect(barText(root)).toContain('Paladin · hacked by Hacker');
  });

  it('a spectator sees the same board and gets no game buttons', () => {
    const root = show({ stolen: 'Paladin' }, 'spectator');
    expect(root.querySelector('.player-area [data-hack-stack="me:0"] .hack-stolen [data-anim-key="them:0"]')).not.toBeNull();
    expect(root.querySelector('.opponent-area [data-hack-empty="them:0"]')).not.toBeNull();
    expect(buttonByText(bar(root), 'Return control')).toBeUndefined();
    expect(buttonByText(bar(root), 'Attack')).toBeUndefined();
  });

  it("a stolen Timekeeper's Chrono Shift picks among my team, but never Hacker", () => {
    const root = show({
      stolen: 'Timekeeper',
      chronoShiftBlocks: [{ name: 'Hacker', error: "Hacker can't be ordered to Hack", label: "Can't be ordered" }],
    });
    click(button(root, 'Chrono Shift'));
    expect(barText(root)).toContain("Hacker: can't be ordered");
    expect(barText(root)).not.toContain("Can't be ordered, can't be ordered");
    // Hacker's card can't be picked; its teammates can. The stolen card lets taps through to Hacker's.
    expect(root.querySelector('[data-anim-key="me:0"]')?.classList.contains('selectable')).toBe(false);
    expect(root.querySelector('[data-anim-key="me:1"]')?.classList.contains('selectable')).toBe(true);
    expect(root.querySelector('[data-hack-stack="me:0"]')?.classList.contains('hack-stack--picking')).toBe(true);
  });

  it("my own Timekeeper's Chrono Shift offers Hacker when no hero is controlled (spec 2026-12-02)", () => {
    const { gameState, me, them } = state({ myTeam: [HEROES.Timekeeper(), HEROES.Hacker(), HEROES.Cleric()] });
    gameState.activeHero = { name: 'Timekeeper', playerIndex: 0, heroIndex: 0, abilityTargeting: TARGETING.Timekeeper, chronoShiftBlocks: [] } as GameState['activeHero'];
    const root = render(<BattlePhase gameState={gameState} currentPlayer={me} opponent={them} playerId="me" isSpectating={false} />);
    click(button(root, 'Chrono Shift'));
    expect(barText(root)).not.toContain("Hacker: can't be ordered");
    expect(root.querySelector('[data-anim-key="me:1"]')?.classList.contains('selectable')).toBe(true);
    expect(root.querySelector('[data-anim-key="me:2"]')?.classList.contains('selectable')).toBe(true);
  });

  it('the stolen card is not offered as a Focus', () => {
    const root = show({ stolen: 'Paladin', me: { selectedTarget: null, focusLocked: false } });
    click(root.querySelector('.hack-stolen .hero-card'));
    expect(buttonByText(bar(root), 'Focus Paladin')).toBeUndefined();
  });

  it('without control the board has no Hack stack or outline', () => {
    const root = show({});
    expect(root.querySelector('.hack-stack, .hack-empty-slot, .hack-under, .hack-stolen')).toBeNull();
    expect(root.querySelectorAll('.team-display > .hero-card')).toHaveLength(6);
  });
});
