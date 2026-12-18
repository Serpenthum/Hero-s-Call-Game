// Type definitions for Hero's Call game

export interface Effect {
  type: string;
  value?: string | number;
  target?: string;
  trigger?: string;
  condition?: string;
  duration?: number;
  duration_unit?: string;
  frequency?: string;
  stat?: string;
  stacks?: number;
  max?: number;
  behavior?: {
    trigger: string;
    action: string;
    value: string;
    target: string;
  };
  cost?: {
    type: string;
    unit: string;
    amount: number;
  };
  actions?: Effect[];
  choices?: Effect[];
  outcomes?: {
    roll: number;
    action: Effect | Effect[];
  }[];
  roll?: string;
  effect?: string;
  max_stacks?: number;
  applies_to?: string[];
  permanent?: boolean;
}

export interface Ability {
  name: string;
  description: string;
  effects: Effect[];
  requires_ally_target?: boolean;
  secondary_effects?: Effect[];
  category?: string;
  target_type?: string;
  primary_effects?: Effect[];
}

export interface PassiveBuff {
  sourceHero: string;
  sourceName: string; // Name of the special/ability
  stat: string; // 'accuracy', 'damage', etc.
  value: number;
  permanent: boolean; // true for Warlock-style permanent buffs
}

export interface Hero {
  name: string;
  HP: number;
  Defense: number;
  Accuracy: string;
  BasicAttack: string;
  Ability: Ability[];
  Special: Ability[];
  disabled?: boolean; // Whether hero is disabled/not available in game
  holo?: boolean;
  // Hero looks the server stamps on match heroes (cards/looks.ts)
  enchanted?: boolean;
  gilded?: boolean;
  legacy?: { key: 'veteran' | 'venomous' | 'executioner' | 'tank' | 'laststand'; value: number };
  
  // Runtime properties
  currentHP?: number;
  maxHP?: number;
  statusEffects?: StatusEffects;
  passiveBuffs?: PassiveBuff[];
  modifiedAccuracy?: string; // Display version with buffs applied
  modifiedBasicAttack?: string; // Display version with damage buffs
  scalingBuffs?: {
    damage?: number; // Champion's Last Stand: extra D6 dice
    defense?: number;
    accuracy?: number; // Planar's Plane Walker: Accuracy gained from misses
    collectedDice?: Array<{ from: string; dice: string }>; // Hoarder's Collect Weapons
  };
  companions?: Array<{ type: string; hp: number }>; // For summoner heroes like Beast Tamer
  id?: string;
  resurrected?: boolean; // Flag for resurrection animation
  conditionalEffects?: { [specialName: string]: boolean }; // Low-HP specials now on (Frenzy, Desperate Blows)
  damagedEnemies?: string[]; // Arcane Archer: names of the enemies it has damaged
  damagedEnemyIds?: string[]; // Arcane Archer: ids of the enemies it has damaged (newer servers; safe in mirror matches)
  permanentDisables?: { special?: boolean; abilities?: boolean }; // A used one-time special; Dragon Rider's Dismount
  // Set by Hacker's System Failure: the special is off for the rest of the battle (by = Hacker's id). Read it
  // through cards/specials.ts, never directly.
  specialLost?: { by: string; special: string };
}

