import React, { useState, useEffect, useMemo, useRef } from 'react';
import HeroCollection from './HeroCollection';
import ProfileModal from './ProfileModal';
import Icon from './ui/Icon';
import LobbyTopBar from './lobby/LobbyTopBar';
import LobbyFriendsButton, { LobbyFriendsProps } from './lobby/LobbyFriendsButton';
import PlayerPanel from './lobby/PlayerPanel';
import FeaturedHero from './lobby/FeaturedHero';
import ModeCards, { ModeCardSpec } from './lobby/ModeCards';
import Shop from './Shop';
import RequirementModal from './RequirementModal';
import HowToPlayModal from './HowToPlayModal';
import { Hero, GameState, QuestView, Reveal, SurvivalPackCard } from '../types';
import { SurvivalPrizePacks } from './survival/SurvivalPopups';
import { socketService } from '../socketService';
import { useLobbyReveals } from '../lobby/useLobbyReveals';
import { REVEALS_WAIT_MS } from '../lobby/revealTimings';
import { questKey, staleQuestReveal, type Totals } from '../lobby/revealOrder';
import AchievementReveal from './lobby/AchievementReveal';
import HeroNewsPopup from './lobby/HeroNewsPopup';
import useHeroNews from '../lobby/useHeroNews';
import SettingsModal from './SettingsModal';
import config from '../config';
import { timeUntilUtcMidnight, utcDayKey, searchElapsed, formatRecord, nextFeaturedHero, collectionSummary, markLobbyArrival, consumeLobbyArrival } from '../lobby/lobbyRules';
import { getAnimSpeed } from '../battleAnimations';
import '../styles/Lobby.css';
import { type LooksAccount, looksFrom, lookProps } from '../cards/looks';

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
}

interface GameLobbyProps {
  onStartGame: (gameMode: 'draft' | 'random') => void;
  onStartSurvival: () => void;
  onStartGauntlet: () => void;
  onSpectateGame?: (gameId: string, spectatingPlayerId: string) => void;
  victoryPoints: number;
  // Called with the new balance as soon as a shop purchase is confirmed
  onVictoryPointsChange?: (victoryPoints: number) => void;
  user: User;
  onLogout: () => void;
  isSearching?: boolean;
  searchMode?: 'draft' | 'random' | null;
  onCancelSearch?: () => void;
  gameState?: GameState | null;
  onCollectionStateChange?: (isOpen: boolean) => void;
  onFavoritesChange?: (favoriteHeroes: string[]) => void;
  // Today's dailies and the week's quest (an old server sends no weekly); the weekly resets at weeklyResetAt
  daily?: QuestView[];
  weekly?: QuestView | null;
  weeklyResetAt?: string | null;
  // Paid already, not played yet (missing or empty from an old server: nothing to play)
  reveals?: Reveal[];
  // Called with the reveals that have played, so App drops them from its list
  onRevealsSeen?: (ids: number[]) => void;
  // Just after a battle, until the server's reveals arrive: the top bar shows these totals and nothing plays.
  // Called after REVEALS_WAIT_MS in the lobby with no answer (an old server), so App lets go of the hold.
  revealsHold?: Totals | null;
  onRevealsWaitOver?: () => void;
  // Friends and Messages live in the top bar while the lobby shows (App hides its floating icons);
  // left out during the tutorial, when Friends is unavailable
  friends?: LobbyFriendsProps;
  // The Shop covers the top bar, so App shows its floating Friends icons while it is open
  onShopStateChange?: (isOpen: boolean) => void;
  // Special packs a Survival run won that the player has not opened yet: they open here (or on the Survival
  // screen, whichever the player reaches first). Called when the opening is done.
  prizePacks?: SurvivalPackCard[];
  onPrizePacksSeen?: () => void;
}

const RANKED_MODES = ['draft', 'survival'] as const;
type RankedMode = typeof RANKED_MODES[number];
const SURVIVAL_UNLOCK_HEROES = 21;
const RANKED_MODE_NAMES: Record<RankedMode, string> = { draft: 'Draft mode', survival: 'Survival mode' };

