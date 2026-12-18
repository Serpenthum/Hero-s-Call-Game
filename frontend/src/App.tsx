import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, Suspense } from 'react';
import { socketService } from './socketService';
import { GameState, Player, Hero, QuestView, Reveal, CoinLine } from './types';
import GameLobby from './components/GameLobby';
import LoginPage from './components/LoginPage';
import CardLayoutTest from './components/CardLayoutTest';
import UiKit from './components/ui/UiKit';
import DevScreens from './components/ui/DevScreens';
import RotatePrompt from './components/RotatePrompt';
import MatchFoundOverlay from './components/lobby/MatchFoundOverlay';
import DraftReveal from './components/draft/DraftReveal';
import { shouldPlayReveal } from './draft/draftRules';
import { revealOnPhase, revealPhase, setupSeen } from './draft/revealRules';
import { markLobbyArrival, matchFoundPlayers } from './lobby/lobbyRules';
import { displayTotals, questsOf, type Totals } from './lobby/revealOrder';
import InstallHint from './install/InstallHint';
import { CardReaderProvider } from './cards/CardReader';
import RegisterPage from './components/RegisterPage';
import FriendsButton from './components/social/FriendsButton';
import MessageToast from './components/social/MessageToast';
import config from './config';
import { saveSession, restoreSession, clearSession } from './authSession';
import { battleEventBus, battleOpenersBus, getQuickDice, hackOnlyEvent, onQuickDiceChange, orderOpeners, type BattleEvent, type BattleOpener } from './battleAnimations';
import { installAudioUnlock, loadSoundGroup, onAudioUnlocked, playRewardSounds, playSound, setMusicMode, soundForSpecial, startBattleSound } from './sound';
import { watchedPlayerLeft, spectatorReactionToLeaver } from './spectating';
import { countdownFrom, deadlinesFromState, staleGameAfterLogin, DisconnectCountdown } from './reconnect';
import { DisconnectNotice } from './components/DisconnectBadge';
import { endSession } from './signOut';
import BattleTutorial from './components/tutorial/BattleTutorial';
import SidebarBattleInfo from './components/SidebarBattleInfo';
import BattleLog from './components/BattleLog';
import { mergeLog, tutorialEntry } from './battle/log';
import { createDiceGate } from './battle/dice/gate';
import { healCritKeys } from './battle/healFx';
import { bindDiceGate } from './battle/dice/press';
import { resetFlights, whenAllLanded } from './battle/hpImpact';
import { ownPicture } from './battle/decreeFx';
import type { LogEntry } from './battle/log';
import LobbyTutorial from './components/tutorial/LobbyTutorial';
import './App.css';
import './styles/GameScreens.css';
import './styles/Social.css';
import './styles/GameTheme.css';
import './styles/BattleLog.css';
import './styles/Panels.css';
import './styles/Reconnecting.css';
import type { InspectedCard } from './battle/focus';
import { SearchCancels } from './lobby/searchCancels';
import { lazyWithReload } from './app/lazyWithReload';
import AppErrorBoundary from './app/AppErrorBoundary';
import { tutorialStageOnRestore, tutorialBattleFinished } from './app/tutorialResume';
import { questPaidLast, rewardsFromXPUpdate, type ShownRewards } from './app/battleRewards';
import { useSurvivalReturn } from './app/survivalReturn';
import { REVEALS_WAIT_MS } from './lobby/revealTimings';
import { useSurvivalRun } from './survival/useSurvivalRun';
import { withCoinBalance } from './app/coinBalance';
import { type LooksAccount, looksFrom } from './cards/looks';
import { addUnread, clearUnread, totalUnread, unreadFromServer, type UnreadChats } from './social/unread';

// Code-split screens reload the page once if their chunk is gone after a deploy (see lazyWithReload)
const DraftPhase = lazyWithReload(() => import('./components/DraftPhase'));
const BattlePhase = lazyWithReload(() => import('./components/BattlePhase'));
const SurvivalMode = lazyWithReload(() => import('./components/SurvivalMode'));
const GauntletMode = lazyWithReload(() => import('./components/GauntletMode'));
const FriendsDrawer = lazyWithReload(() => import('./components/social/FriendsDrawer'));



interface User extends LooksAccount {
  id: number;
  username: string;
  victory_points: number;
  survival_wins: number;
  survival_losses: number;
  survival_used_heroes: string[];
  available_heroes: string[];
  favorite_heroes: string[];
  holo_heroes?: string[];
  shards?: number; // missing from older servers: read as 0
  xp: number;
  level: number;
  best_gauntlet_trial: number;
  player_id?: string;
  tutorial_completed?: boolean;
}

type TutorialState = { stage: 'battle' | 'lobby' | null };

// How long a new message's pill stays at the top of the screen
const MESSAGE_TOAST_MS = 5000;

interface AppState {
  gameState: GameState | null;
  playerId: string | null;
  playerName: string;
  isConnected: boolean;
  error: string | null;
  allHeroes: Hero[];
  victoryPoints: number;
  showSurvival: boolean;
  showGauntlet: boolean;
  isSurvivalMode: boolean;
  survivalTeam: Hero[];
  
  // Survival state
  survivalWins: number;
  survivalLosses: number;
  
  // Authentication state
  user: User | null;
  showLogin: boolean;
  showRegister: boolean;

  // Spectator state
  isSpectating: boolean;
  spectatingPlayerId: string | null;
  spectators: Array<{ socketId: string; username: string; spectatingPlayerId: string }>;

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

  // Friends system state
  showFriendsOverlay: boolean;
  friendsNotificationCount: number;
  unreadMessageChats: UnreadChats; // per friend: their name and how many messages are unread
  friendsChatWith: { id: number; username: string } | null; // the conversation the Friends drawer shows; null = its list
  showCollection: boolean;
  showDraftAbandonedModal: boolean;
  draftAbandonedMessage: string;
}