export interface StatusEffects {
  poison: number;
  beast_active?: boolean;
  totem_count?: number;
  turret_count?: number;
  windWallAC?: { bonus: number }; // Elementalist's Wind Wall: Defense until its next turn
  // Taunted: `target` is the taunting enemy's name. Taunted by more than one enemy at once: the first taunt is
  // this object and the others are in `also` (the hero may Focus any of them). Read with battle/focus.ts tauntersOf.
  taunt: {
    target: string;
    duration: number;
    also?: { target: string; duration: number }[];
  } | null;
  silenced: boolean | { active: boolean; duration: number; source?: string; description?: string; tooltip?: string };
  disableAttack: boolean | { active: boolean; duration: number }; // Disarmed: can't make basic attacks
  stun?: { active: boolean; duration?: number } | null; // Stunned: can't attack or use abilities
  cannotTargetWithAbility?: {
    owner: string;
    duration: number;
    duration_unit: string;
    source: string;
  };
  untargetable: boolean;
  untargetableAttacker?: string; // The one hero that may still target an untargetable hero
  untargetableAttackerId?: string; // Its id ("<playerIndex>-<heroIndex>"); absent from an old server
  damageStacks?: number;
  defenseReduction?: number;
  grantedAdvantage?: boolean;
  grantAdvantage?: {
    duration: number;
    duration_unit: string;
    source: string;
  };
  statModifiers?: {
    [stat: string]: number;
  };
  statModifierDurations?: {
    [key: string]: number;
  };
  statModifierCasters?: {
    [key: string]: string;
  };
  statModifierUnits?: {
    [key: string]: string;
  };
  statModifierAbilities?: {
    [key: string]: string;
  };
  rideDownDebuff?: {
    source: string;
    maxHP: number; // Store max HP to detect full healing
  };
  arcaneShieldAvailable?: boolean;
  arcaneShieldUsed?: boolean; // Wizard's shield is spent for the battle
  health_link?: boolean | { source?: string; sourceId?: string; duration?: number }; // Applied by Angel's Health Link ability
  resurrectUsed?: boolean; // Track if Angel has used resurrection
}

export interface Player {
  id: string;
  name: string;
  connected: boolean;
  team: Hero[];
  draftCards?: Hero[];
  bannedCard?: string | null;
  /** Draft only: this player has made this round's ban or pick. The server hides the opponent's choice until both have. */
  draftChosen?: boolean;
  attackOrder: string[];
  currentHeroIndex: number;
  hasUsedAttack: boolean;
  hasUsedAbility: boolean;
  hasUsedSpecial?: boolean;
  usedAbilities?: string[];
  usedAttacks?: number;
  selectedTarget?: string | null; // Battle focus: a hero on the opponent's team
  focusLocked?: boolean; // Set by the first action of the turn; the focus can no longer change
  initiativeRoll?: number;
  monkAttacksRemaining?: number;
  oneTwoPunchAttacksRemaining?: number;
  profile_icon?: string;
  isReady?: boolean;
  disconnectionTimer?: {
    playerId: string;
    playerName: string;
    remainingTime: number;
    remainingMs?: number;
    durationMs?: number;
    surrendered: boolean;
  } | null;
}

export interface GameState {
  id: string;
  mode?: string;
  phase: 'waiting' | 'draft' | 'setup' | 'initiative' | 'battle' | 'ended';
  players: Player[];
  currentTurn: number;
  currentHeroTurn?: number;
  activeHero?: {
    name: string;
    playerIndex: number;
    heroIndex: number;
    abilityTargeting?: import('./battle/focus').AbilityTargeting[]; // One entry per ability of the active hero
    abilityBribed?: boolean[]; // One per ability: a Bribe leaves it no one to hit at the current focus
    // Timekeeper only: living allies Chrono Shift can't order now. label: the picker's word (null: own message)
    chronoShiftBlocks?: { name: string; error: string; label: string | null }[];
    // Hack: true while this is an enemy hero Hacker controls (playerIndex / heroIndex are then its own seat;
    // currentTurn stays Hacker's side)
    controlled?: boolean;
  } | null;
  // Hack: who is controlled and by whom, or null (absent on an old server). The board is drawn from this alone, so
  // a reconnect or a spectator sees the stolen card in place with no animation.
  control?: ControlState | null;
  currentDraftPhase: number;
  draftTurn: number;
  winner: string | null;
  // 'disconnect': the loser dropped out and did not come back in time
  endReason?: string | null;
  // Sudden death left nobody standing: each side's health just before the loss and who had more (null: equal)
  suddenDeathResult?: { health: [number, number]; winnerSide: number | null } | null;
  draftCards?: {
    player1: string[];
    player2: string[];
  };
  log?: import('./battle/log').LogEntry[]; // The battle log's newest entries (backend/battleLog.js)
  pendingTaunts?: PendingTaunt[]; // Paladin taunts that land at end of turn; absent on older servers
  // Sudden death (from turn 40 every hero loses health at each turn's end); absent on older servers
  suddenDeath?: import('./battle/suddenDeath').SuddenDeathState | null;
}