// Gauntlet is hidden from everyone for now.
const SHOW_GAUNTLET = false;

// The arrival sequence ends 1.35 s after the lobby opens (Lobby.css); its class comes off shortly after.
const ARRIVAL_MS = 1600;

// The featured hero changes this often (ms), unless the player is looking at it.
const FEATURE_SWAP_MS = 6000;

// Nothing plays while the Shop or the Binder covers the lobby
const NO_REVEALS: Reveal[] = [];
// What the quest box last showed while the lobby was not waiting for a battle's reveals. The lobby is not on
// screen during a battle, so this is kept outside it.
let questsLastShown: { daily: QuestView[]; weekly: QuestView | null; weeklyResetAt: string | null } | null = null;
const NO_QUESTS: QuestView[] = [];
const NO_PACKS: SurvivalPackCard[] = [];

const GameLobby: React.FC<GameLobbyProps> = ({ onStartGame, onStartSurvival, onStartGauntlet, victoryPoints, onVictoryPointsChange, user, onLogout, isSearching = false, searchMode = null, onCancelSearch, onCollectionStateChange, onFavoritesChange, daily = NO_QUESTS, weekly = null, weeklyResetAt = null, reveals = NO_REVEALS, onRevealsSeen, revealsHold = null, onRevealsWaitOver, friends, onShopStateChange, prizePacks = NO_PACKS, onPrizePacksSeen }) => {
  // Refresh on entering the lobby so a new UTC day resets the list; and ask for the reveals not seen yet.
  useEffect(() => {
    socketService.getQuests();
    socketService.getReveals();
  }, []);

  // Arrival: plays once after signing in or reloading, not on coming back from a match. The flag is read
  // here and put straight back, then cleared once the lobby has really mounted: React may run this
  // initialiser twice (Strict Mode) or throw a render away, and that must not use the arrival up.
  const [arrived] = useState(() => {
    const arrival = consumeLobbyArrival();
    if (arrival) markLobbyArrival();
    return arrival;
  });
  const [arriving, setArriving] = useState(arrived);
  useEffect(() => {
    consumeLobbyArrival();
    if (!arrived) return;
    const timer = window.setTimeout(() => setArriving(false), ARRIVAL_MS);
    return () => window.clearTimeout(timer);
  }, [arrived]);

  const [showCollection, setShowCollection] = useState(false);
  // The hero the Binder opens on (the featured card was tapped)
  const [binderHero, setBinderHero] = useState<string | undefined>(undefined);
  const [showShop, setShowShop] = useState(false);
  const shopStateRef = useRef(onShopStateChange);
  shopStateRef.current = onShopStateChange;
  useEffect(() => {
    shopStateRef.current?.(showShop);
  }, [showShop]);
  // Leaving the lobby with the Shop open (a match found) must not leave the floating icons hidden
  useEffect(() => () => shopStateRef.current?.(false), []);

  // A quest reveal the quest box cannot play (left from an earlier day or week: not in today's box) is marked seen
  // at once and never played: its pay is already in the live totals, so the top bar does not hold it back either.
  // Judged against the live quest list, once there is one, and not while waiting for a battle's reveals. Until the
  // list is here (just after signing in) quest reveals wait.
  const holding = revealsHold !== null;
  const questsKnown = daily.length > 0 || weekly !== null;
  const judging = questsKnown && !holding;
  const stale = useMemo(
    () => (judging ? reveals.filter(reveal => staleQuestReveal(reveal, daily, weekly)) : NO_REVEALS),
    [judging, reveals, daily, weekly],
  );
  const playable = useMemo(
    () => (stale.length > 0 ? reveals.filter(reveal => !stale.includes(reveal)) : reveals),
    [reveals, stale],
  );
  const waitForQuests = !questsKnown && reveals.some(reveal => reveal.kind === 'quest');
  const staleSeen = useRef(new Set<number>());
  const revealsSeenRef = useRef(onRevealsSeen);
  revealsSeenRef.current = onRevealsSeen;
  useEffect(() => {
    const ids = stale.map(reveal => reveal.id).filter(id => !staleSeen.current.has(id));
    if (ids.length === 0) return;
    ids.forEach(id => staleSeen.current.add(id));
    socketService.markRevealsSeen(ids);
    revealsSeenRef.current?.(ids);
  }, [stale]);

  // The hero news pop-up is up (set further down, once nothing else is playing or open): the reveals wait for it
  const [newsOpen, setNewsOpen] = useState(false);

  // The reveals play by themselves, in the lobby only, and wait while the Shop or the Binder is open. The top bar
  // shows the totals from before them until their amounts land. The shards on show come from the reveal totals
  // (App), never from a pack or craft reply, which leaves out an achievement step that purchase paid.
  const lobbyReveals = useLobbyReveals({
    reveals: showShop || showCollection || holding || waitForQuests || prizePacks.length > 0 || newsOpen ? NO_REVEALS : playable,
    live: { coins: victoryPoints, level: user.level || 1, xp: user.xp || 0 },
    onSeen: ids => {
      socketService.markRevealsSeen(ids);
      onRevealsSeen?.(ids);
    },
  });
  const revealing = lobbyReveals.current;
  // The quest box follows the quest reveal now playing
  const questRevealing = revealing?.reveal.kind === 'quest'
    ? { key: questKey(revealing.reveal.scope, revealing.reveal.questId), phase: revealing.phase }
    : null;
  const shownTotals = revealsHold ?? lobbyReveals.display;
  const waitOverRef = useRef(onRevealsWaitOver);
  waitOverRef.current = onRevealsWaitOver;
  // Just after a battle, until the reveals arrive, the quest box keeps what it showed before the battle: a quest
  // the battle finished must not look done before its reveal plays (the top bar is held for the same reason)
  const liveQuests = { daily, weekly, weeklyResetAt };
  if (!holding) questsLastShown = liveQuests;
  const boxQuests = holding && questsLastShown ? questsLastShown : liveQuests;
  useEffect(() => {
    if (!holding) return;
    const timer = window.setTimeout(() => waitOverRef.current?.(), REVEALS_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [holding]);

  // While a reveal runs, a tap or Enter/Space anywhere in the lobby only skips it: the control under it does
  // nothing (no search starts, no Shop opens). Caught on the way down, before any control sees it.
  const swallowedKey = useRef<string | null>(null);
  const skipOnTap = (event: React.MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
    lobbyReveals.skip();
  };
  const skipOnKey = (event: React.KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    swallowedKey.current = event.key;
    event.stopPropagation();
    event.preventDefault();
    lobbyReveals.skip();
  };
  // A button acts on Space when the key comes up: that half of a swallowed key press is swallowed too
  const swallowKeyUp = (event: React.KeyboardEvent) => {
    if (swallowedKey.current !== event.key) return;
    swallowedKey.current = null;
    event.stopPropagation();
    event.preventDefault();
  };
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [allHeroes, setAllHeroes] = useState<Hero[]>([]);
  const [profileIcon, setProfileIcon] = useState<string | null>(null);
  const [record, setRecord] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`${config.API_BASE_URL}/api/player-stats/${user.id}`)
      .then(res => res.json())
      .then(data => {
        if (cancelled) return;
        if (data.success) {
          setProfileIcon(data.stats.profile_icon);
          setRecord(formatRecord(data.stats));
        } else {
          setRecord(null);
        }
      })
      .catch(err => {
        console.error('Failed to load player stats:', err);
        if (!cancelled) setRecord(null);
      });
    return () => { cancelled = true; };
  }, [user.id]);

  // Quests reset at midnight UTC (the weekly at Monday 00:00 UTC, which is also a day turning over); the countdown
  // beside the heading follows it, and the list is asked for again once the UTC day turns over, so yesterday's
  // quests (or last week's) never sit beside a fresh countdown.
  const [resetText, setResetText] = useState(() => timeUntilUtcMidnight(new Date()));
  useEffect(() => {
    let utcDay = utcDayKey(new Date());
    const timer = window.setInterval(() => {
      const now = new Date();
      setResetText(timeUntilUtcMidnight(now));
      const today = utcDayKey(now);
      if (today !== utcDay) {
        utcDay = today;
        socketService.getQuests();
      }
    }, 30000);
    return () => window.clearInterval(timer);
  }, []);

  // Search clock: starts when a search starts (or switches mode), ticks each second, clears when it ends.
  const [searchStartedAt, setSearchStartedAt] = useState<number | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isSearching) {
      setSearchStartedAt(null);
      return;
    }
    const started = Date.now();
    setSearchStartedAt(started);
    setClockNow(started);
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isSearching, searchMode]);
  // Survival and Gauntlet keep their own screens, so only Random and Draft search from a card.
  const searchingMode = isSearching && (searchMode === 'random' || searchMode === 'draft') ? searchMode : null;
  const searchClock = searchElapsed(searchStartedAt, clockNow);
  const [showRequirementModal, setShowRequirementModal] = useState(false);
  const [requirementModalData, setRequirementModalData] = useState({
    message: '',
    currentCount: 0,
    requiredCount: 0,
    type: 'heroes' as 'heroes' | 'level'
  });
  const [featuredHero, setFeaturedHero] = useState<Hero | null>(null);
  const [swapKey, setSwapKey] = useState(0);
  const featuredRef = useRef<Hero | null>(null);
  const featureTurn = useRef(0);
  const featureHovered = useRef(false);
  const favoritesRef = useRef<string[]>(user.favorite_heroes || []);
  favoritesRef.current = user.favorite_heroes || [];
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [, setUserRefreshTrigger] = useState(0);

  // Draft is open to every account. Survival stays hidden until unlocked; unlocking shows a
  // notification and animates the mode in.
  const modeUnlocked: Record<RankedMode, boolean> = {
    draft: true,
    survival: (user.available_heroes?.length || 0) >= SURVIVAL_UNLOCK_HEROES
  };
  const seenModesKey = `heroscall.seenModes.${user.id}`;
  const [storedModes, setRevealedModes] = useState<RankedMode[]>(() => {
    try {
      const stored = localStorage.getItem(seenModesKey);
      if (stored) return JSON.parse(stored) as RankedMode[];
    } catch {
      // fall through to a silent first-time initialisation
    }
    // First visit with this feature: players who already unlocked modes keep them without a notification.
    const initial = RANKED_MODES.filter(m => modeUnlocked[m]);
    try { localStorage.setItem(seenModesKey, JSON.stringify(initial)); } catch { /* storage unavailable */ }
    return initial;
  });
  // Draft always counts as revealed, so existing accounts see it with no unlock notification.
  const revealedModes: RankedMode[] = storedModes.includes('draft') ? storedModes : ['draft', ...storedModes];
  const [justUnlocked, setJustUnlocked] = useState<RankedMode[]>([]);
  const [unlockToast, setUnlockToast] = useState<RankedMode[] | null>(null);

  useEffect(() => {
    const fresh = RANKED_MODES.filter(m => modeUnlocked[m] && !revealedModes.includes(m));
    if (fresh.length === 0) return;
    setUnlockToast(fresh);
    // Let the notification land first, then add the mode to the lobby with its entrance animation.
    const timer = window.setTimeout(() => {
      const next = [...revealedModes, ...fresh];
      try { localStorage.setItem(seenModesKey, JSON.stringify(next)); } catch { /* storage unavailable */ }
      setRevealedModes(next);
      setJustUnlocked(fresh);
    }, 900);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modeUnlocked.survival, storedModes]);

  useEffect(() => {
    if (justUnlocked.length === 0) return;
    const timer = window.setTimeout(() => setJustUnlocked([]), 2200);
    return () => window.clearTimeout(timer);
  }, [justUnlocked]);

  useEffect(() => {
    if (!unlockToast) return;
    const timer = window.setTimeout(() => setUnlockToast(null), 6000);
    return () => window.clearTimeout(timer);
  }, [unlockToast]);

  // Hero news (new and changed heroes, once per account): not in the tutorial (the lobby gets no Friends then).
  // It waits its turn: after the arrival, the battle's reveals and the prize packs, and never over the Shop, the
  // Binder, another window or a search. Held back, it shows as soon as the lobby is clear. Once up it stays up.
  const news = useHeroNews(friends ? user.id : null, allHeroes);
  const newsWaits = arriving || holding || !!revealing || reveals.length > 0 || prizePacks.length > 0 || showShop
    || showCollection || showProfileModal || showSettingsModal || showRulesModal || showRequirementModal || isSearching;
  const newsReady = news.pages.length > 0 && !newsWaits;
  useEffect(() => {
    if (newsReady) setNewsOpen(true);
  }, [newsReady]);
  const closeNews = () => {
    setNewsOpen(false);
    news.close();
  };

  const draftVisible = revealedModes.includes('draft');
  const survivalVisible = revealedModes.includes('survival');
  const visibleRanked = RANKED_MODES.filter(m => revealedModes.includes(m));
  // Animate the whole section when it first appears, otherwise just the newly added mode.
  const rankedAnimates = visibleRanked.length > 0 && visibleRanked.every(m => justUnlocked.includes(m));
  const modeAnimates = (mode: RankedMode) => justUnlocked.includes(mode) && !rankedAnimates;

  const handleModeSelect = (mode: 'draft' | 'random') => {
    // Cancel any existing search first
    if (isSearching && onCancelSearch) {
      onCancelSearch();
    }
    onStartGame(mode);
  };

  const handleShowCollection = (heroName?: string) => {
    // Cancel any existing search first
    if (isSearching && onCancelSearch) {
      onCancelSearch();
    }
    setBinderHero(heroName);
    setShowCollection(true);
    onCollectionStateChange?.(true);
  };

  const handleCloseCollection = () => {
    setShowCollection(false);
    setBinderHero(undefined);
    onCollectionStateChange?.(false);
    socketService.getReveals(); // a craft may have reached an achievement
  };

  const handleShowShop = () => {
    if (isSearching && onCancelSearch) {
      onCancelSearch();
    }
    setShowShop(true);
  };

  const handleCloseShop = () => {
    setShowShop(false);
    socketService.getReveals(); // a pack may have reached an achievement
  };

  const handlePurchaseComplete = async () => {
    // Fetch updated user data without reloading the page
    try {
      const response = await fetch(`${config.API_BASE_URL}/api/user/${user.id}`);
      if (response.ok) {
        const data = await response.json();
        // API returns { success: true, user: {...} }
        const userData = data.user || data;
        // Update the user object by merging with existing data
        Object.assign(user, {
          victory_points: userData.victory_points,
          available_heroes: userData.available_heroes,
          holo_heroes: userData.holo_heroes || [],
          ...looksFrom(userData),
          shards: userData.shards ?? 0
        });
        setUserRefreshTrigger(prev => prev + 1);
        console.log(`✅ User data updated: ${userData.available_heroes.length} heroes`);
      }
    } catch (error) {
      console.error('Error fetching updated user data:', error);
    }
  };

  const handleSurvivalClick = () => {
    // Check if player has enough heroes for Survival mode
    const ownedHeroCount = user.available_heroes?.length || 0;
    console.log(`🔍 Survival check: ${ownedHeroCount} heroes owned, need 21`);
    if (ownedHeroCount < 21) {
      setRequirementModalData({
        message: 'You need at least 21 heroes to play Survival Mode.',
        currentCount: ownedHeroCount,
        requiredCount: 21,
        type: 'heroes'
      });
      setShowRequirementModal(true);
      return;
    }
    
    // Cancel any existing search first
    if (isSearching && onCancelSearch) {
      onCancelSearch();
    }
    onStartSurvival();
  };

  const handleGauntletClick = () => {
    // Cancel any existing search first
    if (isSearching && onCancelSearch) {
      onCancelSearch();
    }
    onStartGauntlet();
  };

  // Fetch heroes; the first featured hero uses turn 0. On failure the stage shows only the pedestal.
  useEffect(() => {
    let cancelled = false;
    const fetchHeroes = async () => {
      try {
        const response = await fetch(`${config.API_BASE_URL}/api/heroes`);
        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`);
        }
        const heroes: Hero[] = await response.json();
        if (cancelled) return;
        setAllHeroes(heroes);
        featureTurn.current = 0;
        const first = nextFeaturedHero(heroes, favoritesRef.current, 0, null, Math.random);
        featuredRef.current = first;
        setFeaturedHero(first);
      } catch (error) {
        console.error('Failed to fetch heroes:', error);
      }
    };

    fetchHeroes();
    return () => { cancelled = true; };
  }, []);

  // A new featured hero every few seconds; held while the player hovers it or the tab is hidden.
  useEffect(() => {
    if (allHeroes.length === 0) return;
    const timer = window.setInterval(() => {
      if (featureHovered.current || document.visibilityState !== 'visible') return;
      featureTurn.current += 1;
      const next = nextFeaturedHero(allHeroes, favoritesRef.current, featureTurn.current, featuredRef.current?.name ?? null, Math.random);
      featuredRef.current = next;
      setFeaturedHero(next);
      setSwapKey(k => k + 1);
    }, FEATURE_SWAP_MS);
    return () => window.clearInterval(timer);
  }, [allHeroes]);

  const collection = allHeroes.length > 0
    ? collectionSummary(allHeroes, user.available_heroes || [], user.favorite_heroes || [], user.holo_heroes)
    : null;

  const unlockClass = (mode: RankedMode) => (modeAnimates(mode) || rankedAnimates ? 'mode-unlock-reveal' : undefined);
  const modes: ModeCardSpec[] = [
    { mode: 'random', title: 'Random', text: 'Quick battle with random teams.', tag: 'Normal', playLabel: 'Play random', onActivate: () => handleModeSelect('random') },
  ];
  if (draftVisible) modes.push({ mode: 'draft', title: 'Draft', text: 'Ban, then pick your team.', tag: 'Ranked', playLabel: 'Play draft', extraClass: unlockClass('draft'), onActivate: () => handleModeSelect('draft') });
  if (survivalVisible) modes.push({ mode: 'survival', title: 'Survival', text: 'Win with each hero once.', tag: 'Ranked', playLabel: 'Enter survival', extraClass: unlockClass('survival'), onActivate: handleSurvivalClick });
  if (SHOW_GAUNTLET) modes.push({ mode: 'gauntlet', title: 'Gauntlet', text: 'Face 13 trials with a roster of six.', tag: 'Ranked', playLabel: 'Enter gauntlet', onActivate: handleGauntletClick });

  return (
    <div
      className={`game-lobby-modern lobby${getAnimSpeed() === 'off' ? ' lobby--still' : ''}${arriving ? ' lobby--arrive' : ''}`}
      // A tap anywhere skips the running reveal to its end, and does nothing else; nothing needs one
      onClickCapture={revealing ? skipOnTap : undefined}
      onKeyDownCapture={revealing ? skipOnKey : undefined}
      onKeyUpCapture={swallowKeyUp}
    >
      <LobbyTopBar
        coins={shownTotals.coins}
        coinsBumping={revealing?.phase === 'fly'}
        level={shownTotals.level || 1}
        xp={shownTotals.xp || 0}
        levelFlash={revealing?.phase === 'fly' && lobbyReveals.levelUp}
        onLogout={onLogout}
        friends={friends && <LobbyFriendsButton {...friends} />}
      />

      <main className="lobby-main">
        <PlayerPanel
          username={user.username}
          profileIcon={profileIcon}
          record={record}
          daily={boxQuests.daily}
          weekly={boxQuests.weekly}
          weeklyResetAt={boxQuests.weeklyResetAt}
          shownProgress={lobbyReveals.shownProgress}
          revealing={questRevealing}
          resetText={resetText}
          collection={collection}
          onOpenProfile={() => setShowProfileModal(true)}
          onOpenShop={handleShowShop}
          onOpenBinder={() => handleShowCollection()}
        />

        <section className="lobby-table">
          <FeaturedHero
            hero={featuredHero}
            favorite={!!featuredHero && (user.favorite_heroes || []).includes(featuredHero.name)}
            looks={featuredHero ? lookProps(user, featuredHero.name) : null}
            swapKey={swapKey}
            arriving={arrived}
            onOpen={name => { featureHovered.current = false; handleShowCollection(name); }}
            onHoverChange={hovering => { featureHovered.current = hovering; }}
          />
          <ModeCards modes={modes} searchingMode={searchingMode} searchClock={searchClock} onLeaveQueue={() => onCancelSearch?.()} />
        </section>
      </main>

      {/* Shop Modal */}
      {showShop && (
        <Shop
          onClose={handleCloseShop}
          userId={user.id}
          victoryPoints={victoryPoints}
          shards={user.shards ?? 0}
          availableHeroes={user.available_heroes}
          holoHeroes={user.holo_heroes}
          onPurchaseComplete={handlePurchaseComplete}
          onVictoryPointsChange={onVictoryPointsChange}
        />
      )}

      {/* Survival's special packs, won and not opened yet; the heroes and shards they gave are fetched after */}
      {prizePacks.length > 0 && (
        <SurvivalPrizePacks
          cards={prizePacks}
          onDone={() => {
            onPrizePacksSeen?.();
            void handlePurchaseComplete();
          }}
        />
      )}

      {/* Collection Modal */}
      {showCollection && (
        <HeroCollection
          onClose={handleCloseCollection}
          userId={user.id}
          victoryPoints={victoryPoints}
          onFavoritesChange={onFavoritesChange}
          onPurchaseComplete={handlePurchaseComplete}
          initialHero={binderHero}
        />
      )}

      {/* Profile Modal */}
      <ProfileModal
        user={user}
        allHeroes={allHeroes}
        isOpen={showProfileModal}
        onClose={() => setShowProfileModal(false)}
        onIconChange={setProfileIcon}
        onOpenHowToPlay={() => { setShowProfileModal(false); setShowRulesModal(true); }}
        onOpenSettings={() => { setShowProfileModal(false); setShowSettingsModal(true); }}
      />

      {showSettingsModal && <SettingsModal onClose={() => { setShowSettingsModal(false); setShowProfileModal(true); }} />}
      {showRulesModal && <HowToPlayModal onClose={() => { setShowRulesModal(false); setShowProfileModal(true); }} />}

      {/* Mode unlock notification */}
      {unlockToast && (
        <div className="mode-unlock-toast" role="status" onClick={() => setUnlockToast(null)}>
          <Icon name="unlock" size={24} className="mode-unlock-toast-icon" />
          <div className="mode-unlock-toast-text">
            <strong>New mode unlocked</strong>
            <span>{unlockToast.map(m => RANKED_MODE_NAMES[m]).join(' and ')} {unlockToast.length > 1 ? 'are' : 'is'} now available in Ranked.</span>
          </div>
        </div>
      )}

      {revealing && revealing.reveal.kind !== 'quest' && (
        <AchievementReveal reveal={revealing.reveal} phase={revealing.phase} still={lobbyReveals.still} onSkip={lobbyReveals.skip} />
      )}

      {newsOpen && news.pages.length > 0 && <HeroNewsPopup pages={news.pages} onClose={closeNews} />}

      <RequirementModal
        isOpen={showRequirementModal}
        onClose={() => setShowRequirementModal(false)}
        message={requirementModalData.message}
        currentCount={requirementModalData.currentCount}
        requiredCount={requirementModalData.requiredCount}
        type={requirementModalData.type}
      />
    </div>
  );
};

export default GameLobby;
