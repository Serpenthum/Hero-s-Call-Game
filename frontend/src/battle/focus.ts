// Battle Focus rules, pure (see docs/superpowers/specs/2026-11-18-battle-focus-design.md).
// The server enforces these; the client mirrors them to label and enable the action buttons.
import type { GameState, Hero, Player } from '../types';
import { isHeroAlive } from '../heroHealth';

// Where an ability lands: 'enemy' = the focus, 'all' = every enemy, 'self' = never the focus.
export type AbilityTargetKind = 'enemy' | 'self' | 'all';
export interface AbilityTargeting {
  kind: AbilityTargetKind;
  damaging: boolean;
}

// What the client assumes when the server sent no entry for an ability.
export const UNKNOWN_TARGETING: AbilityTargeting = { kind: 'enemy', damaging: true };

// Activated specials are all area effects; only activated_aoe (Self Destruct) deals damage.
export function specialTargeting(category: string | undefined): AbilityTargeting {
  return { kind: 'all', damaging: category === 'activated_aoe' };
}

// Viewer-relative side of a card, for the details panel only.
export type CardSide = 'enemy' | 'ally';
export interface InspectedCard {
  name: string;
  side: CardSide;
}

export interface Focus {
  name: string;
  alive: boolean;
}

// The attacker's focus, looked up only on the defender's team (both teams can hold a hero of the same name).
export function readFocus(attacker: Player | undefined, defender: Player | null | undefined): Focus | null {
  const name = attacker?.selectedTarget;
  if (!name || !defender) return null;
  const target = defender.team.find(h => h.name === name);
  if (!target) return null;
  return { name, alive: isHeroAlive(target) };
}

// The acting player's focus, for drawing the marker for everyone (acting player, opponent, spectators).
export function turnFocus(gameState: GameState): { focus: Focus; defenderId: string } | null {
  const attacker = gameState.players[gameState.currentTurn];
  const defender = gameState.players.find((_, i) => i !== gameState.currentTurn);
  if (!attacker || !defender) return null;
  const focus = readFocus(attacker, defender);
  return focus ? { focus, defenderId: defender.id } : null;
}

export type Gate = { ok: true } | { ok: false; reason: 'need-focus' | 'fallen' };

const OK: Gate = { ok: true };
const NEED_FOCUS: Gate = { ok: false, reason: 'need-focus' };
const FALLEN: Gate = { ok: false, reason: 'fallen' };

export function attackGate(focus: Focus | null): Gate {
  if (!focus) return NEED_FOCUS;
  return focus.alive ? OK : FALLEN;
}

// Mirrors backend/abilityTargeting.js lostWithFallenFocus: only single-target damage needs a living focus.
export function actionGate(t: AbilityTargeting, focus: Focus | null): Gate {
  if (!focus) return NEED_FOCUS;
  if (!focus.alive && t.kind === 'enemy' && t.damaging) return FALLEN;
  return OK;
}

// Buttons keep their own labels ("Attack (1D6)", "Fireball"): the marker on the card shows whom they hit.
// An action lost with a fallen focus says so. Before a focus the actions are hidden, so need-focus adds nothing.
export function attackLabel(base: string, gate: Gate): string {
  return !gate.ok && gate.reason === 'fallen' ? `${base} (Target Dead)` : base;
}

export function actionLabel(name: string, gate: Gate): string {
  return attackLabel(name, gate);
}

export function ignoresTaunt(hero: Hero): boolean {
  const specials: any[] = hero.Special ? (Array.isArray(hero.Special) ? hero.Special : [hero.Special]) : [];
  return specials.some(special =>
    special?.effects?.some((effect: any) => effect.type === 'passive_modifier' && effect.effect === 'ignore_taunt'));
}

// Every enemy taunting this hero, by name, oldest taunt first (living or not). A hero can be taunted by more than
// one enemy at once (backend/taunts.js): the first taunt is statusEffects.taunt itself, the others are in its `also`.
export function tauntersOf(hero: Pick<Hero, 'statusEffects'>): string[] {
  const taunt = hero.statusEffects?.taunt;
  if (!taunt?.target) return [];
  const names = [taunt.target, ...(taunt.also ?? []).map(t => t.target)];
  return names.filter((name, i) => !!name && names.indexOf(name) === i);
}

// The enemies a taunted hero must focus one of (its choice when there are several); empty when it is not taunted,
// it ignores taunt, or every taunter is dead.
export function tauntTargetsFor(active: Hero, opponent: Player | null): string[] {
  if (!opponent || ignoresTaunt(active)) return [];
  return tauntersOf(active).filter(name => isHeroAlive(opponent.team.find(h => h.name === name)));
}

// "Warden", "Warden or Mech", "Warden, Mech or Paladin"
export function orList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