// One hero's seat in a match: side = player index, slot = its place in the team
export interface ControlSeat {
  side: number;
  slot: number;
  name: string | null;
}

// Hack: `by` is the Hacker in control, `hero` the enemy hero it controls, both at their own seats
export interface ControlState {
  by: ControlSeat;
  hero: ControlSeat;
}

// A Shield of Faith taunt queued for end of turn (hero ids are "<playerIndex>-<heroIndex>")
export interface PendingTaunt {
  targetId: string; // The hero that will be Taunted
  targetPlayerIndex: number;
  tauntTarget: string; // Name of the Paladin it must Focus
  appliedById: string; // The Paladin's id
}

export interface AttackResult {
  hit: boolean;
  damage: number;
  isCritical: boolean;
  battleEvent?: import('./battleAnimations').BattleEvent;
  suddenDeathEvent?: import('./battleAnimations').BattleEvent; // sudden death at the turn's end this action caused
  roll: number; // Legacy - prefer attackRoll
  total: number; // Legacy - prefer attackTotal
  attackRoll?: number;
  attackTotal?: number;
  advantageInfo?: {
    type: 'advantage' | 'disadvantage';
    roll1: number;
    roll2: number;
    chosen: number;
  };
  damageRoll?: number[];
  damageTotal?: number;
  targetHP: number;
  attacker: string;
  target: string;
  statusEffects?: any[];
  deathTriggerEffects?: any[];
  monkDeflected?: boolean;
  deflectingMonk?: string;
  deflectCounterDamage?: number;
  gameState?: GameState;
  success?: boolean;
}

export interface DiceRoll {
  total: number;
  rolls: number[];
  isCritical?: boolean;
}

export interface QuestReward {
  coins: number;
  xp: number;
}

// One daily or weekly quest as the server sends it
export interface QuestView {
  id: string;
  scope: 'daily' | 'weekly';
  text: string;
  progress: number;
  target: number;
  completed: boolean;
  reward: QuestReward;
}

// `daily` and the rest are missing from old servers: today's list is then `quests` (see questsOf). The fields
// after `completed` come only from old servers (finished quests now come as pending reveals).
export interface QuestsUpdate {
  daily?: QuestView[];
  weekly?: QuestView | null;
  dailyResetAt?: string;
  weeklyResetAt?: string;
  quests: QuestView[];
  completed: Array<{ id: string; text: string }>;
  xpGained?: number;
  vpGained?: number;
  newXP?: number;
  newLevel?: number;
  leveledUp?: boolean;
  oldXP?: number;
  oldLevel?: number;
  oldVictoryPoints?: number;
  newVictoryPoints?: number;
}

// A pending reveal: paid already, shown the next time the player is in the lobby. Kinds as progress.js stores them.
export interface QuestRevealData {
  id: number;
  kind: 'quest';
  questId: string;
  scope: 'daily' | 'weekly';
  text: string;
  target: number;
  before: number;
  after: number;
  done: boolean;
  reward: QuestReward;
  totalsBefore: { coins: number; level: number; xp: number };
}

export type AchievementStrength = 'normal' | 'hard' | 'very_hard';

export interface AchievementRevealData {
  id: number;
  kind: 'achievement';
  achievementId: string;
  tab: 'general' | 'heroes' | 'rare' | 'legacies';
  text: string;
  strength: AchievementStrength;
  step: number | null; // careers only: the step reached, from 1
  stepTarget: number | null;
  shards: number;
  totalsBefore: { shards: number };
  hero?: string;
  legacy?: { key: 'veteran' | 'venomous' | 'executioner' | 'tank' | 'laststand'; value: number }; // a legacy unlocked (no shards)
}

