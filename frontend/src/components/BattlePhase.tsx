import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GameState, Player, Hero, CoinLine } from '../types';
import { socketService } from '../socketService';
import HeroCard from './HeroCard';
import BattleDetailsPanel from './BattleDetailsPanel';
import {
  InspectedCard,
  turnFocus,
  readFocus,
  actionGate,
  actionLabel,
  specialTargeting,
  tauntTargetsFor,
  tauntLock,
  andList,
  orList,
  blockedByVanish,
  focusButtonState,
  boardOutOfStep,
} from '../battle/focus';
import type { FocusButtonState } from '../battle/focus';
import Icon from './ui/Icon';
import RewardsDisplay from './RewardsDisplay';
import BattleFX from './BattleFX';
import TauntTether from './TauntTether';
import TurnTimerBar from './TurnTimerBar';
import { DisconnectCaption, DisconnectNotice, DisconnectOverlay } from './DisconnectBadge';
import { DisconnectCountdown } from '../reconnect';
import config from '../config';
import { getAttackDisplay } from '../attackDisplay';
import { isHeroAlive } from '../heroHealth';
import { getBadges } from '../battle/badges';
import { tieBreakEndText } from '../battle/log';
import BadgeSprite from './badges/BadgeSprite';
import OpponentFriendPopover from './social/OpponentFriendPopover';
import useCardGrid from '../hooks/useCardGrid';
import { boardControl, chronoBlockedLine, controlHeader, isHackAbility, sameSeat, type Seat } from '../battle/control';
import {
  abilitiesDisabled,
  abilityButton,
  actionAllowed,
  attackButton,
  chronoShiftBlock as chronoShiftBlockFor,
  isDisarmed,
  isSilenced as isSilencedHero,
  isStunned,
  type ActorSeat,
  type Press,
} from '../battle/actionButtons';
import { diceBusy, dropPress, onDiceIdle, rememberPress, takePress } from '../battle/dice/press';
import { getAnimSpeed, getQuickDice, hurryFx, onQuickDiceChange, setQuickDice } from '../battleAnimations';
import '../styles/Switch.css';
import '../styles/BattlePhone.css';
import '../styles/Hack.css';

// A second press of the same button on the same board within this time sends nothing (see firstSend)
const DOUBLE_PRESS_MS = 1000;
// While dice play, a press of the button just sent within this time is a double tap: ignored, not kept (see
// heldForDice). Short, so a deliberate second Monk attack a moment later is still kept.
const DOUBLE_TAP_DURING_DICE_MS = 400;

interface BattlePhaseProps {
  gameState: GameState;
  currentPlayer: Player;
  opponent: Player | null;
  playerId: string;
  onReturnToLobby?: (forceMainLobby?: boolean) => void;
  isSurvivalMode?: boolean;
  isSpectating?: boolean;
  spectatingPlayerId?: string;
  onStopSpectating?: () => void;
  spectators?: Array<{ socketId: string; username: string; spectatingPlayerId: string }>;
  turnTimer?: { playerId: string; deadline: number; durationMs: number; paused?: boolean; remainingMs?: number } | null;
  // Players who dropped out: player id -> when their seat is given up (local clock)
  disconnectDeadlines?: Record<string, DisconnectCountdown>;
  isTutorial?: boolean;
  // Tutorial: how many of the six heroes (opp0, me0, opp1, me1, ...) are shown; null/undefined = all
  tutorialReveal?: number | null;
  timekeeperAbilitySelection?: {
    ally: string;
    target: string;
    availableAbilities: Array<{
      index: number;
      name: string;
      description: string;
      category?: string;
    }>;
  };
  onClearTimekeeperSelection?: () => void;
  rewardsData?: {
    oldXP: number;
    newXP: number;
    xpGained: number;
    oldLevel: number;
    newLevel: number;
    oldVictoryPoints: number;
    newVictoryPoints: number;
    victoryPointsGained: number;
    leveledUp: boolean;
    coinLines?: CoinLine[];
  };
  // The card shown in the details panel (null when it is closed), for the tutorial
  onInspectChange?: (inspected: InspectedCard | null) => void;
  // Closes the details panel whenever it changes (the tutorial clears the board for a prompt)
  closeDetailsSignal?: number;
}

// The shortest time between two 'board out of step' resyncs
const RESYNC_GAP_MS = 5000;

