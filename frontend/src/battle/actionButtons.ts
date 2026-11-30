// The battle action buttons' rules, pure: whether Attack and each ability button is enabled and what it says.
// BattlePhase draws its buttons from these, and a press remembered while dice roll is checked against the same
// rules (actionAllowed) once the result has landed. The server enforces everything; this only mirrors it.
import type { ControlState, GameState, Hero, Player } from '../types';
import { actionGate, actionLabel, attackGate, attackLabel, blockedByVanish, readFocus, tauntTargetFor, UNKNOWN_TARGETING, type Focus } from './focus';
import { boardControl, isHackAbility, sameSeat, type Seat } from './control';
import { getAttackDisplay } from '../attackDisplay';
import { isHeroAlive } from '../heroHealth';
import { specialsOf } from '../cards/specials';

export type Press = { action: 'attack' } | { action: 'ability'; index: number; name: string } | { action: 'end-turn' };

// The hero that was acting when the button was pressed (gameState.activeHero at that moment)
export interface ActorSeat {
  playerIndex: number;
  heroIndex: number;
  name: string;
}

// Shown with no focus and someone to Focus is not reached by the buttons; with no one at all (Hack C6b) it is
const NO_ONE = ' (No one to Focus)';

// Whether a hero can use its abilities twice per turn (a special lost to System Failure is off)
export function canUseMultipleAbilities(hero: Hero): boolean {
  const specials = specialsOf(hero);
  return specials.some(special =>
    special.effects?.some((effect: any) =>
      effect.type === 'modify_ability_usage' && effect.effect === 'use_twice_per_turn'
    )
  );
}

// Whether a hero can attack twice (Berserker Frenzy under 10 HP, Brawler attack_twice); a lost special is off
export function canUseMultipleAttacks(hero: Hero): boolean {
  const specials = specialsOf(hero);

  // Berserker Frenzy (conditional on HP < 10)
  const hasFrenzy = specials.some(special =>
    special.name === 'Frenzy' &&
    special.effects?.some((effect: any) => effect.type === 'extra_attack_per_turn')
  );
  if (hasFrenzy && hero.currentHP && hero.currentHP < 10) {
    return true;
  }

  // Brawler attack_twice (always active)
  const hasAttackTwice = specials.some(special =>
    special.effects?.some((effect: any) => effect.effect === 'attack_twice')
  );
  if (hasAttackTwice) {
    return true;
  }

  return false;
}

// An ally Chrono Shift can't order now and why (Silenced, Stunned, Dismounted, Bribed by the focus...);
// the server works it out and refuses the same allies
export function chronoShiftBlock(gameState: GameState, hero: Hero) {
  return gameState.activeHero?.chronoShiftBlocks?.find(b => b.name === hero.name) ?? null;
}

// Stunned = Silenced and Disarmed
export function isStunned(hero: Hero): boolean {
  return !!hero.statusEffects?.stun?.active;
}

// Disarmed (Dual Defender's Shield Bash)
export function isDisarmed(hero: Hero): boolean {
  return hero.statusEffects?.disableAttack === true ||
    (typeof hero.statusEffects?.disableAttack === 'object' &&
      !!hero.statusEffects.disableAttack?.active);
}

// Silenced, or Stunned
export function isSilenced(hero: Hero): boolean {
  return !!(hero.statusEffects?.silenced === true ||
    (typeof hero.statusEffects?.silenced === 'object' &&
      hero.statusEffects.silenced?.active) || isStunned(hero));
}

// Abilities permanently disabled (Dragon Rider's Dismount)
export function abilitiesDisabled(hero: Hero): boolean {
  return !!(hero as any).permanentDisables?.abilities;
}

// Whether the ability first asks for an ally (Timekeeper's Chrono Shift, Paladin's Divine Smite...)
function needsAlly(hero: Hero, ability: NonNullable<Hero['Ability']>[number]): boolean {
  if (hero.name === 'Timekeeper' && ability.name === 'Chrono Shift') return true;
  return !!(ability.requires_ally_target ||
    (ability.secondary_effects &&
      ability.secondary_effects.some((effect: any) => effect.target === 'selected_ally')));
}

// Everything the attack and ability buttons read, or null when the bar shows no such buttons: not my turn, no
// acting hero yet, the acting hero has fallen, or no focus while there is someone to Focus
interface Bar {
  me: Player;
  hero: Hero;
  focus: Focus | null;
  controlling: ControlState | null;
  noOneToFocus: boolean;
}

function isMyTurn(gameState: GameState, playerId: string): boolean {
  const playerIndex = gameState.players.findIndex(p => p.id === playerId);
  return gameState.currentTurn === playerIndex;
}