// The day-one credit for play before achievements existed: one plaque, no strength
// One step the day-one credit paid, as the plaque lists it ("Win battles: 1,000" +80)
export interface SummaryLine {
  id: string; // '<achievement id>:<step>', e.g. 'g_wins:4'
  label: string;
  shards: number;
}

export interface SummaryRevealData {
  id: number;
  kind: 'summary';
  steps: number;
  shards: number;
  // In the order paid; missing on a reveal stored before the lines existed (show the plaque without the list)
  lines?: SummaryLine[];
  totalsBefore: { shards: number };
}

export type Reveal = QuestRevealData | AchievementRevealData | SummaryRevealData;

export interface RevealsMessage {
  reveals: Reveal[];
  totals: { coins: number; level: number; xp: number; shards: number };
}

// One thing that paid coins at the end of a battle ("Win, 2 heroes alive" +4); bonus lines show in gold
export interface CoinLine {
  label: string;
  coins: number;
  bonus: boolean;
}

// GET /api/achievements (with `success`)
export interface AchievementView {
  id: string;
  text: string;
  kind: 'career' | 'hard' | 'very_hard';
  hero?: string;
  owned?: boolean; // hero lines only
  steps?: number[]; // careers only: each step's target
  value?: number; // careers only: how far along
  done: boolean;
  shards: number; // a career's next step (0 when all are done), or the feat's pay
}

// A legacy's line in the Achievements book (Legacies tab): its reward is the legacy, for each hero that reaches it
export interface LegacyAchievementView {
  id: string; // 'l_<legacy>'
  kind: 'legacy';
  legacy: 'veteran' | 'venomous' | 'executioner' | 'tank' | 'laststand';
  name: string;
  text: string;
  target: number;
  heroes: string[] | null; // the heroes that can earn it (null: every hero)
  progress: { hero: string; value: number; done: boolean }[]; // owned heroes that can earn it, unlocked first
  unlocked: number;
  done: boolean;
}

export interface AchievementsView {
  // legacies: missing from servers before hero looks
  tabs: { general: AchievementView[]; heroes: AchievementView[]; rare: AchievementView[]; legacies?: LegacyAchievementView[] };
  stepsDone: number;
  stepsTotal: number;
  shardsEarned: number;
}

export interface OnlinePlayer {
  id: number;
  username: string;
  // Their profile hero (the picture beside their name); null when the server does not say
  icon?: string | null;
  isInGame: boolean;
}

export interface FriendRequest {
  id: number;
  username: string;
  profile_icon?: string | null;
  created_at: string;
}

export interface Message {
  id: number;
  sender_id: number;
  receiver_id: number;
  sender_username: string;
  receiver_username: string;
  message: string;
  created_at: string;
}

// A Survival run as the server sends it. paid: a run is in progress (its entry was paid); run: the run's id.
export interface SurvivalRunState {
  wins: number;
  losses: number;
  usedHeroes: string[];
  isActive: boolean;
  paid: boolean;
  run: number;
}

// One special-pack card: a holographic (kind 'holo' for a new hero, 'holo_upgrade' for an owned one) or, when
// every holographic is owned, 200 shards (kind 'shards', name and hero null)
export interface SurvivalPackCard {
  name: string | null;
  kind: 'holo' | 'holo_upgrade' | 'shards';
  holo: boolean;
  hero: Hero | null;
}

// What a finished run paid: coins (the prize by wins), the special packs, shards from them, the balance after,
// and the best run
export interface SurvivalSettlement {
  wins: number;
  coins: number;
  packs: SurvivalPackCard[];
  shards: number;
  newBalance: number | null;
  bestRun: number;
  newBest: boolean;
}

export interface SurvivalBattleXP {
  xpGained: number;
  newXP: number;
  newLevel: number;
  leveledUp: boolean;
}

// A Survival battle result ('win' | 'loss' | 'tie', with that battle's XP), a run start or an abandon ('reset').
// settlement only when the run ended.
export interface SurvivalStateUpdate {
  type: 'win' | 'loss' | 'tie' | 'start' | 'reset';
  state: SurvivalRunState;
  runEnded: boolean;
  settlement?: SurvivalSettlement;
  xp?: SurvivalBattleXP;
  /** The result was for an older run's seat and counted for nothing: state is the run as saved now */
  stale?: boolean;
}