const BattlePhaseView: React.FC<BattlePhaseProps> = ({ 
  gameState, 
  currentPlayer, 
  opponent, 
  playerId,
  onReturnToLobby,
  isSurvivalMode = false,
  isSpectating = false,
  onStopSpectating,
  spectators = [],
  turnTimer = null,
  disconnectDeadlines = {},
  isTutorial = false,
  tutorialReveal = null,
  timekeeperAbilitySelection,
  onClearTimekeeperSelection,
  rewardsData,
  onInspectChange,
  closeDetailsSignal
}) => {

  const [initiativeChoice, setInitiativeChoice] = useState<boolean | null>(null);
  const [selectingAllyForAbility, setSelectingAllyForAbility] = useState<{ abilityIndex: number; targetId: string } | null>(null);
  const [showSurrenderConfirm, setShowSurrenderConfirm] = useState<boolean>(false);
  const [showSpectatorList, setShowSpectatorList] = useState<boolean>(false);
  // Quick dice: this device's switch at the bottom of the action bar (stored with the animation setting)
  const [quickDice, setQuickDiceShown] = useState<boolean>(getQuickDice);
  useEffect(() => onQuickDiceChange(setQuickDiceShown), []);
  // A tap on the opponent's name or picture opens Add friend beside it. Not for spectators, and not in the
  // tutorial, whose opponent is no real player.
  const canAddOpponent = !isSpectating && !isTutorial && gameState.mode !== 'tutorial' && !!opponent?.name;
  const [friendAnchor, setFriendAnchor] = useState<HTMLElement | null>(null);
  const closeFriendPopover = useCallback(() => setFriendAnchor(null), []);
  const toggleFriendPopover = (event: React.SyntheticEvent<HTMLElement>) => {
    const anchor = event.currentTarget;
    setFriendAnchor(current => (current ? null : anchor));
  };
  // The card in the details panel over the left column (players and spectators)
  const [inspected, setInspected] = useState<InspectedCard | null>(null);
  const closeDetails = useCallback(() => setInspected(null), []);
  // When the last 'board out of step' resync was asked for (one per RESYNC_GAP_MS at most)
  const lastResyncAt = useRef(0);

  useEffect(() => {
    onInspectChange?.(inspected);
  }, [inspected, onInspectChange]);
  // Nothing is shown once the battle screen is gone
  const inspectChangeRef = useRef(onInspectChange);
  inspectChangeRef.current = onInspectChange;
  useEffect(() => () => inspectChangeRef.current?.(null), []);

  // The panel closes on a tap anywhere but a card or the panel, and on Escape
  useEffect(() => {
    if (!inspected) return;
    const onDocClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.('.hero-card, [data-keep-details]')) return;
      setInspected(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setInspected(null);
    };
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [inspected]);

  useEffect(() => {
    if (closeDetailsSignal) setInspected(null);
  }, [closeDetailsSignal]);

  // ...and when the turn passes, the active hero changes, or the battle ends
  const activeHeroPlayerIndex = gameState.activeHero?.playerIndex;
  const activeHeroIndex = gameState.activeHero?.heroIndex;
  useEffect(() => {
    setInspected(null);
    // A Chrono Shift / ally-target pick left open (e.g. the turn timer ran out) belongs to the old turn
    setSelectingAllyForAbility(null);
  }, [gameState.currentTurn, activeHeroPlayerIndex, activeHeroIndex]);
  useEffect(() => {
    if (gameState.phase === 'ended') setInspected(null);
  }, [gameState.phase]);

  // Hack: who is controlled and by whom, drawn from the state alone (null when no hero is controlled)
  const control = boardControl(gameState);
  // A hero's seat (side = player index, slot = place in its team), for the Hacked badge
  const seatOf = (owner: Player | null | undefined, hero: Hero): Seat | undefined => {
    if (!owner) return undefined;
    const side = gameState.players.findIndex(p => p.id === owner.id);
    const slot = owner.team.indexOf(hero);
    return side === -1 || slot === -1 ? undefined : { side, slot };
  };

  // The hero Hacker controls right now (by seat, safe when both teams field the same hero)
  const isControlledHero = (owner: Player | null | undefined, hero: Hero): boolean =>
    !!control && sameSeat(seatOf(owner, hero), control.hero);

  // Badges see both teams (a dead taunter, a dead Arcane Archer) and the queued taunts (absent on an old server)
  const badgesFor = (hero: Hero, allies: Hero[], enemies: Hero[], seat?: Seat) =>
    getBadges(hero, { allies, enemies, pendingTaunts: gameState.pendingTaunts, ...(control ? { control, seat } : {}) });

  const renderDetailsPanel = () => {
    if (!inspected || gameState.phase === 'ended') return null;
    const owner = inspected.side === 'enemy' ? opponent : currentPlayer;
    const hero = owner?.team.find(h => h.name === inspected.name);
    const slot = typeof document !== 'undefined' ? document.getElementById('battle-details-slot') : null;
    if (!owner || !hero || !slot) return null;
    const focus = turnFocus(gameState);
    const isFocused = !!focus && focus.defenderId === owner.id && focus.focus.name === hero.name;
    // The same badges as the hero's board card
    const otherTeam = (inspected.side === 'enemy' ? currentPlayer.team : opponent?.team) ?? [];
    return createPortal(
      <BattleDetailsPanel
        hero={hero}
        side={inspected.side}
        isFocused={isFocused}
        badges={badgesFor(hero, owner.team, otherTeam, seatOf(owner, hero))}
        onClose={closeDetails}
      />,
      slot
    );
  };
  const playerGrid = useCardGrid({ fixedColumns: Math.max(1, currentPlayer.team.length), gap: 4, frameSpace: 2 });
  const opponentGrid = useCardGrid({ fixedColumns: Math.max(1, opponent?.team.length ?? 0), gap: 4, frameSpace: 2 });

  // A player who dropped out (the server holds their seat and counts down) until the game ends
  const isDisconnected = (player: Player | null | undefined): player is Player =>
    !!player && gameState.phase !== 'ended' && (player.connected === false || disconnectDeadlines[player.id] !== undefined);
  const deadlineFor = (player: Player) => disconnectDeadlines[player.id] ?? null;

  // The avatar beside a team, with the disconnect countdown over it when that player dropped out
  const renderPlayerBadge = (player: Player | null, isOpponentSide: boolean) => {
    const off = isDisconnected(player);
    const icon = player?.profile_icon;
    return (
      <>
        <div className={`player-profile-icon${off ? ' player-profile-icon--disconnected' : ''}`}>
          <span className="profile-icon-frame">
            <img
              src={`${config.IMAGE_BASE_URL}/hero-images/${(icon || 'sorcerer').toLowerCase().replace(/[^a-z0-9]/g, '')}.webp`}
              alt={icon || 'Default'}
              className="profile-icon-small"
              onError={(e) => {
                console.log('Profile icon failed to load:', icon);
                (e.target as HTMLImageElement).src = `data:image/svg+xml;base64,${btoa(`
                  <svg width="32" height="32" xmlns="http://www.w3.org/2000/svg">
                    <rect width="100%" height="100%" fill="#333"/>
                    <text x="50%" y="50%" font-family="Arial, sans-serif" font-size="6" fill="#999" text-anchor="middle" dy=".3em">No Image</text>
                  </svg>
                `)}`;
              }}
            />
            {off && <DisconnectOverlay countdown={deadlineFor(player)} />}
          </span>
        </div>
        {off && (
          <DisconnectCaption
            countdown={deadlineFor(player)}
            name={player.name}
            viewerIsOpponent={isOpponentSide && !isSpectating}
          />
        )}
      </>
    );
  };

  // Helper function to check if current ability selection is Timekeeper's Chrono Shift
  const isTimekeeperChronoShift = () => {
    if (!selectingAllyForAbility) return false;
    const currentHero = getCurrentHero();
    const ability = currentHero?.Ability?.[selectingAllyForAbility.abilityIndex];
    return currentHero?.name === 'Timekeeper' && ability?.name === 'Chrono Shift';
  };

  // An ally Chrono Shift can't order now and why (Silenced, Stunned, Dismounted, Bribed by the focus...);
  // the server works it out and refuses the same allies
  const chronoShiftBlock = (hero: Hero) => chronoShiftBlockFor(gameState, hero);

  // Helper function to handle ally selection for abilities
  const handleAllyClick = (targetId: string) => {
    if (selectingAllyForAbility) {
      closeDetails();
      socketService.useAbility(selectingAllyForAbility.abilityIndex, selectingAllyForAbility.targetId, targetId);
      setSelectingAllyForAbility(null);
    }
  };

  // Helper function to format damage display with all dice and flat bonuses
  const formatDamageWithStacks = (hero: Hero) => getAttackDisplay(hero).text;

  const isMyTurn = (): boolean => {
    const playerIndex = gameState.players.findIndex(p => p.id === playerId);
    return gameState.currentTurn === playerIndex;
  };

  const getCurrentActiveHero = () => {
    // Use the backend's activeHero information directly
    if (!gameState.activeHero) return null;
    
    const activePlayerIndex = gameState.activeHero.playerIndex;
    const activePlayer = gameState.players[activePlayerIndex];
    if (!activePlayer || !activePlayer.team) return null;
    
    // The hero at the server's slot (safe when both teams field the same hero, and for a hero Hacker controls,
    // which is sent at its own seat); by name only if the slot doesn't hold it
    const atSlot = activePlayer.team[gameState.activeHero.heroIndex];
    const hero = atSlot && atSlot.name === gameState.activeHero.name
      ? atSlot
      : activePlayer.team.find(h => h.name === gameState.activeHero!.name);
    if (!hero) return null;
    
    return {
      hero,
      playerIndex: activePlayerIndex,
      heroIndex: gameState.activeHero.heroIndex
    };
  };

  const getCurrentHero = (): Hero | null => {
    if (!isMyTurn()) return null;
    const activeHero = getCurrentActiveHero();
    return activeHero ? activeHero.hero : null;
  };

  // My turn with an enemy hero under my Hacker's control: it is the hero acting now
  const iControl = (): boolean => !!control && isMyTurn() && !!gameState.activeHero?.controlled;

  // The enemy the acting hero must Focus. A taunt on a hero Hacker controls is ignored while it is controlled
  // ("they switched sides", rule 15); it binds again on its own next turn.
  // When several enemies taunt it, it may Focus any one of them.
  const activeTauntTargets = (active: Hero): string[] =>
    iControl() ? [] : tauntTargetsFor(active, opponent);



  // My turn: an enemy the active hero could not focus right now (taunted elsewhere, or untargetable)
  const isEnemyBlocked = (enemy: Hero): boolean => {
    if (isSpectating || !isMyTurn() || !isHeroAlive(enemy)) return false;
    const active = getCurrentHero();
    if (!active) return false;
    // Hack: a controlled hero never Focuses itself (it now fights for my side)
    if (isControlledHero(opponent, enemy)) return true;
    const tauntTargets = activeTauntTargets(active);
    // The server forces a taunted hero's focus onto a living taunter, even an untargetable one
    if (tauntTargets.length > 0) return !tauntTargets.includes(enemy.name);
    return blockedByVanish(enemy.statusEffects, active);
  };

  // A tap on an enemy that should offer a Focus button and does not: the board is out of step with the server, so
  // ask for the whole battle again, as a refresh would (battle/focus.ts boardOutOfStep)
  const resyncIfOutOfStep = (enemy: Hero) => {
    const active = getCurrentHero();
    const me = gameState.players.find(p => p.id === playerId);
    if (!active || !me) return;
    const focus = readFocus(me, opponent);
    const button = focusButtonState({
      isMyTurn: isMyTurn(),
      isSpectating,
      inspected: { hero: enemy, side: 'enemy' },
      focus,
      focusLocked: !!me.focusLocked,
      tauntTargets: activeTauntTargets(active),
      activeHeroName: active.name,
      activeHeroId: active.id,
    });
    const outOfStep = boardOutOfStep({
      mode: gameState.mode,
      isMyTurn: isMyTurn(),
      isSpectating,
      diceBusy: diceBusy(),
      enemy,
      controlled: isControlledHero(opponent, enemy),
      focus,
      button,
    });
    if (!outOfStep || Date.now() - lastResyncAt.current < RESYNC_GAP_MS) return;
    lastResyncAt.current = Date.now();
    console.warn('Battle board out of step with the server: asking for the battle again');
    socketService.reconnectToGame(gameState.id);
  };

  // Attack, an ability and End Turn. Pressed while dice play (battle/dice/press.ts), the press hurries the dice and
  // is kept; it is carried out below once the result is on the board, only if it is still allowed then.
  const actorSeat = (): ActorSeat | null => {
    const active = gameState.activeHero;
    return active ? { playerIndex: active.playerIndex, heroIndex: active.heroIndex, name: active.name } : null;
  };
  const pressKey = (press: Press) => (press.action === 'ability' ? `ability:${press.index}` : press.action);
  // A second press of the same button on the same board within DOUBLE_PRESS_MS (a double tap, or a kept press
  // carried out just as the player taps again) sends nothing: the server's reply has not arrived yet
  const lastSend = useRef<{ key: string; state: GameState; at: number } | null>(null);
  // True when the press is handled here: kept for after the dice, or ignored as the second tap of a double tap
  // whose first tap was sent and whose reply's dice now play
  const heldForDice = (press: Press): boolean => {
    // Any press hurries what is left of a battle animation still playing, as it hurries the dice
    hurryFx();
    if (isSpectating || !diceBusy() || !isMyTurn()) return false;
    const actor = actorSeat();
    if (!actor) return false;
    const last = lastSend.current;
    if (last && last.key === pressKey(press) && Date.now() - last.at < DOUBLE_TAP_DURING_DICE_MS) return true;
    rememberPress(press, actor);
    return true;
  };
  const firstSend = (key: string): boolean => {
    const now = Date.now();
    const last = lastSend.current;
    if (last && last.key === key && last.state === gameState && now - last.at < DOUBLE_PRESS_MS) return false;
    lastSend.current = { key, state: gameState, at: now };
    return true;
  };
  // What the buttons send as the target: the focus (the server reads its own), none with no one to Focus
  const focusNameNow = () => readFocus(gameState.players.find(p => p.id === playerId), opponent)?.name ?? '';

  const doAttack = () => {
    if (heldForDice({ action: 'attack' })) return;
    dropPress();
    if (!firstSend('attack')) return;
    closeDetails();
    socketService.basicAttack(focusNameNow());
  };
  const doAbility = (index: number) => {
    const name = getCurrentActiveHero()?.hero.Ability?.[index]?.name ?? '';
    if (heldForDice({ action: 'ability', index, name })) return;
    dropPress();
    // Timekeeper's Chrono Shift and abilities aimed at an ally (like Paladin's Divine Smite) pick the ally first
    if (abilityButton(gameState, playerId, index).needsAllyPick) {
      closeDetails();
      setSelectingAllyForAbility({ abilityIndex: index, targetId: focusNameNow() });
      return;
    }
    if (!firstSend(`ability:${index}`)) return;
    closeDetails();
    socketService.useAbility(index, focusNameNow());
  };
  const doEndTurn = () => {
    if (heldForDice({ action: 'end-turn' })) return;
    dropPress();
    if (!firstSend('end-turn')) return;
    closeDetails();
    socketService.endTurn();
  };

  // A kept press, once the dice are done and the result is on the board: as if pressed now, if still allowed
  const [diceIdleCount, setDiceIdleCount] = useState(0);
  useEffect(() => onDiceIdle(() => setDiceIdleCount(count => count + 1)), []);
  // Leaving the battle screen or another game forgets it (a cleanup: it runs before the replay below)
  useEffect(() => dropPress, [gameState.id]);
  useEffect(() => {
    if (diceBusy()) return;
    const kept = takePress();
    if (!kept || !actionAllowed(gameState, playerId, kept.press, kept.actor)) return;
    if (kept.press.action === 'attack') doAttack();
    else if (kept.press.action === 'ability') doAbility(kept.press.index);
    else doEndTurn();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameState, diceIdleCount]);

  const revealFor = (isOpponentSide: boolean, heroIndex: number): 'hidden' | 'grow' | undefined => {
    if (tutorialReveal === null) return undefined;
    return heroIndex * 2 + (isOpponentSide ? 0 : 1) < tutorialReveal ? 'grow' : 'hidden';
  };

  const handleRollInitiative = () => {
    socketService.rollInitiative();
  };

  const handleChooseTurnOrder = (goFirst: boolean) => {
    socketService.chooseTurnOrder(goFirst);
    setInitiativeChoice(goFirst);
  };

  const handleSurrenderClick = () => {
    setShowSurrenderConfirm(true);
  };

  const handleConfirmSurrender = () => {
    socketService.surrenderGame();
    setShowSurrenderConfirm(false);
  };

  const handleCancelSurrender = () => {
    setShowSurrenderConfirm(false);
  };

  const renderInitiativeOverlay = () => {
    return (
      <div className="initiative-overlay">
        <div className="initiative-phase">
          {/* The opponent dropped out during the roll: say so above the roll itself */}
          {isDisconnected(opponent) && (
            <DisconnectNotice
              countdown={deadlineFor(opponent)}
              name={opponent.name}
              profileIcon={opponent.profile_icon}
              viewerIsOpponent={!isSpectating}
            />
          )}
          <h2>Starting Roll!</h2>
          <p>Roll a 20-sided die to determine turn order!</p>
          
          <div className="initiative-actions">
            <button
              onClick={handleRollInitiative}
              className="action-button"
              data-tutorial="initiative-roll"
              disabled={currentPlayer.initiativeRoll !== undefined}
            >
              {currentPlayer.initiativeRoll !== undefined ? 
                `You rolled: ${currentPlayer.initiativeRoll}` : 
                'Roll initiative'
              }
            </button>
          </div>

          {opponent?.initiativeRoll !== undefined && (
            <p>Opponent rolled: {opponent.initiativeRoll}</p>
          )}

          {/* Show tie message */}
          {currentPlayer.initiativeRoll !== undefined && 
           opponent?.initiativeRoll !== undefined &&
           currentPlayer.initiativeRoll === opponent.initiativeRoll && (
            <div className="tie-message">
              <h3>Tie! Both rolled {currentPlayer.initiativeRoll}</h3>
              <p>Rolling again...</p>
            </div>
          )}

          {/* Show choice if player won initiative */}
          {initiativeChoice === null && 
           currentPlayer.initiativeRoll !== undefined && 
           opponent?.initiativeRoll !== undefined &&
           currentPlayer.initiativeRoll > opponent.initiativeRoll && (
            <div className="turn-order-choice">
              <h3>You won the starting roll!</h3>
              <p>Choose whether you want to go first or second:</p>
              <div className="choice-buttons" data-tutorial="turn-choice">
                <button 
                  onClick={() => handleChooseTurnOrder(true)}
                  className="action-button"
                >
                  Go first
                </button>
                <button 
                  onClick={() => handleChooseTurnOrder(false)}
                  className="action-button"
                >
                  Go second
                </button>
              </div>
            </div>
          )}

          {/* Show waiting message if opponent won */}
          {initiativeChoice === null && 
           currentPlayer.initiativeRoll !== undefined && 
           opponent?.initiativeRoll !== undefined &&
           currentPlayer.initiativeRoll < opponent.initiativeRoll && (
            <div className="waiting-choice">
              <h3>Your opponent won the starting roll</h3>
              <p>Waiting for them to choose turn order...</p>
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderBattlePhase = () => {
    // The acting player's focus, marked for everyone on the defender's side
    const marked = turnFocus(gameState);
    const isMarked = (owner: Player | null, hero: Hero) =>
      !!marked && !!owner && marked.defenderId === owner.id && marked.focus.name === hero.name;
    // The taunted turn before its focus: a lock on each taunter's card and the other enemies greyed, for everyone
    const lock = gameState.phase === 'ended' ? null : tauntLock(gameState);
    const lockDefenderId = lock ? gameState.players[lock.defenderSide]?.id : undefined;
    const lockFor = (owner: Player | null, hero: Hero): 'must' | 'either' | undefined =>
      lock && owner && owner.id === lockDefenderId && lock.taunters.includes(hero.name)
        ? (lock.taunters.length > 1 ? 'either' : 'must') : undefined;
    const lockedOut = (owner: Player | null, hero: Hero): boolean =>
      !!lock && !!owner && owner.id === lockDefenderId && !lock.taunters.includes(hero.name);
    const myTeam = currentPlayer.team;
    const theirTeam = opponent?.team ?? [];
    // An open badge text closes when the turn passes or the active hero changes
    const badgeResetKey = `${gameState.currentTurn}:${activeHeroPlayerIndex}:${activeHeroIndex}`;
    const isAllySelectable = (hero: Hero) => !!selectingAllyForAbility && (hero.currentHP ?? 0) > 0 && (
      !isTimekeeperChronoShift() ||
      (hero.name !== 'Timekeeper' && !!hero.Ability && hero.Ability.length > 0 && !chronoShiftBlock(hero))
    );

    // Hack: while a hero is controlled, its card sits over Hacker's (offset so Hacker's edge shows) and its own
    // slot shows a dashed "Hacked" outline. Drawn from gameState.control alone, so a reconnect or a spectator sees
    // the same board. Placeholder for plan Task 12: the swap is instant; the motion plugs in at battle/hackMotion.ts.
    const mySide = gameState.players.findIndex(p => p.id === currentPlayer.id);
    const theirSide = opponent ? gameState.players.findIndex(p => p.id === opponent.id) : -1;
    const renderStolenCard = (rowIsOpponent: boolean) => {
      if (!control) return null;
      const owner = gameState.players[control.hero.side];
      const stolen = owner.team[control.hero.slot];
      const otherTeam = gameState.players[control.by.side]?.team ?? [];
      const viewerOwnsIt = owner.id === currentPlayer.id;
      return (
        <div className="hack-stolen">
          <HeroCard
            animKey={`${owner.id}:${control.hero.slot}`}
            hero={stolen}
            holo={!!stolen.holo}
            isCurrentTurn={!!gameState.activeHero?.controlled}
            isEnemy={rowIsOpponent}
            badges={badgesFor(stolen, owner.team, otherTeam, control.hero)}
            badgeResetKey={badgeResetKey}
            onInspect={() => setInspected({ name: stolen.name, side: viewerOwnsIt ? 'ally' : 'enemy' })}
          />
        </div>
      );
    };
    // One slot of a row: the card as it is, Hacker's card with the stolen card over it, or the stolen hero's
    // empty slot. With no hero controlled this is always the card itself, unchanged.
    const placeSlot = (side: number, slot: number, hero: Hero, rowIsOpponent: boolean, card: React.ReactElement) => {
      if (!control) return card;
      const owner = gameState.players[side];
      if (sameSeat({ side, slot }, control.hero)) {
        return (
          <div
            key={card.key ?? `${hero.name}-${slot}`}
            className="hack-empty-slot hero-layout-card"
            data-hack-empty={`${owner?.id}:${slot}`}
            role="img"
            aria-label={`${hero.name}: hacked`}
          >
            <span className="hack-empty-label">Hacked</span>
          </div>
        );
      }
      if (sameSeat({ side, slot }, control.by)) {
        return (
          <div
            key={card.key ?? `${hero.name}-${slot}`}
            className={`hack-stack${selectingAllyForAbility ? ' hack-stack--picking' : ''}`}
            data-hack-stack={`${owner?.id}:${slot}`}
          >
            {card}
            {renderStolenCard(rowIsOpponent)}
          </div>
        );
      }
      return card;
    };

    return (
      <div className="battle-layout">
        <div className="game-board">
          <div className="opponent-area">
            {canAddOpponent ? (
              <div
                className="team-label-container team-label-container--tappable"
                role="button"
                tabIndex={0}
                aria-haspopup="dialog"
                aria-expanded={!!friendAnchor}
                onClick={toggleFriendPopover}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  toggleFriendPopover(event);
                }}
              >
                <h3 className="team-label opponent-label" title={opponent.name}>{opponent.name}</h3>
                {renderPlayerBadge(opponent, true)}
              </div>
            ) : (
              <div className="team-label-container">
                <h3 className="team-label opponent-label" title={opponent?.name || 'Opponent Player'}>{opponent?.name || 'Opponent Player'}</h3>
                {renderPlayerBadge(opponent, true)}
              </div>
            )}
            {canAddOpponent && (
              <OpponentFriendPopover key={opponent.name} name={opponent.name} anchor={friendAnchor} onClose={closeFriendPopover} />
            )}

            <div className="team-display" ref={opponentGrid.ref} style={opponentGrid.style}>
              {opponent?.team.map((hero, heroIndex) => placeSlot(theirSide, heroIndex, hero, true,
                <HeroCard
                  key={`${hero.name}-${heroIndex}`}
                  className={sameSeat({ side: theirSide, slot: heroIndex }, control?.by) ? 'hack-under' : undefined}
                  animKey={`${opponent?.id}:${heroIndex}`}
                  tutorialReveal={revealFor(true, heroIndex)}
                  hero={hero}
                  holo={!!hero.holo}
                  isCurrentTurn={(() => {
                    if (!gameState.activeHero) return false;
                    // Find opponent's player index
                    const opponentPlayerIndex = gameState.players.findIndex(p => p.id !== playerId);
                    // Match by name AND ensure it's the opponent's hero that's active
                    return gameState.activeHero.name === hero.name && 
                           gameState.activeHero.playerIndex === opponentPlayerIndex && // Active hero is opponent's
                           gameState.activeHero.heroIndex === heroIndex; // Match exact hero position
                  })()}
                  isEnemy={true}
                  isBlocked={isEnemyBlocked(hero)}
                  isFocused={isMarked(opponent, hero)}
                  tauntLock={lockFor(opponent, hero)}
                  tauntOut={lockedOut(opponent, hero)}
                  badges={badgesFor(hero, theirTeam, myTeam)}
                  badgeResetKey={badgeResetKey}
                  // A tap only shows the enemy; the Focus button in the action bar selects it
                  onInspect={() => {
                    setInspected({ name: hero.name, side: 'enemy' });
                    resyncIfOutOfStep(hero);
                  }}
                />
              ))}
            </div>
          </div>

          <div className="player-area">
            <div className="team-label-container">
              <h3 className="team-label player-label" title={currentPlayer.name || 'Your Team'}>{currentPlayer.name || 'Your Team'}</h3>
              {renderPlayerBadge(currentPlayer, false)}
            </div>
            <div className="team-display" ref={playerGrid.ref} style={playerGrid.style}>
              {currentPlayer.team.map((hero, heroIndex) => placeSlot(mySide, heroIndex, hero, false,
                <HeroCard
                  key={`${hero.name}-${heroIndex}`}
                  className={sameSeat({ side: mySide, slot: heroIndex }, control?.by) ? 'hack-under' : undefined}
                  animKey={`${currentPlayer.id}:${heroIndex}`}
                  tutorialReveal={revealFor(false, heroIndex)}
                  hero={hero}
                  holo={!!hero.holo}
                  isCurrentTurn={(() => {
                    if (!gameState.activeHero) return false;
                    // Find current player's index
                    const currentPlayerIndex = gameState.players.findIndex(p => p.id === playerId);
                    // Match by name AND ensure it's our hero that's active
                    return gameState.activeHero.name === hero.name && 
                           gameState.activeHero.playerIndex === currentPlayerIndex && // Active hero is ours
                           gameState.activeHero.heroIndex === heroIndex; // Match exact hero position
                  })()}
                  isSelectable={isAllySelectable(hero)}
                  isBlocked={!!selectingAllyForAbility && !isAllySelectable(hero)}
                  isFocused={isMarked(currentPlayer, hero)}
                  tauntLock={lockFor(currentPlayer, hero)}
                  tauntOut={lockedOut(currentPlayer, hero)}
                  badges={badgesFor(hero, myTeam, theirTeam)}
                  badgeResetKey={badgeResetKey}
                  onClick={() => {
                    if (selectingAllyForAbility && (hero.currentHP ?? 0) > 0) {
                      closeDetails();
                      // Check if this is Timekeeper's Chrono Shift
                      if (isTimekeeperChronoShift()) {
                        // Prevent Timekeeper from targeting itself
                        if (hero.name === 'Timekeeper') {
                          alert(`Timekeeper cannot target itself with Chrono Shift!`);
                          return;
                        }
                        // Prevent targeting heroes with no abilities
                        if (!hero.Ability || hero.Ability.length === 0) {
                          alert(`${hero.name} has no abilities to copy with Chrono Shift!`);
                          return;
                        }
                        // Silenced, Stunned, Dismounted, or Bribed by the focus: can't be ordered
                        const block = chronoShiftBlock(hero);
                        if (block) {
                          alert(`${block.error}!`);
                          return;
                        }
                      }
                      handleAllyClick(hero.name);
                    }
                  }}
                  onInspect={() => setInspected({ name: hero.name, side: 'ally' })}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Action Bar - always show for visual consistency */}
        <div className="action-bar">
          <h3>{isSpectating ? 'Spectating' : 'Actions'}</h3>
          {/* My turn, but the opponent dropped out: my clock is stopped until they are back */}
          {!isSpectating && gameState.phase === 'battle' && isMyTurn() && isDisconnected(opponent) && (
            <div className="ui-hint turn-clock-stopped">Turn clock stopped while {opponent.name} reconnects</div>
          )}
          {isSpectating ? (
            // Spectator mode - show minimal UI with stop spectating button
            <div className="spectator-controls">
              <div className="spectator-info">
                <div className="spectator-label"><Icon name="eye" /> Watching {currentPlayer.name}'s perspective</div>
                <div className="ui-hint">You cannot interact with the game</div>
              </div>
              <button
                className="ui-btn ui-btn--danger ui-btn--block stop-spectating-button"
                onClick={onStopSpectating}
              >
                Stop spectating
              </button>
            </div>
          ) : (
            // Normal player mode
            (() => {
            if (!isMyTurn()) {
              const activeHero = getCurrentActiveHero();
              if (isDisconnected(opponent) && gameState.phase === 'battle') {
                return (
                  <div className="action-prompt">
                    <div>{opponent.name} disconnected</div>
                    <div className="ui-hint">The turn clock is stopped until they are back</div>
                  </div>
                );
              }
              if (activeHero) {
                // The opponent's focus, when it is one of my heroes
                const theirFocus = readFocus(opponent ?? undefined, currentPlayer);
                return (
                  <div className="action-prompt">
                    <div>Waiting for {activeHero.hero.name}</div>
                    {/* Hack: the acting hero is one of mine, controlled by their Hacker (no buttons for me) */}
                    {control && gameState.activeHero?.controlled && (
                      <div className="hack-bar-note">{controlHeader(activeHero.hero.name, control)}</div>
                    )}
                    <div className="action-prompt-sub">
                      Opponent's Turn
                    </div>
                    {theirFocus && (
                      <div className="focus-line">Focus: <strong>{theirFocus.name}</strong></div>
                    )}
                  </div>
                );
              } else {
                return <div className="action-prompt">Waiting for opponent...</div>;
              }
            }
            
            // It's my turn - show normal action logic
            const myPlayerData = gameState.players.find(p => p.id === playerId);
            const activeHero = getCurrentActiveHero();
            
            if (!activeHero || !myPlayerData) {
              // No hero to act with: the battle has ended, or the state naming the active hero has not arrived yet
              return (
                <div className="action-prompt">
                  {gameState.phase === 'ended' ? 'The battle is over' : 'Waiting for the battle to start...'}
                </div>
              );
            }

            // Check if active hero is dead
            const activeHeroHP = activeHero.hero.currentHP !== undefined ? activeHero.hero.currentHP : (typeof activeHero.hero.HP === 'string' ? parseInt(activeHero.hero.HP) : activeHero.hero.HP);
            if (activeHeroHP <= 0) {
              // Show message but let backend handle auto-advancement
              return (
                <div className="action-prompt">
                  <div>Your hero {activeHero.hero.name} has fallen! Turn will advance automatically...</div>
                  <div className="action-prompt-sub">
                    (Backend is handling turn advancement)
                  </div>
                </div>
              );
            }

            // My focus (null until an enemy is focused) and the Focus button for the enemy in the details panel
            const focus = readFocus(myPlayerData, opponent);
            const tauntTargets = activeTauntTargets(activeHero.hero);
            // Hack: the hero I control can't be Focused (it fights for me now), so its card offers no Focus button
            const shownEnemy = inspected?.side === 'enemy' ? opponent?.team.find(h => h.name === inspected.name) : undefined;
            const inspectedEnemy = shownEnemy && !isControlledHero(opponent, shownEnemy) ? shownEnemy : undefined;
            // Hack: an enemy hero under my Hacker's control is acting (its bar, Return control instead of End Turn)
            const controlling = iControl() && control ? control : null;
            const returnControlButton = (
              <button
                className="action-button end-turn-button return-control-button"
                onClick={() => {
                  closeDetails();
                  socketService.returnControl();
                }}
              >
                Return control
              </button>
            );
            const focusButton = inspectedEnemy
              ? focusButtonState({
                  isMyTurn: true,
                  isSpectating,
                  inspected: { hero: inspectedEnemy, side: 'enemy' },
                  focus,
                  focusLocked: !!myPlayerData.focusLocked,
                  tauntTargets,
                  activeHeroName: activeHero.hero.name,
                  activeHeroId: activeHero.hero.id,
                })
              : { show: false as const };

            // Check if selecting ally for ability
            if (selectingAllyForAbility) {
              const currentHero = getCurrentHero();
              const abilityName = currentHero?.Ability?.[selectingAllyForAbility.abilityIndex]?.name || 'Unknown Ability';
              
              return (
                <div className="action-prompt">
                  <div>{isTimekeeperChronoShift()
                    ? `Select an ally who's ability you want to trigger with ${abilityName}!`
                    : `Pick an ally for ${abilityName}`}</div>
                  {isTimekeeperChronoShift() && currentPlayer.team
                    .filter(h => (h.currentHP ?? 0) > 0 && chronoShiftBlock(h)?.label)
                    .map(h => (
                      <div key={h.name} className="ui-hint chrono-blocked">{chronoBlockedLine(h.name, chronoShiftBlock(h)?.label ?? '')}</div>
                    ))}
                  <button 
                    className="action-button"
                    onClick={() => setSelectingAllyForAbility(null)}
                    style={{ marginTop: '10px' }}
                  >
                    Cancel
                  </button>
                </div>
              );
            }

            // Before a focus the sidebar holds only the Focus button (or how to get it): nothing else can be done yet
            const canFocusAny = !!opponent?.team.some(h => isHeroAlive(h) && !isEnemyBlocked(h));
            // Hack (C6b): a hero I control with no enemy it can Focus (the last of its team) still gets its bar: what
            // needs no enemy (a self-only ability, Peace Treaty, Self Destruct) stays usable, the rest says so
            const noOneToFocus = !!controlling && !focus && !canFocusAny;
            if (!focus && !noOneToFocus) {
              // Safety net: with no enemy that can be focused the server normally ends the turn itself, but it
              // doesn't in gauntlet or with auto end-turn switched off, so End Turn is offered then
              if (!canFocusAny) {
                return (
                  <div className="action-buttons focus-step">
                    <div className="action-prompt focus-hint" data-tutorial="no-focus">No enemy can be focused</div>
                    <button
                      className="action-button end-turn-button"
                      data-tutorial="end-turn"
                      data-press="end-turn"
                      onClick={doEndTurn}
                    >
                      End Turn
                    </button>
                  </div>
                );
              }
              return (
                <div className="action-buttons focus-step">
                  {/* Hack: which hero I am Focusing for, and the way to hand it back without acting */}
                  {controlling && (
                    <div className="hack-bar-note">{controlHeader(activeHero.hero.name, controlling)}</div>
                  )}
                  {focusButton.show && inspectedEnemy ? (
                    <FocusButton state={focusButton} onFocus={() => socketService.selectTarget(inspectedEnemy.name)} />
                  ) : (
                    tauntTargets.length > 0 ? (
                      // Taunted: who by, and what to do about it (the cards show the same with a line and a lock)
                      <div className="action-prompt focus-hint taunt-hint" data-tutorial="taunt-hint">
                        <div className="taunt-hint-head">
                          <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><use href="#i-taunt" /></svg>
                          <strong>Taunted</strong>
                        </div>
                        <div className="taunt-hint-who">
                          {activeHero.hero.name} is taunted by <strong>{andList(tauntTargets)}</strong>.
                        </div>
                        <div className="taunt-hint-do">
                          {tauntTargets.length > 1 ? `Tap ${orList(tauntTargets)} to focus` : `Tap ${tauntTargets[0]} to focus`}
                        </div>
                      </div>
                    ) : (
                      <div className="action-prompt focus-hint">Tap an enemy to focus</div>
                    )
                  )}
                  {controlling && returnControlButton}
                </div>
              );
            }

            return (
              <div className="action-buttons">
                <div className="hero-info">
                  <strong>{controlling ? controlHeader(activeHero.hero.name, controlling) : activeHero.hero.name}</strong>
                  <div style={{ fontSize: '12px', color: '#ccc' }}>
                    HP: {activeHero.hero.currentHP || activeHero.hero.HP} | 
                    Defense: {(activeHero.hero as any).modifiedDefense || activeHero.hero.Defense} | 
                    Attack: {formatDamageWithStacks(activeHero.hero)}
                  </div>
                </div>
                

                {/* Show basic attack button only if hero has basic attack (rules: battle/actionButtons.ts) */}
                {(() => {
                  const attack = attackButton(gameState, playerId);
                  if (!attack.show) return null;
                  const cantAttack = isStunned(activeHero.hero) || isDisarmed(activeHero.hero);
                  return (
                    <button
                      className={`action-button ${cantAttack ? 'disable-attack' : ''}`}
                      disabled={attack.disabled}
                      data-tutorial="attack"
                      data-press="attack"
                      onClick={doAttack}
                    >
                      {attack.label}
                    </button>
                  );
                })()}
                
                {/* Show abilities */}
                {activeHero.hero.Ability?.map((ability, index) => {
                  const button = abilityButton(gameState, playerId, index);

                  // Hack: a Hacker I control can't Hack in turn (no nesting, C13)
                  if (controlling && isHackAbility(ability)) {
                    return (
                      <button key={index} className="action-button" disabled data-tutorial="ability">
                        {button.label}
                      </button>
                    );
                  }

                  const isSilenced = isSilencedHero(activeHero.hero);
                  const isPermanentlyDisabled = abilitiesDisabled(activeHero.hero);
                  return (
                    <button 
                      key={index}
                      className={`action-button ${isSilenced ? 'silenced' : ''} ${isPermanentlyDisabled ? 'permanently-disabled' : ''}`}
                      disabled={button.disabled}
                      data-tutorial="ability"
                      data-press="ability"
                      onClick={() => doAbility(index)}
                    >
                      {button.label}
                    </button>
                  );
                })}
                
                {/* Timekeeper Ability Selection UI */}
                {timekeeperAbilitySelection && (
                  <div className="ability-selection">
                    <h4>Select {timekeeperAbilitySelection.ally}'s Ability:</h4>
                    <div className="ability-options">
                      {timekeeperAbilitySelection.availableAbilities.map((ability, index) => (
                        <button
                          key={index}
                          className="ability-option-button"
                          onClick={() => {
                            closeDetails();
                            socketService.useTimekeeperSelectedAbility(
                              timekeeperAbilitySelection.target,
                              timekeeperAbilitySelection.ally,
                              ability.index
                            );
                            onClearTimekeeperSelection?.();
                          }}
                        >
                          <div className="ability-name">{ability.name}</div>
                          <div className="ability-description">{ability.description}</div>
                        </button>
                      ))}
                    </div>
                    <button 
                      className="action-button cancel-ability-selection"
                      onClick={() => onClearTimekeeperSelection?.()}
                    >
                      Cancel
                    </button>
                  </div>
                )}
                
                {/* Special ability activation button for activated specials like Mech's Self Destruct */}
                {(() => {
                  // Check if hero has an activated special ability
                  const hasActivatedSpecial = activeHero.hero.Special && 
                    (Array.isArray(activeHero.hero.Special) 
                      ? activeHero.hero.Special.some((s: any) => s.category === 'activated_aoe' || s.category === 'activated_aoe_heal')
                      : ((activeHero.hero.Special as any).category === 'activated_aoe' || (activeHero.hero.Special as any).category === 'activated_aoe_heal'));
                  
                  if (!hasActivatedSpecial) return null;
                  
                  const special = Array.isArray(activeHero.hero.Special)
                    ? activeHero.hero.Special.find((s: any) => s.category === 'activated_aoe' || s.category === 'activated_aoe_heal')
                    : activeHero.hero.Special;
                  
                  // Check if permanently disabled (persists through resurrection)
                  const isPermanentlyDisabled = (activeHero.hero as any).permanentDisables?.special || false;
                  const isUsed = isPermanentlyDisabled || myPlayerData.hasUsedSpecial || false;
                  // Lost to Hacker's System Failure: off for the rest of the battle (cards/specials.ts reads it the same way)
                  const isLost = !!activeHero.hero.specialLost;
                  const specialName = activeHero.hero.name === 'Bomber' ? 'Explosion' : (special as any).name;
                  // Activated specials are area effects: they need a focus first, but survive its fall. Hack (C6b): a
                  // hero I control with no one to Focus may still use it (Peace Treaty, Self Destruct).
                  const targeting = specialTargeting((special as any)?.category);
                  const gate = noOneToFocus ? { ok: true as const } : actionGate(targeting, focus);
                  const isDisabled = isLost || isUsed || !gate.ok;
                  const label = actionLabel(specialName, gate);
                  const buttonText = isLost ? `${label} (Lost)` : isUsed ? `${label} (Used)` : label;
                  
                  return (
                    <button 
                      className="action-button special-button"
                      disabled={isDisabled}
                      onClick={() => {
                        closeDetails();
                        socketService.activateSpecial();
                      }}
                    >
                      {buttonText}
                    </button>
                  );
                })()}

                {/* Hack: Return control replaces End Turn while a hero is controlled (rule 20) */}
                {controlling ? returnControlButton : (
                <button
                  className="action-button end-turn-button"
                  data-tutorial="end-turn"
                  data-press="end-turn"
                  onClick={doEndTurn}
                >
                  End Turn
                </button>
                )}
              </div>
            );
          })()
          )}
          {/* Not in the tutorial (it stays slow so every animation is seen) and not with animations Off (no dice) */}
          {!isTutorial && gameState.mode !== 'tutorial' && getAnimSpeed() !== 'off' && (
            <label className="battle-quick-dice">
              <span className="battle-quick-dice-label">Quick dice</span>
              <button
                type="button"
                className={`sett-switch sett-switch--small${quickDice ? ' on' : ''}`}
                role="switch"
                aria-checked={quickDice}
                aria-label="Quick dice"
                onClick={() => setQuickDice(!quickDice)}
              />
            </label>
          )}
        </div>

      </div>
    );
  };

  const handleReturnToLobby = () => {
    if (onReturnToLobby) {
      onReturnToLobby(true);
    } else {
      // Fallback - reset the game state to return to lobby
      window.location.reload();
    }
  };

  const renderGameOverOverlay = () => {
    // A Survival battle has no end screen: the app goes back to the Survival table, which plays the result
    if (isSurvivalMode && !isSpectating) return null;
    // Both teams fell on the same action (a recoil, an explosion): the server names no winner, it sends 'TIE'
    const isTie = gameState.winner === 'TIE';
    // Sudden death left nobody standing: the side with more health won (or equal health tied). Says so.
    const names = gameState.players.map(p => p.name);
    const healthCount = gameState.suddenDeathResult
      ? tieBreakEndText(gameState.suddenDeathResult, names, isSpectating ? null : gameState.players.findIndex(p => p.id === playerId))
      : null;
    if (isSpectating) {
      // Spectator view - just show who won
      const winnerPlayer = gameState.players.find(p => p.id === gameState.winner);
      const winnerName = winnerPlayer?.name || 'Unknown';
      const leaver = gameState.endReason === 'disconnect' ? gameState.players.find(p => p.id !== gameState.winner) : null;
      
      return (
        <div className="game-over-overlay">
          <div className="game-over-modal">
            <div className="game-over-content">
              <h2 className="game-over-title">{isTie ? "It's a tie!" : `${winnerName} Wins!`}</h2>
              <p className="game-over-message">
                {healthCount ? healthCount : isTie ? 'Both teams fell at the same time.' : leaver ? `${leaver.name} disconnected and did not come back in time.` : 'The battle has ended.'}
              </p>
              <button 
                className="return-to-lobby-button"
                onClick={onStopSpectating}
              >
                Return to Lobby
              </button>
            </div>
          </div>
        </div>
      );
    }
    
    // Normal player view
    const isWinner = gameState.winner === playerId;
    
    return (
      <div className="game-over-overlay">
        <div className="game-over-modal">
          <div className="game-over-content">
            <h2 className={`game-over-title ${isTie ? 'tie' : isWinner ? 'winner' : 'loser'}`}>
              {isTutorial ? 'Tutorial complete!' : isTie ? "It's a tie!" : isWinner ? 'You win!' : 'You lose!'}
            </h2>
            <p className="game-over-message">
              {isTutorial
                ? (isWinner ? 'You defeated the skeleton scout and completed the tutorial!' : 'You were defeated, but you completed the tutorial!')
                : healthCount
                ? healthCount
                : isTie
                ? 'Both teams fell at the same time. Nobody wins this one.'
                : isWinner && gameState.endReason === 'disconnect'
                ? 'Your opponent disconnected and did not come back in time.'
                : isWinner 
                ? 'Congratulations! You have defeated your opponent!' 
                : 'Better luck next time! Your opponent was victorious.'}
            </p>
            
            {/* Rewards Display */}
            {rewardsData && (
              <RewardsDisplay
                oldXP={rewardsData.oldXP}
                newXP={rewardsData.newXP}
                xpGained={rewardsData.xpGained}
                oldLevel={rewardsData.oldLevel}
                newLevel={rewardsData.newLevel}
                oldVictoryPoints={rewardsData.oldVictoryPoints}
                newVictoryPoints={rewardsData.newVictoryPoints}
                victoryPointsGained={rewardsData.victoryPointsGained}
                leveledUp={rewardsData.leveledUp}
                coinLines={rewardsData.coinLines}
              />
            )}
            
            <button
              className="return-to-lobby-button"
              onClick={handleReturnToLobby}
            >
              Return to Lobby
            </button>
          </div>
        </div>
      </div>
    );
  };

  const battleContent = (
    <>
      {renderBattlePhase()}
      {renderDetailsPanel()}
    </>
  );
  
  // If game is ended, show battle scene with overlay
  if (gameState.phase === 'ended') {
    return (
      <div className="battle-with-overlay">
        {battleContent}
        {renderGameOverOverlay()}
      </div>
    );
  }
  
  // If initiative phase, show battle scene with initiative overlay
  if (gameState.phase === 'initiative') {
    return (
      <div className="battle-with-overlay">
        {battleContent}
        {renderInitiativeOverlay()}
      </div>
    );
  }
  
  return (
    <>
      {battleContent}
      
      {/* Spectator Count Indicator - Bottom Right (only visible to players, not spectators) */}
      {!isSpectating && spectators.length > 0 && (
        <button
          className="spectator-count-button"
          onClick={() => setShowSpectatorList(!showSpectatorList)}
          aria-label={`Spectators: ${spectators.length}`}
        >
          <Icon name="eye" size={22} />
          <span>{spectators.length}</span>
        </button>
      )}

      {/* Spectator List Modal */}
      {!isSpectating && showSpectatorList && spectators.length > 0 && (
        <div className="spectator-list-modal">
          <h3>Spectators ({spectators.length})</h3>
          <ul>
            {spectators.map((spectator) => (
              <li key={spectator.socketId}>
                <Icon name="user" />
                <span>{spectator.username}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Turn timer - bottom right above Surrender, active player only */}
      {!isSpectating && turnTimer && turnTimer.playerId === playerId && gameState.phase === 'battle' && !gameState.winner && (
        <TurnTimerBar key={turnTimer.deadline} deadline={turnTimer.deadline} durationMs={turnTimer.durationMs} paused={turnTimer.paused} remainingMs={turnTimer.remainingMs} />
      )}

      {/* Floating Surrender Button - Bottom Right (only for players, not spectators) */}
      {!isSpectating && !isTutorial && (
        <button
          className="ui-btn ui-btn--danger floating-surrender-button"
          onClick={handleSurrenderClick}
        >
          <Icon name="flag" />
          Surrender
        </button>
      )}

        {showSurrenderConfirm && (
          <div className="game-over-overlay">
            <div className="game-over-modal confirm-modal">
              <div className="game-over-content">
                <h2 className="surrender-title">Surrender Game?</h2>
                <p className="surrender-message">
                  Are you sure you want to surrender? This will immediately end the battle and your opponent will be declared the winner.
                </p>
                <div className="button-group">
                  <button
                    className="return-to-lobby-button danger"
                    onClick={handleConfirmSurrender}
                  >
                    Yes, surrender
                  </button>
                  <button 
                    className="return-to-lobby-button secondary"
                    onClick={handleCancelSurrender}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </>
    );
};

// The Focus button for the enemy shown in the details panel (state from focus.ts focusButtonState)
export const FocusButton: React.FC<{
  state: Extract<FocusButtonState, { show: true }>;
  onFocus: () => void;
}> = ({ state, onFocus }) => (
  <button
    className="action-button focus-button"
    data-tutorial="focus"
    data-keep-details
    disabled={!state.enabled}
    onClick={onFocus}
  >
    {state.label}
  </button>
);

// Wrapper keeps the animation layer mounted across phase changes (e.g. the killing blow ending the game)
const BattlePhase: React.FC<BattlePhaseProps> = (props) => {
  const { gameState, playerId, isSpectating } = props;
  const gameOverResult = gameState.phase !== 'ended' || !gameState.winner
    ? null
    : isSpectating || gameState.winner === 'TIE' ? 'neutral' : (gameState.winner === playerId ? 'victory' : 'defeat');

  // The taunted turn before its focus: the line from the taunted hero's card to each taunter's (cards by anim key)
  const lock = gameState.phase === 'battle' ? tauntLock(gameState) : null;
  const defender = lock ? gameState.players[lock.defenderSide] : undefined;
  const tetherKeys = {
    from: lock ? `${gameState.players[lock.heroSide]?.id}:${lock.heroSlot}` : null,
    to: lock && defender
      ? lock.taunters
          .map(name => defender.team.findIndex(h => h.name === name))
          .filter(slot => slot !== -1)
          .map(slot => `${defender.id}:${slot}`)
      : [],
  };

  return (
    <>
      {/* The badge drawings every card's tokens point at */}
      <BadgeSprite />
      <BattlePhaseView {...props} />
      <BattleFX gameOverResult={gameOverResult} />
      <TauntTether fromKey={tetherKeys.from} toKeys={tetherKeys.to} />
    </>
  );
};

export default BattlePhase;