// The hero at the server's slot (safe when both teams field the same hero, and for a hero Hacker controls, which
// is sent at its own seat); by name only if the slot doesn't hold it
function actingHero(gameState: GameState): Hero | null {
  if (!gameState.activeHero) return null;
  const activePlayer = gameState.players[gameState.activeHero.playerIndex];
  if (!activePlayer || !activePlayer.team) return null;
  const atSlot = activePlayer.team[gameState.activeHero.heroIndex];
  const hero = atSlot && atSlot.name === gameState.activeHero.name
    ? atSlot
    : activePlayer.team.find(h => h.name === gameState.activeHero!.name);
  return hero ?? null;
}

function barFor(gameState: GameState, playerId: string): Bar | null {
  if (!isMyTurn(gameState, playerId)) return null;
  const me = gameState.players.find(p => p.id === playerId);
  const hero = actingHero(gameState);
  if (!hero || !me) return null;

  // The acting hero has fallen: the server advances the turn
  const hp = hero.currentHP !== undefined ? hero.currentHP : (typeof hero.HP === 'string' ? parseInt(hero.HP) : hero.HP);
  if (hp <= 0) return null;

  const opponent = gameState.players.find(p => p.id !== playerId) ?? null;
  const focus = readFocus(me, opponent);
  // Hack: an enemy hero under my Hacker's control is acting
  const control = boardControl(gameState);
  const controlling = control && gameState.activeHero?.controlled ? control : null;

  const seatOf = (owner: Player, h: Hero): Seat | undefined => {
    const side = gameState.players.findIndex(p => p.id === owner.id);
    const slot = owner.team.indexOf(h);
    return side === -1 || slot === -1 ? undefined : { side, slot };
  };
  // A taunt on a hero Hacker controls is ignored while it is controlled (rule 15)
  const tauntTarget = controlling ? null : tauntTargetFor(hero, opponent);
  // An enemy the acting hero could not focus right now (the controlled hero, taunted elsewhere, or untargetable)
  const isEnemyBlocked = (enemy: Hero): boolean => {
    if (!isHeroAlive(enemy)) return false;
    if (!!control && !!opponent && sameSeat(seatOf(opponent, enemy), control.hero)) return true;
    if (tauntTarget) return tauntTarget !== enemy.name;
    return blockedByVanish(enemy.statusEffects, hero);
  };
  const canFocusAny = !!opponent?.team.some(h => isHeroAlive(h) && !isEnemyBlocked(h));
  // Hack (C6b): a hero I control with no enemy it can Focus still gets its bar
  const noOneToFocus = !!controlling && !focus && !canFocusAny;
  if (!focus && !noOneToFocus) return null;

  return { me, hero, focus, controlling, noOneToFocus };
}

export function attackButton(gameState: GameState, playerId: string): { show: boolean; disabled: boolean; label: string } {
  const bar = barFor(gameState, playerId);
  // Only a hero with a basic attack has the button
  if (!bar || bar.hero.BasicAttack === '—') return { show: false, disabled: true, label: '' };
  const { me, hero, focus, noOneToFocus } = bar;

  const canMultipleAttacks = canUseMultipleAttacks(hero);
  const usedAttacks = me.usedAttacks || 0;
  const gate = attackGate(focus);
  let label = attackLabel(`Attack (${getAttackDisplay(hero).text})`, gate);
  // Disarmed or Stunned: the server refuses both
  const stunned = isStunned(hero);
  const disarmed = isDisarmed(hero);
  const cantAttack = stunned || disarmed;

  let disabled = !gate.ok || cantAttack;

  // Heroes that can attack twice count attacks instead of hasUsedAttack
  if (canMultipleAttacks) {
    disabled = disabled || usedAttacks >= 2;
  } else {
    disabled = disabled || me.hasUsedAttack;
  }

  // Monk's attack tracking
  if (hero.name === 'Monk') {
    const monkAttacksRemaining = (me as any).monkAttacksRemaining || 0;
    if (monkAttacksRemaining > 0) {
      label += ` (${monkAttacksRemaining} left)`;
      disabled = !gate.ok || cantAttack;
    } else {
      label += ' (Used)';
      disabled = true;
    }
  } else if (canMultipleAttacks) {
    // Attack counter for Berserker Frenzy
    if (usedAttacks === 1) {
      label += ' (1/2)';
    } else if (usedAttacks >= 2) {
      label += ' (Used)';
    }
  } else if (me.hasUsedAttack) {
    label += ' (Used)';
  }

  if (stunned) {
    label += ' (Stunned)';
  } else if (disarmed) {
    label += ' (Disarmed)';
  } else if (noOneToFocus) {
    // Hack (C6b): an attack always needs an enemy to Focus
    label += NO_ONE;
  }

  return { show: true, disabled: !!disabled, label };
}