export interface SocketEvents {
  // Client to Server
  'authenticate': (data: { userId: number; token: string | null; heartbeatMs?: number }) => void;
  'join-game': (data: { name: string; mode?: 'draft' | 'random' | 'friendly'; roomName?: string }) => void;
  'join-survival-game': (data: { name: string; team: Hero[] }) => void;
  'cancel-survival-search': () => void;
  'set-auto-end-turn': (enabled: boolean) => void;
  'join-tutorial': (data: { name: string }) => void;
  'tutorial-continue': (data: { hold: 'intro' | 'log' | 'poison' | 'anim' }) => void;
  'tutorial-skip': () => void;
  'cancel-search': () => void;
  'create-friendly-room': (data: { roomName: string; playerName: string }) => void;
  'join-friendly-room': (data: { roomName: string; playerName: string }) => void;
  'ban-card': (data: { cardName: string }) => void;
  'pick-card': (data: { cardName: string }) => void;
  'set-attack-order': (data: { heroOrder: string[] }) => void;
  'roll-initiative': () => void;
  'choose-turn-order': (data: { goFirst: boolean }) => void;
  'select-target': (data: { targetId: string }) => void;
  'basic-attack': (data: { targetId: string }) => void;
  'use-ability': (data: { abilityIndex: number; targetId: string; allyTargetId?: string }) => void;
  'use-timekeeper-selected-ability': (data: { timekeeperTargetId: string; allyTargetId: string; selectedAbilityIndex: number }) => void;
  'activate-special': () => void;
  'return-control': () => void;
  'end-turn': () => void;
  'auto-draft': () => void;
  'reconnect-game': (data: { gameId?: string; playerName?: string }) => void;
  'get-survival-state': () => void;
  // Abandons the run (settled for its wins)
  'reset-survival-state': () => void;
  // Starts a paid run (20 coins); answered by 'survival-state-update' type 'start' or 'survival-start-failed'
  'start-survival-run': () => void;
  // The special-pack openings have been played: the server clears them. No reply.
  'survival-packs-seen': () => void;
  'surrender-game': () => void;
  'return-to-lobby': () => void;
  
  // Gauntlet mode events (client to server)
  'start-gauntlet-run': (data: { name: string }) => void;
  'gauntlet-shop-action': (data: GauntletShopActionRequest) => void;
  'set-gauntlet-battle-team': (data: { teamIndices: number[] }) => void;
  'queue-for-gauntlet-trial': () => void;
  'cancel-gauntlet-queue': () => void;
  'complete-gauntlet-hero-offer': (data: GauntletHeroOfferRequest) => void;
  'abandon-gauntlet-run': () => void;
  
  // Friends system events
  'get-online-players': () => void;
  'send-friend-request': (data: { username: string }) => void;
  'respond-friend-request': (data: { requesterId: number; accept: boolean }) => void;
  'get-friend-requests': () => void;
  'remove-friend': (data: { friendId: number }) => void;
  'challenge-friend': (data: { friendId: number }) => void;
  'cancel-challenge': () => void;
  'respond-challenge': (data: { challengerId: number; accept: boolean }) => void;
  'send-message': (data: { targetUserId: number; message: string }) => void;
  'get-messages': (data: { targetUserId: number; limit?: number }) => void;
  'get-unread-messages': () => void;
  'mark-messages-read': (data: { fromUserId: number }) => void;
  'get-quests': () => void;
  'get-reveals': () => void;
  'reveals-seen': (data: { ids: number[] }) => void;

  // Spectator events
  'get-spectatable-games': () => void;
  'check-player-spectatable': (data: { playerId: string }) => void;
  'spectate-game': (data: { gameId: string; spectatingPlayerId: string }) => void;
  'leave-spectate': () => void;
  'get-spectator-info': (data: { gameId: string }) => void;