// "Warden", "Warden and Mech", "Warden, Mech and Paladin"
export function andList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// The taunted turn, before a focus is chosen: the acting hero must Focus one of `taunters`. Drawn for everyone
// (the acting player, the opponent, spectators): a line from the hero to each taunter and a lock on their cards.
export interface TauntLock {
  heroName: string;
  heroSide: number;      // player index of the taunted hero
  heroSlot: number;
  defenderSide: number;  // player index of the taunters
  taunters: string[];    // living taunters, oldest taunt first
}

// null when no one is acting, the acting hero is not bound by a taunt (not taunted, ignores it, Hacker controls it),
// or its player has already chosen the turn's focus.
export function tauntLock(gameState: GameState): TauntLock | null {
  const active = gameState.activeHero;
  if (gameState.phase !== 'battle' || !active || active.controlled) return null;
  const heroSide = active.playerIndex;
  if (heroSide !== gameState.currentTurn) return null;
  const attacker = gameState.players[heroSide];
  const defenderSide = gameState.players.findIndex((_, i) => i !== heroSide);
  const defender = gameState.players[defenderSide];
  const hero = attacker?.team[active.heroIndex];
  if (!attacker || !defender || !hero || hero.name !== active.name || !isHeroAlive(hero)) return null;
  if (attacker.selectedTarget || attacker.focusLocked) return null;
  const taunters = tauntTargetsFor(hero, defender);
  if (taunters.length === 0) return null;
  return { heroName: hero.name, heroSide, heroSlot: active.heroIndex, defenderSide, taunters };
}

// Whether the active hero may Focus this enemy despite Vanish. The server names the hero that hit the Ninja by id
// (untargetableAttackerId, safe in mirror matches); an old server sends only its name.
export function blockedByVanish(effects: Hero['statusEffects'] | undefined, active: { id?: string; name: string }): boolean {
  if (!effects?.untargetable) return false;
  if (effects.untargetableAttackerId) return effects.untargetableAttackerId !== active.id;
  return effects.untargetableAttacker !== active.name;
}

export interface FocusButtonInput {
  isMyTurn: boolean;
  isSpectating: boolean;
  inspected: { hero: Hero; side: CardSide };
  focus: Focus | null;
  focusLocked: boolean;
  tauntTargets: string[]; // the living enemies taunting the active hero (battle/focus.ts tauntTargetsFor)
  activeHeroName: string;
  activeHeroId?: string;
}

export type FocusButtonState = { show: false } | { show: true; enabled: boolean; label: string };

export function focusButtonState(input: FocusButtonInput): FocusButtonState {
  const { isMyTurn, isSpectating, inspected, focus, focusLocked, tauntTargets, activeHeroName, activeHeroId } = input;
  const taunted = tauntTargets.length > 0;
  const target = inspected.hero;
  if (!isMyTurn || isSpectating || inspected.side !== 'enemy' || !isHeroAlive(target)) return { show: false };
  // The focus is final once chosen, so the button goes away with it
  if (focus || focusLocked) return { show: false };
  const disabled = (label: string): FocusButtonState => ({ show: true, enabled: false, label });
  if (taunted && !tauntTargets.includes(target.name)) return disabled(`Taunted: focus ${orList(tauntTargets)}`);
  // The server forces a taunted hero's focus onto a living taunter, even an untargetable one
  const effects = taunted ? undefined : target.statusEffects;
  if (blockedByVanish(effects, { id: activeHeroId, name: activeHeroName })) return disabled("Can't be Focused");
  return { show: true, enabled: true, label: `Focus ${target.name}` };
}

// Modes whose server hands a seated player the whole battle again on 'reconnect-game' (backend PVP_MODES). Elsewhere
// that request fails and the screen would take the battle for over.
const RESYNC_MODES = new Set(['draft', 'random', 'survival', 'gauntlet']);

export interface TapCheckInput {
  mode?: string;
  isMyTurn: boolean;
  isSpectating: boolean;
  diceBusy: boolean;
  enemy: Hero;
  controlled: boolean; // the enemy my Hacker controls: never Focused, so no button is right
  focus: Focus | null;
  button: FocusButtonState;
}

// On my turn, a tap on a living enemy while I hold no living focus always offers a Focus button (greyed when taunted
// elsewhere or vanished). When it does not, the board is out of step with the server: a refresh fixed it (2026-12-10,
// a taunt from a Paladin whose neighbour had just died), so the battle asks the server for the whole state again.
export function boardOutOfStep(input: TapCheckInput): boolean {
  if (!input.mode || !RESYNC_MODES.has(input.mode)) return false;
  if (!input.isMyTurn || input.isSpectating || input.diceBusy || input.controlled) return false;
  if (!isHeroAlive(input.enemy) || input.focus?.alive) return false;
  return !input.button.show;
}