export function abilityButton(gameState: GameState, playerId: string, index: number): { disabled: boolean; label: string; needsAllyPick: boolean } {
  const bar = barFor(gameState, playerId);
  const ability = bar?.hero.Ability?.[index];
  if (!bar || !ability) return { disabled: true, label: ability?.name ?? '', needsAllyPick: false };
  const { me, hero, focus, controlling, noOneToFocus } = bar;
  const needsAllyPick = needsAlly(hero, ability);

  const canUseMultiple = canUseMultipleAbilities(hero);
  const hasMultipleAbilities = hero.Ability && hero.Ability.length > 1;
  const stunned = isStunned(hero);
  const silenced = isSilenced(hero);
  const isPermanentlyDisabled = abilitiesDisabled(hero);

  // Where the ability lands decides whether it needs a living focus (focus.ts actionGate)
  const targeting = gameState.activeHero?.abilityTargeting?.[index] ?? UNKNOWN_TARGETING;
  // Hack (C6b): with no one to Focus, a self-only ability needs no focus; the rest can't be used
  const selfWithoutFocus = noOneToFocus && targeting.kind === 'self';
  const gate = selfWithoutFocus ? { ok: true as const } : actionGate(targeting, focus);

  // Hack: a Hacker I control can't Hack in turn (no nesting, C13)
  if (controlling && isHackAbility(ability)) {
    return { disabled: true, label: `${ability.name} (Can't Hack while hacked)`, needsAllyPick };
  }

  let disabled: boolean;
  let label = actionLabel(ability.name, gate);

  if (isPermanentlyDisabled) {
    disabled = true;
    label += ' (Disabled)';
  } else if (canUseMultiple && hasMultipleAbilities) {
    // Each ability once (like Blood Hunter)
    disabled = me.usedAbilities?.includes(ability.name) || false;
    if (disabled) label += ' (Used)';
  } else if (canUseMultiple && !hasMultipleAbilities) {
    // One ability used twice (like Assassin)
    const usageCount = me.usedAbilities?.filter(name => name === ability.name).length || 0;
    disabled = usageCount >= 2;
    if (usageCount === 1) label += ' (1/2)';
    else if (usageCount >= 2) label += ' (Used)';
  } else if (hero.name === 'Sorcerer' && (me as any).twinSpellActive) {
    // Sorcerer's Twin Spell: the ability twice
    const usageCount = me.usedAbilities?.filter(name => name === ability.name).length || 0;
    disabled = usageCount >= 2;
    if (usageCount === 1) label += ' (1/2)';
    else if (usageCount >= 2) label += ' (Used)';
  } else {
    // Regular single ability usage
    disabled = me.hasUsedAbility;
    if (disabled) label += ' (Used)';
  }

  // Silenced or stunned (but not if already permanently disabled)
  if (silenced && !isPermanentlyDisabled) {
    disabled = true;
    label += stunned ? ' (Stunned)' : ' (Silenced)';
  }

  // Bribed and the Bribe leaves the ability no one to hit: the server says so per ability (an area or splash
  // ability skips the briber and stays usable while anyone else is left)
  const cannotTargetWith = hero.statusEffects?.cannotTargetWithAbility;
  const bribedByServer = gameState.activeHero?.abilityBribed?.[index];
  const isBribed = bribedByServer !== undefined
    ? bribedByServer
    : !!cannotTargetWith && !!focus?.alive && focus.name === cannotTargetWith.owner && targeting.kind !== 'self';
  if (isBribed) {
    disabled = true;
    label += ' (Bribed)';
  }

  // No focus yet, or a single-target damaging ability whose focus has fallen
  if (!gate.ok) disabled = true;
  // Hack (C6b): say why, unless a status already does
  if (noOneToFocus && !gate.ok && !silenced && !isPermanentlyDisabled && !isBribed) label += NO_ONE;

  return { disabled: !!disabled, label, needsAllyPick };
}

// Whether a remembered press may still be sent now. False unless the battle is on, it is this player's turn and the
// hero that was acting at the press still is; then Attack and an ability (matched by name at its index) follow their
// buttons, and End turn is allowed while no hero is controlled (Return control replaces it).
export function actionAllowed(gameState: GameState, playerId: string, press: Press, actor: ActorSeat): boolean {
  if (gameState.phase !== 'battle' || gameState.winner) return false;
  if (!isMyTurn(gameState, playerId)) return false;
  const active = gameState.activeHero;
  if (!active || active.playerIndex !== actor.playerIndex || active.heroIndex !== actor.heroIndex || active.name !== actor.name) {
    return false;
  }
  switch (press.action) {
    case 'attack': {
      const button = attackButton(gameState, playerId);
      return button.show && !button.disabled;
    }
    case 'ability': {
      const hero = actingHero(gameState);
      if (hero?.Ability?.[press.index]?.name !== press.name) return false;
      return !abilityButton(gameState, playerId, press.index).disabled;
    }
    case 'end-turn':
      return !(boardControl(gameState) && active.controlled);
    default:
      return false;
  }
}