  // Server to Client
  // activeGame: a game this account dropped out of that is still holding its seat
  // rejoined: the server already put this connection back in that game ('reconnect-success' came first)
  'authentication-success': (data: { userId: number; activeGame?: { gameId: string; mode: string; phase: string } | null; rejoined?: boolean }) => void;
  'authentication-failed': (data: { message: string }) => void;
  'force-logout': (data: { message: string }) => void;
  'join-result': (data: { success: boolean; gameId: string; playerId: string; players: Player[]; gameReady: boolean; draftCards?: any; mode?: 'draft' | 'random' | 'friendly' | 'survival' | 'tutorial'; roomName?: string }) => void;
  'survival-match-found': (data: { success: boolean; gameId: string; playerId: string; players: Player[]; gameReady: boolean }) => void;
  'survival-search-cancelled': (data: { success: boolean }) => void;
  'search-cancelled': (data: { success: boolean }) => void;
  'friendly-room-created': (data: { success: boolean; roomName: string; gameId: string; playerId: string; message?: string }) => void;
  'friendly-room-joined': (data: { success: boolean; roomName: string; gameId: string; playerId: string; players: Player[]; message?: string }) => void;
  'game-start': (data: { players: Player[]; draftCards?: any; gameState?: GameState }) => void;
  'ban-complete': (data: any) => void;
  'pick-complete': (data: any) => void;
  'attack-order-set': (data: any) => void;
  'initiative-rolled': (data: any) => void;
  'battle-start': (data: any) => void;
  'target-selected': (data: any) => void;
  'attack-result': (data: AttackResult) => void;
  'ability-result': (data: any) => void;
  'special-activated': (data: any) => void;
  // Hack: Return control worked; the stolen hero is back with its team (carries battleEvent and gameState)
  'control-returned': (data: any) => void;
  'turn-ended': (data: any) => void;
  // paused: the clock is stopped while a player is disconnected, with remainingMs left on it
  'turn-timer': (data: { gameId: string; playerId: string; durationMs: number; remainingMs: number; paused?: boolean }) => void;
  'disconnection-countdown-started': (data: { gameId?: string; playerId: string; playerName: string; remainingTime: number; remainingMs?: number; durationMs?: number }) => void;
  'player-reconnected': (data: { gameId: string; playerId: string; oldPlayerId: string; playerName: string | null; gameState: GameState }) => void;
  // outcome: 'forfeit' (winner set), 'cancelled' (before the battle) or 'abandoned' (nobody left)
  'game-ended-by-disconnection': (data: { gameId?: string; outcome?: 'forfeit' | 'cancelled' | 'abandoned'; winner: string | null; winnerName: string | null; disconnectedPlayer: string; disconnectedPlayerName: string; gameState: GameState }) => void;
  'draft-timer': (data: { gameId: string; round: number; durationMs: number; remainingMs: number }) => void;
  'auto-draft-complete': (data: any) => void;
  'reconnect-success': (data: GameState) => void;
  'reconnect-failed': (data: { message: string }) => void;
  'error': (data: { message: string }) => void;
  // packReveal: special-pack cards not yet seen opened (kept until 'survival-packs-seen')
  'survival-state-response': (data: { state: SurvivalRunState; packReveal: SurvivalPackCard[] }) => void;
  // The balance comes by 'victory-points-update' (type 'survival_entry' on a start, 'survival_prize' when a run end pays)
  'survival-state-update': (data: SurvivalStateUpdate) => void;
  'survival-start-failed': (data: { message: string }) => void;
  'victory-points-update': (data: { type?: string; gameId?: string; pointsAwarded?: number; totalVictoryPoints?: number; gameMode?: string; message?: string; oldVictoryPoints?: number; newVictoryPoints?: number; victoryPointsGained?: number; lines?: CoinLine[] }) => void;
  'xp-update': (data: { xpGained: number; newXP: number; newLevel: number; leveledUp: boolean; message: string; vpGained?: number; oldLevel?: number; levelsGained?: number }) => void;
  'tutorial-skipped': (data: { newXP: number; newLevel: number; newVictoryPoints: number }) => void;
  'quests-update': (data: QuestsUpdate) => void;
  'reveals': (data: RevealsMessage) => void;
  'game-surrendered': (data: { success: boolean; gameId: string; winner: string; surrenderedBy: string; gameState: GameState }) => void;
  'draft-abandoned': (data: { message: string; isOpponent?: boolean }) => void;
  'abandon-draft-result': (data: { success: boolean; message?: string }) => void;
  'returned-to-lobby': (data: { success: boolean; error?: string; preservedSurvivalState?: any }) => void;
  