function App() {
  // Initialize Victory Points from localStorage
  const getInitialVictoryPoints = (): number => {
    const stored = localStorage.getItem('heroCallVictoryPoints');
    return stored ? parseInt(stored, 10) : 0;
  };

  const [quests, setQuests] = useState<{
    daily: QuestView[];
    weekly: QuestView | null;
    dailyResetAt: string | null;
    weeklyResetAt: string | null;
  }>({ daily: [], weekly: null, dailyResetAt: null, weeklyResetAt: null });
  // Paid already, not played yet (in the server's order; the lobby plays them in orderReveals' order)
  const [reveals, setReveals] = useState<Reveal[]>([]);
  const revealsRef = useRef(reveals);
  revealsRef.current = reveals;
  // From a battle's end until the server's list of reveals arrives: the top bar's totals from before the battle
  // (its rewards already include the quest pay a reveal has yet to play). The lobby lets go after REVEALS_WAIT_MS.
  const [revealsHold, setRevealsHold] = useState<Totals | null>(null);
  // The lobby has played these and told the server; drop them so a later lobby visit never replays them
  const handleRevealsSeen = useCallback((ids: number[]) => {
    setReveals(prev => prev.filter(reveal => !ids.includes(reveal.id)));
  }, []);

  // A refresh in this tab logs straight back in (the socket then rejoins any battle in progress)
  const [restoredSession] = useState(() => {
    const session = restoreSession<User>();
    // Reloading counts as arriving at the lobby (the tutorial has its own tour of it)
    if (session && session.user.tutorial_completed !== false) markLobbyArrival();
    return session;
  });

  const [state, setState] = useState<AppState>({
    gameState: null,
    playerId: null,
    playerName: '',
    isConnected: false,
    error: null,
    allHeroes: [],

    victoryPoints: getInitialVictoryPoints(),
    showSurvival: false,
    showGauntlet: false,
    isSurvivalMode: false,
    survivalTeam: [],
    
    // Survival state
    survivalWins: 0,
    survivalLosses: 0,
    
    // Authentication state
    user: restoredSession ? restoredSession.user : null,
    showLogin: !restoredSession, // Start with login page unless this tab is already logged in
    showRegister: false,

    // Spectator state
    isSpectating: false,
    spectatingPlayerId: null,
    spectators: [],

    // Friends system state
    showFriendsOverlay: false,
    friendsNotificationCount: 0,
    unreadMessageChats: new Map(),
    friendsChatWith: null,
    showCollection: false,
    showDraftAbandonedModal: false,
    draftAbandonedMessage: '',

  });

  // The player's Survival run. Held here, not on the Survival screen, so a result that arrives while the battle
  // screen is up waits for the Survival screen to play it.
  const survivalRun = useSurvivalRun(state.user && state.user.id > 0 ? state.user : null);
  const [isSearchingForSurvivalMatch, setIsSearchingForSurvivalMatch] = useState(false);
  // Server drops queue entries on disconnect, so keep the request to re-queue after a reconnect.
  const pendingSurvivalSearchRef = useRef<{ name: string; team: Hero[] } | null>(null);
  // Draft/random search in progress, so a reconnect can log back in and rejoin the queue
  const pendingSearchRef = useRef<{ name: string; mode: 'draft' | 'random' } | null>(null);
  const [isSearchingForMatch, setIsSearchingForMatch] = useState(false);
  const [showCardLayoutTest, setShowCardLayoutTest] = useState(false);
  // The battle log: the server sends its newest entries with every game state; keep the whole match
  const [battleLog, setBattleLog] = useState<LogEntry[]>([]);
  const logGameId = useRef<string | null>(null);
  useEffect(() => {
    const game = state.gameState;
    if (!game) {
      logGameId.current = null;
      setBattleLog(prev => (prev.length ? [] : prev));
      return;
    }
    const sameGame = logGameId.current === game.id;
    logGameId.current = game.id;
    setBattleLog(prev => mergeLog(sameGame ? prev : [], game.log));
  }, [state.gameState]);
  const tutorialLog = useMemo(() => battleLog.map(tutorialEntry), [battleLog]);
  const logViewerId = state.isSpectating ? state.spectatingPlayerId : state.playerId;
  const logSide = Math.max(0, state.gameState?.players.findIndex(p => p.id === logViewerId) ?? 0);

  const [turnTimer, setTurnTimer] = useState<{ playerId: string; deadline: number; durationMs: number; paused?: boolean; remainingMs?: number } | null>(null);
  // Players who dropped out of the current game: player id -> when their seat is given up (local clock)
  const [disconnectDeadlines, setDisconnectDeadlines] = useState<Record<string, DisconnectCountdown>>({});
  // Our own connection dropped (after having been up): show "Reconnecting..." until it is back
  const [connectionLost, setConnectionLost] = useState(false);
  // Why we are back on the login screen (e.g. signed in on another tab), shown there
  const [signedOutNotice, setSignedOutNotice] = useState<string | null>(null);
  // This socket's session has ended (forced logout): its closing is not a lost connection
  const signedOutRef = useRef(false);
  const [draftTimer, setDraftTimer] = useState<{ round: number; durationMs: number; deadline: number } | null>(null);
  // A refresh of an account that has not done the tutorial starts it again, as signing in does (the server
  // ended the old tutorial game when this page's socket closed, so a fresh join-tutorial follows)
  const [tutorial, setTutorial] = useState<TutorialState>(() => ({ stage: tutorialStageOnRestore(restoredSession?.user ?? null) }));
  // The Shop covers the lobby's top bar, so the round Friends button comes back while it is open
  const [lobbyShopOpen, setLobbyShopOpen] = useState(false);
  // How many of the six battle heroes are visible during the tutorial intro; null = all
  const [tutorialReveal, setTutorialReveal] = useState<number | null>(() => (tutorial.stage === 'battle' ? 0 : null));
  // The battle card shown in the details panel over the left column (null when closed); the tutorial reads it
  const [battleInspect, setBattleInspect] = useState<InspectedCard | null>(null);
  // Bumped to close the details panel from outside the battle screen (the tutorial clears the board for a prompt)
  const [battleDetailsCloseSignal, setBattleDetailsCloseSignal] = useState(0);
  const closeBattleDetails = useCallback(() => setBattleDetailsCloseSignal(n => n + 1), []);
  const tutorialStartedRef = useRef(false);
  const [searchMode, setSearchMode] = useState<'draft' | 'random' | null>(null);
  const [incomingChallenge, setIncomingChallenge] = useState<{ fromId: number; from: string } | null>(null);
  const [challengeNotice, setChallengeNotice] = useState<{ text: string; cancellable: boolean } | null>(null);
  const challengeNoticeTimeoutRef = useRef<number | null>(null);
  // A message that arrived while Friends was closed: shown as a pill at the top for a few seconds
  const [messageToast, setMessageToast] = useState<{ id: number; username: string; icon: string | null; text: string } | null>(null);
  const messageToastTimeoutRef = useRef<number | null>(null);
  // Socket listeners are registered once, so they read these through refs (not stale state)
  const friendsOpenRef = useRef(false);
  friendsOpenRef.current = state.showFriendsOverlay;
  const friendsChatRef = useRef<number | null>(null);
  friendsChatRef.current = state.friendsChatWith?.id ?? null;
  const tutorialStageRef = useRef<TutorialState['stage']>(null);
  tutorialStageRef.current = tutorial.stage;
  // Socket listeners are registered once, so they read spectating through this ref (not stale state)
  const isSpectatingRef = useRef(false);
  isSpectatingRef.current = state.isSpectating;
  const spectatingPlayerIdRef = useRef<string | null>(null);
  spectatingPlayerIdRef.current = state.spectatingPlayerId;
  const [spectateNotice, setSpectateNotice] = useState<string | null>(null);
  const spectateNoticeTimeoutRef = useRef<number | null>(null);
  // The game on screen, for socket listeners (registered once) that must compare against it
  const gameStateRef = useRef<GameState | null>(null);
  gameStateRef.current = state.gameState;
  // Battle replies with new rolls wait for their dice before they reach the board (battle/dice/gate.ts)
  // Keep-up (an action reply rushing the dice before it) never happens in the tutorial; the player's own presses still rush
  const [diceGate] = useState(() => createDiceGate({
    currentGameId: () => gameStateRef.current?.id,
    keepUp: () => gameStateRef.current?.mode !== 'tutorial',
    // Quick dice (the battle screen's switch, this device only); the tutorial stays slow so every animation is seen
    quick: rolled => getQuickDice() && (rolled?.mode ?? gameStateRef.current?.mode) !== 'tutorial',
  }));
  useEffect(() => onQuickDiceChange(() => diceGate.quickChanged()), [diceGate]);
  // A press on Attack, an ability or End turn while dice play is kept and carried out after them (battle/dice/press.ts)
  useEffect(() => { bindDiceGate(diceGate); return () => bindDiceGate(null); }, [diceGate]);
  // Hero keys are reused from battle to battle: a number still flying never lands on the next battle's card
  const battleGameId = state.gameState?.id;
  const battleOver = !!state.gameState?.winner || state.gameState?.phase === 'ended';
  useEffect(() => { resetFlights(); }, [battleGameId, battleOver]);
  // The tutorial bot waits ('anim' hold) until this tutorial action's dice and numbers have played. The server keeps
  // one shared hold, so only the chain of the latest action, sent or received, may release it: the number moves on
  // at every send and every reply, and a chain that is no longer the latest sends nothing.
  const tutorialAnimSeqRef = useRef(0);
  // Actions this site sent whose reply (a result or an error) has not come back yet; no release while any is out
  const tutorialSendsOutRef = useRef(0);
  useEffect(() => socketService.onActionSent(() => {
    tutorialAnimSeqRef.current++;
    tutorialSendsOutRef.current++;
  }), []);
  // A reply that never came (a dropped connection, a game left) must not block the next game's releases
  useEffect(() => { tutorialSendsOutRef.current = 0; }, [battleGameId]);
  // Our player id, for the same listeners. join-result also sets it directly, since game-start can
  // follow before React has rendered the new state.
  const playerIdRef = useRef<string | null>(null);
  playerIdRef.current = state.playerId;
  // The game about to start came from the Random or Draft queue: join-result clears the pending search
  // once the game is ready, just before game-start, so it leaves this note for it
  const queuedMatchRef = useRef(false);
  // Tells a late 'search-cancelled' (from the cancel sent when switching Random <-> Draft) from one
  // that really ends the current search
  const searchCancelsRef = useRef(new SearchCancels());
  // The "Match found" moment over the game screen (Random and Draft queue matches only)
  const [matchFound, setMatchFound] = useState<NonNullable<ReturnType<typeof matchFoundPlayers>> | null>(null);
  const closeMatchFound = useCallback(() => setMatchFound(null), []);
  // The reveal (draft into the battle board) plays only on a live Order-to-roll change seen in this tab
  const [revealing, setRevealing] = useState(false);
  const closeReveal = useCallback(() => setRevealing(false), []);
  // Counts the times the server handed the game back after a reconnect: the draft table shows that state
  // as it is, with no cards sliding or flying
  const [rejoins, setRejoins] = useState(0);
  const sawSetupRef = useRef(false);
  const prevPhaseRef = useRef<string | null>(null);

  // Rewards data state for displaying XP and VP gains
  const [rewardsData, setRewardsData] = useState<{
    oldXP: number;
    newXP: number;
    xpGained: number;
    oldLevel: number;
    newLevel: number;
    oldVictoryPoints: number;
    newVictoryPoints: number;
    victoryPointsGained: number;
    leveledUp: boolean;
    coinLines?: CoinLine[]; // each thing that paid coins; missing from old servers
    gameId?: string | null; // the battle these rewards are for
  } | null>(null);
  // The latest battle this tab has seen. A new one starts with an empty rewards box, so no battle's coins show
  // in another's
  const rewardsGameRef = useRef<string | null>(null);
  const currentGameId = state.gameState?.id;
  useEffect(() => {
    if (currentGameId && currentGameId !== rewardsGameRef.current) {
      rewardsGameRef.current = currentGameId;
      setRewardsData(null);
    }
  }, [currentGameId]);

  // What the end screen shows: the rewards with the quest pay still to reveal counted as paid last, so it ends on
  // the totals the lobby's top bar opens with and nothing goes down on the way there. A battle's box waits for the
  // server's list of reveals (an old server never sends one: REVEALS_WAIT_MS); a box already showing keeps its
  // values while a later message waits for the list again.
  const [rewardsWait, setRewardsWait] = useState(false);
  const [endRewards, setEndRewards] = useState<ShownRewards | null>(null);
  // The battle's level-up sound plays once the box knows whether the battle's own XP crossed the level
  const levelSoundDue = useRef(false);
  useEffect(() => {
    if (!rewardsWait) return;
    const timer = window.setTimeout(() => setRewardsWait(false), REVEALS_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [rewardsWait]);
  useEffect(() => {
    if (!rewardsData) {
      setEndRewards(null);
      return;
    }
    if (rewardsWait) return;
    const shown = questPaidLast(rewardsData, reveals);
    setEndRewards(shown);
    if (levelSoundDue.current) {
      levelSoundDue.current = false;
      if (shown.leveledUp) playRewardSounds({ leveledUp: true });
    }
  }, [rewardsData, reveals, rewardsWait]);

  // Save Victory Points to localStorage whenever it changes
  useEffect(() => {
    if (state.victoryPoints !== undefined && state.victoryPoints !== null) {
      localStorage.setItem('heroCallVictoryPoints', state.victoryPoints.toString());
    }
  }, [state.victoryPoints]);

  // Players who dropped out only matter for the game they dropped out of
  useEffect(() => {
    setDisconnectDeadlines({});
  }, [state.gameState?.id]);

  // Keep this tab's saved login in step with the account (it is cleared on sign out)
  useEffect(() => {
    if (state.user) saveSession(state.user);
  }, [state.user]);

  useEffect(() => {
    // Load heroes data - only load if user is authenticated
    if (state.user && state.user.id > 0) {
      const url = `${config.API_BASE_URL}/api/heroes?userId=${state.user.id}`;
      fetch(url)
        .then(res => res.json())
        .then(heroes => {
          setState(prev => ({ ...prev, allHeroes: heroes }));
        })
        .catch(err => console.error('Failed to load heroes:', err));
    }
  }, [state.user]); // Reload heroes when user changes

  useEffect(() => {
    // Only initialize socket connection if user is authenticated
    if (!state.user) return;

    // Initialize socket connection and authenticate
    const socket = socketService.connect();
    searchCancelsRef.current.reset();
    
    // Authenticate the socket connection with user ID (the tutorial test account has no server user)
    if (state.user.id > 0) socketService.authenticate(state.user.id);

    // Socket event handlers for reconnection
    // Back in the seat we dropped out of (after a refresh, a reopened app or a dropped network)
    socket.on('reconnect-success', (gameState) => {
      console.log('✅ Reconnected to game successfully:', gameState);
      pendingSearchRef.current = null;
      queuedMatchRef.current = false;
      pendingSurvivalSearchRef.current = null;
      // A state handed back after a reconnect is not a live change: coming back past the Order step plays no reveal
      if (gameState.phase !== 'setup') sawSetupRef.current = false;
      // ...and a reveal that was up is over: it never plays (again) after a reconnect
      setRevealing(false);
      // A full resync: whatever waited for its dice goes on now, and the rolls missed meanwhile are not replayed
      diceGate.flush(gameState);
      tutorialSendsOutRef.current = 0; // replies lost with the old connection never come
      setRejoins(n => n + 1);
      setState(prev => ({
        ...prev,
        gameState: gameState,
        playerId: socketService.getSocket()?.id || null,
        isConnected: true,
        error: null,
        isSpectating: false,
        spectatingPlayerId: null,
        // A reloaded page lost which mode screen the battle belongs to
        isSurvivalMode: gameState.mode === 'survival' ? true : prev.isSurvivalMode,
        showSurvival: false,
        showGauntlet: gameState.mode === 'gauntlet',
      }));
      setDisconnectDeadlines(deadlinesFromState(gameState, Date.now()));
      setIsSearchingForMatch(false);
      setIsSearchingForSurvivalMatch(false);
      setSearchMode(null);
    });

    socket.on('reconnect-failed', (data) => {
      console.log('❌ Reconnection failed:', data.message);
      // Too late (the countdown ran out first): don't leave a battle on screen that nothing updates
      if (staleGameAfterLogin(gameStateRef.current, null, isSpectatingRef.current)) {
        setState(prev => ({ ...prev, gameState: null }));
        setTurnTimer(null);
        showSpectateNotice('Your battle ended while you were disconnected.');
        return;
      }
      setState(prev => ({
        ...prev,
        error: data.message
      }));
    });

    // Socket event handlers
    socket.on('join-result', (data) => {
      console.log('📨 Join result received:', data);
      if (data.success) {
        // For survival mode, don't set gameState yet - just confirm we're in queue
        if (data.mode === 'survival') {
          console.log('🎯 Joined survival queue, waiting for opponent...');
          setState(prev => ({
            ...prev,
            playerId: data.playerId,
            isConnected: true,
            error: null
          }));
          // Keep searching state active if game isn't ready yet
          if (!data.gameReady) {
            setIsSearchingForSurvivalMatch(true);
          }
        } else {
          // Regular mode - set up game state
          console.log(`🎮 Regular mode join - gameReady: ${data.gameReady}, players: ${data.players?.length || 0}`);
          playerIdRef.current = data.playerId;
          setState(prev => ({
            ...prev,
            playerId: data.playerId,
            gameState: {
              id: data.gameId,
              phase: 'waiting', // Always start with waiting, game-start event will update this
              players: data.players || [],
              currentTurn: 0,
              currentDraftPhase: 0,
              draftTurn: 0,
              winner: null,
              draftCards: data.draftCards || []
            },
            isConnected: true,
            error: null
          }));
          // Only clear searching state if the game is ready (has 2 players)
          if (data.gameReady) {
            console.log('🎮 Game ready! Clearing search state');
            queuedMatchRef.current = pendingSearchRef.current !== null;
            pendingSearchRef.current = null;
            setIsSearchingForMatch(false);
            setSearchMode(null);
          } else {
            console.log('🔍 Game not ready, keeping search state active');
          }
          // If game is not ready, keep searching state active
        }
      } else {
        // Show the server's reason (e.g. Draft unlock level, not enough heroes) when it gives one
        const reason = (data as any).error || (data as any).message;
        pendingSearchRef.current = null;
        queuedMatchRef.current = false;
        setState(prev => ({ ...prev, error: reason || 'Failed to join game' }));
        // Clear searching state on failure
        setIsSearchingForMatch(false);
        setSearchMode(null);
      }
    });

    // Handle join results for all modes (including survival)
    // For survival mode, this just confirms we're in the queue
    // The actual game start will come via 'game-start' event

    socket.on('survival-search-cancelled', (data) => {
      if (data.success) {
        pendingSurvivalSearchRef.current = null;
        setIsSearchingForSurvivalMatch(false);
        // Reset survival mode state when search is cancelled
        setState(prev => ({
          ...prev,
          isSurvivalMode: false,
          survivalTeam: [],
          gameState: null,
          error: null
        }));
      }
    });

    socket.on('search-cancelled', (data) => {
      // The answer to a cancel sent before the current search began: that search is still queued
      if (!searchCancelsRef.current.replyApplies()) return;
      if (data.success) {
        pendingSearchRef.current = null;
        queuedMatchRef.current = false;
        setIsSearchingForMatch(false);
        setSearchMode(null);
        // Reset game state when search is cancelled
        setState(prev => ({
          ...prev,
          gameState: null,
          playerId: null,
          playerName: '',
          error: null
        }));
      }
    });

    socket.on('friendly-room-joined', (data) => {
      if (data.success) {
        setIncomingChallenge(null);
        setChallengeNotice(null);
        setState(prev => ({
          ...prev,
          playerId: data.playerId,
          gameState: {
            id: data.gameId,
            phase: 'waiting',
            players: data.players,
            currentTurn: 0,
            currentDraftPhase: 0,
            draftTurn: 0,
            winner: null
          },
          isConnected: true,
          error: null
        }));
      } else {
        setState(prev => ({ ...prev, error: data.message || 'Failed to join room' }));
      }
    });

    socket.on('game-start', (data) => {
      // A match from the Random, Draft or Survival queue gets the "Match found" moment. It only covers the game
      // screen: the state update below is not held back, and the draft clock is already running.
      // Survival's battles all come from its queue
      const fromQueue = queuedMatchRef.current || data.mode === 'gauntlet';
      queuedMatchRef.current = false;
      if (fromQueue) {
        const found = matchFoundPlayers(data.gameState?.players ?? data.players ?? [], playerIdRef.current);
        if (found) setMatchFound(found);
      }

      // Stop searching when game starts
      pendingSurvivalSearchRef.current = null;
      pendingSearchRef.current = null;
      setIsSearchingForSurvivalMatch(false);
      setIsSearchingForMatch(false);
      setSearchMode(null);
      
      if (data.gameState) {
        // Random or survival mode - full game state provided
        console.log('🎮 Game starting with state:', data.gameState.phase);
        console.log('🎮 Game data received:', data);
        
        // Use functional update to get current state
        setState(prev => {
          console.log('🔍 Current state before update:');
          console.log('  - isSurvivalMode:', prev.isSurvivalMode);
          console.log('  - survivalTeam:', prev.survivalTeam.map(h => h.name));
          console.log('  - showSurvival:', prev.showSurvival);
          
          // Survival goes straight from the table to the battle
          if (prev.isSurvivalMode) {
            return {
              ...prev,
              showSurvival: false,
              gameState: data.gameState || prev.gameState
            };
          } else {
            console.log('🎯 Direct battle start (not survival mode)');
            return {
              ...prev,
              gameState: data.gameState || prev.gameState
            };
          }
        });
      } else {
        // Draft mode - traditional draft flow
        console.log('📋 Starting draft mode');
        setState(prev => ({
          ...prev,
          gameState: prev.gameState ? {
            ...prev.gameState,
            phase: 'draft',
            players: data.players,
            draftCards: data.draftCards
          } : null
        }));
      }
    });

    socket.on('ban-complete', (data) => {
      console.log('Received ban-complete:', data);
      setState(prev => {
        console.log('Previous game state:', prev.gameState);
        // Use the full game state if provided, otherwise update specific fields
        const newState = {
          ...prev,
          gameState: data.gameState || (prev.gameState ? {
            ...prev.gameState,
            currentDraftPhase: data.currentDraftPhase,
            draftTurn: data.draftTurn,
            draftCards: data.draftCards || prev.gameState.draftCards
          } : null)
        };
        console.log('New game state:', newState.gameState);
        return newState;
      });
    });

    socket.on('pick-complete', (data) => {
      console.log('Pick complete data:', data);
      setState(prev => {
        const newState = {
          ...prev,
          gameState: data.gameState || (prev.gameState ? {
            ...prev.gameState,
            phase: data.phase,
            currentDraftPhase: data.currentDraftPhase,
            draftTurn: data.draftTurn,
            draftCards: data.draftCards || prev.gameState.draftCards
          } : null)
        };
        console.log('Pick complete new state:', newState.gameState);
        if (data.initiative) {
          console.log('Initiative data received:', data.initiative);
        }
        return newState;
      });
    });

    socket.on('attack-order-set', (data) => {
      console.log('Attack order set data:', data);
      setState(prev => {
        if (!prev.gameState || !data.gameState) {
          return prev;
        }
        
        // If both players are ready and we're transitioning to initiative, accept full gameState
        if (data.bothReady && data.gameState.phase === 'initiative') {
          console.log('Both players ready - accepting full gameState for initiative phase');
          return {
            ...prev,
            gameState: data.gameState
          };
        }
        
        // Otherwise, only update phase and ready status without touching team orders
        const newState = {
          ...prev,
          gameState: {
            ...prev.gameState,
            phase: data.gameState.phase,
            // Update each player's ready status without touching their team order
            players: prev.gameState.players.map(player => {
              const updatedPlayer = data.gameState.players.find(p => p.id === player.id);
              if (updatedPlayer) {
                return {
                  ...player,
                  // The server's game state carries no isReady flag: a player whose attack order is set is ready
                  isReady: updatedPlayer.isReady ?? (updatedPlayer.attackOrder?.length === 3)
                  // Do NOT update team or attackOrder here - only update ready status
                  // Each player maintains their own team order locally until both are ready
                };
              }
              return player;
            })
          }
        };
        // If initiative data is included, log it for the initiative modal to pick up
        if (data.initiative) {
          console.log('Initiative data received from setup:', data.initiative);
        }
        return newState;
      });
    });

    socket.on('initiative-rolled', (data) => {
      // The tutorial's rigged roll arrives with both rolls already in the full game state
      if (data.gameState) {
        setState(prev => ({ ...prev, gameState: data.gameState }));
        return;
      }

      // Handle tie - reset rolls and show message
      if (data.tie) {
        setState(prev => ({
          ...prev,
          gameState: prev.gameState ? {
            ...prev.gameState,
            players: prev.gameState.players.map(p => ({
              ...p,
              initiativeRoll: undefined
            }))
          } : null
        }));
        // Show tie message briefly
        setTimeout(() => {
          alert(`Both players rolled ${data.rolls.player1}! Rolling again...`);
        }, 100);
        return;
      }
      
      setState(prev => ({
        ...prev,
        gameState: prev.gameState ? {
          ...prev.gameState,
          players: prev.gameState.players.map(p => 
            p.id === state.playerId ? {...p, initiativeRoll: data.roll} : p
          )
        } : null
      }));
    });

    socket.on('battle-start', (data) => {
      // openers: the start-of-battle specials (Totemic Bond, Bless, ...), sent once with the real start. They play
      // on the board once it shows, my team's first (BattleFX).
      const openers: BattleOpener[] = Array.isArray(data.openers) ? data.openers : [];
      diceGate.run(data.gameState, {
        state: gameState => {
          setState(prev => ({ ...prev, gameState }));
          battleOpenersBus.emit(orderOpeners(openers, spectatingPlayerIdRef.current ?? playerIdRef.current));
        }
      });
    });

    socket.on('turn-timer', (data) => {
      // Server sends remaining time so client clock skew doesn't matter
      setTurnTimer({ playerId: data.playerId, durationMs: data.durationMs, deadline: Date.now() + data.remainingMs, paused: !!data.paused, remainingMs: data.remainingMs });
    });

    socket.on('draft-timer', (data) => {
      setDraftTimer({ round: data.round, durationMs: data.durationMs, deadline: Date.now() + data.remainingMs });
    });

    // The battle log comes with the game state (gameState.log); these only pass the state on.
    // Each goes through the dice gate: its dice (if any) play first, then the event and the state, in arrival order.
    // The state is the one the gate hands over: for the final blow, first the board before the battle is called.
    const showState = (gameState: GameState | undefined) => setState(prev => ({ ...prev, gameState: gameState || prev.gameState }));
    // A reply whose dice were rushed plays its numbers at the Fast pace and skips the input shield
    const paced = (battleEvent: BattleEvent | undefined | null, pace: { rushed: boolean }) =>
      (battleEvent && pace.rushed ? { ...battleEvent, pace: 'rushed' as const } : battleEvent);
    // A reply's own event, then sudden death's loss at the turn's end as its own step (BattleFX plays it after)
    const emitEvents = (data: { battleEvent?: BattleEvent | null; suddenDeathEvent?: BattleEvent | null }, pace: { rushed: boolean }) => {
      battleEventBus.emit(paced(data.battleEvent, pace));
      battleEventBus.emit(paced(data.suddenDeathEvent, pace));
    };
    // The heals in a reply's event that rolled their highest (battle/healFx.ts): read from the log entries the
    // reply brought, noted on its event before it plays
    const noteHeals = (data: { battleEvent?: BattleEvent | null; gameState?: GameState }, entries: LogEntry[]) => {
      if (!data.battleEvent) return;
      const crits = healCritKeys(entries, data.gameState?.players ?? []);
      if (crits.length) data.battleEvent.healCrits = crits;
    };
    // Tutorial: once this action reply is on the board and its numbers have landed, release the bot's 'anim' hold.
    // Called right after diceGate.run; idle() resolves at once when the reply went straight through (Off, hidden tab).
    const runAnimRelease = (gameId: string) => {
      const seq = ++tutorialAnimSeqRef.current;
      diceGate.idle()
        .then(() => whenAllLanded(4000))
        .then(() => {
          // A later action was sent or came back meanwhile (its own chain releases), or the tutorial is gone
          if (seq !== tutorialAnimSeqRef.current || tutorialSendsOutRef.current > 0) return;
          if (gameStateRef.current?.id !== gameId) return;
          socketService.tutorialContinue('anim');
        });
    };
    // An action reply: one of ours came back (the server answers in order, and the bot only acts once ours are in)
    const releaseTutorialAnim = (data: { success?: boolean; gameState?: GameState }) => {
      if (tutorialSendsOutRef.current > 0) tutorialSendsOutRef.current--;
      const gameId = data.gameState?.id;
      if (!data.success || !gameId || (data.gameState?.mode ?? gameStateRef.current?.mode) !== 'tutorial') return;
      runAnimRelease(gameId);
    };

    socket.on('attack-result', (data) => {
      diceGate.run(data.gameState, {
        event: pace => emitEvents(data, pace),
        fresh: entries => noteHeals(data, entries),
        state: showState,
        action: true,
      });
      releaseTutorialAnim(data);
    });

    socket.on('special-activated', (data) => diceGate.run(data.gameState, {
      fresh: entries => noteHeals(data, entries),
      event: pace => {
        // Peace Treaty and Self Destruct play as their own event (battle/decreeFx.ts), sound included
        if (ownPicture(data.battleEvent)) {
          emitEvents(data, pace);
          return;
        }
        // A reply without such an event (an older server): the sound alone, and only the event's Hack parts (a
        // stolen Mech's Self Destruct or Peace Treaty handing it back, or a kill that sets off System Failure)
        const heroName = data.results?.[0]?.source || data.results?.[0]?.caster;
        if (heroName) playSound(soundForSpecial(heroName));
        battleEventBus.emit(paced(hackOnlyEvent(data.battleEvent), pace));
        // A Mech whose Self Destruct ended the turn at turn 40 or later: sudden death's loss
        battleEventBus.emit(paced(data.suddenDeathEvent, pace));
      },
      state: showState,
    }));

    // Hack: Return control worked. Like an ability reply: the event (the return) and the new state
    socket.on('control-returned', (data) => diceGate.run(data.gameState, {
      event: pace => emitEvents(data, pace),
      fresh: entries => noteHeals(data, entries),
      state: showState,
    }));

    socket.on('ability-result', (data) => {
      diceGate.run(data.gameState, {
        event: pace => emitEvents(data, pace),
        fresh: entries => noteHeals(data, entries),
        action: true,
        state: gameState => setState(prev => {
          // Timekeeper's Chrono Shift first asks which of the ally's abilities to trigger
          const selection = (data.results || []).find((result: any) => result.type === 'ability_selection_required');
          if (selection) {
            return {
              ...prev,
              timekeeperAbilitySelection: {
                ally: selection.ally,
                target: selection.timekeeperTarget,
                availableAbilities: selection.availableAbilities
              },
              gameState: gameState || prev.gameState
            };
          }
          return { ...prev, gameState: gameState || prev.gameState };
        }),
      });
      releaseTutorialAnim(data);
    });

    socket.on('target-selected', (data) => {
      console.log('🎯 Target selected response from server:', data);
      diceGate.run(data.gameState, { state: showState });
    });

    socket.on('turn-ended', (data) => diceGate.run(data.gameState, {
      event: pace => emitEvents(data, pace),
      fresh: entries => noteHeals(data, entries),
      state: gameState => setState(prev => {
        // Award Victory Points if player won the game
        let newVictoryPoints = prev.victoryPoints;
        const updatedGameState = gameState || prev.gameState;
        
        // Check if this is a game end (someone won) and if it's the current player
        console.log('🔍 Turn check:', {
          hasUpdatedGameState: !!updatedGameState,
          updatedWinner: updatedGameState?.winner,
          hasPrevGameState: !!prev.gameState,
          prevWinner: prev.gameState?.winner,
          playerId: prev.playerId,
          isSurvivalMode: prev.isSurvivalMode
        });
        // A Survival battle's result is the Survival table's (useSurvivalReturn takes the player back to it)
        if (updatedGameState && updatedGameState.winner && prev.gameState && !prev.gameState.winner &&
            updatedGameState.winner === prev.playerId && !prev.isSurvivalMode) {
          // Regular mode win - award Victory Point
          newVictoryPoints = prev.victoryPoints + 1;
          console.log('🏆 Victory! Awarded 1 Victory Point. Total:', newVictoryPoints);
        }

        return {
          ...prev,
          gameState: updatedGameState,
          victoryPoints: newVictoryPoints
        };
      }),
    }));

    socket.on('auto-draft-complete', (data) => {
      setState(prev => ({
        ...prev,
        gameState: data.gameState,
        error: null
      }));
    });

    socket.on('game-surrendered', (data) => {
      console.log('🏳️ Game surrendered:', data);
      diceGate.flush(data.gameState); // the game is over: no waiting for dice
      setState(prev => ({
        ...prev,
        gameState: data.gameState
      }));
    });

    socket.on('draft-abandoned', (data: { message: string; isOpponent?: boolean }) => {
      console.log('🚫 Draft abandoned:', data);
      // Show modal to opponent, direct return to lobby for abandoner
      setState(prev => ({
        ...prev,
        showDraftAbandonedModal: data.isOpponent === true,
        draftAbandonedMessage: data.message || 'Your opponent has abandoned the draft.',
        gameState: null,
        currentView: 'lobby',
        matchmakingMode: null,
        gameId: null
      }));
    });

    socket.on('error', (data) => {
      console.log('❌ Server error:', data);
      setState(prev => ({ ...prev, error: data.message }));
      // A sent action was refused: the hold of the action before it still needs its release
      if (tutorialSendsOutRef.current > 0) {
        tutorialSendsOutRef.current--;
        const game = gameStateRef.current;
        if (game && game.mode === 'tutorial') runAnimRelease(game.id);
      }
    });

    socket.on('connect', () => {
      setState(prev => ({ ...prev, isConnected: true }));
      setConnectionLost(false);
      const pending = pendingSurvivalSearchRef.current;
      if (pending) {
        socketService.joinSurvivalGame(pending.name, pending.team);
      }
    });

    // A reconnect is a brand-new socket to the server: log it back in, then rejoin the queue we were in.
    // Effect re-runs on user id change, so capturing it here is never stale.
    const reconnectUserId = state.user.id;
    (socket as any).on('reconnect', () => {
      // A cancel-search sent while the connection was down is never answered: forget it, or it would
      // swallow a later server-pushed search-cancelled
      searchCancelsRef.current.reset();
      if (reconnectUserId > 0) socketService.authenticate(reconnectUserId);
      const pending = pendingSearchRef.current;
      if (pending) socketService.joinGame(pending.name, pending.mode);
    });

    socket.on('disconnect', (reason: string) => {
      setState(prev => ({ ...prev, isConnected: false }));
      // Our own sign-out closes the socket on purpose
      if (reason === 'io client disconnect' || signedOutRef.current) return;
      // The server closed this session for good (it never reconnects after that): sign out here,
      // never sit on "Reconnecting..."
      if (reason === 'io server disconnect') {
        signedOutRef.current = true;
        handleLogout({ notifyServer: false, notice: 'You were signed in somewhere else, so this tab was signed out.' });
        return;
      }
      setConnectionLost(true);
    });

    // Spectator mode listeners
    socket.on('spectate-result', (data) => {
      console.log('👁️ Spectate result:', data);
      if (data.success && data.gameState) {
        setDisconnectDeadlines(deadlinesFromState(data.gameState, Date.now()));
        diceGate.flush(data.gameState); // a full state: nothing before it is replayed

        setState(prev => ({
          ...prev,
          gameState: data.gameState || null,
          isSpectating: true,
          spectatingPlayerId: data.spectatingPlayerId || null,
          spectators: data.spectators || [],
          playerId: prev.playerId, // Keep our own player ID
        }));
      } else {
        console.error('❌ Failed to spectate:', data.error);
        alert(data.error || 'Failed to join as spectator');
      }
    });

    socket.on('spectator-update', (data) => {
      console.log('👁️ Spectator update:', data.spectatorList);
      setState(prev => ({
        ...prev,
        spectators: data.spectatorList || []
      }));
    });

    socket.on('spectated-player-disconnected', (data) => {
      console.log('⚠️ Spectated player disconnected:', data.playerName);
      // Watching the player who left: stop and say why. Watching the player who stayed: keep watching.
      const reaction = spectatorReactionToLeaver(isSpectatingRef.current, spectatingPlayerIdRef.current, data.playerId);
      if (reaction === 'leave') stopSpectatingWithNotice(`${data.playerName} left the game.`);
      else if (reaction === 'notify') showSpectateNotice(`${data.playerName} left the game.`);
    });

    // A player in our game dropped out; the server holds their seat and counts down
    socket.on('disconnection-countdown-started', (data) => {
      const countdown = countdownFrom(data, Date.now());
      if (!countdown) return;
      setDisconnectDeadlines(prev => ({ ...prev, [data.playerId]: countdown }));
    });

    // They came back on a new connection (a new player id): follow them
    socket.on('player-reconnected', (data) => {
      setDisconnectDeadlines(prev => {
        const next = { ...prev };
        delete next[data.oldPlayerId];
        return next;
      });
      diceGate.run(data.gameState, {
        state: gameState => setState(prev => {
          if (!prev.gameState || prev.gameState.id !== data.gameId) return prev;
          const watched = prev.isSpectating && prev.spectatingPlayerId === data.oldPlayerId;
          return {
            ...prev,
            gameState,
            spectatingPlayerId: watched ? data.playerId : prev.spectatingPlayerId
          };
        }),
      });
    });

    // The countdown ran out. A forfeit's result screen comes with 'game-surrendered' (in any phase);
    // spectators of an abandoned game are sent home separately.
    socket.on('game-ended-by-disconnection', (data) => {
      setDisconnectDeadlines({});
      diceGate.flush();
      if (data.outcome === 'forfeit' && data.gameState) {
        setState(prev => (prev.gameState && prev.gameState.id === data.gameState.id ? { ...prev, gameState: data.gameState } : prev));
      }
    });

    socket.on('returned-to-lobby', (data) => {
      console.log('🏠 Returned to lobby response:', data);
      if (data.success) {
        console.log('✅ Successfully returned to lobby');
        if (data.preservedSurvivalState) {
          console.log('🏆 Survival state preserved:', data.preservedSurvivalState);
        }
      } else {
        console.error('❌ Failed to return to lobby:', data.error);
      }
    });

    // Survival: keep the user object's run in sync (the run itself is useSurvivalRun's)
    const syncSurvivalUser = (run: { wins: number; losses: number; usedHeroes: string[] }) => {
      setState(prev => ({
        ...prev,
        survivalWins: run.wins,
        survivalLosses: run.losses,
        user: prev.user ? {
          ...prev.user,
          survival_wins: run.wins,
          survival_losses: run.losses,
          survival_used_heroes: run.usedHeroes || prev.user.survival_used_heroes
        } : prev.user
      }));
    };
    socket.on('survival-state-response', (data) => syncSurvivalUser(data.state));
    socket.on('survival-state-update', (data) => syncSurvivalUser(data.state));

    // A battle's rewards are in: hold the top bar at the totals from before them (less any reveal still unplayed)
    // and ask for the reveals now, so the list is normally here before the lobby opens
    const holdForReveals = (prev: AppState) => {
      const before = displayTotals(
        { coins: prev.victoryPoints, level: prev.user?.level || 1, xp: prev.user?.xp || 0 }, revealsRef.current);
      setRevealsHold(hold => hold ?? before);
    };

    socket.on('victory-points-update', (data) => {
      console.log('🏆 Received victory points update:', data);
      // A Survival entry is a charge, not a reward: only the balance moves (pointsAwarded is -20)
      if (data.type === 'survival_entry') {
        setState(prev => withCoinBalance(prev, data));
        return;
      }
      socketService.getReveals();
      setRewardsWait(true);
      setState(prev => {
        holdForReveals(prev);
        const oldVP = prev.victoryPoints;
        const newVP = data.totalVictoryPoints;
        const vpGained = data.pointsAwarded || (newVP - oldVP);
        
        // Update rewards data with VP information
        setRewardsData(prevRewards => ({
          oldXP: prevRewards?.oldXP || prev.user?.xp || 0,
          newXP: prevRewards?.newXP || prev.user?.xp || 0,
          xpGained: prevRewards?.xpGained || 0,
          oldLevel: prevRewards?.oldLevel || prev.user?.level || 1,
          newLevel: prevRewards?.newLevel || prev.user?.level || 1,
          oldVictoryPoints: oldVP,
          newVictoryPoints: newVP,
          victoryPointsGained: vpGained,
          leveledUp: prevRewards?.leveledUp || false,
          coinLines: data.lines
        }));
        
        return {
          ...prev,
          victoryPoints: newVP
        };
      });
      
      // Show notification to user
      if (data.message) {
        console.log('🎊 Victory Points:', data.message);
        // For survival abandon, the rewards are shown in the SurvivalMode component's end modal
        // No need for additional alert here
      }
    });

    socket.on('xp-update', (data) => {
      console.log('⭐ Received XP update:', data);
      socketService.getReveals();
      setRewardsWait(true);
      setState(prev => {
        holdForReveals(prev);
        const oldXP = prev.user?.xp || 0;
        const oldLevel = prev.user?.level || 1;
        
        // XP for this battle; its coins come from the 'victory-points-update' that follows
        setRewardsData({
          ...rewardsFromXPUpdate(data, { xp: oldXP, level: oldLevel, victoryPoints: prev.victoryPoints }),
          gameId: rewardsGameRef.current,
        });
        
        return {
          ...prev,
          user: prev.user ? {
            ...prev.user,
            xp: data.newXP,
            level: data.newLevel
          } : prev.user
        };
      });
      
      // Log XP gain for user visibility
      if (data.xpGained) {
        console.log(`✨ +${data.xpGained} XP! New total: ${data.newXP} XP (Level ${data.newLevel})`);
        if (data.leveledUp) {
          console.log(`🎉 LEVEL UP! You are now Level ${data.newLevel}!`);
        }
      } else if (data.leveledUp) {
        // Level up from login with existing XP
        console.log(`🎉 LEVEL UP! You are now Level ${data.newLevel}! (+${data.vpGained} VP)`);
      }
      // A battle's level up sounds with its box, once the reveals say whether the battle's XP crossed it (a quest's
      // XP crossing it is the lobby reveal's level up); a level up at sign-in sounds at once
      if (data.xpGained) levelSoundDue.current = true;
      else playRewardSounds({ leveledUp: !!data.leveledUp });
    });

    socket.on('victory-points-update', (data) => {
      console.log('🏆 Received Victory Points update:', data);
      setState(prev => {
        // Update rewards data with VP information
        setRewardsData(prevRewards => ({
          ...prevRewards,
          oldXP: prevRewards?.oldXP || prev.user?.xp || 0,
          newXP: prevRewards?.newXP || prev.user?.xp || 0,
          xpGained: prevRewards?.xpGained || 0,
          oldLevel: prevRewards?.oldLevel || prev.user?.level || 1,
          newLevel: prevRewards?.newLevel || prev.user?.level || 1,
          oldVictoryPoints: data.oldVictoryPoints,
          newVictoryPoints: data.newVictoryPoints,
          victoryPointsGained: data.victoryPointsGained,
          leveledUp: prevRewards?.leveledUp || false,
          coinLines: data.lines,
          gameId: rewardsGameRef.current
        }));
        
        // The top bar's coins and the account's (the Survival table's "You have N"); a message that carries
        // only totalVictoryPoints (a Survival entry or prize from an older server) never blanks them
        return withCoinBalance(prev, data);
      });
      // The coin plays here only: the other 'victory-points-update' listener above gets the same message
      playRewardSounds({ coinsGained: data.victoryPointsGained ?? data.pointsAwarded });
    });

    // Skipping the tutorial still pays the rewards, but silently: no reward modal, just updated totals
    socket.on('tutorial-skipped', (data) => {
      setState(prev => ({
        ...prev,
        victoryPoints: data.newVictoryPoints,
        user: prev.user ? { ...prev.user, xp: data.newXP, level: data.newLevel, victory_points: data.newVictoryPoints } : prev.user
      }));
    });

    socket.on('quests-update', (data) => {
      const { daily, weekly } = questsOf(data);
      setQuests({ daily, weekly, dailyResetAt: data.dailyResetAt ?? null, weeklyResetAt: data.weeklyResetAt ?? null });

      // Only an old server sends finished quests here (a new one sends them as pending reveals): the totals move
      // on, with no reveal to play
      if (data.completed && data.completed.length > 0) {
        setState(prev => ({
          ...prev,
          victoryPoints: data.newVictoryPoints ?? prev.victoryPoints,
          user: prev.user ? {
            ...prev.user,
            xp: data.newXP ?? prev.user.xp,
            level: data.newLevel ?? prev.user.level
          } : prev.user
        }));
      }
    });

    // The reveals not seen yet, with the account's totals now (these override a pack or craft reply's shards,
    // which leave out an achievement step that purchase paid). An old server never sends this: nothing to play.
    socket.on('reveals', (data) => {
      setReveals(data.reveals || []);
      setRevealsHold(null);
      setRewardsWait(false);
      const { coins, level, xp, shards } = data.totals;
      setState(prev => ({
        ...prev,
        victoryPoints: coins,
        user: prev.user ? { ...prev.user, victory_points: coins, level, xp, shards } : prev.user
      }));
    });

    socket.on('authentication-success', (data) => {
      console.log('Socket authentication successful for user:', data.userId);
      // Messages that came while this player was away (or before a refresh) count on the Friends badge
      socketService.getUnreadMessages();
      // Logged in again on a new connection. A spectate never survives that (the server dropped it).
      const wasSpectating = isSpectatingRef.current;
      if (wasSpectating) stopSpectatingWithNotice('Your connection dropped, so you stopped spectating.');
      if (data.activeGame) {
        // The server holds our seat in a game we dropped out of. Current servers put us back in it while
        // logging us in ('reconnect-success' came first); otherwise ask.
        if (!data.rejoined) socketService.reconnectToGame(data.activeGame.gameId);
      } else if (!wasSpectating && staleGameAfterLogin(gameStateRef.current, null, false)) {
        // The game we were showing finished (or we ran out of time) while we were away
        setState(prev => ({ ...prev, gameState: null }));
        setTurnTimer(null);
        showSpectateNotice('Your battle ended while you were disconnected.');
      }
      // Request current survival state after successful authentication
      socketService.getSurvivalState();
      socketService.getQuests();
    });

    socket.on('authentication-failed', (data) => {
      console.error('Socket authentication failed:', data.message);
      // The saved login no longer works (the server restarted, or signed in elsewhere): forget it
      clearSession();
      // If authentication fails due to duplicate login, log out the user
      if (data.message.includes('already logged in')) {
        alert('Multiple sessions detected\n\n' + data.message);
        handleLogout();
      } else if (data.message === 'Please log in again') {
        // The saved login expired: back to the login screen (the token is already dead on the server)
        handleLogout({ notifyServer: false });
      } else {
        setState(prev => ({ ...prev, error: data.message || 'Authentication failed' }));
      }
    });

    // The account was signed in on another tab or device: sign out here only, and say why
    socket.on('force-logout', (data) => {
      console.log('Force logout received:', data.message);
      signedOutRef.current = true;
      handleLogout({ notifyServer: false, notice: 'You were signed in somewhere else, so this tab was signed out.' });
    });

    // Friends system socket listeners
    socket.on('friend-request-received', (data) => {
      console.log('Friend request received from:', data.from);
      // An open Friends list shows the request itself, so the badge only counts it while closed
      setState(prev => (prev.showFriendsOverlay ? prev : {
        ...prev,
        friendsNotificationCount: prev.friendsNotificationCount + 1
      }));
    });

    socket.on('challenge-received', (data) => {
      setIncomingChallenge({ fromId: data.fromId, from: data.from });
      // The challenge shows under the Friends drawer, so the drawer steps aside
      setState(prev => (prev.showFriendsOverlay ? { ...prev, showFriendsOverlay: false, friendsChatWith: null } : prev));
    });

    socket.on('challenge-cancelled', (data) => {
      setIncomingChallenge(prev => (prev && prev.fromId === data.fromId ? null : prev));
    });

    socket.on('challenge-result', (data) => {
      if (challengeNoticeTimeoutRef.current) {
        window.clearTimeout(challengeNoticeTimeoutRef.current);
        challengeNoticeTimeoutRef.current = null;
      }
      if (data.success && data.status === 'sent') {
        setChallengeNotice({ text: `Challenge sent to ${data.name}. Waiting for a response...`, cancellable: true });
        return;
      }
      let text = data.error || 'Challenge failed';
      if (data.status === 'declined') text = data.name ? `${data.name} declined your challenge.` : 'Your challenge was declined.';
      if (data.status === 'expired') text = `${data.name} didn't respond to your challenge.`;
      setChallengeNotice({ text, cancellable: false });
      challengeNoticeTimeoutRef.current = window.setTimeout(() => setChallengeNotice(null), 4000);
    });

    // Unread messages kept on the server (asked for at each sign-in): they become the Friends badge
    socket.on('unread-messages-response', (data) => {
      if (!data.success) return;
      const openId = friendsOpenRef.current ? friendsChatRef.current : null;
      setState(prev => ({ ...prev, unreadMessageChats: unreadFromServer(data.unread || [], openId) }));
      if (openId !== null && (data.unread || []).some((u: { senderId: number }) => u.senderId === openId)) socketService.markMessagesRead(openId);
    });

    socket.on('message-received', (message) => {
      console.log('Message received from:', message.sender_username);
      setState(prev => ({
        ...prev,
        // The open conversation shows the message straight away, so only other friends' messages count as unread
        unreadMessageChats: addUnread(
          prev.unreadMessageChats,
          message.sender_id,
          message.sender_username,
          prev.showFriendsOverlay && prev.friendsChatWith ? [prev.friendsChatWith.id] : [],
        ),
      }));
      // Read straight away in the open conversation: the server is told, so it is not unread at the next sign-in
      if (friendsOpenRef.current && friendsChatRef.current === message.sender_id) {
        socketService.markMessagesRead(message.sender_id);
      }
      // Friends is closed: the message shows as a pill for a few seconds (never during the tutorial)
      if (!friendsOpenRef.current && tutorialStageRef.current === null) {
        setMessageToast({ id: message.sender_id, username: message.sender_username, icon: message.sender_icon ?? null, text: message.message });
        if (messageToastTimeoutRef.current) window.clearTimeout(messageToastTimeoutRef.current);
        messageToastTimeoutRef.current = window.setTimeout(() => setMessageToast(null), MESSAGE_TOAST_MS);
      }
    });

    return () => {
      diceGate.clear();
      socket.off('reconnect-success');
      socket.off('reconnect-failed');
      socketService.disconnect();
    };
  }, [state.user?.id]); // Re-run only when user ID changes, not the entire user object

  // Join the tutorial battle once the socket for the current user exists (queued until it connects)
  useEffect(() => {
    if (!state.user || tutorial.stage !== 'battle' || tutorialStartedRef.current) return;
    tutorialStartedRef.current = true;
    socketService.joinTutorial(state.user.username);
  }, [state.user?.id, tutorial.stage]);

  // The tutorial battle was won: the server has marked the tutorial done, so the saved session says so too
  // (a refresh from here on lands in the lobby, not back in the tutorial)
  const tutorialWon = tutorialBattleFinished(tutorial.stage, state.gameState);
  useEffect(() => {
    if (tutorialWon) markTutorialCompleted();
  }, [tutorialWon]);



  const handleJoinGame = (mode: 'draft' | 'random') => {
    // Ensure user is properly authenticated before joining
    if (!state.user || !state.user.username) {
      console.error('❌ Cannot join game: User not authenticated or username missing', state.user);
      setState(prev => ({ ...prev, error: 'Please login first to join a game.' }));
      return;
    }

    const playerName = state.user.username;
    
    console.log(`🎮 Starting ${mode} mode search for player: ${playerName}`);
    console.log(`🎮 User state:`, state.user);
    setState(prev => ({ ...prev, playerName }));
    setIsSearchingForMatch(true);
    setSearchMode(mode);
    pendingSearchRef.current = { name: playerName, mode };
    searchCancelsRef.current.searchStarted();
    socketService.joinGame(playerName, mode);
  };

  // Survival win/loss handling is now managed by the backend via WebSocket

  const handleStartSurvival = () => {
    setState(prev => ({ ...prev, showSurvival: true }));
  };

  const handleStartGauntlet = () => {
    setState(prev => ({ ...prev, showGauntlet: true }));
  };

  // A Gauntlet battle is over: put the finished game away and go back to the Gauntlet's own screens
  const handleGauntletBattleFinished = () => {
    localStorage.removeItem('heroCallActiveGame');
    socketService.returnToLobby();
    setRewardsData(null);
    setState(prev => (prev.gameState ? { ...prev, gameState: null } : prev));
  };

  const handleReturnToLobby = (forceMainLobby: boolean = false) => {
    console.log('🏠 Return to lobby requested, forceMainLobby:', forceMainLobby);
    
    // Clear rewards data when returning to lobby
    setRewardsData(null);

    // After the tutorial battle the lobby gets its own short tour
    if (tutorial.stage === 'battle') {
      setTutorialReveal(null);
      setTutorial(prev => ({ ...prev, stage: 'lobby' }));
    }
    
    // Clear stored game state
    localStorage.removeItem('heroCallActiveGame');
    
    // Use the socket service to properly handle return to lobby
    socketService.returnToLobby();
    
    setState(prev => {
      // If forceMainLobby is true OR we're not in survival mode, go to main lobby
      if (forceMainLobby || !prev.isSurvivalMode) {
        console.log('🏠 Return to main lobby from battle');
        return {
          ...prev, 
          showSurvival: false,
          isSurvivalMode: false,
          survivalTeam: [],
          gameState: null,
        };
      } else {
        // Stay in survival mode - return to survival team selection (the team that fought stays for the table)
        console.log('🏠 Manual return to survival mode from battle');
        
        return {
          ...prev,
          showSurvival: true,
          gameState: null,
        };
      }
    });
  };

  // A Survival battle has no end screen: whatever ended it, the player is back at the Survival table shortly after,
  // where the result plays (a battle being watched is not the player's own to go back from)
  const survivalEndedId = state.isSurvivalMode && !state.isSpectating && state.gameState?.phase === 'ended'
    ? state.gameState.id : null;
  useSurvivalReturn(survivalEndedId, () => handleReturnToLobby(false));
  // The team that fought last: the table picks it again after a loss or a tie
  const survivalTeamNames = state.survivalTeam.map(h => h.name);

  const handleSurvivalBattle = (team: Hero[]) => {
    // Store selected team for future use
    console.log('Survival team selected:', team.map(h => h.name));
    
    // Ensure user is properly authenticated before joining
    if (!state.user || !state.user.username) {
      console.error('❌ Cannot join survival game: User not authenticated or username missing', state.user);
      setState(prev => ({ ...prev, error: 'Please login first to join a game.' }));
      return;
    }

    const playerName = state.user.username;
    
    setState(prev => ({ 
      ...prev, 
      playerName,
      isSurvivalMode: true,
      survivalTeam: team
    }));
    
    setIsSearchingForSurvivalMatch(true);
    pendingSurvivalSearchRef.current = { name: playerName, team };
    
    // Use survival matchmaking
    socketService.joinSurvivalGame(playerName, team);
  };

  const handleCancelSurvivalSearch = () => {
    pendingSurvivalSearchRef.current = null;
    socketService.cancelSurvivalSearch();
    setIsSearchingForSurvivalMatch(false);
    setState(prev => ({ 
      ...prev, 
      isSurvivalMode: false,
      survivalTeam: []
    }));
  };

  const handleCancelSearch = () => {
    pendingSearchRef.current = null;
    queuedMatchRef.current = false;
    searchCancelsRef.current.cancelSent();
    socketService.cancelSearch();
    setIsSearchingForMatch(false);
    setSearchMode(null);
    setState(prev => ({ 
      ...prev, 
      gameState: null,
      playerId: null,
      playerName: '',
      error: null
    }));
  };

  // Authentication handlers
  const handleLogin = (user: User) => {
    // Signing in is an arrival at the lobby (new accounts go to the tutorial, which has its own tour of it)
    if (user.tutorial_completed !== false) markLobbyArrival();
    setSignedOutNotice(null);
    signedOutRef.current = false;
    setState(prev => ({
      ...prev,
      user,
      showLogin: false,
      showRegister: false,
      victoryPoints: user.victory_points
    }));

    // New accounts go straight into the tutorial battle
    if (user.tutorial_completed === false) {
      tutorialStartedRef.current = false;
      setTutorialReveal(0);
      setTutorial({ stage: 'battle' });
    }
    
    // Check for pending level-up data from login
    const pendingLevelUpData = localStorage.getItem('pendingLevelUpData');
    if (pendingLevelUpData) {
      try {
        const levelUpData = JSON.parse(pendingLevelUpData);
        localStorage.removeItem('pendingLevelUpData');
        
        // Set rewards data to show the rewards modal
        setRewardsData({
          oldXP: 0, // Not showing XP animation for login level-up
          newXP: user.xp,
          xpGained: 0,
          oldLevel: levelUpData.oldLevel,
          newLevel: levelUpData.newLevel,
          oldVictoryPoints: levelUpData.oldVictoryPoints,
          newVictoryPoints: levelUpData.newVictoryPoints,
          victoryPointsGained: levelUpData.vpGained,
          leveledUp: true
        });
        
        console.log('🎉 Login level-up detected! Showing rewards modal');
      } catch (error) {
        console.error('Error parsing level-up data:', error);
        localStorage.removeItem('pendingLevelUpData');
      }
    }
  };

  const handleShowRegister = () => {
    setState(prev => ({
      ...prev,
      showLogin: false,
      showRegister: true
    }));
  };

  const handleRegisterSuccess = () => {
    setState(prev => ({
      ...prev,
      showLogin: true,
      showRegister: false
    }));
  };

  const finishTutorial = () => {
    setTutorial({ stage: null });
    setTutorialReveal(null);
  };

  // Keeps the account (and so this tab's saved session) in step with the server marking the tutorial done
  const markTutorialCompleted = () => {
    setState(prev => (prev.user && prev.user.tutorial_completed === false
      ? { ...prev, user: { ...prev.user, tutorial_completed: true } }
      : prev));
  };

  const handleSkipTutorial = () => {
    socketService.skipTutorial();
    markTutorialCompleted();
    setRewardsData(null);
    setState(prev => ({ ...prev, gameState: null }));
    finishTutorial();
  };

  const handleBackToLogin = () => {
    setState(prev => ({
      ...prev,
      showLogin: true,
      showRegister: false
    }));
  };

  // notifyServer: false for a forced logout (the account moved to another tab or device). That tab may
  // share our token (Duplicate tab copies sessionStorage), so /api/logout would sign it out too.
  // notice: shown on the login screen to say why we are there.
  const handleLogout = async (options: { notifyServer?: boolean; notice?: string } = {}) => {
    const { notifyServer = true, notice } = options;
    const currentUser = state.user;
    // This tab no longer remembers the login
    clearSession();
    setConnectionLost(false);
    setSignedOutNotice(notice ?? null);
    // Close our socket first, so its closing is never mistaken for a lost connection
    socketService.disconnect();
    // A tutorial in progress belongs to this account (e.g. a restored session whose login had expired)
    finishTutorial();

    // Clear stored game state
    localStorage.removeItem('heroCallActiveGame');

    // Update UI state first
    setState(prev => ({
      ...prev,
      user: null,
      showLogin: true,
      showRegister: false,
      gameState: null,
      showSurvival: false,
      isSurvivalMode: false,
      survivalTeam: [],
      victoryPoints: 0,
      showFriendsOverlay: false,
      friendsNotificationCount: 0,
      unreadMessageChats: new Map(),
      friendsChatWith: null
    }));
    
    // A sign-out the player chose also ends the session on the server
    await endSession({ notifyServer: notifyServer && !!currentUser, userId: currentUser?.id, apiBase: config.API_BASE_URL });

    pendingSurvivalSearchRef.current = null;
    pendingSearchRef.current = null;
    queuedMatchRef.current = false;
    setIsSearchingForSurvivalMatch(false);
  };

  // Friends system handlers
  const handleCloseFriendsOverlay = useCallback(() => {
    setState(prev => (prev.showFriendsOverlay ? { ...prev, showFriendsOverlay: false, friendsChatWith: null } : prev));
  }, []);

  // Opening shows the list; the requests badge is read once the drawer is open
  const handleToggleFriendsOverlay = () => {
    setMessageToast(null);
    setState(prev => ({
      ...prev,
      showFriendsOverlay: !prev.showFriendsOverlay,
      friendsChatWith: null,
      friendsNotificationCount: prev.showFriendsOverlay ? prev.friendsNotificationCount : 0
    }));
  };

  // The drawer turns into the conversation with this friend (opening it first if need be); that reads their messages
  const handleOpenFriendsChat = useCallback((playerId: number, playerName: string) => {
    setMessageToast(null);
    socketService.markMessagesRead(playerId);
    setState(prev => ({
      ...prev,
      showFriendsOverlay: true,
      friendsNotificationCount: prev.showFriendsOverlay ? prev.friendsNotificationCount : 0,
      friendsChatWith: { id: playerId, username: playerName },
      unreadMessageChats: clearUnread(prev.unreadMessageChats, playerId),
    }));
  }, []);

  const handleCloseFriendsChat = useCallback(() => {
    setState(prev => (prev.friendsChatWith ? { ...prev, friendsChatWith: null } : prev));
  }, []);

  // Survival's special packs were opened on the Survival screen: what they gave (holographics, new heroes,
  // shards) is fetched, as the lobby does after a purchase
  const refreshPlayerAfterPacks = async () => {
    const userId = state.user?.id;
    if (!userId) return;
    try {
      const response = await fetch(`${config.API_BASE_URL}/api/user/${userId}`);
      if (!response.ok) return;
      const data = await response.json();
      const fresh = data.user || data;
      setState(prev => (prev.user && prev.user.id === userId ? {
        ...prev,
        user: {
          ...prev.user,
          available_heroes: fresh.available_heroes ?? prev.user.available_heroes,
          holo_heroes: fresh.holo_heroes || [],
          ...looksFrom(fresh),
          shards: fresh.shards ?? 0,
        },
      } : prev));
    } catch (error) {
      console.error('Error fetching the player after opening special packs:', error);
    }
  };

  const handleCollectionStateChange = (isOpen: boolean) => {
    setState(prev => ({
      ...prev,
      showCollection: isOpen
    }));
  };

  const handleFavoritesChange = (favoriteHeroes: string[]) => {
    setState(prev => {
      if (!prev.user) return prev;
      
      return {
        ...prev,
        user: {
          ...prev.user,
          favorite_heroes: favoriteHeroes
        }
      };
    });
  };

  // Spectator handlers
  const handleSpectateGame = (gameId: string, spectatingPlayerId: string) => {
    console.log('👁️ Attempting to spectate game:', gameId, 'player:', spectatingPlayerId);
    socketService.spectateGame(gameId, spectatingPlayerId);
  };

  // Stable (setters, refs and the socket only), so socket listeners and effects can use it
  const handleStopSpectating = useCallback(() => {
    console.log('👁️ Stopping spectation');
    socketService.leaveSpectate();
    setState(prev => ({
      ...prev,
      gameState: null,
      isSpectating: false,
      spectatingPlayerId: null,
      spectators: [],
    }));
  }, []);

  // A short spectating notice ("X left the game."). It has its own slot, so it never replaces a
  // pending challenge notice and its Cancel button.
  const showSpectateNotice = useCallback((text: string) => {
    if (spectateNoticeTimeoutRef.current) window.clearTimeout(spectateNoticeTimeoutRef.current);
    setSpectateNotice(text);
    spectateNoticeTimeoutRef.current = window.setTimeout(() => setSpectateNotice(null), 4000);
  }, []);

  // Leaves spectating and says why (e.g. the watched player left)
  const stopSpectatingWithNotice = useCallback((text: string) => {
    handleStopSpectating();
    showSpectateNotice(text);
  }, [handleStopSpectating, showSpectateNotice]);

  // The watched player can drop out of the game state (they left the game); go back to the lobby
  const spectatedPlayerGone = watchedPlayerLeft(state.isSpectating, state.spectatingPlayerId, state.gameState);
  useEffect(() => {
    if (spectatedPlayerGone) stopSpectatingWithNotice('The player you were watching left the game.');
  }, [spectatedPlayerGone, stopSpectatingWithNotice]);

  // The reveal starts in the same frame the battle board first shows, so the board is never seen bare.
  // Not on a refresh or rejoin (no Order step seen here), for spectators, or in the tutorial (starts at the roll).
  const gamePhase = state.gameState?.phase ?? null;
  useLayoutEffect(() => {
    const prevPhase = prevPhaseRef.current;
    prevPhaseRef.current = gamePhase;
    sawSetupRef.current = setupSeen(sawSetupRef.current, gamePhase, state.isSpectating);
    const play = !!gamePhase && shouldPlayReveal(sawSetupRef.current, prevPhase, gamePhase);
    // A reveal still up when the battle begins (the roll winner chose at once) stays to bring its cards home
    setRevealing(was => revealOnPhase(was, play, prevPhase, gamePhase));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gamePhase]);

  // Sound: unlock audio on the first tap, battle cues from the event bus, music idle until the phase picks it.
  useEffect(() => {
    installAudioUnlock();
    setMusicMode('none');
    // Menu, binder and pack sounds load at the first tap, so the first binder or pack moment is ready in time
    const offMenuSounds = onAudioUnlocked(() => {
      void loadSoundGroup('menu');
      void loadSoundGroup('binder');
      void loadSoundGroup('pack');
    });
    const stopBattleSound = startBattleSound();
    return () => {
      offMenuSounds();
      stopBattleSound();
    };
  }, []);

  // Battle music from the roll to the result; menu music everywhere else (draft, lobby, survival, gauntlet).
  useEffect(() => {
    const inBattle = gamePhase === 'initiative' || gamePhase === 'battle' || gamePhase === 'ended';
    setMusicMode(inBattle ? 'battle' : 'menu');
    if (inBattle) void loadSoundGroup('battle');
  }, [gamePhase]);

  // A Chrono Shift ability pick belongs to the turn it was offered in; drop it when the turn passes
  const turnPlayerIndex = state.gameState?.currentTurn;
  const turnHeroPlayerIndex = state.gameState?.activeHero?.playerIndex;
  const turnHeroIndex = state.gameState?.activeHero?.heroIndex;
  useEffect(() => {
    setState(prev => (prev.timekeeperAbilitySelection ? { ...prev, timekeeperAbilitySelection: undefined } : prev));
  }, [turnPlayerIndex, turnHeroPlayerIndex, turnHeroIndex]);

  const getCurrentPlayer = (): Player | null => {
    if (!state.gameState || !state.playerId) {
      return null;
    }
    const player = state.gameState.players.find(p => p.id === state.playerId) || null;
    return player;
  };

  const getOpponentPlayer = (): Player | null => {
    if (!state.gameState || !state.playerId) return null;
    const opponent = state.gameState.players.find(p => p.id !== state.playerId) || null;
    return opponent;
  };

  // The Friends buttons count friend requests and unread messages together
  const friendsBadgeCount = state.friendsNotificationCount + totalUnread(state.unreadMessageChats);
  // Whether renderGameContent shows GameLobby: its branch and the round Friends button's gate both use this.
  // The lobby has Friends in its top bar, so the round button stays off while it shows.
  const devScreenShowing = import.meta.env.DEV && (window.location.hash === '#ui-kit' || window.location.hash.startsWith('#screens'));
  // The draft table (draft and setup) fills the screen: no sidebar
  const draftShowing = !!state.gameState && (state.gameState.phase === 'draft' || state.gameState.phase === 'setup');
  // The reveal covers the first moments of the roll screen; the round Friends button waits until it ends
  const revealPlayers = revealing && !state.isSpectating && revealPhase(state.gameState?.phase)
    ? { me: getCurrentPlayer(), them: getOpponentPlayer() }
    : null;
  const revealShowing = !!revealPlayers?.me && !!revealPlayers.them;
  // A reveal that cannot be shown is over: it must not start again later (after a reconnect, say)
  useEffect(() => {
    if (revealing && !revealShowing) setRevealing(false);
  }, [revealing, revealShowing]);
  const lobbyShowing = !devScreenShowing && !showCardLayoutTest && !!state.user
    && !(tutorial.stage === 'battle' && !state.gameState)
    && !state.showSurvival && !state.showGauntlet
    && (!state.gameState || state.gameState.phase === 'waiting');

  const renderGameContent = () => {
    if (import.meta.env.DEV && window.location.hash === '#ui-kit') {
      return <UiKit />;
    }

    if (import.meta.env.DEV && window.location.hash.startsWith('#screens')) {
      return <DevScreens />;
    }

    if (showCardLayoutTest) {
      return <CardLayoutTest onExit={() => setShowCardLayoutTest(false)} />;
    }

    // Show login/register pages if user is not authenticated
    if (!state.user) {
      if (state.showRegister) {
        return (
          <RegisterPage
            onRegisterSuccess={handleRegisterSuccess}
            onBackToLogin={handleBackToLogin}
          />
        );
      } else {
        return (
          <LoginPage
            notice={signedOutNotice}
            onLogin={handleLogin}
            onShowRegister={handleShowRegister}
            onStartCardTest={() => setShowCardLayoutTest(true)}
          />
        );
      }
    }
    
    // The tutorial battle is still being set up; don't flash the lobby in the meantime
    if (tutorial.stage === 'battle' && !state.gameState) {
      return <div className="tutorial-loading" />;
    }

    if (state.showSurvival) {
      return (
        <SurvivalMode
          onReturnToLobby={() => handleReturnToLobby(true)}
          onStartBattle={handleSurvivalBattle}
          onCancelSearch={handleCancelSurvivalSearch}
          isSearchingForMatch={isSearchingForSurvivalMatch}
          user={state.user}
          run={survivalRun}
          onPacksOpened={refreshPlayerAfterPacks}
          initialTeam={survivalTeamNames}
        />
      );
    }

    if (state.showGauntlet) {
      // The Gauntlet keeps its own screens mounted; a live battle is drawn inside it by the normal battle screen
      // Players in a Gauntlet game are identified by socket id (the app's playerId is only set by the other modes)
      const phase = state.gameState?.phase;
      const gauntletId = socketService.getSocket()?.id ?? state.playerId;
      const gauntletMe = state.gameState?.players.find(p => p.id === gauntletId) ?? null;
      const gauntletFoe = state.gameState?.players.find(p => p.id !== gauntletId) ?? null;
      const battleView = (phase === 'initiative' || phase === 'battle' || phase === 'ended') && gauntletMe && gauntletId ? (
        <BattlePhase
          gameState={state.gameState!}
          currentPlayer={gauntletMe}
          opponent={gauntletFoe}
          playerId={gauntletId}
          disconnectDeadlines={disconnectDeadlines}
          onReturnToLobby={handleGauntletBattleFinished}
          turnTimer={turnTimer}
          timekeeperAbilitySelection={state.timekeeperAbilitySelection}
          onClearTimekeeperSelection={() => setState(prev => ({ ...prev, timekeeperAbilitySelection: undefined }))}
          onInspectChange={setBattleInspect}
        />
      ) : null;
      return (
        <GauntletMode
          onReturnToLobby={() => setState(prev => ({ ...prev, showGauntlet: false }))}
          user={state.user}
          battleView={battleView}
          onBattleFinished={handleGauntletBattleFinished}
        />
      );
    }

    // Show GameLobby if we don't have a game state OR if we're in waiting phase (still matchmaking)
    if (lobbyShowing) {
      return (
        <GameLobby
          onStartGame={handleJoinGame}
          onStartSurvival={handleStartSurvival}
          onStartGauntlet={handleStartGauntlet}
          onSpectateGame={handleSpectateGame}
          victoryPoints={state.victoryPoints}
          onVictoryPointsChange={(vp: number) => setState(prev => ({ ...prev, victoryPoints: vp }))}
          user={state.user}
          onLogout={() => handleLogout()}
          isSearching={isSearchingForMatch || (state.gameState?.phase === 'waiting')}
          searchMode={searchMode}
          onCancelSearch={handleCancelSearch}
          gameState={state.gameState}
          onCollectionStateChange={handleCollectionStateChange}
          onFavoritesChange={handleFavoritesChange}
          daily={quests.daily}
          weekly={quests.weekly}
          weeklyResetAt={quests.weeklyResetAt}
          reveals={reveals}
          onRevealsSeen={handleRevealsSeen}
          revealsHold={revealsHold}
          onRevealsWaitOver={() => setRevealsHold(null)}
          onShopStateChange={setLobbyShopOpen}
          prizePacks={survivalRun.packReveal}
          onPrizePacksSeen={survivalRun.ackPacks}
          friends={tutorial.stage === null ? {
            onToggle: handleToggleFriendsOverlay,
            isOpen: state.showFriendsOverlay,
            notificationCount: friendsBadgeCount
          } : undefined}
        />
      );
    }

    // Not reached (no game state means the lobby showed above); narrows the type for the screens below
    if (!state.gameState) return null;

    // Special handling for spectators
    if (state.isSpectating && state.spectatingPlayerId) {
      const spectatedPlayer = state.gameState.players.find(p => p.id === state.spectatingPlayerId);
      const otherPlayer = state.gameState.players.find(p => p.id !== state.spectatingPlayerId) || null;
      
      if (!spectatedPlayer) {
        // The watched player left; the effect above takes the spectator back to the lobby
        return null;
      }

      // Route spectators directly to battle phase with the spectated player's perspective
      if (state.gameState.phase === 'draft' || state.gameState.phase === 'setup') {
        return <div>Waiting for battle to start...</div>;
      }

      if (state.gameState.phase === 'initiative' || state.gameState.phase === 'battle' || state.gameState.phase === 'ended') {
        return (
          <BattlePhase
            gameState={state.gameState}
            currentPlayer={spectatedPlayer}
            opponent={otherPlayer}
            playerId={state.spectatingPlayerId}
            disconnectDeadlines={disconnectDeadlines}
            onReturnToLobby={handleReturnToLobby}
            isSurvivalMode={state.isSurvivalMode}
            isSpectating={true}
            spectatingPlayerId={state.spectatingPlayerId}
            onStopSpectating={handleStopSpectating}
            spectators={state.spectators}
            timekeeperAbilitySelection={state.timekeeperAbilitySelection}
            onClearTimekeeperSelection={() => setState(prev => ({ ...prev, timekeeperAbilitySelection: undefined }))}
            rewardsData={endRewards || undefined}
            onInspectChange={setBattleInspect}
          />
        );
      }

      return <div>Unknown game phase</div>;
    }

    const currentPlayer = getCurrentPlayer();
    const opponent = getOpponentPlayer();

    if (!currentPlayer) {
      return <div>Loading...</div>;
    }

    switch (state.gameState.phase) {
      case 'draft':
      case 'setup':
        return (
          <DraftPhase
            gameState={state.gameState}
            currentPlayer={currentPlayer}
            opponent={opponent}
            allHeroes={state.allHeroes}
            draftTimer={draftTimer}
            away={draftAwayNotice(opponent)}
            connecting={!state.isConnected}
            rejoins={rejoins}
            holoHeroes={state.user?.holo_heroes}
          />
        );

      case 'initiative':
      case 'battle':
      case 'ended': // Keep battle phase active even when game ends
        return (
          <BattlePhase
            gameState={state.gameState}
            currentPlayer={currentPlayer}
            opponent={opponent}
            playerId={state.playerId!}
            disconnectDeadlines={disconnectDeadlines}
            onReturnToLobby={handleReturnToLobby}
            isSurvivalMode={state.isSurvivalMode}
            isSpectating={state.isSpectating}
            spectatingPlayerId={state.spectatingPlayerId || undefined}
            onStopSpectating={handleStopSpectating}
            spectators={state.spectators}
            turnTimer={turnTimer}
            isTutorial={tutorial.stage === 'battle'}
            closeDetailsSignal={battleDetailsCloseSignal}
            tutorialReveal={tutorial.stage === 'battle' ? tutorialReveal : null}
            timekeeperAbilitySelection={state.timekeeperAbilitySelection}
            onClearTimekeeperSelection={() => setState(prev => ({ ...prev, timekeeperAbilitySelection: undefined }))}
            rewardsData={state.isSurvivalMode ? undefined : endRewards || undefined}
            onInspectChange={setBattleInspect}
          />
        );

      default:
        return <div>Unknown game phase: {state.gameState.phase}</div>;
    }
  };

  
  // The opponent dropped out of the draft or setup: a sign with the countdown, laid across the draft table's hand
  const draftAwayNotice = (opponent: Player | null) => {
    const away = !!opponent && !state.isSpectating &&
      (opponent.connected === false || disconnectDeadlines[opponent.id] !== undefined);
    return away && opponent ? (
      <DisconnectNotice
        countdown={disconnectDeadlines[opponent.id] ?? null}
        name={opponent.name}
        profileIcon={opponent.profile_icon}
        viewerIsOpponent={true}
      />
    ) : null;
  };

  const renderSidebar = () => {
    if (!state.gameState || state.gameState.phase === 'waiting') return null;
    // Draft and setup: the draft table takes the whole game area and carries what the sidebar showed
    if (draftShowing) return null;
    
    const currentPlayer = getCurrentPlayer();
    const opponent = getOpponentPlayer();
    
    return (
      <aside className="game-sidebar">
        {!state.isConnected && (
          <div className="sidebar-header">
            <div className="connection-status">Connecting...</div>
          </div>
        )}
        
        <div className="game-info">
          {/* Battle Phase Information - Combined Active Hero and Battle Log */}
          {/* Shown from the starting roll on, so the board keeps its battle layout */}
          <SidebarBattleInfo
            phase={state.gameState.phase}
            isMyTurn={state.gameState.currentTurn === state.gameState.players.findIndex(p => p.id === state.playerId)}
            isSpectating={state.isSpectating}
            activePlayerName={state.gameState.players[state.gameState.currentTurn]?.name}
            hasPlayers={!!(currentPlayer && opponent) || state.isSpectating}
            suddenDeath={state.gameState.suddenDeath}
            gameId={state.gameState.id}
          >

                  
                  {/* Active Hero Information */}
                  {(() => {
                    // Use the backend's activeHero information for accurate display
                    // No active hero until the turn order is chosen
                    if (state.gameState?.phase !== 'battle' || !state.gameState?.activeHero) return null;
                    
                    const activePlayerIndex = state.gameState?.activeHero?.playerIndex;
                    const activePlayer = activePlayerIndex !== undefined ? state.gameState?.players?.[activePlayerIndex] : undefined;
                    const activeHero = activePlayer?.team?.find(h => h.name === state.gameState?.activeHero?.name);
                    
                    if (!activeHero) return null;
                    
                    return (
                      <div className="active-hero">
                        <h4>Active Hero</h4>
                        <div className="hero-name">{activeHero.name}</div>
                        <div className="hero-hp">
                          HP: {activeHero.currentHP || activeHero.HP}/{activeHero.HP}
                        </div>
                      </div>
                    );
                  })()}
                  
                  <BattleLog
                    entries={battleLog}
                    mySide={logSide}
                    playerNames={state.gameState.players.map(p => p.name)}
                    isSpectating={state.isSpectating}
                  />
          </SidebarBattleInfo>
        </div>
      </aside>
    );
  };



  return (
    <div className="App">
      <div className="app-layout">
        {renderSidebar()}
        <main className="game-content">
          <Suspense fallback={<div>Loading...</div>}>
            {renderGameContent()}
          </Suspense>
        </main>
      </div>


      <RotatePrompt />

      {/* Match found: covers the game screen for under two seconds; the rotate screen stays above it */}
      {matchFound && <MatchFoundOverlay me={matchFound.me} them={matchFound.them} onDone={closeMatchFound} />}

      {/* Reveal: the two teams face off over the battle board, then glide onto it; the rotate screen stays above it */}
      {revealPlayers?.me && revealPlayers.them && (
        <DraftReveal
          me={revealPlayers.me}
          them={revealPlayers.them}
          hurry={state.gameState?.phase !== 'initiative'}
          onDone={closeReveal}
        />
      )}

      {/* Install hint: lobby only */}
      {state.user && (!state.gameState || state.gameState.phase === 'waiting') && !state.showSurvival && !state.showGauntlet && tutorial.stage === null && <InstallHint />}

      {/* Friends: everywhere except in the collection and during the tutorial */}
      {state.user && !state.showCollection && tutorial.stage === null && (
        <>
          {/* The round Friends button: the lobby has its own in the top bar, unless the Shop covers it */}
          {(!lobbyShowing || lobbyShopOpen) && !revealShowing && (
            <FriendsButton
              onClick={handleToggleFriendsOverlay}
              isOpen={state.showFriendsOverlay}
              count={friendsBadgeCount}
            />
          )}

          {messageToast && !state.showFriendsOverlay && !revealShowing && (
            <MessageToast
              key={messageToast.id}
              username={messageToast.username}
              icon={messageToast.icon}
              text={messageToast.text}
              onOpen={() => handleOpenFriendsChat(messageToast.id, messageToast.username)}
            />
          )}

          <Suspense fallback={null}>
            {state.showFriendsOverlay && (
              <FriendsDrawer
                currentUserId={state.user.id}
                unread={state.unreadMessageChats}
                chatWith={state.friendsChatWith}
                onOpenChat={handleOpenFriendsChat}
                onCloseChat={handleCloseFriendsChat}
                onClose={handleCloseFriendsOverlay}
              />
            )}
          </Suspense>
        </>
      )}

      {/* Tutorial overlays (skull guide) */}
      {tutorial.stage === 'battle' && state.gameState && (
        <BattleTutorial
          gameState={state.gameState}
          playerId={state.playerId}
          battleLog={tutorialLog}
          inspected={battleInspect}
          onCloseInspect={closeBattleDetails}
          onRevealChange={setTutorialReveal}
          onSkip={handleSkipTutorial}
        />
      )}
      {tutorial.stage === 'lobby' && state.user && !state.gameState && !state.showSurvival && !state.showGauntlet && (
        <LobbyTutorial onFinish={finishTutorial} />
      )}

      {/* Friend challenge prompts */}
      {state.user && incomingChallenge && (
        <div className="modal-overlay">
          <div className="modal-content">
            <h2>Challenge!</h2>
            <p>{incomingChallenge.from} challenges you to a draft battle. XP only.</p>
            <div className="challenge-actions">
              <button
                className="action-button"
                onClick={() => {
                  socketService.respondToChallenge(incomingChallenge.fromId, true);
                  setIncomingChallenge(null);
                }}
              >
                Accept
              </button>
              <button
                className="action-button secondary"
                onClick={() => {
                  socketService.respondToChallenge(incomingChallenge.fromId, false);
                  setIncomingChallenge(null);
                }}
              >
                Decline
              </button>
            </div>
          </div>
        </div>
      )}
      {state.user && challengeNotice && (
        <div className="challenge-notice">
          <span>{challengeNotice.text}</span>
          {challengeNotice.cancellable && (
            <button
              onClick={() => {
                socketService.cancelChallenge();
                setChallengeNotice(null);
              }}
            >
              Cancel
            </button>
          )}
        </div>
      )}
      {state.user && spectateNotice && (
        <div className={`challenge-notice${challengeNotice ? ' challenge-notice--stacked' : ''}`} role="status">
          <span>{spectateNotice}</span>
        </div>
      )}
      {state.user && connectionLost && (
        <div className="reconnecting-banner" role="status">
          <span className="reconnecting-banner__dot" aria-hidden="true" />
          Reconnecting…
        </div>
      )}

      {/* Draft Abandoned Modal */}
      {state.showDraftAbandonedModal && (
        <div className="modal-overlay">
          <div className="modal-content">
            <h2>Draft Abandoned</h2>
            <p>{state.draftAbandonedMessage}</p>
            <button
              className="action-button"
              onClick={() => {
                setState(prev => ({
                  ...prev,
                  showDraftAbandonedModal: false,
                  draftAbandonedMessage: ''
                }));
              }}
            >
              Return to Lobby
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// Any card in the app can be opened large in the card reader.
// A crash shows a Reload panel instead of a blank screen; the card reader stays above it.
function AppWithCardReader() {
  return (
    <CardReaderProvider>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </CardReaderProvider>
  );
}

export default AppWithCardReader;