  // Gauntlet mode events (server to client)
  'gauntlet-run-started': (data: { success: boolean; runState?: GauntletRunState; error?: string }) => void;
  'gauntlet-shop-action-result': (data: { success: boolean; runState?: GauntletRunState; action?: string; offer?: GauntletHeroOffer[]; error?: string }) => void;
  'gauntlet-battle-team-set': (data: { success: boolean; error?: string }) => void;
  'gauntlet-match-found': (data: { gameId: string; opponentName: string }) => void;
  'gauntlet-queue-waiting': () => void;
  'gauntlet-queue-cancelled': (data: { success: boolean }) => void;
  'gauntlet-battle-complete': (data: GauntletBattleComplete) => void;
  'gauntlet-hero-offer-result': (data: { success: boolean; action?: string; offer?: GauntletHeroOffer[]; selectedHero?: string; rerolls_remaining?: number; runState?: GauntletRunState; error?: string }) => void;
  'gauntlet-run-abandoned': (data: { success: boolean; finalTrial: number; rewards?: GauntletRewards }) => void;
  
  // Friends system server responses
  'online-players-response': (data: { success: boolean; onlinePlayers?: OnlinePlayer[]; totalOnline?: number; friendIds?: number[]; offlineFriends?: { id: number; username: string }[]; error?: string; rateLimited?: boolean }) => void;
  'friend-request-response': (data: { success: boolean; message?: string; error?: string }) => void;
  'friend-request-received': (data: { from: string; fromId: number }) => void;
  'friend-response-result': (data: { success: boolean; message?: string; error?: string }) => void;
  'friend-request-accepted': (data: { from: string; fromId: number }) => void;
  'friend-requests-response': (data: { success: boolean; requests?: FriendRequest[]; error?: string }) => void;
  'message-response': (data: { success: boolean; message?: Message; error?: string }) => void;
  'message-received': (data: Message) => void;
  'unread-messages-response': (data: { success: boolean; unread?: { senderId: number; username: string; count: number }[]; error?: string }) => void;
  'messages-response': (data: { success: boolean; messages?: Message[]; targetUserId?: number; error?: string }) => void;
  'remove-friend-response': (data: { success: boolean; message?: string; error?: string }) => void;
  'friend-removed': (data: { from: string; fromId: number }) => void;
  'challenge-received': (data: { fromId: number; from: string }) => void;
  'challenge-cancelled': (data: { fromId: number }) => void;
  'challenge-result': (data: { success: boolean; status?: 'sent' | 'declined' | 'expired'; name?: string; error?: string }) => void;

  // Spectator server responses
  'spectatable-games-list': (data: { success: boolean; games: Array<{
    gameId: string;
    mode: string;
    phase: string;
    roomName: string | null;
    players: Array<{ id: string; name: string }>;
    spectatorCount: number;
    maxSpectators: number;
  }> }) => void;
  'player-spectatable-result': (data: { success: boolean; canSpectate: boolean; gameInfo?: any }) => void;
  'spectate-result': (data: { 
    success: boolean; 
    gameId?: string; 
    gameState?: GameState; 
    spectatingPlayerId?: string; 
    spectators?: Array<{ socketId: string; username: string; spectatingPlayerId: string }>; 
    error?: string 
  }) => void;
  'spectate-left': (data: { success: boolean; error?: string }) => void;
  'spectator-update': (data: { 
    type: 'joined' | 'left'; 
    spectatorUsername?: string; 
    spectatorCount: number; 
    spectatorList: Array<{ socketId: string; username: string; spectatingPlayerId: string }> 
  }) => void;
  'spectator-info-response': (data: { success: boolean; count: number; list: string[] }) => void;
  'spectated-player-disconnected': (data: { playerId: string; playerName: string }) => void;
}

export type GamePhase = GameState['phase'];

export interface TooltipData {
  keyword: string;
  description: string;
}

// =================================================================
// GAUNTLET MODE TYPES
// =================================================================

export interface HeroInstance {
  hero_id: string;
  hero: Hero;
  current_hp: number;
  max_hp: number;
  alive: boolean;
  temporary_resurrection_active: boolean;
}

export interface GauntletRunState {
  current_trial: number;
  trials_won: number;
  roster: HeroInstance[];
  dead_hero_ids: string[];
  rerolls_remaining: number;
  shop_actions_remaining: number;
  battle_team_indices: number[];
  // The offer the server is holding for this player (a hero can only be taken from it)
  pending_offer: GauntletHeroOffer[];
  phase: 'preparation' | 'queueing' | 'battle' | 'hero_offer';
}

// One camp action. The fields are flat, exactly as the server reads them.
export interface GauntletShopActionRequest {
  action: 'heal' | 'temp_res' | 'buy_pack' | 'skip_trial';
  heroIndex?: number;
  heroId?: string;
  selectedHeroId?: string;
  sacrificeIndex?: number;
  useReroll?: boolean;
}

export interface GauntletHeroOfferRequest {
  selectedHeroId?: string;
  sacrificeIndex?: number;
  useReroll?: boolean;
  skip?: boolean;
}

export interface GauntletBattleComplete {
  won: boolean;
  runEnded: boolean;
  finalTrial?: number;
  trialsWon?: number;
  runState?: GauntletRunState;
  heroOffer?: GauntletHeroOffer[] | null;
  rewards?: GauntletRewards;
}

export interface GauntletHeroOffer {
  name: string;
  data: Hero;
}

export interface GauntletRewards {
  xp: number;
  victoryPoints: number;
}

export interface GauntletSocketEvents {
  // Client to Server
  'start-gauntlet-run': (data: { name: string }) => void;
  'get-gauntlet-run-state': () => void;
  'gauntlet-shop-action': (data: GauntletShopActionRequest) => void;
  'set-gauntlet-battle-team': (data: { teamIndices: number[] }) => void;
  'queue-for-gauntlet-trial': () => void;
  'cancel-gauntlet-queue': () => void;
  'complete-gauntlet-hero-offer': (data: GauntletHeroOfferRequest) => void;
  'abandon-gauntlet-run': () => void;

  // Server to Client
  'gauntlet-run-started': (data: { success: boolean; runState?: GauntletRunState; error?: string }) => void;
  'gauntlet-run-state-response': (data: { success: boolean; runState?: GauntletRunState; error?: string }) => void;
  'gauntlet-shop-action-result': (data: { success: boolean; action?: string; message?: string; offer?: GauntletHeroOffer[]; selectedHero?: string; rerolls_remaining?: number; runState?: GauntletRunState; error?: string }) => void;
  'gauntlet-battle-team-set': (data: { success: boolean; runState?: GauntletRunState; error?: string }) => void;
  'gauntlet-match-found': (data: { gameId: string; players: Player[]; initiative: any }) => void;
  'gauntlet-queue-waiting': (data: { message: string }) => void;
  'gauntlet-queue-failed': (data: { error: string }) => void;
  'gauntlet-queue-cancelled': (data: { success: boolean; runState?: GauntletRunState; error?: string }) => void;
  'gauntlet-battle-complete': (data: GauntletBattleComplete) => void;
  'gauntlet-hero-offer-result': (data: { success: boolean; action?: string; message?: string; offer?: GauntletHeroOffer[]; selectedHero?: string; rerolls_remaining?: number; runState?: GauntletRunState; error?: string }) => void;
  'gauntlet-run-abandoned': (data: { success: boolean; finalTrial?: number; trialsWon?: number; rewards?: GauntletRewards; error?: string }) => void;
}