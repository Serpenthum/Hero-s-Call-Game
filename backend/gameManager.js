const { v4: uuidv4 } = require('uuid');

const DRAFT_TIME_MS = 30000; // one ban or pick round
const RECONNECT_GRACE_MS = 30000; // how long a disconnected player has to come back before they forfeit
const RECONNECT_BUDGET_MS = 60000; // a player's total time away in one game; after that they forfeit at once
const RECONNECT_MIN_MS = 3000; // a countdown never shows less than this, so the other player sees why they won
// Games in these phases keep a disconnected player's seat for the grace period
const RECONNECTABLE_PHASES = new Set(['draft', 'setup', 'initiative', 'battle']);
// Modes where both seats are people (the tutorial is played against a bot)
const PVP_MODES = new Set(['draft', 'random', 'survival', 'gauntlet']);
// Account ids arrive as numbers from the database and sometimes as strings from clients
const sameAccount = (a, b) => a !== null && a !== undefined && b !== null && b !== undefined && String(a) === String(b);
const { 
  rollDice, 
  shuffleArray, 
  weightedShuffle,
  calculateDamage, 
  calculateAttackRoll, 
  rollDiceString,
  applyStatusEffect,
  hasSpecialEffect,
  specialsOf,
  isSpecialOn,
  processEndOfTurn,
  calculateEffectiveDefense,
  rollNote,
  random
} = require('./utils');
const battleLog = require('./battleLog');
const { tauntsOf, tauntNames, isTauntedBy, addTaunt, removeTaunts } = require('./taunts');
// "Cavalier's Ride Down (target debuffed)" -> "Ride Down"
const reasonList = reasons => (reasons || []).map(r => r.replace(/\s*\(.*\)$/, '').replace(/^.*'s /, '').replace(/ effect$/, '')).filter((r, i, all) => all.indexOf(r) === i);
const reasonName = reasons => reasonList(reasons).join(', ') || null;
const { classifyAbility, lostWithFallenFocus } = require('./abilityTargeting');
const { noteSound, classifyCast: castOf } = require('./battleEvents');
const { endingFor, battleCoins, battleLine, SURVIVAL_ENTRY, SURVIVAL_PRIZE, SURVIVAL_PACKS, SURVIVAL_UNLOCK_HEROES } = require('./economy');
const { rollSpecialPack } = require('./packs');
// Battles that pay coins (and XP) by how each player's battle ended; other modes keep their own payouts
const BATTLE_COIN_MODES = new Set(['random', 'draft']);
const { tallyBattle } = require('./tally');
const { stampLooks, tallyLegacy } = require('./looks');
// Battles that count for quests, bonuses and achievements (never a friend room). Named here on purpose:
// PVP_MODES includes Gauntlet, which does not count; neither does the tutorial.
const PROGRESS_MODES = new Set(['random', 'draft', 'survival']);

// Battle Focus refusals (exact copy shown to players)
const FOCUS_FIRST = 'Focus an enemy first';
const FOCUS_LOCKED = 'Focus is locked for this turn';
const FOCUS_UNTARGETABLE = "Can't be Focused";
const FOCUS_FALLEN = 'Your focused target has fallen';

// Debug mode - set to false in production for better performance
const DEBUG = typeof process !== 'undefined' && process.env && process.env.DEBUG_GAME === 'true';
const debugLog = DEBUG ? console.log.bind(console) : () => {};

// Draft Mode unlocks at this player level, and each ban-phase hand has this many heroes
const DRAFT_HAND_SIZE = 5;

// Sudden death (docs/superpowers/specs/2026-12-02-sudden-death-design.md): a match that reaches turn 40 (both
// sides' turns counted) ends for sure. At the end of turn 40 every standing hero loses 1 HP, 2 at the end of
// turn 41, and so on. The players are warned when turn 35 starts.
const SUDDEN_DEATH_START = 40;
const SUDDEN_DEATH_WARNING = 35;
const suddenDeathLoss = turn => (turn >= SUDDEN_DEATH_START ? turn - (SUDDEN_DEATH_START - 1) : 0);

// Copies of the heroes marked with the owner's equipped looks (looks.js stampLooks: holo, enchanted, gilded,
// legacy), whatever the input said. `owner` is the owner's account, or a plain list of holographic names (older
// callers and tests: holographics only). Never touches the objects passed in.
function stampHolo(heroes, owner) {
  const user = Array.isArray(owner) ? { available_heroes: owner, holo_heroes: owner } : owner || null;
  return stampLooks(heroes, user);
}

class GameManager {
  constructor(heroes, database = null) {
    this.allHeroes = heroes; // Keep all heroes for reference
    this.heroes = heroes.filter(hero => !hero.disabled); // Only enabled heroes for gameplay
    this.games = new Map();
    this.playerGameMap = new Map(); // playerId -> gameId
    this.survivalStates = new Map(); // playerId -> survivalState (wins, losses, usedHeroes, isActive, paid)
    this.survivalLocks = new Map(); // account -> tail of its Survival tasks (see _survivalExclusive)
    this.random = Math.random; // special pack rolls
    this.recordBattleLog = true; // false (bot arena only): battle actions skip the battle log snapshot and write no game.log
    this.gauntletRuns = new Map(); // playerId -> gauntletRun state
    this.gauntletQueues = new Map(); // bracket -> array of players waiting
    this.draftQueue = []; // Array of players waiting for draft/random mode
    this.survivalQueue = []; // Array of players waiting for survival mode
    this.database = database; // Database instance for victory points
    this.userSessions = new Map(); // playerId -> userId mapping for database operations
    this.reconnectGraceMs = RECONNECT_GRACE_MS; // longest single countdown
    this.reconnectBudgetMs = RECONNECT_BUDGET_MS; // all of a player's time away in one game
    this.reconnectMinMs = RECONNECT_MIN_MS; // shortest countdown, even with the budget used up
    // Set by the server: called with a socket id whose seat was given up (drops per-socket settings)
    this.onSeatReleased = null;
    // Set by the server: called with the outcome when a disconnected player's grace period runs out
    this.onDisconnectTimeout = null;
    // Set by the server: the ProgressService that counts finished battles for quests and achievements
    this.progress = null;

    console.log(`Loaded ${this.allHeroes.length} total heroes, ${this.heroes.length} enabled for gameplay`);
  }

  // Helper function to reset a hero to its original pristine state
  resetHeroToOriginalState(hero) {
    // Create a deep copy of the original hero to avoid any reference issues
    const resetHero = JSON.parse(JSON.stringify(hero));
    
    // Reset HP to maximum
    resetHero.currentHP = typeof resetHero.HP === 'string' ? parseInt(resetHero.HP) : resetHero.HP;
    resetHero.maxHP = resetHero.currentHP;
    
    // Clear all status effects
    resetHero.statusEffects = {
      poison: 0,
      taunt: null,
      inspiration: 0,
      silenced: false,
      untargetable: false,
      statModifiers: {},
      statModifierDurations: {},
      statModifierCasters: {},
      statModifierUnits: {},
      grantAdvantage: null,
      rideDownDebuff: null,
      beast_active: false,
      totem_count: 0,
      turret_count: 0
    };
    
    // Clear all passive buffs and modified display stats
    resetHero.passiveBuffs = [];
    resetHero.modifiedAccuracy = resetHero.Accuracy;
    resetHero.modifiedBasicAttack = resetHero.BasicAttack;
    resetHero.modifiedDefense = resetHero.Defense !== undefined ? resetHero.Defense : resetHero.AC;
    
    // Clear scaling buffs (Champion's Last Stand, etc.)
    delete resetHero.scalingBuffs;
    
    // Clear conditional effects and buffs
    delete resetHero.conditionalEffects;
    delete resetHero.conditionalBuffs;
    
    // Clear permanent modifications (Dragon Rider's Dismount, etc.)
    delete resetHero.permanentBuffs;
    delete resetHero.permanentDisables;
    
    // A special lost to Hacker's System Failure is lost for one battle only (rule 22)
    delete resetHero.specialLost;
    
    // Reset companions/summons
    resetHero.companions = [];
    
    // Clear enemies tracked for Arcane Arrows
    delete resetHero.damagedEnemies;
    delete resetHero.damagedEnemyIds;
    
    // Clear any battle-specific flags
    delete resetHero.diedFromBomberExplosion;
    delete resetHero.diedFromCounterAttack;
    delete resetHero.untargetableAttacker;
    delete resetHero.untargetableUntil;
    delete resetHero.untargetableDuration;
    
    debugLog(` Reset ${resetHero.name} to pristine state: ${resetHero.currentHP}/${resetHero.HP} HP, cleared all effects`);
    
    return resetHero;
  }

  // Centralized initiative rolling with automatic reroll on ties
  rollInitiativeWithReroll(game) {
    let player1Roll = rollDice(20);
    let player2Roll = rollDice(20);
    let rerollCount = 0;
    
    // Keep rerolling while tied (max 10 attempts to prevent infinite loop)
    while (player1Roll === player2Roll && rerollCount < 10) {
      debugLog(` Initiative tie! (${player1Roll} vs ${player2Roll}) Rerolling...`);
      player1Roll = rollDice(20);
      player2Roll = rollDice(20);
      rerollCount++;
    }
    
    // Store the final rolls
    game.players[0].initiativeRoll = player1Roll;
    game.players[1].initiativeRoll = player2Roll;
    
    debugLog(` Final initiative rolls after ${rerollCount} reroll(s): Player 1: ${player1Roll}, Player 2: ${player2Roll}`);
    
    // Determine winner
    const winner = player1Roll > player2Roll ? game.players[0] : game.players[1];
    
    return {
      rolls: { player1: player1Roll, player2: player2Roll },
      winner: winner.id,
      needsChoice: true
    };
  }

  async addPlayer(playerId, playerName, mode = 'draft', profileIcon = 'Sorcerer', userId = null) {
    debugLog(` Player ${playerName} joining ${mode} queue...`);
    
    // Check if already in queue
    if (this.draftQueue.some(p => p.playerId === playerId)) {
      console.log(`⚠️ Player ${playerId} already in draft queue`);
      return { success: false, error: 'Already in queue' };
    }

    // Draft is gated server-side (the client's lock is only a courtesy)
    if (mode === 'draft') {
      const refusal = await this.checkDraftEligibility(userId);
      if (refusal) return { success: false, error: refusal };
      // (we waited on the database: check again that this player didn't queue meanwhile)
      if (this.draftQueue.some(p => p.playerId === playerId)) {
        return { success: false, error: 'Already in queue' };
      }
    }

    // Look for someone waiting in the queue with the SAME mode. For Draft they must also be someone this
    // player can be dealt two full, separate ban hands against; anyone else keeps waiting for a better match.
    let opponent = null;
    for (const candidate of [...this.draftQueue]) {
      if (candidate.mode !== mode) continue;
      if (mode === 'draft' && !(await this.canDraftTogether(candidate.userId, userId))) continue;
      const index = this.draftQueue.indexOf(candidate);
      if (index === -1) continue; // someone else matched them while we were checking
      opponent = this.draftQueue.splice(index, 1)[0];
      break;
    }

    if (opponent) {
      // Match with a player in queue who has the same mode
      console.log(`✅ Matched ${playerName} (${mode}) with ${opponent.playerName} (${opponent.mode}) from queue!`);
      
      // Create a new game with both players
      const gameId = uuidv4();
      const game = this.createNewGame(gameId, mode);
      this.games.set(gameId, game);
      
      // Add both players to the game
      const player1 = {
        id: opponent.playerId,
        name: opponent.playerName,
        userId: opponent.userId,
        connected: true,
        team: [],
        draftCards: [],
        bannedCard: null,
        attackOrder: [],
        currentHeroIndex: 0,
        hasUsedAttack: false,
        hasUsedAbility: false,
        usedAbilities: [],
        selectedTarget: null,
        twinSpellUsed: false,
        oneTwoPunchUsed: false,
        monkAttacksRemaining: 1,
        oneTwoPunchAttacksRemaining: 0,
        profile_icon: opponent.profileIcon,
        monkDeflectUsed: false
      };
      
      const player2 = {
        id: playerId,
        name: playerName,
        userId: userId,
        connected: true,
        team: [],
        draftCards: [],
        bannedCard: null,
        attackOrder: [],
        currentHeroIndex: 0,
        hasUsedAttack: false,
        hasUsedAbility: false,
        usedAbilities: [],
        selectedTarget: null,
        twinSpellUsed: false,
        oneTwoPunchUsed: false,
        monkAttacksRemaining: 1,
        oneTwoPunchAttacksRemaining: 0,
        profile_icon: profileIcon,
        monkDeflectUsed: false
      };
      
      game.players.push(player1, player2);
      this.playerGameMap.set(opponent.playerId, gameId);
      this.playerGameMap.set(playerId, gameId);
      
      // Start draft phase immediately
      if (mode === 'draft') {
        const started = await this.startDraftPhase(game);
        if (!started.success) {
          this.games.delete(gameId);
          this.playerGameMap.delete(opponent.playerId);
          this.playerGameMap.delete(playerId);
          return { success: false, error: started.error };
        }
      }
      
      return {
        success: true,
        gameId,
        playerId,
        players: game.players.map(p => ({ id: p.id, name: p.name })),
        gameReady: true,
        draftCards: mode === 'draft' ? game.draftCards : null,
        mode
      };
    } else {
      // No one in queue, add this player to queue
      this.draftQueue.push({ playerId, playerName, mode, profileIcon, userId });
      debugLog(` ${playerName} added to ${mode} queue (waiting for opponent). Queue size: ${this.draftQueue.length}`);
      
      return {
        success: true,
        gameId: null,
        playerId,
        players: [],
        gameReady: false,
        waiting: true,
        mode
      };
    }
  }

  // Friendly rooms: a waiting game owned by the creator and joined later by room name (never uses the matchmaking queue)
  createFriendlyGame(playerId, playerName, roomName, profileIcon = 'Sorcerer', userId = null) {
    const gameId = uuidv4();
    const game = this.createNewGame(gameId, 'draft');
    game.roomName = roomName;
    game.isFriendly = true; // friendliness never depends on the name, which only displays and finds the room
    game.players.push({
      id: playerId,
      name: playerName,
      userId,
      connected: true,
      team: [],
      draftCards: [],
      bannedCard: null,
      attackOrder: [],
      currentHeroIndex: 0,
      hasUsedAttack: false,
      hasUsedAbility: false,
      usedAbilities: [],
      selectedTarget: null,
      twinSpellUsed: false,
      oneTwoPunchUsed: false,
      monkAttacksRemaining: 1,
      oneTwoPunchAttacksRemaining: 0,
      profile_icon: profileIcon,
      monkDeflectUsed: false
    });
    this.games.set(gameId, game);
    this.playerGameMap.set(playerId, gameId);
    return { success: true, gameId };
  }

  async addPlayerToGame(gameId, playerId, playerName, profileIcon = 'Sorcerer', userId = null) {
    const game = this.games.get(gameId);
    
    if (!game) {
      return {
        success: false,
        error: 'Game not found'
      };
    }

    if (game.players.length >= 2) {
      return {
        success: false,
        error: 'Game is full'
      };
    }

    if (game.phase !== 'waiting') {
      return {
        success: false,
        error: 'Game has already started'
      };
    }

    // A draft needs both players to be able to draft against each other. Friend rooms have no level
    // requirement, but the hands still have to be dealable.
    if (game.mode === 'draft') {
      const [hostHeroes, guestHeroes] = await Promise.all([
        this.getOwnedHeroes(game.players[0] && game.players[0].userId),
        this.getOwnedHeroes(userId)
      ]);
      if (!hostHeroes || !guestHeroes) {
        return { success: false, error: 'Both players must be logged in to draft' };
      }
      if (hostHeroes.length < DRAFT_HAND_SIZE || guestHeroes.length < DRAFT_HAND_SIZE) {
        return { success: false, error: `A draft needs each player to own at least ${DRAFT_HAND_SIZE} heroes` };
      }
      if (!this.buildDraftPools(hostHeroes, guestHeroes)) {
        return { success: false, error: 'A draft needs 10 different heroes between the two of you' };
      }
      // (we waited on the database: make sure the room didn't fill up meanwhile)
      if (game.players.length >= 2) {
        return { success: false, error: 'Game is full' };
      }
    }

    // Add player to game
    const player = {
      id: playerId,
      name: playerName,
      userId,
      profile_icon: profileIcon,
      connected: true,
      team: [],
      draftCards: [],
      bannedCard: null,
      attackOrder: [],
      currentHeroIndex: 0,
      hasUsedAttack: false,
      hasUsedAbility: false,
      usedAbilities: [],
      selectedTarget: null,
      twinSpellUsed: false,
      oneTwoPunchUsed: false,
      monkAttacksRemaining: 1, // Monk starts with 1 attack, ability grants +1 more (max 2 total)
      oneTwoPunchAttacksRemaining: 0, // Legacy field kept for compatibility
      monkDeflectUsed: false
    };

    game.players.push(player);
    this.playerGameMap.set(playerId, gameId);

    const gameReady = game.players.length === 2;
    if (gameReady && game.mode === 'draft') {
      await this.startDraftPhase(game);
    }

    return {
      success: true,
      gameId,
      playerId,
      players: game.players.map(p => ({ id: p.id, name: p.name })),
      gameReady,
      draftCards: gameReady && game.mode === 'draft' ? game.draftCards : null,
      mode: game.mode
    };
  }

  createNewGame(gameId, mode = 'draft') {
    return {
      id: gameId,
      mode: mode, // 'draft' or 'random'
      phase: 'waiting', // waiting, draft, battle, ended
      players: [],
      spectators: [], // Array of { socketId, username, spectatingPlayerId }
      draftCards: null,
      currentDraftPhase: 0, // 0: ban, 1-3: pick rounds
      draftTurn: 0, // whose turn to draft
      currentTurn: 0, // whose turn in battle
      currentHeroTurn: 0, // which hero is acting
      winner: null,
      createdAt: Date.now(),
      roomName: null, // For friendly battles
      disconnectionTimers: new Map() // playerId -> { startTime, timeoutId, surrendered }
    };
  }

  // Tutorial mode: scripted 3v3 against a bot; the server drives the bot (see server.js).
  createTutorialGame(playerId, playerName, profileIcon = 'Sorcerer', userId = null) {
    const gameId = uuidv4();
    const botId = `tutorial-bot-${gameId}`;
    const game = this.createNewGame(gameId, 'tutorial');

    const buildPlayer = (id, name, heroNames, icon, extra = {}) => {
      const team = heroNames.map(n => this.resetHeroToOriginalState(this.allHeroes.find(h => h.name === n)));
      return {
        id,
        name,
        connected: true,
        team,
        draftCards: [],
        bannedCard: null,
        attackOrder: team.map(h => h.name),
        currentHeroIndex: 0,
        hasUsedAttack: false,
        hasUsedAbility: false,
        usedAbilities: [],
        selectedTarget: null,
        twinSpellUsed: false,
        oneTwoPunchUsed: false,
        monkAttacksRemaining: 1,
        oneTwoPunchAttacksRemaining: 0,
        monkDeflectUsed: false,
        profile_icon: icon,
        ...extra
      };
    };

    game.players.push(
      buildPlayer(playerId, playerName, ['Druid', 'Beast Tamer', 'Wizard'], profileIcon),
      buildPlayer(botId, 'Skeleton Scout', ['Barbarian', 'Ranger', 'Assassin'], 'Barbarian', { isBot: true })
    );
    game.phase = 'initiative';
    game.currentDraftPhase = 3;
    // holds pauses the bot until the client reports the matching prompt ('intro', 'log', 'poison') was dismissed
    game.tutorial = { userId, botId, holds: new Set(['intro']), botRunning: false, actionCount: 0, rolledActions: 0, critDone: false, poisonLanded: false, completed: false };

    this.games.set(gameId, game);
    this.playerGameMap.set(playerId, gameId);
    this.playerGameMap.set(botId, gameId);
    return { gameId, game };
  }

  // Rigged initiative: the player always wins the starting roll.
  tutorialRollInitiative(playerId) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    if (!game || game.mode !== 'tutorial' || game.phase !== 'initiative') {
      return { success: false, error: 'Invalid game state for initiative' };
    }
    const [human, bot] = game.players;
    if (human.id !== playerId || human.initiativeRoll !== undefined) {
      return { success: false, error: 'Player already rolled initiative' };
    }
    human.initiativeRoll = 12 + Math.floor(Math.random() * 9);
    bot.initiativeRoll = 1 + Math.floor(Math.random() * 8);
    return {
      success: true,
      gameId,
      rolls: { player1: human.initiativeRoll, player2: bot.initiativeRoll },
      winner: human.id,
      needsChoice: true,
      gameState: this.getFullGameState(game)
    };
  }

  endTutorialGame(playerId) {
    const gameId = this.playerGameMap.get(playerId);
    const game = gameId && this.games.get(gameId);
    if (!game || game.mode !== 'tutorial') return null;
    // The bot's 'anim' hold timer (gameServer.js) must not outlive the game
    clearTimeout(game.tutorial.animTimer);
    game.tutorial.animTimer = null;
    this.playerGameMap.delete(game.tutorial.botId);
    this.playerGameMap.delete(playerId);
    this.games.delete(gameId);
    return game;
  }

  // Survival mode methods
  // survivalRun: the run id from prepareSurvivalTeam, kept on the player so the match result goes to that run.
  addSurvivalPlayer(playerId, playerName, selectedTeam, profileIcon = 'Sorcerer', survivalRun = null) {
    debugLog(` Player ${playerName} joining survival queue...`);
    
    // Check if already in queue
    if (this.survivalQueue.some(p => p.playerId === playerId)) {
      console.log(`⚠️ Player ${playerId} already in survival queue`);
      return { success: false, error: 'Already in queue' };
    }

    // Check if there's someone waiting in the queue
    if (this.survivalQueue.length > 0) {
      // Match with the first player in queue
      const opponent = this.survivalQueue.shift();
      console.log(`✅ Matched ${playerName} with ${opponent.playerName} from survival queue!`);
      
      // Create a new game with both players
      const gameId = uuidv4();
      const game = this.createNewGame(gameId, 'survival');
      this.games.set(gameId, game);
      
      // Reset and prepare teams for both players
      const player1Team = opponent.selectedTeam.map(hero => this.resetHeroToOriginalState(hero));
      const player2Team = selectedTeam.map(hero => this.resetHeroToOriginalState(hero));
      
      // Create both players
      const player1 = {
        id: opponent.playerId,
        name: opponent.playerName,
        connected: true,
        team: player1Team,
        draftCards: [],
        bannedCard: null,
        attackOrder: player1Team.map(h => h.name),
        currentHeroIndex: 0,
        hasUsedAttack: false,
        hasUsedAbility: false,
        usedAbilities: [],
        selectedTarget: null,
        twinSpellUsed: false,
        oneTwoPunchUsed: false,
        monkAttacksRemaining: 1,
        oneTwoPunchAttacksRemaining: 0,
        monkDeflectUsed: false,
        isSurvivalPlayer: true,
        survivalRun: opponent.survivalRun,
        profile_icon: opponent.profileIcon
      };
      
      const player2 = {
        id: playerId,
        name: playerName,
        connected: true,
        team: player2Team,
        draftCards: [],
        bannedCard: null,
        attackOrder: player2Team.map(h => h.name),
        currentHeroIndex: 0,
        hasUsedAttack: false,
        hasUsedAbility: false,
        usedAbilities: [],
        selectedTarget: null,
        twinSpellUsed: false,
        oneTwoPunchUsed: false,
        monkAttacksRemaining: 1,
        oneTwoPunchAttacksRemaining: 0,
        monkDeflectUsed: false,
        isSurvivalPlayer: true,
        survivalRun,
        profile_icon: profileIcon
      };
      
      game.players.push(player1, player2);
      this.playerGameMap.set(opponent.playerId, gameId);
      this.playerGameMap.set(playerId, gameId);
      
      debugLog(` Survival game created with both players ready`);
      console.log(`   - ${player1.name}: ${player1.team.map(h => h.name).join(', ')}`);
      console.log(`   - ${player2.name}: ${player2.team.map(h => h.name).join(', ')}`);
      
      return {
        success: true,
        gameId,
        playerId,
        players: game.players.map(p => ({ id: p.id, name: p.name })),
        gameReady: true,
        mode: 'survival'
      };
    } else {
      // No one in queue, add this player to queue
      this.survivalQueue.push({ playerId, playerName, selectedTeam, profileIcon, survivalRun });
      debugLog(` ${playerName} added to survival queue (waiting for opponent). Queue size: ${this.survivalQueue.length}`);
      
      return {
        success: true,
        gameId: null,
        playerId,
        players: [],
        gameReady: false,
        waiting: true,
        mode: 'survival'
      };
    }
  }

  startSurvivalBattle(gameId) {
    const game = this.games.get(gameId);
    if (!game || game.players.length !== 2) {
      return { success: false, message: 'Game not ready' };
    }

    // Set up the game for immediate battle (skip draft phase)
    game.phase = 'initiative';
    
    // Make sure both players have their teams set up
    game.players.forEach(player => {
      if (player.team.length === 0) {
        // This shouldn't happen for survival players, but fallback to random team
        console.warn(`⚠️ Survival player ${player.name} has no team, assigning random team`);
        const randomTeam = this.getRandomTeam(3);
        player.team = randomTeam.map(hero => this.resetHeroToOriginalState(hero));
        player.attackOrder = player.team.map(h => h.name);
      }
      
      // Ensure all team heroes have proper setup for battle
      player.team.forEach(hero => {
        hero.currentHP = hero.currentHP || (typeof hero.HP === 'string' ? parseInt(hero.HP) : hero.HP);
        hero.maxHP = hero.currentHP;
      });
      
      console.log(`✅ Player ${player.name} team ready: ${player.team.map(h => h.name).join(', ')}`);
    });

    // Auto-roll initiative for both players using centralized function
    const initiativeData = this.rollInitiativeWithReroll(game);

    game.currentTurn = 0; // Will be set properly when turn order is chosen

    debugLog(` Starting survival battle in game ${gameId}`);
    console.log(`Player 1 (${game.players[0].name}): ${game.players[0].team.map(h => h.name).join(', ')}`);
    console.log(`Player 2 (${game.players[1].name}): ${game.players[1].team.map(h => h.name).join(', ')}`);

    return {
      success: true,
      players: game.players,
      gameState: {
        id: gameId,
        phase: 'initiative',
        players: game.players,
        currentTurn: 0,
        currentHeroTurn: 0,
        activeHero: null,
        currentDraftPhase: 3, // Skip draft phases
        draftTurn: 0,
        winner: null
      },
      initiative: initiativeData
    };
  }

  cancelSurvivalSearch(playerId) {
    // Check if player is in queue
    const queueIndex = this.survivalQueue.findIndex(p => p.playerId === playerId);
    if (queueIndex !== -1) {
      this.survivalQueue.splice(queueIndex, 1);
      console.log(`❌ Player ${playerId} removed from survival queue`);
      return { success: true };
    }
    
    // Check if player is in a game
    const gameId = this.playerGameMap.get(playerId);
    if (!gameId) {
      return { success: false, message: 'No active search found' };
    }

    const game = this.games.get(gameId);
    if (!game) {
      return { success: false, message: 'Game not found' };
    }

    // Remove player from game (a game left with nobody connected is deleted)
    this.removePlayerFromGame(game, playerId);

    console.log(`❌ Player ${playerId} cancelled survival search`);
    return { success: true };
  }

  cancelSearch(playerId) {
    // Check if player is in queue
    const queueIndex = this.draftQueue.findIndex(p => p.playerId === playerId);
    if (queueIndex !== -1) {
      this.draftQueue.splice(queueIndex, 1);
      console.log(`❌ Player ${playerId} removed from draft queue`);
      return { success: true };
    }
    
    // Check if player is in a game
    const gameId = this.playerGameMap.get(playerId);
    if (!gameId) {
      return { success: false, message: 'No active search found' };
    }

    const game = this.games.get(gameId);
    if (!game) {
      return { success: false, message: 'Game not found' };
    }

    // Only allow cancellation if game is still in waiting phase
    if (game.phase !== 'waiting') {
      return { success: false, message: 'Cannot cancel search - game already started' };
    }

    // Remove player from game
    game.players = game.players.filter(p => p.id !== playerId);
    this.playerGameMap.delete(playerId);

    // If no players left, delete the game
    if (game.players.length === 0) {
      this.games.delete(gameId);
    }

    console.log(`❌ Player ${playerId} cancelled ${game.mode} search`);
    return { success: true };
  }

  getRandomTeam(size = 3) {
    const availableHeroes = [...this.heroes];
    const shuffled = shuffleArray(availableHeroes);
    return shuffled.slice(0, size);
  }

  // Enabled heroes a user owns (copies marked with the user's holographics), or null if the account
  // can't be loaded
  async getOwnedHeroes(userId) {
    const user = userId && this.database ? await this.database.getUserById(userId) : null;
    if (!user) return null;
    const owned = (user.available_heroes || [])
      .map(name => this.heroes.find(h => h.name === name))
      .filter(hero => hero && !hero.disabled);
    return stampHolo(owned, user);
  }

  /**
   * The two ban-phase hands. Player 1 bans from DRAFT_HAND_SIZE random heroes of PLAYER 2's collection
   * and player 2 from the same number of PLAYER 1's heroes; after the bans the hands swap, so each
   * player picks from their own heroes. The hands never share a hero (so nobody drafts the same card
   * twice). Returns { pool1, pool2 }, or null if two full, disjoint hands can't be made, which needs
   * both players to own 5+ heroes and 10 different heroes between them.
   */
  buildDraftPools(owned1, owned2) {
    const size = DRAFT_HAND_SIZE;
    if (owned1.length < size || owned2.length < size) return null;
    const names1 = new Set(owned1.map(h => h.name));

    const tryPools = candidates => {
      const pool1 = candidates.slice(0, size);
      const taken = new Set(pool1.map(h => h.name));
      const rest = owned1.filter(h => !taken.has(h.name));
      return rest.length >= size ? { pool1, pool2: shuffleArray(rest).slice(0, size) } : null;
    };

    // Normally a fully random hand works
    for (let attempt = 0; attempt < 30; attempt++) {
      const pools = tryPools(shuffleArray([...owned2]));
      if (pools) return pools;
    }

    // Heavy overlap: take the heroes only player 2 owns first, so player 1's collection keeps enough
    // heroes for the other hand. (Still random within each group.)
    const exclusive = shuffleArray(owned2.filter(h => !names1.has(h.name)));
    const shared = shuffleArray(owned2.filter(h => names1.has(h.name)));
    return tryPools([...exclusive, ...shared]);
  }

  // Why this player can't queue for Draft, or null if they can
  async checkDraftEligibility(userId) {
    if (!userId || !this.database) return 'You must be logged in to play Draft Mode.';
    const owned = await this.getOwnedHeroes(userId);
    if (!owned || owned.length < DRAFT_HAND_SIZE) {
      return `Draft Mode needs at least ${DRAFT_HAND_SIZE} heroes. Visit the shop to get more.`;
    }
    return null;
  }

  // Can these two accounts be dealt two full, separate ban hands?
  async canDraftTogether(userId1, userId2) {
    const [owned1, owned2] = await Promise.all([this.getOwnedHeroes(userId1), this.getOwnedHeroes(userId2)]);
    return !!owned1 && !!owned2 && this.buildDraftPools(owned1, owned2) !== null;
  }

  async startDraftPhase(game) {
    // Get both players' owned heroes from database
    debugLog(` Loading heroes for draft - Player 1 userId: ${game.players[0].userId}, Player 2 userId: ${game.players[1].userId}`);
    const [player1OwnedHeroes, player2OwnedHeroes] = await Promise.all([
      this.getOwnedHeroes(game.players[0].userId),
      this.getOwnedHeroes(game.players[1].userId)
    ]);

    if (!player1OwnedHeroes || !player2OwnedHeroes) {
      console.error('Could not load user data for draft');
      return { success: false, error: 'Could not load player data for the draft' };
    }

    console.log('Player 1 owns', player1OwnedHeroes.length, 'heroes:', player1OwnedHeroes.map(h => h.name));
    console.log('Player 2 owns', player2OwnedHeroes.length, 'heroes:', player2OwnedHeroes.map(h => h.name));

    const pools = this.buildDraftPools(player1OwnedHeroes, player2OwnedHeroes);
    if (!pools) {
      console.error('These players cannot be dealt two full draft hands');
      return { success: false, error: 'A draft needs each player to own 5 heroes, and 10 different heroes between you.' };
    }

    game.phase = 'draft';
    game.currentDraftPhase = 0; // Ensure ban phase starts at 0
    game.draftTurn = 0;

    // Player 1 bans from Player 2's heroes; Player 2 bans from Player 1's heroes
    console.log('🎴 Player 1 draft pool (from Player 2 heroes):', pools.pool1.map(h => `${h.name} (HP: ${h.HP})`));
    console.log('🎴 Player 2 draft pool (from Player 1 heroes):', pools.pool2.map(h => `${h.name} (HP: ${h.HP})`));

    // Assign draft cards to players - ensure we're assigning complete hero objects
    game.players[0].draftCards = pools.pool1.map(h => ({ ...h })); // Create shallow copies
    game.players[1].draftCards = pools.pool2.map(h => ({ ...h })); // Create shallow copies

    // Initialize team arrays if they don't exist
    game.players[0].team = game.players[0].team || [];
    game.players[1].team = game.players[1].team || [];

    game.draftCards = {
      player1: game.players[0].draftCards.map(h => h.name),
      player2: game.players[1].draftCards.map(h => h.name)
    };

    console.log('Draft started - Player 1 cards:', game.draftCards.player1);
    console.log('Draft started - Player 2 cards:', game.draftCards.player2);
    return { success: true };
  }

  async startRandomMode(gameId) {
    const game = this.games.get(gameId);
    if (!game) {
      return { success: false, error: 'Game not found' };
    }

    // Get both players' owned heroes (marked with their own holographics) from the database
    const [player1OwnedHeroes, player2OwnedHeroes] = await Promise.all([
      this.getOwnedHeroes(game.players[0].userId),
      this.getOwnedHeroes(game.players[1].userId)
    ]);
    
    if (!player1OwnedHeroes || !player2OwnedHeroes) {
      console.error('Could not load user data for random mode');
      return { success: false, error: 'Could not load user data' };
    }
    
    console.log('Random mode - Player 1 owns', player1OwnedHeroes.length, 'heroes');
    console.log('Random mode - Player 2 owns', player2OwnedHeroes.length, 'heroes');
    
    // Check if players have enough heroes
    if (player1OwnedHeroes.length < 3 || player2OwnedHeroes.length < 3) {
      console.error('Players need at least 3 heroes each for random mode');
      return { success: false, error: 'Not enough heroes' };
    }
    
    // Select 3 random heroes for each player from their own collection
    const shuffledPlayer1Heroes = shuffleArray([...player1OwnedHeroes]);
    const shuffledPlayer2Heroes = shuffleArray([...player2OwnedHeroes]);
    const selectedHeroes = [
      ...shuffledPlayer1Heroes.slice(0, 3),
      ...shuffledPlayer2Heroes.slice(0, 3)
    ];
    
    // Give each player 3 heroes - properly reset each hero
    game.players[0].team = selectedHeroes.slice(0, 3).map(hero => this.resetHeroToOriginalState(hero));
    game.players[1].team = selectedHeroes.slice(3, 6).map(hero => this.resetHeroToOriginalState(hero));

    // Set random attack order for each player
    game.players[0].attackOrder = game.players[0].team.map(h => h.name);
    game.players[1].attackOrder = game.players[1].team.map(h => h.name);

    // Auto-roll initiative for both players using centralized function
    const initiativeResult = this.rollInitiativeWithReroll(game);
    const firstPlayerIndex = game.players[0].initiativeRoll > game.players[1].initiativeRoll ? 0 : 1;

    // Set up battle phase directly
    game.phase = 'battle';

    // Initialize battle state for all heroes (they're already reset, just need IDs and player state)
    game.players.forEach((player, playerIndex) => {
      player.team.forEach((hero, heroIndex) => {
        hero.id = `${playerIndex}-${heroIndex}`;
        debugLog(` Initialized ${hero.name}: HP = ${hero.HP} -> currentHP = ${hero.currentHP} (already reset)`);
      });
      player.currentHeroIndex = 0;
      player.hasUsedAttack = false;
      player.hasUsedAbility = false;
      player.usedAbilities = [];
      // Initialize Monk's attack count properly - only for the current active hero
      const currentHero = player.team[player.currentHeroIndex];
      player.monkAttacksRemaining = currentHero && currentHero.name === 'Monk' ? 1 : 0;
    });

    // Initialize new turn system  
    game.currentPlayerTurn = firstPlayerIndex; // Which player's turn it is
    game.playerHeroIndex = [0, 0]; // Which hero index for each player  
    game.currentTurn = firstPlayerIndex; // For compatibility

    game.firstPlayerIndex = firstPlayerIndex;
    game.turnsTaken = firstPlayerIndex === 0 ? [1, 0] : [0, 1]; // turns started by each side, the one in progress included
    console.log('🎲 startRandomMode - Initialized turn system: Player', firstPlayerIndex, 'goes first');

    // Apply passive effects from specials; battle-start buffs are counted fresh for this battle
    delete game.battleStartBuffs;
    this.applyPassiveEffects(game);

    // Apply first player disadvantage - disable first hero's ability
    this.applyFirstPlayerDisadvantage(game, firstPlayerIndex);

    // Process turn start effects for the first hero to go (important for heroes like Plague Spreader)
    const firstPlayer = game.players[firstPlayerIndex];
    const firstHero = firstPlayer.team[0];
    this.processTurnStartEffects(game, firstHero, firstPlayer);

    console.log('Random mode started - Player 1 heroes:', game.players[0].team.map(h => h.name));
    console.log('Random mode started - Player 2 heroes:', game.players[1].team.map(h => h.name));
    console.log('Initiative rolls - Player 1:', game.players[0].initiativeRoll, 'Player 2:', game.players[1].initiativeRoll);
    console.log('First player:', firstPlayerIndex, 'Battle phase ready!');

    return {
      success: true,
      // The client view (with activeHero), not the raw game object
      gameState: this.getFullGameState(game),
      players: game.players.map(p => ({
        id: p.id,
        name: p.name,
        team: p.team,
        initiativeRoll: p.initiativeRoll
      }))
    };
  }

  banCard(playerId, cardName) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    
    debugLog(` Ban attempt - gameId: ${gameId}, game exists: ${!!game}`);
    if (game) {
      console.log(`   Phase: ${game.phase}, currentDraftPhase: ${game.currentDraftPhase}`);
    }
    
    if (!game || game.phase !== 'draft' || game.currentDraftPhase !== 0) {
      return { success: false, error: 'Invalid game state for banning' };
    }

    const player = game.players.find(p => p.id === playerId);
    if (!player || player.bannedCard) {
      return { success: false, error: 'Player already banned a card' };
    }

    // Remove card from player's draft cards. The hand from before the ban is kept: until both have banned the
    // others are shown that hand, so the cards left don't give the ban away (see draftViewFor).
    player.draftHandBefore = { round: 0, cards: player.draftCards.slice() };
    player.draftCards = player.draftCards.filter(h => h.name !== cardName);
    player.bannedCard = cardName;
    
    // Update the global draftCards object immediately to prevent UI glitch
    const playerIndex = game.players.findIndex(p => p.id === playerId);
    if (playerIndex === 0) {
      game.draftCards.player1 = player.draftCards.map(h => h.name);
    } else {
      game.draftCards.player2 = player.draftCards.map(h => h.name);
    }

    // Check if both players have banned
    const allBanned = game.players.every(p => p.bannedCard);
    if (allBanned) {
      // Switch hands
      const temp = game.players[0].draftCards;
      game.players[0].draftCards = game.players[1].draftCards;
      game.players[1].draftCards = temp;
      
      // Update the global draftCards object
      game.draftCards = {
        player1: game.players[0].draftCards.map(h => h.name),
        player2: game.players[1].draftCards.map(h => h.name)
      };
      
      game.currentDraftPhase = 1;
      game.draftTurn = 0;
      
      console.log('Hands switched - Player 1 new cards:', game.draftCards.player1);
      console.log('Hands switched - Player 2 new cards:', game.draftCards.player2);
    }

    return {
      success: true,
      gameId,
      phase: game.currentDraftPhase,
      allBanned,
      draftCards: allBanned ? game.draftCards : null,
      currentDraftPhase: game.currentDraftPhase,
      draftTurn: game.draftTurn,
      gameState: this.getFullGameState(game)
    };
  }

  pickCard(playerId, cardName) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    
    if (!game || game.phase !== 'draft' || game.currentDraftPhase === 0) {
      return { success: false, error: 'Invalid game state for picking' };
    }

    const player = game.players.find(p => p.id === playerId);
    if (!player) {
      return { success: false, error: 'Player not found' };
    }

    // Check if player has already picked this round
    if (player.team.length >= game.currentDraftPhase) {
      return { success: false, error: 'Already picked this round' };
    }

    const hero = player.draftCards.find(h => h.name === cardName);
    
    if (!hero) {
      return { success: false, error: 'Hero not in your draft cards' };
    }

    // Add to team (reset to original state) and remove from draft cards. The hand from before the pick is kept
    // for the others' view until both have picked (see draftViewFor).
    player.draftHandBefore = { round: game.currentDraftPhase, cards: player.draftCards.slice() };
    player.team.push(this.resetHeroToOriginalState(hero));
    player.draftCards = player.draftCards.filter(h => h.name !== cardName);

    // Check if both players picked this round
    const bothPicked = game.players.every(p => p.team.length === game.currentDraftPhase);
    
    let newHands = null;
    if (bothPicked) {
      if (game.currentDraftPhase === 3) {
        // Draft complete - transition to setup phase for hero reordering
        game.phase = 'setup';
        console.log('Draft complete! Moving to Setup Phase for hero reordering...');
        
        // Initialize isReady flag for both players
        game.players.forEach(p => p.isReady = false);
      } else {
        // Switch hands and continue to next round
        const temp = game.players[0].draftCards;
        game.players[0].draftCards = game.players[1].draftCards;
        game.players[1].draftCards = temp;
        
        // Update global draftCards
        game.draftCards = {
          player1: game.players[0].draftCards.map(h => h.name),
          player2: game.players[1].draftCards.map(h => h.name)
        };
        
        game.currentDraftPhase++;
        game.draftTurn = 0;
        
        newHands = game.draftCards;
        console.log(`Round ${game.currentDraftPhase} - Hands switched`);
        console.log('Player 1 new cards:', newHands.player1);
        console.log('Player 2 new cards:', newHands.player2);
      }
    }

    // Check if initiative was just rolled
    let initiativeData = null;
    if (game.phase === 'initiative' && game.players.every(p => p.initiativeRoll !== undefined)) {
      const player1Roll = game.players[0].initiativeRoll;
      const player2Roll = game.players[1].initiativeRoll;
      
      if (player1Roll !== player2Roll) {
        const winner = player1Roll > player2Roll ? game.players[0] : game.players[1];
        initiativeData = {
          rolls: { player1: player1Roll, player2: player2Roll },
          winner: winner.id,
          needsChoice: true
        };
      } else {
        // Tie - reroll automatically
        game.players[0].initiativeRoll = rollDice(20);
        game.players[1].initiativeRoll = rollDice(20);
        console.log('Initiative tie! Rerolling...');
        const newPlayer1Roll = game.players[0].initiativeRoll;
        const newPlayer2Roll = game.players[1].initiativeRoll;
        const newWinner = newPlayer1Roll > newPlayer2Roll ? game.players[0] : game.players[1];
        initiativeData = {
          rolls: { player1: newPlayer1Roll, player2: newPlayer2Roll },
          winner: newWinner.id,
          needsChoice: true
        };
      }
    }

    return {
      success: true,
      gameId,
      currentDraftPhase: game.currentDraftPhase,
      draftComplete: game.phase === 'setup' || game.phase === 'initiative',
      teams: game.players.map(p => p.team.map(h => h.name)),
      draftCards: newHands,
      draftTurn: game.draftTurn,
      phase: game.phase,
      initiative: initiativeData,
      gameState: this.getFullGameState(game)
    };
  }

  setAttackOrder(playerId, heroOrder) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    
    if (!game || game.phase !== 'setup') {
      return { success: false, error: 'Invalid game state for setting attack order' };
    }

    const player = game.players.find(p => p.id === playerId);
    if (!player) {
      return { success: false, error: 'Player not found' };
    }

    // Reorder team based on heroOrder
    const orderedTeam = heroOrder.map(name => 
      player.team.find(h => h.name === name)
    ).filter(Boolean);

    if (orderedTeam.length !== 3) {
      return { success: false, error: 'Invalid hero order' };
    }

    player.team = orderedTeam;
    player.attackOrder = heroOrder;
    player.isReady = true; // Mark player as ready

    // Check if both players are ready
    const bothReady = game.players.every(p => p.isReady === true);
    
    let initiativeData = null;
    if (bothReady) {
      // Both players have set their order - transition to initiative phase
      game.phase = 'initiative';
      
      console.log('Both players ready! Auto-rolling initiative...');
      
      // Auto-roll initiative using centralized function
      initiativeData = this.rollInitiativeWithReroll(game);
    }

    return {
      success: true,
      gameId,
      bothReady,
      phase: game.phase,
      isReady: player.isReady,
      initiative: initiativeData,
      gameState: this.getFullGameState(game)
    };
  }

  rollInitiative(playerId) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    
    if (!game || game.phase !== 'initiative') {
      return { success: false, error: 'Invalid game state for initiative' };
    }

    const player = game.players.find(p => p.id === playerId);
    if (!player || player.initiativeRoll !== undefined) {
      return { success: false, error: 'Player already rolled initiative' };
    }

    player.initiativeRoll = rollDice(20);

    const bothRolled = game.players.every(p => p.initiativeRoll !== undefined);
    if (bothRolled) {
      // Both players have rolled, check for ties and reroll if needed
      const initiativeData = this.rollInitiativeWithReroll(game);
      return {
        success: true,
        gameId,
        ...initiativeData
      };
    }

    return {
      success: true,
      gameId,
      waiting: true,
      roll: player.initiativeRoll
    };
  }

  chooseTurnOrder(playerId, goFirst) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    
    if (!game || game.phase !== 'initiative') {
      return { success: false, error: 'Invalid game state' };
    }

    // Only the player who won the initiative roll chooses (never trust the client to say who that is)
    const [first, second] = game.players;
    if (!first || !second || first.initiativeRoll === undefined || second.initiativeRoll === undefined) {
      return { success: false, error: 'Initiative has not been rolled yet' };
    }
    const initiativeWinner = first.initiativeRoll > second.initiativeRoll ? first : second;
    if (initiativeWinner.id !== playerId) {
      return { success: false, error: 'Only the initiative winner chooses the turn order' };
    }

    const playerIndex = game.players.findIndex(p => p.id === playerId);
    const firstPlayerIndex = goFirst ? playerIndex : 1 - playerIndex;
    
    game.phase = 'battle';

    // Initialize battle state for all heroes - reset them to pristine state
    game.players.forEach((player, playerIndex) => {
      // Reset all heroes to original state before battle starts
      player.team = player.team.map(hero => this.resetHeroToOriginalState(hero));
      
      player.team.forEach((hero, heroIndex) => {
        hero.id = `${playerIndex}-${heroIndex}`;
        debugLog(` Initialized ${hero.name}: HP = ${hero.HP} -> currentHP = ${hero.currentHP} (reset for battle)`);
      });
      player.currentHeroIndex = 0;
      player.hasUsedAttack = false;
      player.hasUsedAbility = false;
      player.usedAbilities = [];
      // Initialize Monk's attack count properly - only for the current active hero
      const currentHero = player.team[player.currentHeroIndex];
      player.monkAttacksRemaining = currentHero && currentHero.name === 'Monk' ? 1 : 0;
    });

    // Initialize new turn system
    game.currentPlayerTurn = firstPlayerIndex; // Which player's turn it is
    game.playerHeroIndex = [0, 0]; // Which hero index for each player
    game.currentTurn = firstPlayerIndex; // For compatibility

    game.firstPlayerIndex = firstPlayerIndex;
    game.turnsTaken = firstPlayerIndex === 0 ? [1, 0] : [0, 1]; // turns started by each side, the one in progress included
    console.log('🎲 chooseTurnOrder - Initialized turn system: Player', firstPlayerIndex, 'goes first');

    // Apply passive effects from specials; battle-start buffs are counted fresh for this battle
    delete game.battleStartBuffs;
    this.applyPassiveEffects(game);

    // Apply first player disadvantage - disable first hero's ability
    this.applyFirstPlayerDisadvantage(game, firstPlayerIndex);

    // Process turn start effects for the first hero to go (important for heroes like Plague Spreader)
    const firstPlayer = game.players[firstPlayerIndex];
    const firstHero = firstPlayer.team[0];
    this.processTurnStartEffects(game, firstHero, firstPlayer);

    return {
      success: true,
      gameId,
      currentTurn: game.currentTurn,
      gameState: this.getFullGameState(game)
    };
  }

  applyPassiveEffects(game) {
    // Effects remember which hero they came from by id, so every hero needs one
    this.ensureHeroIds(game);
    
    // Clear existing passive buffs
    game.players.forEach(player => {
      player.team.forEach(hero => {
        hero.passiveBuffs = [];
        hero.modifiedAccuracy = hero.Accuracy;
        hero.modifiedBasicAttack = hero.BasicAttack;
        hero.modifiedDefense = hero.Defense !== undefined ? hero.Defense : hero.AC; // Reset Defense to base value
      });
    });

    // Battle-start buffs (Dark Pact) are worked out once, at battle start, and kept whatever happens to their source
    const isBattleStart = !game.battleStartBuffs;
    if (isBattleStart) {
      game.battleStartBuffs = [];
    } else {
      game.battleStartBuffs.forEach(({ targetId, buff }) => {
        const target = game.players.flatMap(player => player.team).find(hero => hero.id === targetId);
        if (target) target.passiveBuffs.push({ ...buff });
      });
    }

    // Apply passive effects from each hero's special abilities
    // Process in two passes: first regular buffs/debuffs, then Defense sharing effects
    
    // Pass 1: Apply regular stat modifiers and battle start buffs
    game.players.forEach(player => {
      player.team.forEach(sourceHero => {
        if (sourceHero.currentHP <= 0) return; // Dead heroes don't provide buffs (except permanent ones)
        
        // Handle Special being either an array or a single object
        const specials = specialsOf(sourceHero);
        
        specials.forEach(special => {
          if (!special || !special.effects) return; // Skip if no special or no effects
          
          debugLog(` Processing ${sourceHero.name}'s special: ${special.name} (category: ${special.category})`);
          
          special.effects.forEach(effect => {
            console.log(`  📝 Effect type: ${effect.type}, stat: ${effect.stat}, value: ${effect.value}, target: ${effect.target}`);
            
            if (effect.type === 'stat_modifier') {
              this.applyAuraEffect(game, sourceHero, special, effect);
            } else if (effect.type === 'apply_buff' && special.trigger === 'battle_start') {
              if (isBattleStart) this.applyBattleStartBuff(game, sourceHero, special, effect);
            } else if (effect.type === 'apply_buff' && effect.aura === true && effect.effect !== 'set_defense_to_self') {
              // Handle regular aura buffs (excluding Defense sharing)
              this.applyAuraEffect(game, sourceHero, special, effect);
            } else if (effect.type === 'apply_debuff' && effect.aura === true) {
              this.applyAuraDebuff(game, sourceHero, special, effect);
            }
          });
        });
      });
    });

    // Update display stats after first pass to ensure modifiedDefense values are calculated
    game.players.forEach(player => {
      player.team.forEach(hero => {
        this.updateHeroDisplayStats(hero);
      });
    });

    // Pass 2: Apply Defense sharing effects (these need to happen after all Defense modifiers are applied)
    game.players.forEach(player => {
      player.team.forEach(sourceHero => {
        if (sourceHero.currentHP <= 0) return; // Dead heroes don't provide buffs
        
        const specials = specialsOf(sourceHero);
        
        specials.forEach(special => {
          if (!special || !special.effects) return;
          
          special.effects.forEach(effect => {
            if (effect.type === 'apply_buff' && effect.aura === true && effect.effect === 'set_defense_to_self') {
              debugLog(` Processing Defense sharing: ${sourceHero.name}'s ${special.name}`);
              this.applyAuraEffect(game, sourceHero, special, effect);
            }
          });
        });
      });
    });

    // Add status-based buffs (like Beast Active, Totem Count)
    game.players.forEach(player => {
      player.team.forEach(hero => {
        if (hero.currentHP <= 0) return; // Skip dead heroes
        
        // Add Beast Active buff
        if (hero.name === 'Beast Tamer' && hero.statusEffects && hero.statusEffects.beast_active) {
          if (!hero.passiveBuffs) hero.passiveBuffs = [];
          hero.passiveBuffs.push({
            name: 'Beast Active',
            sourceName: 'Beast Tamer',
            description: 'Beast is summoned and ready to command',
            type: 'status'
          });
        }
        
        // Add Totem Count buff
        if (hero.name === 'Shaman' && hero.statusEffects && hero.statusEffects.totem_count > 0) {
          if (!hero.passiveBuffs) hero.passiveBuffs = [];
          const totemCount = hero.statusEffects.totem_count;
          hero.passiveBuffs.push({
            name: `Totems (${totemCount})`,
            sourceName: 'Shaman',
            description: `${totemCount} Totem${totemCount > 1 ? 's' : ''} summoned - next ability deals ${totemCount}D4 damage`,
            type: 'status',
            value: totemCount
          });
        }

        // Add Turret Count buff for Engineer (handled in processEngineerAbility now)
        // Keeping this for backward compatibility in case turrets exist without immediate buff
        if (hero.name === 'Engineer' && hero.statusEffects && hero.statusEffects.turret_count > 0) {
          if (!hero.passiveBuffs) hero.passiveBuffs = [];
          
          // Check if turret buff already exists (added by processEngineerAbility)
          const existingTurretBuff = hero.passiveBuffs.find(buff => buff.name && buff.name.startsWith('Turrets'));
          if (!existingTurretBuff) {
            const turretCount = hero.statusEffects.turret_count;
            hero.passiveBuffs.push({
              name: `Turrets (${turretCount})`,
              sourceName: 'Engineer',
              description: `${turretCount} Mechanical Turret${turretCount > 1 ? 's' : ''} active - deal${turretCount === 1 ? 's' : ''} 1D4 damage per turret at end of turn`,
              type: 'status',
              value: turretCount
            });
          }
        }
        
        // Add Arcane Shield available status for Wizard
        if (hero.name === 'Wizard' && hero.currentHP > 0 && isSpecialOn(hero)) {
          // Initialize Arcane Shield status if not already set
          if (!hero.statusEffects) hero.statusEffects = {};
          if (!hero.statusEffects.arcaneShieldUsed) {
            hero.statusEffects.arcaneShieldAvailable = true;
          }
        }
      });
    });

    // Update display strings for modified stats
    game.players.forEach(player => {
      player.team.forEach(hero => {
        this.updateHeroDisplayStats(hero);
      });
    });
  }

  applyAuraEffect(game, sourceHero, special, effect) {
    const targets = this.getTargetsForEffect(game, sourceHero, effect.target);
    
    debugLog(` ${sourceHero.name}'s ${special.name} aura affecting ${targets.length} targets: ${targets.map(t => t.name).join(', ')}`);
    
    targets.forEach(target => {
      // Handle special effect types
      if (effect.effect === 'set_defense_to_self') {
        // Dual Defender's Defense sharing - copy the Dual Defender's CURRENT Defense (including any buffs) to the ally
        if (!target.originalDefense && !target.sharedDefense) {
          target.originalDefense = target.Defense !== undefined ? target.Defense : target.AC; // Store original Defense for restoration when Dual Defender dies
        }
        // Use the Dual Defender's current modified Defense (includes buffs from other sources like Shaman)
        // ...minus any aura the ally also gets on its own (e.g. Reaper's Aura of Dread hits both), so it isn't applied twice
        const sameAura = (a, b) => a.sourceName === b.sourceName &&
          (a.sourceHeroId !== undefined ? a.sourceHeroId === b.sourceHeroId : a.sourceHero === b.sourceHero);
        const doubledAuras = (sourceHero.passiveBuffs || [])
          .filter(b => b.stat === 'Defense' && (target.passiveBuffs || []).some(t => t.stat === 'Defense' && sameAura(b, t)))
          .reduce((sum, b) => sum + b.value, 0);
        const sourceDefense = (sourceHero.modifiedDefense ?? sourceHero.Defense ?? sourceHero.AC) - doubledAuras;
        if (target.Defense !== undefined) {
          target.Defense = sourceDefense; // Set as new base Defense
        } else {
          target.AC = sourceDefense; // Fallback for legacy AC
        }
        target.modifiedDefense = sourceDefense; // Also update display (will be modified by other effects later)
        target.sharedDefense = {
          source: sourceHero.name,
          sourceId: sourceHero.id, // restoreSharedDefense matches by id: both teams can field a Dual Defender
          originalDefense: target.originalDefense,
          sharedValue: sourceDefense
        };
        
        // NOTE: Do NOT add a passive buff entry for defense sharing
        // The defense replacement is already handled in updateHeroDisplayStats by checking sharedDefense
        
        debugLog(` ${sourceHero.name}'s ${special.name}: ${target.name}'s base Defense changed from ${target.originalDefense} to ${sourceDefense} (copied from ${sourceHero.name}'s Defense)`);
        this.updateHeroDisplayStats(target);
      } else {
        // Regular aura buff
        if (!target.passiveBuffs) target.passiveBuffs = [];
        
        target.passiveBuffs.push({
          sourceHero: sourceHero.name,

          sourceHeroId: sourceHero.id,
          sourceName: special.name,
          stat: effect.stat,
          value: effect.value,
          permanent: false // Aura effects are not permanent
        });
        
        console.log(`  📈 Applied ${special.name} (+${effect.value} ${effect.stat}) to ${target.name}`);
      }
    });
  }

  applyBattleStartBuff(game, sourceHero, special, effect) {
    // Handle different target types for battle start buffs
    const targets = this.getTargetsForEffect(game, sourceHero, effect.target);

    if (targets.length > 0) {
      // Add comprehensive special log entry for battle start buff
      const battleStartLogEntry = this.createSpecialLogEntry(
        sourceHero, 
        special.name, 
        'activated at battle start', 
        null, // no attack roll for battle start buffs
        targets.map(target => ({
          type: 'apply_buff',
          target: target.name,
          effect: effect.effect,
          stat: effect.stat,
          value: effect.value,
          message: `grants ${effect.value > 0 ? '+' : ''}${effect.value} ${effect.stat || effect.effect} to ${target.name}`
        }))
      );
      
      if (!game.battleLog) game.battleLog = [];
      game.battleLog.push(battleStartLogEntry);
    }

    targets.forEach(target => {
      if (!target.passiveBuffs) target.passiveBuffs = [];
      
      const buff = {
        sourceHero: sourceHero.name,

        sourceHeroId: sourceHero.id,
        sourceName: special.name,
        stat: effect.effect === 'damage_modifier' ? 'damage' : effect.stat,
        value: effect.value,
        permanent: true // Battle start buffs are permanent
      };
      target.passiveBuffs.push(buff);
      // Kept so every later recount can add it back
      if (game.battleStartBuffs) game.battleStartBuffs.push({ targetId: target.id, buff: { ...buff } });
    });
  }

  applyAuraDebuff(game, sourceHero, special, effect) {
    const targets = this.getTargetsForEffect(game, sourceHero, effect.target);
    
    debugLog(` ${sourceHero.name}'s ${special.name} aura debuffing ${targets.length} targets: ${targets.map(t => t.name).join(', ')}`);
    
    targets.forEach(target => {
      if (!target.passiveBuffs) target.passiveBuffs = [];
      
      // Apply debuff as a negative buff
      target.passiveBuffs.push({
        sourceHero: sourceHero.name,

        sourceHeroId: sourceHero.id,
        sourceName: special.name,
        stat: (effect.effect === 'defense_modifier' || effect.effect === 'ac_modifier') ? 'Defense' : effect.stat,
        value: effect.value, // Should be negative for debuffs
        permanent: false // Aura debuffs are not permanent
      });
      
      console.log(`  💀 Applied ${special.name} debuff (${effect.value} ${effect.effect}) to ${target.name}`);
    });
  }

  applyFirstPlayerDisadvantage(game, firstPlayerIndex) {
    const firstPlayer = game.players[firstPlayerIndex];
    const firstHero = firstPlayer.team[0]; // First hero in the team (leftmost position)
    
    debugLog(` Applying First Pick Silence to ${firstHero.name} (first player's first hero)`);
    
    // Initialize status effects if they don't exist
    if (!firstHero.statusEffects) {
      firstHero.statusEffects = {};
    }
    
    // Apply the first pick silence debuff (using standard silence mechanism)
    firstHero.statusEffects.silenced = {
      active: true,
      duration: 1,
      source: "First Pick Disadvantage",
      description: "First Pick Silence",
      tooltip: "This hero's ability is disabled as a downside to starting first"
    };
    
    console.log(`✅ First Pick Silence applied to ${firstHero.name}`);
  }

  getTargetsForEffect(game, sourceHero, targetType) {
    const sourcePlayer = game.players.find(p => p.team.includes(sourceHero));
    if (!sourcePlayer) return [];

    switch (targetType) {
      case 'all_allies':
        // All allies includes the caster themselves
        return sourcePlayer.team;
      case 'other_allies':
        // Other allies excludes the caster
        return sourcePlayer.team.filter(h => h !== sourceHero);
      case 'adjacent_allies':
        // Find adjacent allies (heroes positioned next to the source hero)
        const sourceIndex = sourcePlayer.team.findIndex(h => h === sourceHero);
        const adjacentAllies = [];
        
        debugLog(` ${sourceHero.name} at position ${sourceIndex} looking for adjacent allies`);
        
        // Left adjacent ally
        if (sourceIndex > 0) {
          const leftAlly = sourcePlayer.team[sourceIndex - 1];
          adjacentAllies.push(leftAlly);
          console.log(`  ⬅️ Left ally: ${leftAlly.name} at position ${sourceIndex - 1}`);
        }
        
        // Right adjacent ally
        if (sourceIndex < sourcePlayer.team.length - 1) {
          const rightAlly = sourcePlayer.team[sourceIndex + 1];
          adjacentAllies.push(rightAlly);
          console.log(`  ➡️ Right ally: ${rightAlly.name} at position ${sourceIndex + 1}`);
        }
        
        debugLog(` ${sourceHero.name} will buff ${adjacentAllies.length} adjacent allies: ${adjacentAllies.map(a => a.name).join(', ')}`);
        
        return adjacentAllies;
      case 'ally_right':
        // Find the ally to the right of the source hero
        const sourceIndexRight = sourcePlayer.team.findIndex(h => h === sourceHero);
        if (sourceIndexRight < sourcePlayer.team.length - 1) {
          const rightAlly = sourcePlayer.team[sourceIndexRight + 1];
          debugLog(` ${sourceHero.name}'s right ally: ${rightAlly.name}`);
          return [rightAlly];
        }
        return [];
      case 'lowest_health_enemy':
        // Find enemy with lowest current HP
        const opposingPlayer = game.players.find(p => !p.team.includes(sourceHero));
        if (!opposingPlayer) return [];
        const aliveEnemies = opposingPlayer.team.filter(h => h.currentHP > 0);
        if (aliveEnemies.length === 0) return [];
        const lowestHealthEnemy = aliveEnemies.reduce((lowest, current) => {
          return current.currentHP < lowest.currentHP ? current : lowest;
        });
        debugLog(` Lowest health enemy: ${lowestHealthEnemy.name} (${lowestHealthEnemy.currentHP} HP)`);
        return [lowestHealthEnemy];
      case 'lowest_health_ally': {
        // The hurt ally with the fewest HP, the source included
        const hurtAlly = this.pickHurtAllyWithFewestHP(sourcePlayer.team);
        return hurtAlly ? [hurtAlly] : [];
      }
      case 'all_enemies':
        // All enemies on the opposing team
        const opposingPlayerAll = game.players.find(p => !p.team.includes(sourceHero));
        return opposingPlayerAll ? opposingPlayerAll.team : [];
      case 'self':
        return [sourceHero];
      default:
        return [];
    }
  }

  updateHeroDisplayStats(hero) {
    // Reset to base values first
    hero.modifiedAccuracy = hero.Accuracy;
    hero.modifiedBasicAttack = hero.BasicAttack;
    
    // For Defense, handle shared defense correctly
    if (hero.sharedDefense) {
      // Hero has shared defense - use the shared value as the base, not the original
      hero.modifiedDefense = hero.sharedDefense.sharedValue;
    } else {
      // Normal case - use the hero's own Defense
      hero.modifiedDefense = hero.Defense !== undefined ? hero.Defense : hero.AC;
    }

    // Apply permanent stat modifiers first (like Dragon Rider's Dismount)
    if (hero.permanentBuffs) {
      Object.values(hero.permanentBuffs).forEach(buffArray => {
        if (Array.isArray(buffArray)) {
          buffArray.forEach(buff => {
            if (buff.stat === 'Defense') {
              hero.modifiedDefense += buff.value; // buff.value should be negative for debuffs
              debugLog(` ${hero.name} permanent Defense: ${hero.Defense !== undefined ? hero.Defense : hero.AC} → ${hero.modifiedDefense} (${buff.source}: ${buff.value})`);
            }
          });
        }
      });
    }

    // Apply Defense stat modifiers (debuffs like Ranger's Piercing Shot)
    if (hero.statusEffects?.statModifiers?.Defense) {
      hero.modifiedDefense = hero.modifiedDefense + hero.statusEffects.statModifiers.Defense;
      debugLog(` ${hero.name} Defense: ${hero.modifiedDefense - hero.statusEffects.statModifiers.Defense} → ${hero.modifiedDefense} (debuff: ${hero.statusEffects.statModifiers.Defense})`);
    } else if (hero.statusEffects?.statModifiers?.AC) {
      hero.modifiedDefense = hero.modifiedDefense + hero.statusEffects.statModifiers.AC;
      debugLog(` ${hero.name} Defense: ${hero.modifiedDefense - hero.statusEffects.statModifiers.AC} → ${hero.modifiedDefense} (legacy AC debuff: ${hero.statusEffects.statModifiers.AC})`);
    }

    // Update Defense display for scaling buffs (Champion's Last Stand)
    if (hero.scalingBuffs && hero.scalingBuffs.defense) {
      hero.modifiedDefense = hero.modifiedDefense + hero.scalingBuffs.defense;
      debugLog(` ${hero.name} Defense scaling: ${hero.modifiedDefense - hero.scalingBuffs.defense} → ${hero.modifiedDefense} (scaling: +${hero.scalingBuffs.defense})`);
    } else if (hero.scalingBuffs && hero.scalingBuffs.defense) {
      hero.modifiedDefense = hero.modifiedDefense + hero.scalingBuffs.defense;
      debugLog(` ${hero.name} Defense scaling: ${hero.modifiedDefense - hero.scalingBuffs.defense} → ${hero.modifiedDefense} (scaling: +${hero.scalingBuffs.defense})`);
    }

    // Apply Wind Wall Defense bonus (Elementalist's special)
    if (hero.statusEffects?.windWallAC && hero.statusEffects.windWallAC.bonus > 0) {
      const windWallBonus = hero.statusEffects.windWallAC.bonus;
      hero.modifiedDefense += windWallBonus;
      debugLog(` ${hero.name} Defense from Wind Wall: ${hero.modifiedDefense - windWallBonus} → ${hero.modifiedDefense} (Wind Wall: +${windWallBonus})`);
    }

    // Update damage display for scaling buffs (Champion's Last Stand and Hoarder's Collect Weapons)
    // Parse and combine ALL dice properly
    const diceGroups = {};
    
    // Start by parsing the base attack dice
    const baseAttackString = hero.BasicAttack;
    if (baseAttackString && baseAttackString !== '—' && baseAttackString !== '-') {
      // Parse base attack - handle multiple dice groups like "1D6+1D4"
      const diceMatches = baseAttackString.matchAll(/(\d+)D(\d+)/gi);
      for (const match of diceMatches) {
        const count = parseInt(match[1]);
        const sides = match[2];
        if (!diceGroups[sides]) {
          diceGroups[sides] = 0;
        }
        diceGroups[sides] += count;
      }
    }
    
    // Add Champion's Last Stand scaling damage
    if (hero.scalingBuffs && hero.scalingBuffs.damage) {
      const scalingDamageBonus = hero.scalingBuffs.damage;
      if (!diceGroups['6']) {
        diceGroups['6'] = 0;
      }
      diceGroups['6'] += scalingDamageBonus;
      debugLog(` ${hero.name} gained +${scalingDamageBonus}D6 from Last Stand`);
    }
    
    // Add Hoarder's collected dice
    if (hero.scalingBuffs && hero.scalingBuffs.collectedDice && hero.scalingBuffs.collectedDice.length > 0) {
      hero.scalingBuffs.collectedDice.forEach(collected => {
        const dice = collected.dice;
        // Parse each collected dice string - handle multiple dice groups
        const diceMatches = dice.matchAll(/(\d+)D(\d+)/gi);
        for (const match of diceMatches) {
          const count = parseInt(match[1]);
          const sides = match[2];
          if (!diceGroups[sides]) {
            diceGroups[sides] = 0;
          }
          diceGroups[sides] += count;
        }
      });
      debugLog(` ${hero.name} collected weapons: ${hero.scalingBuffs.collectedDice.length} sets of dice from fallen heroes`);
    }
    
    // Build the final grouped dice string
    if (Object.keys(diceGroups).length > 0) {
      const groupedDiceStrings = Object.keys(diceGroups)
        .sort((a, b) => parseInt(a) - parseInt(b)) // Sort by die size
        .map(sides => `${diceGroups[sides]}D${sides}`);
      
      hero.modifiedBasicAttack = groupedDiceStrings.join(' +');
      debugLog(` ${hero.name} total damage: ${hero.BasicAttack} → ${hero.modifiedBasicAttack}`);
    }

    // Apply Defense buffs/debuffs from passive effects (like Reaper's Aura of Dread)
    const defenseBuffs = hero.passiveBuffs?.filter(b => b.stat === 'Defense') || [];
    if (defenseBuffs.length > 0) {
      const totalDefenseModifier = defenseBuffs.reduce((sum, buff) => sum + buff.value, 0);
      hero.modifiedDefense += totalDefenseModifier;
      
      if (totalDefenseModifier < 0) {
        debugLog(` ${hero.name} Defense debuffed: ${hero.modifiedDefense - totalDefenseModifier} → ${hero.modifiedDefense} (debuffs: ${defenseBuffs.map(b => `${b.value} from ${b.sourceName}`).join(', ')})`);
      } else {
        debugLog(` ${hero.name} Defense buffed: ${hero.modifiedDefense - totalDefenseModifier} → ${hero.modifiedDefense} (buffs: ${defenseBuffs.map(b => `+${b.value} from ${b.sourceName}`).join(', ')})`);
      }
    }

    // Accuracy gained for the battle (Planar's Plane Walker); Bless and the like add on top below
    const ownAccuracy = parseInt(String(hero.Accuracy).replace('+', ''), 10) + (hero.scalingBuffs?.accuracy || 0);
    if (hero.scalingBuffs?.accuracy) hero.modifiedAccuracy = `+${ownAccuracy}`;

    // If no other buffs, return early after Defense processing
    if (!hero.passiveBuffs || hero.passiveBuffs.length === 0) return;

    // Update accuracy display
    const accuracyBuffs = hero.passiveBuffs.filter(b => b.stat === 'accuracy');
    if (accuracyBuffs.length > 0) {
      const totalAccuracyBonus = accuracyBuffs.reduce((sum, buff) => sum + buff.value, 0);
      hero.modifiedAccuracy = `+${ownAccuracy + totalAccuracyBonus}`;
      debugLog(` ${hero.name} accuracy: ${hero.Accuracy} → ${hero.modifiedAccuracy} (buffs: ${accuracyBuffs.map(b => `+${b.value} from ${b.sourceName}`).join(', ')})`);
    }

    // Update damage display; build on the dice string computed above so scaling and collected dice aren't lost
    const damageBuffs = hero.passiveBuffs.filter(b => b.stat === 'damage');
    // Heroes with no basic attack (Assassin, Agent, Pixie...) have nothing for a damage bonus to add to
    const hasBasicAttack = /\d/.test(hero.modifiedBasicAttack || '');
    if (damageBuffs.length > 0 && hasBasicAttack) {
      const totalDamageBonus = damageBuffs.reduce((sum, buff) => sum + buff.value, 0);
      hero.modifiedBasicAttack = `${hero.modifiedBasicAttack} +${totalDamageBonus}`;
      debugLog(` ${hero.name} damage: ${hero.BasicAttack} → ${hero.modifiedBasicAttack} (buffs: ${damageBuffs.map(b => `+${b.value} from ${b.sourceName}`).join(', ')})`);
    }
  }

  // Check if an attack should have advantage/disadvantage based on hero abilities and status effects
  hasAdvantageDisadvantage(attacker, target = null, isAbility = false, game = null, excludeAdvantageFrom = null) {
    let advantageCount = 0;
    let disadvantageCount = 0;
    const advantageReasons = [];
    const disadvantageReasons = [];

    // Handle Special being either an array or a single object
    const specials = specialsOf(attacker);
    
    specials.forEach(special => {
      if (!special || !special.effects) return;
      
      // Skip conditional effects - they should only be processed in the conditional section
      if (special.condition) return;
      
      special.effects.forEach(effect => {
        // Persistent advantage (like Ranger's Eagle Eye)
        if (effect.type === 'grant_advantage') {
          // Skip effects that target others (like Timekeeper's Haste which targets adjacent_allies)
          if (effect.target && effect.target !== 'self' && effect.target !== 'self_only') {
            return;
          }
          // Check if this effect is restricted to attacks only
          if (effect.scope === 'attacks_only' && isAbility) {
            // This advantage only applies to attacks, not abilities
            return;
          }
          // Check if this effect is restricted to abilities only
          if (effect.scope === 'abilities_only' && !isAbility) {
            // This advantage only applies to abilities, not attacks
            return;
          }
          advantageCount++;
          advantageReasons.push(`${special.name} (persistent)`);
        }
        
        // Persistent disadvantage
        if (effect.type === 'grant_disadvantage') {
          // Skip effects that target others
          if (effect.target && effect.target !== 'self' && effect.target !== 'self_only') {
            return;
          }
          // Check if this effect is restricted to attacks only
          if (effect.scope === 'attacks_only' && isAbility) {
            // This disadvantage only applies to attacks, not abilities
            return;
          }
          // Check if this effect is restricted to abilities only
          if (effect.scope === 'abilities_only' && !isAbility) {
            // This disadvantage only applies to abilities, not attacks
            return;
          }
          disadvantageCount++;
          disadvantageReasons.push(`${special.name} (persistent)`);
        }
      });
    });

    // Conditional advantage based on hero state
    specials.forEach(special => {
      if (!special || !special.condition) return;
      
      // Fighter's Desperate Blows: Below 10 HP, ONLY attacks have advantage (not abilities)
      if (special.condition === 'self_hp_lt_10' && attacker.currentHP < 10) {
        special.effects.forEach(effect => {
          if (effect.type === 'grant_advantage') {
            // Check if this effect is restricted to attacks only
            if (effect.scope === 'attacks_only' && isAbility) {
              // This advantage only applies to attacks, not abilities
              return;
            }
            advantageCount++;
            advantageReasons.push(`${special.name} (low HP)`);
          }
          if (effect.type === 'grant_disadvantage') {
            // Check if this effect is restricted to attacks only
            if (effect.scope === 'attacks_only' && isAbility) {
              // This disadvantage only applies to attacks, not abilities
              return;
            }
            disadvantageCount++;
            disadvantageReasons.push(`${special.name} (low HP)`);
          }
        });
      }
      
      // Piercer's Armor Breaker: Against high Defense targets, gain advantage
      if ((special.condition === 'target_defense_gte_9' && target && calculateEffectiveDefense(target) >= 9) ||
          (special.condition === 'target_defense_gt_8' && target && calculateEffectiveDefense(target) > 8)) {
        special.effects.forEach(effect => {
          if (effect.type === 'grant_advantage') {
            advantageCount++;
            advantageReasons.push(`${special.name} (high AC target)`);
          }
          if (effect.type === 'grant_disadvantage') {
            disadvantageCount++;
            disadvantageReasons.push(`${special.name} (high AC target)`);
          }
        });
      }

      // Crusher's Crush the Weak: advantage against low Defense targets (the Defense they have right now)
      if (special.condition === 'target_defense_lt_7' && target && calculateEffectiveDefense(target) < 7) {
        special.effects.forEach(effect => {
          if (effect.type === 'grant_advantage') {
            advantageCount++;
            advantageReasons.push(`${special.name} (low Defense target)`);
          }
        });
      }
    });

    // Beast Tamer's Pack Tactics: Basic attacks (not abilities) have advantage while the beast is summoned
    if (!isAbility && attacker.name === 'Beast Tamer' && isSpecialOn(attacker) && attacker.statusEffects && attacker.statusEffects.beast_active) {
      advantageCount++;
      advantageReasons.push('Pack Tactics (beast active)');
    }

    // Check for temporary advantage from status effects (like Cleric's Guiding Bolt)
    if (target && target.statusEffects && target.statusEffects.grantAdvantage) {
      advantageCount++;
      advantageReasons.push(`Guiding Bolt effect (from ${target.statusEffects.grantAdvantage.source})`);
    }

    // Silencer's Anti-Magic Field: Enemies attacking Silencer have disadvantage on their ability rolls
    if (isAbility && target && target.name === 'Silencer' && target.currentHP > 0 && isSpecialOn(target) && game) {
      // Check if attacker is an enemy of this Silencer (compare the heroes' actual owners, not names:
      // both players may have a Silencer)
      const silencerPlayer = this.getOwnerForRules(game, target);
      const attackerPlayer = this.getOwnerForRules(game, attacker);
      
      debugLog(` Anti-Magic Field check: ${attacker.name} → ${target.name}`);
      debugLog(` Silencer player: ${silencerPlayer?.id}, Attacker player: ${attackerPlayer?.id}`);
      debugLog(` Same player? ${silencerPlayer === attackerPlayer}`);
      
      if (silencerPlayer && attackerPlayer && silencerPlayer !== attackerPlayer) {
        const silencerSpecial = specialsOf(target);
        for (const special of silencerSpecial) {
          if (special && special.name === 'Anti-Magic Field') {
            debugLog(` Anti-Magic Field activated: ${attacker.name} has disadvantage against ${target.name}`);
            disadvantageCount++;
            disadvantageReasons.push(`${target.name}'s Anti-Magic Field (enemy ability targeted at Silencer)`);
            break;
          }
        }
      } else {
        debugLog(` Anti-Magic Field NOT activated: Same player or missing player data`);
      }
    }

    // Check for advantage from adjacent allies with team auras (like Timekeeper's Haste)
    if (game) {
      // Where it stands: a controlled hero stands in Hacker's slot, among Hacker's team (C7)
      const attackerPlayer = this.getOwnerForRules(game, attacker);
      if (attackerPlayer) {
        const standing = this.standingTeam(game, game.players.indexOf(attackerPlayer));
        const attackerIndex = standing.indexOf(attacker);
        
        // Check adjacent allies (left and right)
        const adjacentIndices = [attackerIndex - 1, attackerIndex + 1];
        adjacentIndices.forEach(index => {
          if (index >= 0 && index < standing.length) {
            const adjacentAlly = standing[index];
            if (adjacentAlly && adjacentAlly.currentHP > 0) {
              // Skip if this ally is explicitly excluded from granting advantage
              if (excludeAdvantageFrom && adjacentAlly.name === excludeAdvantageFrom.name) {
                return;
              }
              
              // Check if adjacent ally has team aura that grants advantage
              const allySpecials = specialsOf(adjacentAlly);
              allySpecials.forEach(special => {
                if (special && special.category === 'team_aura' && special.effects) {
                  special.effects.forEach(effect => {
                    if (effect.type === 'grant_advantage' && effect.target === 'adjacent_allies') {
                      // Check if this effect is restricted to abilities only
                      if (effect.scope === 'abilities_only' && !isAbility) {
                        return;
                      }
                      advantageCount++;
                      advantageReasons.push(`${adjacentAlly.name}'s ${special.name} (adjacent ally)`);
                    }
                    if (effect.type === 'grant_disadvantage' && effect.target === 'adjacent_allies') {
                      // Check if this effect is restricted to abilities only
                      if (effect.scope === 'abilities_only' && !isAbility) {
                        return;
                      }
                      disadvantageCount++;
                      disadvantageReasons.push(`${adjacentAlly.name}'s ${special.name} (adjacent ally)`);
                    }
                  });
                }
              });
            }
          }
        });
      }
    }

    // Cavalier's Ride Down: All attacks (not abilities) against debuffed enemies have advantage
    if (!isAbility && target && target.statusEffects && target.statusEffects.rideDownDebuff) {
      advantageCount++;
      advantageReasons.push(`Cavalier's Ride Down (target debuffed)`);
    }

    // Calculate net advantage/disadvantage
    const netAdvantage = advantageCount - disadvantageCount;
    rollNote.why = null;
    rollNote.reasons = [];
    
    if (netAdvantage > 0) {
      debugLog(` ${attacker.name} has advantage: ${advantageReasons.join(', ')} (${advantageCount} sources)`);
      if (disadvantageCount > 0) {
        debugLog(` Disadvantage sources cancelled: ${disadvantageReasons.join(', ')} (${disadvantageCount} sources)`);
      }
      rollNote.why = reasonName(advantageReasons);
      rollNote.reasons = reasonList(advantageReasons);
      return { advantage: true, disadvantage: false, advantageReasons, disadvantageReasons };
    } else if (netAdvantage < 0) {
      debugLog(` ${attacker.name} has disadvantage: ${disadvantageReasons.join(', ')} (${disadvantageCount} sources)`);
      if (advantageCount > 0) {
        debugLog(` Advantage sources cancelled: ${advantageReasons.join(', ')} (${advantageCount} sources)`);
      }
      rollNote.why = reasonName(disadvantageReasons);
      rollNote.reasons = reasonList(disadvantageReasons);
      return { advantage: false, disadvantage: true, advantageReasons, disadvantageReasons };
    } else if (advantageCount > 0 && disadvantageCount > 0) {
      debugLog(` ${attacker.name} has equal advantage and disadvantage - they cancel out (${advantageCount} vs ${disadvantageCount})`);
      return { advantage: false, disadvantage: false, advantageReasons, disadvantageReasons };
    }

    return { advantage: false, disadvantage: false, advantageReasons, disadvantageReasons };
  }

  // Backward compatibility method
  hasAdvantage(attacker, target = null, isAbility = false, game = null, excludeAdvantageFrom = null) {
    const result = this.hasAdvantageDisadvantage(attacker, target, isAbility, game, excludeAdvantageFrom);
    return result.advantage;
  }

  // Check if an attack/ability should have disadvantage
  hasDisadvantage(attacker, target = null, isAbility = false, game = null, excludeAdvantageFrom = null) {
    const result = this.hasAdvantageDisadvantage(attacker, target, isAbility, game, excludeAdvantageFrom);
    return result.disadvantage;
  }

  // Consume advantage effects after an attack
  consumeAdvantageEffects(attacker, target) {
    if (target && target.statusEffects && target.statusEffects.grantAdvantage) {
      const effect = target.statusEffects.grantAdvantage;
      if (effect.duration_unit === 'attack' || effect.duration_unit === 'any_roll') {
        debugLog(` Consuming advantage effect on ${target.name} (from ${effect.source})`);
        delete target.statusEffects.grantAdvantage;
      }
    }
  }

  // Method to reapply passive effects when a hero dies (to remove non-permanent buffs)
  // blame: the hero behind a kill that credits nobody (Bomber's Explosion, Plague Spreader's Aura of Death).
  // Only System Failure reads it (rule 17); every other rule keeps reading killer.
  updatePassiveEffectsOnDeath(game, deadHero, killer = null, deathCause = 'damage', blame = null) {
    debugLog(` ${deadHero.name} died, checking for death triggers and buffs to remove...`);
    
    // Safety check: Only process if the hero is actually dead and hasn't been processed yet
    if (deadHero.currentHP > 0) {
      console.log(`⚠️ ${deadHero.name} is not dead (${deadHero.currentHP} HP), skipping death processing`);
      return;
    }
    
    // Prevent processing the same death multiple times
    if (deadHero.deathProcessed) {
      console.log(`⚠️ ${deadHero.name}'s death already processed, skipping`);
      return;
    }
    deadHero.deathProcessed = true;
    
    // Check for Angel's Resurrection FIRST - before any death processing
    // Don't resurrect Angel itself (a hero killed by Health Link can be revived: David, 2026-12-17)
    if (deadHero.name !== 'Angel') {
      const wasResurrected = this.processAngelResurrection(game, deadHero, killer);
      if (wasResurrected) {
        debugLog(` ${deadHero.name} was resurrected by Angel - aborting death processing`);
        deadHero.deathProcessed = false; // Reset flag since hero was resurrected
        return; // Hero was resurrected, don't process death
      }
    }
    
    // Reset totem count if Shaman dies
    if (deadHero.name === 'Shaman' && deadHero.statusEffects && deadHero.statusEffects.totem_count > 0) {
      console.log(`🏺 ${deadHero.name} died - all ${deadHero.statusEffects.totem_count} totems are destroyed`);
      deadHero.statusEffects.totem_count = 0;
    }

    // Reset turret count if Engineer dies
    if (deadHero.name === 'Engineer' && deadHero.statusEffects && deadHero.statusEffects.turret_count > 0) {
      console.log(`🔧 ${deadHero.name} died - all ${deadHero.statusEffects.turret_count} turrets are destroyed`);
      deadHero.statusEffects.turret_count = 0;
    }
    
    // Check for death trigger effects (like Bomber's Self Destruct, Hacker's System Failure).
    // They run before the Last Stand and Hoarder loops below: a Hoarder that kills Hacker loses Collect Weapons
    // before it would collect Hacker's dice.
    if (isSpecialOn(deadHero) && deathCause !== 'poison') {
      const specials = specialsOf(deadHero);
      
      for (const special of specials) {
        if (special.trigger === 'on_death') {
          // Who the special answers. Explosion needs a real killer (a kill it made itself credits nobody, so it
          // can't chain). System Failure also takes the blamed hero of Explosion or Aura of Death (rule 17).
          const takesSpecial = (special.effects || []).some(effect => effect.type === 'disable_special' && effect.target === 'killer');
          const culprit = takesSpecial ? (killer || blame) : killer;
          if (!culprit) continue;
          // Nothing to take: the culprit is Hacker itself, or its special is already off
          if (takesSpecial && (culprit === deadHero || !isSpecialOn(culprit))) continue;

          debugLog(` ${deadHero.name}'s ${special.name} activated on death!`);
          const deadOwner = this.getOwner(game, deadHero);
          if (deadOwner) noteSound(game, { type: 'trigger', hero: deadHero, playerId: deadOwner.id, special: special.name });
          
          for (const effect of special.effects) {
            if (effect.type === 'damage' && effect.target === 'killer') {
              // Deal damage to the killer
              const { rollDiceString } = require('./utils');
              const damageRoll = rollDiceString(effect.value);
              const actualDamage = Math.max(0, damageRoll.total || 0);
              
              debugLog(` ${special.name}: ${deadHero.name} deals ${actualDamage} damage to ${killer.name} from beyond the grave!`);
              
              // Negation, HP loss, Vanish, Poison Aura and death all happen in dealDamage.
              // A kill by the explosion credits nobody, so it can't chain into another explosion.
              // System Failure still blames the Bomber (blame, rule 17)
              const explosion = this.dealDamage(game, killer, actualDamage, deadHero, { source: special.name, killer: null, cause: 'retaliation', blame: deadHero });
              if (explosion.died) {
                // Mark that this death was from Bomber explosion (so we don't auto-advance turn)
                killer.diedFromBomberExplosion = true;
              }
              
              // Create simple comprehensive entry for death trigger
              const deathTriggerLogEntry = {
                type: 'special_damage',
                caster: deadHero.name,
                specialName: special.name,
                target: killer.name,
                message: `${deadHero.name}'s ${special.name} deals ${actualDamage} damage to ${killer.name}`,
                hit: true,
                damage: actualDamage,
                damageRoll: damageRoll.rolls,
                damageSides: damageRoll.sides,
                isSpecial: true
              };
              
              // Add battle log entry for death trigger special
              if (!game.deathTriggerEffects) {
                game.deathTriggerEffects = [];
              }
              game.deathTriggerEffects.push(deathTriggerLogEntry);
              
              // Also add to main battle log for persistence
              if (!game.battleLog) {
                game.battleLog = [];
              }
              game.battleLog.push(deathTriggerLogEntry);
            } else if (effect.type === 'disable_special' && effect.target === 'killer') {
              // Hacker's System Failure: the killer loses its special for the rest of the battle
              const loss = this.loseSpecial(game, culprit, deadHero);
              if (loss.lost) {
                if (!game.deathTriggerEffects) {
                  game.deathTriggerEffects = [];
                }
                game.deathTriggerEffects.push({ type: 'system_failure', hacker: deadHero, killer: culprit, special: loss.special });
              }
            }
          }
        }
      }
    }
    
    // Find which team the dead hero was on
    let deadHeroTeam = null;
    game.players.forEach(player => {
      if (player.team.includes(deadHero)) {
        deadHeroTeam = player.team;
      }
    });

    if (deadHeroTeam) {
      // Medic's Last Rites: an ally fell, so Medic and every other living ally heal
      this.processLastRites(game, deadHero, deadHeroTeam);

      // Check for Champion's Last Stand scaling
      deadHeroTeam.forEach(hero => {
        if (hero.currentHP > 0 && isSpecialOn(hero) && hero.name !== deadHero.name) {
          const specials = specialsOf(hero);
          const lastStandSpecial = specials.find(special => 
            special.name === 'Last Stand' && special.scale_with === 'fallen_allies'
          );
          
          if (lastStandSpecial) {
            // Count fallen allies (excluding the champion itself)
            const fallenAllies = deadHeroTeam.filter(ally => ally.currentHP <= 0 && ally !== hero).length;
            
            debugLog(` ${hero.name}'s Last Stand: ${fallenAllies} fallen allies`);
            
            // Initialize scaling buffs if not present
            if (!hero.scalingBuffs) {
              hero.scalingBuffs = {};
            }
            
            // Apply scaling buffs based on fallen allies
            for (const effect of lastStandSpecial.effects) {
              if (effect.type === 'stat_modifier' && effect.stat === 'Defense') {
                const defenseBonus = effect.value_per_stack * fallenAllies;
                hero.scalingBuffs.defense = defenseBonus;
                console.log(`  🛡️ ${hero.name} gains +${defenseBonus} Defense from Last Stand`);
              } else if (effect.type === 'damage_modifier') {
                const damageBonus = fallenAllies; // Each fallen ally adds 1D6
                hero.scalingBuffs.damage = damageBonus;
                console.log(`  ⚔️ ${hero.name} gains +${damageBonus}D6 damage from Last Stand`);
              }
            }
            
            // Update hero's display stats to show the new damage
            this.updateHeroDisplayStats(hero);
          }
        }
      });
      
      // Check for Hoarder's Collect Weapons - copy attack dice from any fallen hero (not just allies)
      debugLog(` Checking for Hoarder in same team as ${deadHero.name}...`);
      deadHeroTeam.forEach(hero => {
        console.log(`  🔍 Checking ${hero.name}: alive=${hero.currentHP > 0}, isHoarder=${hero.name === 'Hoarder'}`);
        if (hero.currentHP > 0 && hero.name === 'Hoarder' && isSpecialOn(hero)) {
          const specials = specialsOf(hero);
          const collectWeaponsSpecial = specials.find(special => 
            special.name === 'Collect Weapons' && special.trigger === 'on_any_death'
          );
          
          console.log(`  🔍 Hoarder found! Has Collect Weapons special: ${!!collectWeaponsSpecial}`);
          
          if (collectWeaponsSpecial && hero !== deadHero) {
            // Skip heroes without basic attacks (like Assassin with '—')
            if (!deadHero.BasicAttack || deadHero.BasicAttack === '—' || deadHero.BasicAttack === '-') {
              debugLog(` ${hero.name}'s Collect Weapons: ${deadHero.name} has no basic attack to collect`);
              return;
            }
            
            debugLog(` ${hero.name}'s Collect Weapons: ${deadHero.name} has fallen!`);
            
            // Initialize scaling buffs if not present
            if (!hero.scalingBuffs) {
              hero.scalingBuffs = {};
            }
            if (!hero.scalingBuffs.collectedDice) {
              hero.scalingBuffs.collectedDice = [];
            }
            
            // Get the dead hero's current attack dice (including any buffs like Champion's stacks)
            let attackDice = deadHero.BasicAttack;
            
            // If the dead hero has scaling damage buffs (like Champion with Last Stand), include them
            if (deadHero.scalingBuffs && deadHero.scalingBuffs.damage) {
              const bonusDice = deadHero.scalingBuffs.damage;
              console.log(`  💎 ${deadHero.name} had +${bonusDice}D6 from scaling buffs - Hoarder copies all dice!`);
              // Add the bonus dice to the base attack
              attackDice = `${attackDice}+${bonusDice}D6`;
            }
            
            // Store the collected dice
            hero.scalingBuffs.collectedDice.push({
              from: deadHero.name,
              dice: attackDice,
              timestamp: Date.now()
            });
            
            console.log(`  ⚔️ ${hero.name} collects ${attackDice} from ${deadHero.name}! Total collected: ${hero.scalingBuffs.collectedDice.length}`);
            console.log(`  📋 Current collected dice:`, hero.scalingBuffs.collectedDice.map(c => `${c.dice} from ${c.from}`).join(', '));
            
            // Update hero's display stats to show the new damage
            this.updateHeroDisplayStats(hero);
          }
        }
      });
    }
    
    // Also check opponent's team for Hoarder (cross-team collection)
    debugLog(` Checking for Hoarder in opponent's team for ${deadHero.name}'s death...`);
    game.players.forEach(player => {
      player.team.forEach(hero => {
        if (hero.currentHP > 0 && hero.name === 'Hoarder') {
          console.log(`  🔍 Found Hoarder in opponent team, checking if should collect from ${deadHero.name}...`);
          console.log(`    - Hoarder !== deadHero: ${hero !== deadHero}`);
          console.log(`    - Not in same team: ${!deadHeroTeam.includes(hero)}`);
        }
        if (hero.currentHP > 0 && hero.name === 'Hoarder' && isSpecialOn(hero)) {
          const specials = specialsOf(hero);
          const collectWeaponsSpecial = specials.find(special => 
            special.name === 'Collect Weapons' && special.trigger === 'on_any_death'
          );
          
          if (collectWeaponsSpecial && hero !== deadHero && !deadHeroTeam.includes(hero)) {
            // Skip heroes without basic attacks (like Assassin with '—')
            if (!deadHero.BasicAttack || deadHero.BasicAttack === '—' || deadHero.BasicAttack === '-') {
              debugLog(` ${hero.name}'s Collect Weapons: Enemy ${deadHero.name} has no basic attack to collect`);
              return;
            }
            
            debugLog(` ${hero.name}'s Collect Weapons: Enemy ${deadHero.name} has fallen!`);
            
            // Initialize scaling buffs if not present
            if (!hero.scalingBuffs) {
              hero.scalingBuffs = {};
            }
            if (!hero.scalingBuffs.collectedDice) {
              hero.scalingBuffs.collectedDice = [];
            }
            
            // Get the dead hero's current attack dice (including any buffs like Champion's stacks)
            let attackDice = deadHero.BasicAttack;
            
            // If the dead hero has scaling damage buffs (like Champion with Last Stand), include them
            if (deadHero.scalingBuffs && deadHero.scalingBuffs.damage) {
              const bonusDice = deadHero.scalingBuffs.damage;
              console.log(`  💎 ${deadHero.name} had +${bonusDice}D6 from scaling buffs - Hoarder copies all dice!`);
              // Add the bonus dice to the base attack
              attackDice = `${attackDice}+${bonusDice}D6`;
            }
            
            // Store the collected dice
            hero.scalingBuffs.collectedDice.push({
              from: deadHero.name,
              dice: attackDice,
              timestamp: Date.now()
            });
            
            console.log(`  ⚔️ ${hero.name} collects ${attackDice} from ${deadHero.name}! Total collected: ${hero.scalingBuffs.collectedDice.length}`);
            
            // Update hero's display stats to show the new damage
            this.updateHeroDisplayStats(hero);
          }
        }
      });
    });
    
    // Drop taunts the dead hero has queued but not yet applied
    if (game.pendingTaunts?.length) {
      game.pendingTaunts = game.pendingTaunts.filter(pendingTaunt => pendingTaunt.appliedById !== deadHero.id);
    }

    // Debuffs that last until the dead hero's next turn (Piercing Shot) end now
    this.expireCasterStatModifiers(game, deadHero);

    // The dead hero's Bribe and Health Link end, and its Beast goes with it
    game.players.forEach(player => {
      player.team.forEach(hero => {
        if (hero.statusEffects?.cannotTargetWithAbility?.ownerId === deadHero.id) {
          delete hero.statusEffects.cannotTargetWithAbility;
        }
        if (hero.statusEffects?.health_link?.sourceId === deadHero.id) {
          delete hero.statusEffects.health_link;
        }
      });
    });
    if (deadHero.statusEffects?.beast_active) {
      deadHero.statusEffects.beast_active = false;
    }

    game.players.forEach(player => {
      player.team.forEach(hero => {
        if (hero.passiveBuffs) {
          const originalBuffCount = hero.passiveBuffs.length;
          
          // Remove non-permanent buffs from the dead hero
          hero.passiveBuffs = hero.passiveBuffs.filter(buff => {
            // Match the source by id: the other team may have a hero with the same name
            const fromDeadHero = buff.sourceHeroId ? buff.sourceHeroId === deadHero.id : buff.sourceHero === deadHero.name;
            if (!buff.permanent && fromDeadHero) {
              console.log(`  🚫 Removing ${buff.sourceName} buff (${buff.stat} +${buff.value}) from ${hero.name}`);
              return false;
            }
            return true;
          });
          
          const removedBuffs = originalBuffCount - hero.passiveBuffs.length;
          if (removedBuffs > 0) {
            console.log(`  ✨ Updated ${hero.name}: removed ${removedBuffs} aura buffs from ${deadHero.name}`);
            // Recalculate modified stats after removing buffs
            this.updateHeroDisplayStats(hero);
          }
        }
        
        // Effects the dead hero applied to its enemies; a same-named hero on the dead hero's own side is not the source
        const heroOnOpposingSide = this.getTeamIndex(game, hero) !== this.getTeamIndex(game, deadHero);
        
        // Remove taunt effects applied by the dead hero
        // (only its own: a taunt from another living enemy stays)
        if (hero.statusEffects?.taunt && heroOnOpposingSide) {
          const gone = removeTaunts(hero, taunt => taunt.appliedBy === deadHero.name || taunt.source === deadHero.name || taunt.target === deadHero.name);
          if (gone > 0) debugLog(` Removing taunt from ${hero.name} (applied by dead hero ${deadHero.name})`);
        }
        
        // Remove Cavalier's Ride Down debuff if the Cavalier died. Keyed by id, on both sides: a Cavalier under
        // Hack control can mark its own teammates (marks made before ids were stored match by name, enemies only)
        const rideDown = hero.statusEffects?.rideDownDebuff;
        if (rideDown && (rideDown.sourceId ? rideDown.sourceId === deadHero.id : heroOnOpposingSide && rideDown.source === deadHero.name)) {
          debugLog(` Removing Cavalier's Ride Down debuff from ${hero.name} (Cavalier ${deadHero.name} died)`);
          delete hero.statusEffects.rideDownDebuff;
        }
        
      });
    });

    // Remove Dual Defender's Defense sharing if the Dual Defender died
    if (deadHero.name === 'Dual Defender') this.restoreSharedDefense(game, deadHero);
  }

  /**
   * Dual Defender's Defend copies its Defense onto the ally to its right (hero.sharedDefense). This puts that
   * ally's own Defense back: when the Dual Defender falls, and when it loses Defend to System Failure.
   * Matched by the Dual Defender's id, so the other team's Dual Defender (mirror match) is never mistaken for it.
   */
  restoreSharedDefense(game, dualDefender) {
    if (!game || !dualDefender) return;
    const side = this.getTeamIndex(game, dualDefender);
    game.players.forEach(player => {
      player.team.forEach(hero => {
        const shared = hero.sharedDefense;
        if (!shared) return;
        // A game started before sharedDefense kept the id: match by name on the Dual Defender's own side
        const fromIt = shared.sourceId !== undefined
          ? shared.sourceId === dualDefender.id
          : shared.source === dualDefender.name && this.getTeamIndex(game, hero) === side;
        if (!fromIt) return;

        debugLog(` Removing Dual Defender's Defense sharing from ${hero.name} - restoring original Defense from ${shared.sharedValue} back to ${shared.originalDefense}`);
        // Restore the original base Defense
        if (hero.Defense !== undefined) {
          hero.Defense = shared.originalDefense;
        } else {
          hero.AC = shared.originalDefense; // Fallback for legacy AC field
        }
        hero.modifiedDefense = shared.originalDefense; // Reset modified Defense to base

        // Remove the passive buff entry for visual display
        if (hero.passiveBuffs) {
          hero.passiveBuffs = hero.passiveBuffs.filter(buff => {
            const fromSource = buff.sourceHeroId !== undefined ? buff.sourceHeroId === dualDefender.id : buff.sourceHero === dualDefender.name;
            return !(fromSource && buff.sourceName === 'Defend' && buff.stat === 'Defense');
          });
        }

        delete hero.sharedDefense;
        this.updateHeroDisplayStats(hero);
      });
    });
  }

  /**
   * Hacker's System Failure: `hero` loses its special for the rest of the battle, also after a revive
   * (rule 22; resetHeroToOriginalState clears it between battles). The only place a special is turned off:
   * it sets hero.specialLost, which specialsOf / isSpecialOn read, then takes back what the special is still
   * giving (Table 1 of docs/superpowers/specs/2026-11-29-hacker-design.md). Marks already on enemies stay
   * (Cavalier's Ride Down, Arcane Archer's Arcane Arrows), and so does anything the hero's ability made.
   * Returns { lost, special }; lost is false if the hero had no special on.
   */
  loseSpecial(game, hero, hacker) {
    if (!game || !hero || !isSpecialOn(hero)) return { lost: false, special: null };
    const specials = specialsOf(hero);
    const special = specials[0]?.name || null;
    hero.specialLost = { by: hacker?.id ?? null, special };

    if (!hero.statusEffects) hero.statusEffects = {};
    const se = hero.statusEffects;
    // The player whose counters the hero is spending right now: on its own turn, or while Hacker controls it.
    // Read straight from the turn fields (getCurrentTurnInfo would move on past a hero that just fell).
    const turnPlayer = game.players?.[game.currentPlayerTurn];
    const turnHero = turnPlayer?.team?.[game.playerHeroIndex?.[game.currentPlayerTurn]];
    const actingPlayer = game.phase === 'battle' && (turnHero === hero || this.isControlled(game, hero))
      ? turnPlayer : null;

    specials.forEach(s => {
      switch (s.name) {
        case 'Dark Pact':
          // Rule 13: its adjacent allies lose the +1 damage (kept in battleStartBuffs, re-added on every recount)
          if (game.battleStartBuffs) {
            game.battleStartBuffs = game.battleStartBuffs.filter(({ buff }) =>
              !(buff && buff.sourceName === s.name && (buff.sourceHeroId !== undefined ? buff.sourceHeroId === hero.id : buff.sourceHero === hero.name)));
          }
          break;
        case 'Last Stand':
          // Rule 13: Champion loses its Last Stand Defense and damage
          if (hero.scalingBuffs) {
            hero.scalingBuffs.defense = 0;
            hero.scalingBuffs.damage = 0;
          }
          break;
        case 'Plane Walker':
          // Rule 13: Planar loses the Accuracy it gained
          if (hero.scalingBuffs) hero.scalingBuffs.accuracy = 0;
          break;
        case 'Collect Weapons':
          // Rule 13: Hoarder loses the dice it collected
          if (hero.scalingBuffs) hero.scalingBuffs.collectedDice = [];
          break;
        case 'Defend':
          // The ally to the right goes back to its own Defense
          this.restoreSharedDefense(game, hero);
          break;
        case 'Wind Wall':
          delete se.windWallAC;
          break;
        case 'Vanish':
          // An active Vanish ends now
          if (se.untargetable) {
            delete se.untargetable;
            delete se.untargetableAttacker;
            delete se.untargetableAttackerId;
            delete se.untargetableUntil;
            delete se.untargetableDuration;
          }
          break;
        case 'Arcane Shield':
          // An unused shield goes; applyPassiveEffects no longer re-arms it
          se.arcaneShieldAvailable = false;
          break;
        case 'Twin Spell':
          if (actingPlayer) actingPlayer.twinSpellActive = false;
          break;
        case 'Shield of Faith':
          // Taunts queued this turn are dropped; taunts that already landed stay
          if (game.pendingTaunts?.length) {
            game.pendingTaunts = game.pendingTaunts.filter(pendingTaunt => pendingTaunt.appliedById !== hero.id);
          }
          break;
        case 'Twin Daggers':
        case 'Blood Price':
          // Rule 14: one ability use per turn. Lost between two uses, the use already made is the turn's one.
          if (actingPlayer && (actingPlayer.usedAbilities || []).length > 0) actingPlayer.hasUsedAbility = true;
          break;
        case 'Iron Fists':
        case 'Frenzy':
          // One attack per turn: lost between two attacks, the attack already made is the turn's one
          if (actingPlayer && (actingPlayer.usedAttacks || 0) > 0) actingPlayer.hasUsedAttack = true;
          break;
        default:
          // Nothing to take back, or the recount below does it (Bless, Totemic Bond, Aura of Dread, Haste).
          // Kept on purpose (David): Ride Down and Arcane Arrows marks; Dragon Rider stays as it is (rule 12);
          // Turrets, Totems, the Beast and Health Link belong to abilities. Last Rites simply stops firing.
          break;
      }
      // HP-based specials (Frenzy, Desperate Blows, Pack Tactics) stop showing as active. Dragon Rider's
      // Dismount is permanent: a Dragon Rider that has dismounted stays dismounted (rule 12).
      if (s.condition && s.category !== 'conditional_permanent') {
        if (hero.conditionalEffects) delete hero.conditionalEffects[s.name];
        if (hero.conditionalBuffs) delete hero.conditionalBuffs[s.name];
      }
    });

    // Auras recount only at battle start and on HP changes, so recount now
    this.applyPassiveEffects(game);
    game.players.forEach(player => player.team.forEach(h => this.updateHeroDisplayStats(h)));

    const owner = this.getOwner(game, hero);
    if (owner) noteSound(game, { type: 'special_lost', hero, playerId: owner.id, special });
    return { lost: true, special };
  }

  /**
   * Monk's Deflect: once per round, when an attack or ability roll that hit one of the Monk's
   * allies is lower than the Monk's Defense, the damage is negated and the attacker takes 1D4.
   * Shared by every rolled attack (basic attacks, abilities, Beast Tamer, Shaman, splash).
   * Returns null if nothing was deflected, otherwise { monk, damage, logEntry, attackerDied }.
   */
  tryMonkDeflect(game, attacker, target, attackTotal) {
    if (!game || !attacker || !target) return null;
    // Sides follow Hack control: a controlled attacker is the old team's enemy (C8), and a controlled Monk
    // stands with Hacker's team, so it never deflects for its old team
    const defendingPlayer = this.getOwnerForRules(game, target);
    if (!defendingPlayer || defendingPlayer.monkDeflectUsed) return null;
    if (game.control && this.sideOf(game, attacker) === this.sideOf(game, target)) return null;

    // A Monk that lost Deflect to System Failure can't deflect; with two Monks, the one whose special is on does
    const monk = this.alliesOf(game, target).find(h => h.name === 'Monk' && h.currentHP > 0 && isSpecialOn(h));
    if (!monk || monk === attacker) return null;
    // Attackers like Barbarian's Break the Line ignore deflection
    if (this.hasPassiveModifier(attacker, 'ignore_deflect')) return null;
    if (attackTotal >= calculateEffectiveDefense(monk)) return null;

    defendingPlayer.monkDeflectUsed = true; // used for this round

    const counterDamageRoll = calculateDamage('1D4', false, false, monk);
    const counterDamage = counterDamageRoll.total;
    const counter = this.dealDamage(game, attacker, counterDamage, monk, { source: 'Monk Deflect', cause: 'counter_attack' });

    debugLog(` ${monk.name} deflects attack on ${target.name} (${attackTotal} < ${calculateEffectiveDefense(monk)}) and counters for ${counterDamage} damage`);

    const logEntry = this.createSpecialLogEntry(
      monk,
      'Deflect',
      null, // No trigger context to avoid "Monk used Deflect" redundancy
      counterDamageRoll,
      [
        {
          type: 'damage',
          target: attacker.name,
          damage: counterDamage,
          damageRoll: counterDamageRoll,
          newHP: attacker.currentHP,
          maxHP: attacker.HP
        },
        ...counter.effects
      ]
    );

    return { monk, damage: counterDamage, logEntry, attackerDied: counter.died };
  }

  basicAttack(playerId, targetId) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    
    if (!game || game.phase !== 'battle') {
      return { success: false, error: 'Invalid game state for attack' };
    }

    const currentTurnInfo = this.getCurrentTurnInfo(game);
    if (!currentTurnInfo || currentTurnInfo.player.id !== playerId) {
      return { success: false, error: 'Not your turn' };
    }

    const player = currentTurnInfo.player;
    // The acting hero: the stolen hero while Hacker is in control, else the turn hero
    const currentHero = this.getActingHero(game, currentTurnInfo);
    const controlledBefore = currentHero !== currentTurnInfo.hero;

    // Focus is the first action of every turn, and a basic attack is lost with a fallen focus
    const focusError = this.focusError(game, player, true);
    if (focusError) return { success: false, error: focusError };

    // For Monks, use their specific attack tracking system
    if (currentHero.name === 'Monk') {
      if (player.monkAttacksRemaining <= 0) {
        return { success: false, error: 'Cannot use basic attack - no attacks remaining' };
      }
    } else {
      // For non-Monk heroes, use standard attack tracking
      if (!currentHero || player.hasUsedAttack) {
        // Check if hero has extra attack per turn (like Berserker's Frenzy or Brawler's Iron Fists)
        const hasExtraAttack = this.hasConditionalEffect(currentHero, 'extra_attack_per_turn');
        const hasAttackTwice = this.hasSpecialEffect(currentHero, 'attack_twice');
        
        // Two attacks at most, even for heroes with an extra attack
        if ((!hasExtraAttack && !hasAttackTwice) || (player.usedAttacks || 0) >= 2) {
          return { success: false, error: 'Cannot use basic attack' };
        }
      }
    }

    // Check if basic attack is disabled
    if (currentHero.BasicAttack === "—" || hasSpecialEffect(currentHero, 'disable_basic_attack')) {
      return { success: false, error: 'This hero cannot use basic attacks' };
    }

    // Stunned: can't attack or use abilities
    if (currentHero.statusEffects?.stun?.active) {
      return { success: false, error: 'This hero is stunned and cannot attack' };
    }

    // Disarmed (Dual Defender's Shield Bash): can't make basic attacks
    if (currentHero.statusEffects?.disableAttack?.active) {
      return { success: false, error: 'This hero is disarmed and cannot attack' };
    }

    // Validate target against taunt restrictions
    const tauntValidation = this.validateTargetAgainstTaunt(currentHero, player.selectedTarget, game);
    if (!tauntValidation.valid) {
      return { success: false, error: tauntValidation.error };
    }

    // Find target
    const opponent = game.players[1 - currentTurnInfo.playerIndex];
    const target = this.focusedHero(game, player);
    
    if (!target || target.currentHP <= 0) {
      return { success: false, error: 'Invalid target' };
    }

    // Check if the target is untargetable (but allow the original attacker)
    if (target.statusEffects?.untargetable) {
      // Allow the original attacker who triggered Vanish to still target
      if (target.statusEffects.untargetableAttackerId !== currentHero.id) {
        return { success: false, error: FOCUS_UNTARGETABLE };
      }
    }

    // Calculate attack
    const advantageDisadvantage = this.hasAdvantageDisadvantage(currentHero, target, false, game);
    const attackRoll = calculateAttackRoll(currentHero.modifiedAccuracy, advantageDisadvantage.advantage, advantageDisadvantage.disadvantage, currentHero);
    
    // Check for Ace's "Ace Up The Sleeve" - convert roll of 1 to auto-hit crit
    if (currentHero.name === 'Ace' && isSpecialOn(currentHero) && attackRoll.roll === 1) {
      console.log(`🃏 ${currentHero.name}'s Ace Up The Sleeve activated! Auto-hit critical!`);
      attackRoll.total = 999; // Guarantee hit
      attackRoll.displayTotal = 20; // Show as natural 20 for display purposes
      attackRoll.isCritical = true;
      attackRoll.crit = true;
    }
    
    const hit = attackRoll.total >= calculateEffectiveDefense(target);
    
    // Initialize statusEffects array early to collect all special effects
    let statusEffects = [];
    
    // Check for Monk's Deflect protection before damage is dealt
    let monkDeflected = false;
    let deflectCounterDamage = 0;
    let deflectingMonk = null;
    
    if (hit) {
      const deflect = this.tryMonkDeflect(game, currentHero, target, attackRoll.total);
      if (deflect) {
        monkDeflected = true;
        deflectingMonk = deflect.monk;
        deflectCounterDamage = deflect.damage;
        statusEffects.push(deflect.logEntry);
        if (deflect.attackerDied) {
          // Mark that the attacker died from Monk Deflect so we can auto-advance turn
          currentHero.diedFromCounterAttack = true;
        }
      }
    }
    
    // Consume advantage effects after the attack roll
    this.consumeAdvantageEffects(currentHero, target);
    
    let damage = 0;
    let damageRollResult = null;
    
    if (hit && !monkDeflected) {
      damageRollResult = calculateDamage(currentHero.BasicAttack, attackRoll.isCritical, false, currentHero, true);
      const rolledDamage = damageRollResult.total + this.rollArcaneArrowsBonus(currentHero, target, attackRoll.isCritical, damageRollResult);
      
      // Negation, HP loss, Health Link, Paladin taunt, Vanish, Poison Aura and death all happen in dealDamage
      const dealt = this.dealDamage(game, target, rolledDamage, currentHero, { source: 'Basic Attack', isAttack: true });
      damage = dealt.final;
      statusEffects.push(...dealt.effects);
      this.recordArcaneArrowsTarget(currentHero, target, damage);
      
      // Cavalier's Ride Down: Apply debuff to enemies hit by Cavalier (basic attacks and abilities).
      // A hero Angel revived from this hit starts clean, so it gets none.
      if (currentHero.name === 'Cavalier' && isSpecialOn(currentHero) && damage > 0 && !dealt.revived) {
        if (!target.statusEffects) target.statusEffects = {};
        target.statusEffects.rideDownDebuff = {
          source: currentHero.name,
          sourceId: currentHero.id,
          maxHP: target.HP // Store original max HP to detect full healing
        };
        debugLog(` ${target.name} debuffed by Cavalier's Ride Down (basic attack) - all attacks against them have advantage until healed to full HP`);
      }
      
      // Process hit-confirmed triggers (like Elementalist's Wind Wall)
      this.processHitConfirmedTriggers(game, currentHero, target, 'basic_attack');
      
      if (dealt.died) {
        statusEffects.push({ type: 'death', target: target.name });
      }
    } else if (!hit) {
      // Attack missed - check for counter-attack abilities like Warden's Retaliation
      const counterAttackResults = this.processCounterAttacks(game, target, currentHero, 'on_miss_by_ac');
      if (counterAttackResults.length > 0) {
        statusEffects.push(...counterAttackResults);
      }
    }

    // Handle attack usage tracking
    if (currentHero.name === 'Monk') {
      // Monk logic: Track total attacks remaining (starts at 1, ability adds 1 more)
      player.monkAttacksRemaining--;
      debugLog(` Monk used basic attack. ${player.monkAttacksRemaining} attacks remaining this turn.`);
      
      // Don't set hasUsedAttack for Monks - they use their own tracking system
      // Only set it if they truly have no attacks left (shouldn't happen normally)
      if (player.monkAttacksRemaining <= 0) {
        player.hasUsedAttack = true;
      }
    } else {
      // Check if hero can attack multiple times (like Berserker's Frenzy or Brawler's Iron Fists)
      const hasExtraAttack = this.hasConditionalEffect(currentHero, 'extra_attack_per_turn');
      const hasAttackTwice = this.hasSpecialEffect(currentHero, 'attack_twice');
      
      if (hasExtraAttack || hasAttackTwice) {
        // For multiple attacks, track usage per attack
        if (!player.usedAttacks) player.usedAttacks = 0;
        player.usedAttacks++;
        
        // Allow up to 2 attacks for multiple attack heroes
        if (player.usedAttacks >= 2) {
          player.hasUsedAttack = true;
        }
      } else {
        // Normal heroes: one attack per turn
        player.hasUsedAttack = true;
      }
    }

    // Check win condition after target death
    const winner = this.checkWinCondition(game);
    if (winner) {
      game.phase = 'ended';
      game.winner = winner;
    }

    // Check if current hero died from recoil and auto-advance turn
    let autoAdvanced = false;
    if (controlledBefore) {
      // Under control the stolen hero falling only ends control; the turn ends only if the turn hero fell
      // (Hacker, or Timekeeper when it ordered the Hack)
      autoAdvanced = this.settleControlAfterAction(game, playerId, currentTurnInfo.hero, true);
      if (currentHero.currentHP <= 0) {
        currentHero.diedFromBomberExplosion = false;
        currentHero.diedFromCounterAttack = false;
      }
    } else if (currentHero.currentHP <= 0) {
      debugLog(` ${currentHero.name} died during their turn, auto-advancing to opponent`);
      const endTurnResult = this.endTurn(playerId);
      if (endTurnResult.success) {
        autoAdvanced = true;
      }
      // Clear death flags if they exist
      if (currentHero.diedFromBomberExplosion) {
        currentHero.diedFromBomberExplosion = false;
      }
      if (currentHero.diedFromCounterAttack) {
        currentHero.diedFromCounterAttack = false;
      }
    }

    // Get death trigger effects before returning
    const deathTriggerEffects = game.deathTriggerEffects || [];
    
    // Clear death trigger effects after capturing them
    if (game.deathTriggerEffects) {
      game.deathTriggerEffects = [];
    }

    return {
      success: true,
      gameId,
      hit,
      damage,
      attackRoll: attackRoll.roll,
      attackTotal: attackRoll.displayTotal || attackRoll.total,
      advantageInfo: attackRoll.advantageInfo,
      damageRoll: damageRollResult ? damageRollResult.rolls : undefined,
      damageSides: damageRollResult ? damageRollResult.sides : undefined,
      damageTotal: damage,
      isCritical: attackRoll.isCritical,
      targetHP: target.currentHP,
      attacker: currentHero.name,
      target: target.name,
      statusEffects,
      autoAdvanced,
      winner: game.winner,
      gameState: this.getFullGameState(game),
      monkDeflected,
      deflectCounterDamage,
      deflectingMonk: deflectingMonk ? deflectingMonk.name : null,
      deathTriggerEffects,
      ...this.takeControlEffects(game)
    };
  }

  useAbility(playerId, abilityIndex, targetId, allyTargetId = null) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    
    if (!game || game.phase !== 'battle') {
      return { success: false, error: 'Invalid game state for ability' };
    }

    const currentTurnInfo = this.getCurrentTurnInfo(game);
    if (!currentTurnInfo || currentTurnInfo.player.id !== playerId) {
      return { success: false, error: 'Not your turn' };
    }

    const player = currentTurnInfo.player;
    // The acting hero: the stolen hero while Hacker is in control, else the turn hero
    const currentHero = this.getActingHero(game, currentTurnInfo);
    const controlledBefore = currentHero !== currentTurnInfo.hero;

    // Focus is the first action of every turn, whatever the ability's kind (C6b: a controlled hero with no
    // enemy to Focus may still use a self-only ability)
    if (!player.selectedTarget && !this.allowedWithoutFocus(game, player, currentHero, currentHero?.Ability?.[abilityIndex])) {
      return { success: false, error: FOCUS_FIRST };
    }

    if (!currentHero || !currentHero.Ability[abilityIndex]) {
      return { success: false, error: 'Invalid ability' };
    }

    // No nesting: a stolen Hacker can't Hack (C13)
    if (controlledBefore && this.isHackAbility(currentHero.Ability[abilityIndex])) {
      return { success: false, error: "Can't Hack while hacked" };
    }

    const targeting = classifyAbility(currentHero.Ability[abilityIndex], currentHero);

    // Check if hero can use abilities (not silenced or permanently disabled)
    if (currentHero.statusEffects?.silenced) {
      // Check if it's a boolean true or an object with active property
      const isSilenced = currentHero.statusEffects.silenced === true || 
                        (typeof currentHero.statusEffects.silenced === 'object' && currentHero.statusEffects.silenced.active);
      if (isSilenced) {
        // Provide more context if this is First Pick Disadvantage
        const isFirstPickSilence = typeof currentHero.statusEffects.silenced === 'object' && 
                                   currentHero.statusEffects.silenced.source === "First Pick Disadvantage";
        const errorMsg = isFirstPickSilence 
          ? 'First hero is silenced on turn 1 (First Pick Disadvantage)' 
          : 'Hero is silenced and cannot use abilities';
        return { success: false, error: errorMsg };
      }
    }

    // Stunned: can't attack or use abilities
    if (currentHero.statusEffects?.stun?.active) {
      return { success: false, error: 'This hero is stunned and cannot use abilities' };
    }

    // Check if abilities are permanently disabled (Dragon Rider's Dismount)
    if (currentHero.permanentDisables?.abilities) {
      return { success: false, error: 'This hero\'s abilities are permanently disabled' };
    }

    // A single-target damaging ability is lost with its focus; area and self abilities still work
    if (lostWithFallenFocus(targeting) && this.isFocusFallen(game, player)) {
      return { success: false, error: FOCUS_FALLEN };
    }

    // Get the ability first
    const ability = currentHero.Ability[abilityIndex];
    
    // Hoarder's Bribe: the bribed hero's abilities never touch the bribing Hoarder. A single-target ability
    // at it is refused; an area or splash ability skips it, and is refused only if that leaves no one to hit.
    // A self ability is not used against anyone. A fallen focus is no longer a target.
    if (currentHero.statusEffects?.cannotTargetWithAbility && targeting.kind !== 'self' && !this.isFocusFallen(game, player)) {
      const debuff = currentHero.statusEffects.cannotTargetWithAbility;
      if (this.abilityEnemyTargets(game, currentHero, ability, this.focusedHero(game, player)).length === 0) {
        return { success: false, error: `Cannot use abilities against ${debuff.owner} (Bribed)` };
      }
    }
    
    // Check if already used ability (unless hero can use multiple)
    const canUseTwice = hasSpecialEffect(currentHero, 'use_ability_twice') || 
                       hasSpecialEffect(currentHero, 'use_twice_per_turn') ||
                       (currentHero.name === 'Sorcerer' && isSpecialOn(currentHero) && player.twinSpellActive);
    
    // For heroes that can use abilities multiple times, track individual usage
    if (canUseTwice) {
      // Initialize usedAbilities if it doesn't exist (for backward compatibility)
      if (!player.usedAbilities) {
        player.usedAbilities = [];
      }
      
      if (currentHero.Ability && currentHero.Ability.length > 1) {
        // Heroes with multiple abilities (like Blood Hunter) - each ability once
        if (player.usedAbilities.includes(ability.name)) {
          return { success: false, error: `${ability.name} already used this turn` };
        }
      } else {
        // Heroes with single ability (like Assassin or Twin Spell Sorcerer) - same ability twice
        const usageCount = player.usedAbilities.filter(name => name === ability.name).length;
        const maxUses = (currentHero.name === 'Sorcerer' && isSpecialOn(currentHero) && player.twinSpellActive) ? 2 : 2;
        if (usageCount >= maxUses) {
          return { success: false, error: `${ability.name} already used ${maxUses === 2 ? 'twice' : 'maximum times'} this turn` };
        }
      }
    } else if (player.hasUsedAbility) {
      return { success: false, error: 'Already used ability this turn' };
    }

    // Chrono Shift refuses an ally it can't order before anything is spent (see chronoShiftRefusal)
    if (currentHero.name === 'Timekeeper' && ability.name === 'Chrono Shift' && allyTargetId) {
      const ally = this.findAllyHeroByName(game, currentHero, allyTargetId);
      if (!ally) return { success: false, error: 'Invalid ally selection for Chrono Shift' };
      const refusal = this.chronoShiftRefusal(ally, this.focusedHero(game, player), null, game);
      if (refusal) return { success: false, error: refusal.error };
    }

    // An ability aimed at a picked ally (Medic's Triage): the ally must stand on the caster's side, alive
    let pickedAlly = null;
    if (ability.requires_ally_target && !(currentHero.name === 'Timekeeper' && ability.name === 'Chrono Shift')) {
      if (allyTargetId) {
        pickedAlly = this.findAllyHeroByName(game, currentHero, allyTargetId);
        if (!pickedAlly || pickedAlly.currentHP <= 0) {
          return { success: false, error: 'Pick a living ally' };
        }
      }
    }

    const opponent = game.players[1 - currentTurnInfo.playerIndex];
    // The focus is always an enemy; self abilities land on the caster and skip the target checks
    const selectedTargetHero = this.focusedHero(game, player);
    const isSelfAbility = targeting.kind === 'self';
    const isAOEAbility = targeting.kind === 'all';

    if (!isSelfAbility) {
      // Validate target against taunt restrictions
      const tauntValidation = this.validateTargetAgainstTaunt(currentHero, player.selectedTarget, game);
      if (!tauntValidation.valid) {
        return { success: false, error: tauntValidation.error };
      }

      // Check if the focus is still alive (an area ability goes ahead without it)
      if (!isAOEAbility && selectedTargetHero && selectedTargetHero.currentHP <= 0) {
        return { success: false, error: 'Cannot target dead heroes' };
      }

      // Check if the focus is untargetable (but allow AOE abilities and the original attacker)
      if (selectedTargetHero && selectedTargetHero.statusEffects?.untargetable && !isAOEAbility) {
        // Allow the original attacker who triggered Vanish to still target
        if (selectedTargetHero.statusEffects.untargetableAttackerId !== currentHero.id) {
          return { success: false, error: FOCUS_UNTARGETABLE };
        }
      }
    }

    // Check if this is a multi-target ability (like cleave)
    const isMultiTargetAbility = ability.target_type === 'multi_target' || ability.category === 'multi_target_damage';

    let results = [];
    let targetName;

    if (isSelfAbility) {
      // Self abilities (Wildshape, Bloodbath, summons) are cast on the caster, focus or no living focus. An ability
      // aimed at an ally (Triage) lands on the picked ally, or its fallback when none was named.
      const onHero = pickedAlly || this.abilityAllyFallback(ability, currentHero, player, opponent, game) || currentHero;
      targetName = onHero.name;
      results = this.processAbilityEffects(ability, currentHero, onHero, player, opponent, game, null, allyTargetId, null, null);
    } else if (isAOEAbility) {
      // For AOE abilities, process all enemy targets (never a Hoarder whose Bribe the caster is under)
      const allEnemyTargets = this.withoutControlled(game, opponent.team).filter(h => h.currentHP > 0 && !this.isBribeProtected(currentHero, h));
      
      if (allEnemyTargets.length === 0) {
        return { success: false, error: 'No valid targets available' };
      }
      
      targetName = 'All Enemies';
      
      // Process the ability for each enemy target
      for (const target of allEnemyTargets) {
        const targetResults = this.processAbilityEffects(ability, currentHero, target, player, opponent, game, null, null, null, null);
        results.push(...targetResults);
      }
    } else if (isMultiTargetAbility) {
      // For multi-target abilities like cleave, process each target individually with separate rolls
      const primaryTarget = selectedTargetHero;

      if (!primaryTarget) {
        return { success: false, error: 'Selected target not found' };
      }

      targetName = `${primaryTarget.name} + Adjacent`;
      
      // The focus, then its neighbour (Cleave, Thunderclap, Charged Fist) or the Archer's marked enemies (Volley)
      const allTargets = this.multiTargets(game, currentHero, ability, primaryTarget, player, opponent);
      
      debugLog(` Final targets for ${ability.name}:`, allTargets.map(t => t.name));
      
      // Process each target individually with separate attack and damage rolls (a Hoarder whose Bribe the
      // caster is under is skipped: no roll, no damage)
      for (const target of allTargets.filter(t => !this.isBribeProtected(currentHero, t))) {
        const targetResults = this.processAbilityEffects(ability, currentHero, target, player, opponent, game, target, null, null, null);
        results.push(...targetResults);
      }
    } else {
      // Single target ability: the focused enemy
      const target = selectedTargetHero;

      if (!target) {
        return { success: false, error: 'Selected target not found' };
      }

      targetName = target.name;
      results = this.processAbilityEffects(ability, currentHero, target, player, opponent, game, null, allyTargetId, null, null);
    }
    
    // Track ability usage
    player.hasUsedAbility = true;

    // For heroes that can use abilities multiple times, track specific ability usage
    const hasMultipleAbilityUse = hasSpecialEffect(currentHero, 'use_ability_twice') || 
                                 hasSpecialEffect(currentHero, 'use_twice_per_turn') ||
                                 (currentHero.name === 'Sorcerer' && isSpecialOn(currentHero) && player.twinSpellActive);
    if (hasMultipleAbilityUse) {
      // Initialize usedAbilities if it doesn't exist (for backward compatibility)
      if (!player.usedAbilities) {
        player.usedAbilities = [];
      }
      player.usedAbilities.push(ability.name);
      
      // For heroes with single ability that can be used twice, don't mark hasUsedAbility as true
      // until they've used it twice
      if (currentHero.Ability && currentHero.Ability.length === 1) {
        const usageCount = player.usedAbilities.filter(name => name === ability.name).length;
        if (usageCount < 2) {
          player.hasUsedAbility = false; // Allow them to use it again
        }
        
        // Special handling for Sorcerer Twin Spell
        if (currentHero.name === 'Sorcerer' && isSpecialOn(currentHero) && player.twinSpellActive && usageCount >= 2) {
          player.twinSpellActive = false; // Clear the flag after second use
        }
      }
    }

    // A Hack that hit gave the turn fields to the stolen hero: they stay fresh (Hack, or Chrono Shift when it
    // ordered the Hack, is marked used on the saved fields when control ends)
    if (!controlledBefore && game.control) {
      this.resetControlTurn(player, this.controlledHero(game));
    }

    // Update display stats for all heroes after ability effects (to show stat modifiers like Piercing Shot)
    for (const p of game.players) {
      for (const hero of p.team) {
        this.updateHeroDisplayStats(hero);
      }
    }

    // Check win condition after any hero deaths from ability effects
    const winner = this.checkWinCondition(game);
    if (winner) {
      game.phase = 'ended';
      game.winner = winner;
    }

    // Check if current hero died from recoil and auto-advance turn
    let autoAdvanced = false;
    if (controlledBefore || game.control) {
      // Under control (or a Hack that just hit): the stolen hero falling, or having nothing usable left, only
      // ends control; the turn ends only if the turn hero fell (Hacker, or Timekeeper when it ordered the Hack)
      autoAdvanced = this.settleControlAfterAction(game, playerId, currentTurnInfo.hero, controlledBefore);
      if (currentHero.currentHP <= 0) {
        currentHero.diedFromBomberExplosion = false;
        currentHero.diedFromCounterAttack = false;
      }
    } else if (currentHero.currentHP <= 0) {
      debugLog(` ${currentHero.name} died during their turn, auto-advancing to opponent`);
      const endTurnResult = this.endTurn(playerId);
      if (endTurnResult.success) {
        autoAdvanced = true;
      }
      // Clear death flags if they exist
      if (currentHero.diedFromBomberExplosion) {
        currentHero.diedFromBomberExplosion = false;
      }
      if (currentHero.diedFromCounterAttack) {
        currentHero.diedFromCounterAttack = false;
      }
    }

    return {
      success: true,
      gameId,
      ability: ability.name,
      caster: currentHero.name,
      target: targetName,
      results,
      autoAdvanced,
      winner: game.winner,
      gameState: this.getFullGameState(game),
      deathTriggerEffects: game.deathTriggerEffects || [],
      ...this.takeControlEffects(game)
    };
  }

  useTimekeeperSelectedAbility(playerId, timekeeperTargetId, allyTargetId, selectedAbilityIndex) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    
    if (!game || game.phase !== 'battle') {
      return { success: false, error: 'Invalid game state for ability' };
    }

    const currentTurnInfo = this.getCurrentTurnInfo(game);
    if (!currentTurnInfo || currentTurnInfo.player.id !== playerId) {
      return { success: false, error: 'Not your turn' };
    }

    const player = currentTurnInfo.player;
    // The acting hero: a stolen Timekeeper while Hacker is in control, else the turn hero
    const timekeeper = this.getActingHero(game, currentTurnInfo);
    const controlledBefore = timekeeper !== currentTurnInfo.hero;
    
    if (!timekeeper || timekeeper.name !== 'Timekeeper') {
      return { success: false, error: 'Only Timekeeper can use this method' };
    }

    // Chrono Shift is damaging: it needs a focus, and is lost once the focus has fallen
    const focusError = this.focusError(game, player, true);
    if (focusError) return { success: false, error: focusError };

    // The pick only follows a Chrono Shift that hit this turn and commanded an ally with several
    // abilities; it can be made once, for that ally
    const pending = player.pendingChronoPick;
    if (!pending || pending.ally !== allyTargetId) {
      return { success: false, error: 'No Chrono Shift pick is pending' };
    }

    // Find the ally to command; the enemy is always the focus (timekeeperTargetId is ignored)
    const allyToCommand = this.findAllyHeroByName(game, timekeeper, allyTargetId);
    const primaryTarget = this.focusedHero(game, player);
    
    if (!allyToCommand || !primaryTarget) {
      return { success: false, error: 'Invalid target selection' };
    }

    // Verify the ally has the selected ability
    if (!allyToCommand.Ability || !allyToCommand.Ability[selectedAbilityIndex]) {
      return { success: false, error: 'Invalid ability selection' };
    }

    const refusal = this.chronoShiftRefusal(allyToCommand, primaryTarget, selectedAbilityIndex, game);
    if (refusal) return { success: false, error: refusal.error };

    const opponent = game.players.find(p => p.id !== playerId);
    const chronoShiftAbility = timekeeper.Ability.find(a => a.name === 'Chrono Shift');
    
    if (!chronoShiftAbility) {
      return { success: false, error: 'Timekeeper does not have Chrono Shift ability' };
    }

    // Process the Timekeeper ability with the selected ability index
    const results = this.processTimekeeperSelectedAbility(chronoShiftAbility, timekeeper, primaryTarget, player, opponent, game, allyToCommand, selectedAbilityIndex);

    player.pendingChronoPick = null;
    player.hasUsedAbility = true;

    // An ordered Hack that hit gave the turn fields to the stolen hero: they stay fresh, and the pick is closed
    // in the Timekeeper's saved fields (as in useAbility; no Hacker has several abilities today)
    const controlStarted = !controlledBefore && !!game.control;
    if (controlStarted) {
      this.resetControlTurn(player, this.controlledHero(game));
      game.control.saved.pendingChronoPick = null;
    }

    // Check win condition after any hero deaths from ability effects
    const winner = this.checkWinCondition(game);
    if (winner) {
      game.phase = 'ended';
      game.winner = winner;
    }

    // Under control: hand the stolen hero back once it has nothing usable left (or it or Hacker fell)
    let autoAdvanced = false;
    if (controlledBefore || game.control) {
      autoAdvanced = this.settleControlAfterAction(game, playerId, currentTurnInfo.hero, controlledBefore);
    }

    return {
      success: true,
      gameId,
      ability: chronoShiftAbility.name,
      caster: timekeeper.name,
      target: primaryTarget.name,
      results,
      winner: game.winner,
      // autoAdvanced as useAbility gives it, also when an ordered Hack started control here (unreachable today:
      // no Hacker has several abilities, so Chrono Shift never asks for a pick for it)
      ...(controlledBefore || controlStarted ? { autoAdvanced } : {}),
      gameState: this.getFullGameState(game),
      ...this.takeControlEffects(game)
    };
  }

  // Centralized function to create comprehensive ability log entries
  createAbilityLogEntry(ability, caster, target, attackRoll, abilityHit, results, commandContext = null) {
    debugLog(` Creating comprehensive log for ${caster.name} using ${ability.name}:`, {
      target: target?.name,
      attackRoll: attackRoll?.roll,
      abilityHit,
      resultsCount: results.length
    });
    let logMessage = `${caster.name} used ${ability.name}`;
    
    // Add target information
    if (target) {
      logMessage += ` on ${target.name}`;
    }
    
    // Add roll information for abilities that require attack rolls
    let rollInfo = null;
    if (attackRoll) {
      rollInfo = {
        attackRoll: attackRoll.roll,
        attackTotal: attackRoll.displayTotal || attackRoll.total,
        advantageInfo: attackRoll.advantageInfo,
        accuracy: caster.modifiedAccuracy,
        isTimekeeperCommand: attackRoll.isTimekeeperCommand || false,
        commandingHero: attackRoll.commandingHero || null
      };
    }
    
    // Determine hit/miss/crit status
    let hitStatus = '';
    if (attackRoll) {
      if (abilityHit) {
        hitStatus = attackRoll.isCritical ? 'CRITICAL HIT' : 'HIT';
      } else {
        hitStatus = 'MISS';
      }
    } else {
      // Auto-success abilities don't show hit/miss
      hitStatus = null;
    }
    
    // Collect all effects that occurred
    let effects = [];
    let totalDamage = 0;
    let totalHealing = 0;
    let statusEffectsApplied = [];
    
    for (const result of results) {
      if (result.target === target?.name || (!target && result.type !== 'ability_activation')) {
        switch (result.type) {
          case 'damage':
          case 'lifesteal_damage':
            if (result.hit && result.damage > 0) {
              totalDamage += result.damage;
            }
            break;
          case 'heal':
          case 'heal_to_full':
            if (result.hit && result.healing > 0) {
              totalHealing += result.healing;
            }
            break;
          case 'apply_buff':
          case 'apply_debuff':
            if (result.hit) {
              statusEffectsApplied.push({
                effect: result.effect,
                target: result.target || target?.name
              });
            }
            break;
        }
      }
    }
    
    // Build the complete message with effects (hit/miss/crit shown separately in UI)
    // Skip hitStatus as it's redundant with the colored text below
    
    // Add healing information (damage is shown separately in UI)
    if (totalHealing > 0) {
      logMessage += ` → healed ${totalHealing} HP`;
    }
    
    // Add status effects
    if (statusEffectsApplied.length > 0) {
      const effectTexts = statusEffectsApplied.map(se => {
        const targetText = se.target !== target?.name ? ` on ${se.target}` : '';
        return `applied ${se.effect}${targetText}`;
      });
      logMessage += ` and ${effectTexts.join(' and ')}`;
    }
    
    // Lifesteal (Vitality Drain, Sanguine Renewal): its result is not passed on, so the battle log reads the damage
    // dice here, and knows the caster's heal is that damage
    const drained = results.find(r => r.type === 'lifesteal_damage' && r.hit && r.target === target?.name && Array.isArray(r.damageRoll));
    const drainDice = drained ? { damageRoll: drained.damageRoll, damageSides: drained.damageSides, lifesteal: true } : {};
    // Recoil (Reckless Swing, Crimson Rite): its result is not passed on either; the log needs the caster's own dice
    const recoiled = results.find(r => r.type === 'recoil_damage' && r.hit && Array.isArray(r.recoilRoll) && r.recoilRoll.length);
    if (recoiled) drainDice.recoil = { rolls: recoiled.recoilRoll, sides: recoiled.recoilSides };

    return {
      type: 'ability_comprehensive',
      ...drainDice,
      caster: caster.name,
      abilityName: ability.name,
      target: target?.name || 'Multiple Targets',
      message: logMessage,
      hit: abilityHit !== false, // null for auto-success, true/false for attack rolls
      isCritical: attackRoll?.isCritical || false,
      damage: totalDamage > 0 ? totalDamage : undefined,
      healing: totalHealing > 0 ? totalHealing : undefined,
      statusEffects: statusEffectsApplied,
      ...rollInfo,
      isTimekeeperCommand: commandContext?.commandingHero ? true : false,
      commandingHero: commandContext?.commandingHero || null
    };
  }

  // Centralized function to create comprehensive special log entries
  createSpecialLogEntry(hero, specialName, triggerContext = null, attackRoll = null, results = []) {
    debugLog(` Creating comprehensive special log for ${hero.name}'s ${specialName}:`, {
      triggerContext,
      attackRoll: attackRoll?.roll,
      resultsCount: results.length
    });
    
    // For reactive specials with trigger context, don't add "used" - the context will provide the action
    let logMessage = triggerContext ? `${hero.name}'s ${specialName}` : `${hero.name} used ${specialName}`;
    
    // Collect all effects that occurred
    let totalDamage = 0;
    let totalHealing = 0;
    let specialEffects = [];
    let damageTargets = [];
    let firstDamageValue = null; // For multi-target attacks that deal same damage to all
    
    for (const result of results) {
      switch (result.type) {
        case 'damage':
        case 'counter_attack':
          if (result.damage > 0) {
            totalDamage += result.damage;
            if (firstDamageValue === null) {
              firstDamageValue = result.damage;
            }
            if (result.target) {
              damageTargets.push(result.target);
            }
          }
          break;
        case 'heal':
          if (result.healing > 0) {
            totalHealing += result.healing;
          }
          break;
        case 'summon':
          specialEffects.push('summoned Beast');
          break;
        case 'status_effect':
          if (result.effect === 'untargetable') {
            specialEffects.push('became untargetable');
          } else if (result.effect === 'damage_stack') {
            specialEffects.push('gained damage stack');
          } else {
            specialEffects.push(`applied ${result.effect}`);
          }
          break;
      }
    }
    
    // Build the complete message with effects
    let effectsText = [];
    
    // Add damage text if it affected multiple targets or all heroes
    if (totalDamage > 0) {
      if (damageTargets.length > 2) {
        // Multi-target effect like Aura of Death (same damage to all)
        // Check if all targets took the same damage (indicating AoE with single roll)
        const allSameDamage = results.every(r => r.type === 'damage' && r.damage === firstDamageValue);
        if (allSameDamage) {
          effectsText.push(`dealt ${firstDamageValue} damage to all heroes`);
        } else {
          effectsText.push(`dealt damage to all heroes`);
        }
      } else if (damageTargets.length === 1) {
        // Single target
        effectsText.push(`dealt ${totalDamage} damage to ${damageTargets[0]}`);
      } else if (damageTargets.length > 1) {
        // Few targets
        effectsText.push(`dealt damage to ${damageTargets.join(', ')}`);
      }
    }
    
    // Don't add healing to effectsText - let the frontend display it to avoid redundancy
    // if (totalHealing > 0) {
    //   effectsText.push(`healed ${totalHealing} HP`);
    // }
    
    if (specialEffects.length > 0) {
      effectsText.push(...specialEffects);
    }
    
    // Add trigger context for reactive specials after the main message
    if (triggerContext) {
      if (triggerContext.deflectedAttack) {
        logMessage = `${hero.name}'s ${specialName} activated → deflected ${triggerContext.attacker}'s ${triggerContext.attackName}`;
        if (effectsText.length > 0) {
          logMessage += ` and ${effectsText.join(' and ')}`;
        }
      } else if (effectsText.length > 0) {
        logMessage += ` and ${effectsText.join(' and ')}`;
      }
    } else if (effectsText.length > 0) {
      logMessage += ` and ${effectsText.join(' and ')}`;
    }
    
    // Add roll information if applicable
    let rollInfo = null;
    if (attackRoll) {
      rollInfo = {
        attackRoll: attackRoll.roll,
        attackTotal: attackRoll.displayTotal || attackRoll.total,
        advantageInfo: attackRoll.advantageInfo,
        accuracy: attackRoll.accuracy || null
      };
    }
    
    // The dice of its damage when one roll hit one hero (Deflect, Retaliation, Command Beast), for the battle log
    const rolled = results.filter(r => r && r.type === 'damage' && r.damageRoll && Array.isArray(r.damageRoll.rolls));
    const damageDice = rolled.length === 1 ? { damageRoll: rolled[0].damageRoll.rolls, damageSides: rolled[0].damageRoll.sides } : {};

    return {
      type: 'special_comprehensive',
      ...damageDice,
      caster: hero.name,
      specialName: specialName,
      target: triggerContext?.target || (damageTargets.length > 0 ? damageTargets[0] : null),
      message: logMessage,
      hit: attackRoll ? true : null, // null for auto-success, true for attack rolls
      isCritical: attackRoll?.isCritical || false,
      damage: totalDamage > 0 ? totalDamage : undefined,
      healing: totalHealing > 0 ? totalHealing : undefined,
      specialEffects,
      triggerContext,
      ...rollInfo
    };
  }

  processAbilityEffects(ability, caster, primaryTarget, casterPlayer, opponent, game, specificTarget = null, allyTarget = null, excludeAdvantageFrom = null, commandContext = null) {
    const results = [];
    
    // Special handling for Beast Tamer conditional summoning/commanding
    if (caster.name === 'Beast Tamer' && ability.name === 'Call Beast / Command Attack') {
      return this.processBeastTamerAbility(ability, caster, primaryTarget, casterPlayer, opponent, game);
    }
    
    // Special handling for Engineer's Call Turret (summon turrets)
    if (caster.name === 'Engineer' && ability.name === 'Call Turret') {
      return this.processEngineerAbility(ability, caster, primaryTarget, casterPlayer, opponent, game);
    }

    // Special handling for Shaman's Elemental Strike (summon totems and deal damage per totem)
    if (caster.name === 'Shaman' && ability.name === 'Elemental Strike') {
      return this.processShamanAbility(ability, caster, primaryTarget, casterPlayer, opponent, game);
    }
    
    // Special handling for Timekeeper ally command ability
    if (caster.name === 'Timekeeper' && ability.name === 'Chrono Shift' && (!commandContext || !commandContext.preventRecursion)) {
      return this.processTimekeeperAbility(ability, caster, primaryTarget, casterPlayer, opponent, game, allyTarget);
    }
    
    // Special handling for Diplomat's Declare War (command adjacent allies to attack)
    if (caster.name === 'Diplomat' && ability.name === 'Declare War') {
      return this.processDiplomatAbility(ability, caster, primaryTarget, casterPlayer, opponent, game);
    }
    
    // Hacker's Hack: rolls to take control of the focused enemy
    if (this.isHackAbility(ability)) {
      return this.processHackAbility(ability, caster, primaryTarget, casterPlayer, opponent, game, null, commandContext);
    }

    // Get all effects from both primary and secondary effects
    const allEffects = [
      ...(ability.primary_effects || []),
      ...(ability.secondary_effects || [])
    ];
    
    // Check if any effect grants advantage
    const hasAdvantage = allEffects.some(effect => effect.advantage === true);
    
    // Determine if this ability needs an attack roll
    // Self-healing and self-buff abilities don't need attack rolls
    const needsAttackRoll = ability.category !== 'heal_self' && 
                           ability.category !== 'apply_buff' && 
                           ability.target_type !== 'self_only' &&
                           allEffects.some(effect => 
                             effect.type === 'damage' || 
                             effect.type === 'lifesteal_damage' ||
                             (effect.type === 'apply_debuff' && effect.target !== 'self')
                           );
    
    let attackRoll = null;
    let abilityHit = true; // Default to true for abilities that don't need rolls
    let rollMissed = false; // The roll itself was too low (a deflected hit is not a miss)
    
    // Use the specific target for attack roll calculations if provided, otherwise use primary target
    const targetForRoll = specificTarget || primaryTarget;
    
    if (needsAttackRoll) {
      // Check if this is a commanded ability from Timekeeper
      if (commandContext && commandContext.isCommandedByTimekeeper) {
        // Commanded abilities use the ally's own accuracy and roll normally
        const advantageDisadvantageForAbility = this.hasAdvantageDisadvantage(caster, targetForRoll, true, game, excludeAdvantageFrom);
        attackRoll = calculateAttackRoll(caster.modifiedAccuracy, advantageDisadvantageForAbility.advantage, advantageDisadvantageForAbility.disadvantage, caster);
        attackRoll.isTimekeeperCommand = true; // Flag to identify this as a Timekeeper commanded ability
        attackRoll.commandingHero = commandContext.commandingHero;
        
        // Check for Ace's "Ace Up The Sleeve" - convert roll of 1 to auto-hit crit
        if (caster.name === 'Ace' && isSpecialOn(caster) && attackRoll.roll === 1) {
          console.log(`🃏 ${caster.name}'s Ace Up The Sleeve activated on ${ability.name} (commanded by ${commandContext.commandingHero})! Auto-hit critical!`);
          attackRoll.total = 999; // Guarantee hit
          attackRoll.displayTotal = 20; // Show as natural 20 for display purposes
          attackRoll.isCritical = true;
          attackRoll.crit = true;
        }
        
        abilityHit = attackRoll.total >= calculateEffectiveDefense(targetForRoll);
        
        const rollText = attackRoll.advantageInfo 
          ? `${attackRoll.advantageInfo.roll1} and ${attackRoll.advantageInfo.roll2} (${attackRoll.advantageInfo.type}, chose ${attackRoll.advantageInfo.chosen})`
          : attackRoll.roll;
        debugLog(` ${caster.name} uses ${ability.name} (commanded by ${commandContext.commandingHero}): Roll ${rollText}+${caster.modifiedAccuracy} = ${attackRoll.total} vs Defense ${calculateEffectiveDefense(targetForRoll)} → ${abilityHit ? 'HIT' : 'MISS'}${attackRoll.crit ? ' (CRITICAL!)' : ''}`);
      } else {
        // Normal ability roll calculation
        const advantageDisadvantageForAbility = this.hasAdvantageDisadvantage(caster, targetForRoll, true, game, excludeAdvantageFrom);
        attackRoll = calculateAttackRoll(caster.modifiedAccuracy, advantageDisadvantageForAbility.advantage, advantageDisadvantageForAbility.disadvantage, caster);
        
        // Check for Ace's "Ace Up The Sleeve" - convert roll of 1 to auto-hit crit
        if (caster.name === 'Ace' && isSpecialOn(caster) && attackRoll.roll === 1) {
          console.log(`🃏 ${caster.name}'s Ace Up The Sleeve activated on ${ability.name}! Auto-hit critical!`);
          attackRoll.total = 999; // Guarantee hit
          attackRoll.displayTotal = 20; // Show as natural 20 for display purposes
          attackRoll.isCritical = true;
          attackRoll.crit = true;
        }
        
        abilityHit = attackRoll.total >= calculateEffectiveDefense(targetForRoll);
        
        const rollText = attackRoll.advantageInfo 
          ? `${attackRoll.advantageInfo.roll1} and ${attackRoll.advantageInfo.roll2} (${attackRoll.advantageInfo.type}, chose ${attackRoll.advantageInfo.chosen})`
          : attackRoll.roll;
        debugLog(` ${caster.name} uses ${ability.name}: Roll ${rollText}+${caster.modifiedAccuracy} = ${attackRoll.total} vs Defense ${calculateEffectiveDefense(targetForRoll)} → ${abilityHit ? 'HIT' : 'MISS'}${attackRoll.crit ? ' (CRITICAL!)' : ''}`);
      }
      
      rollMissed = !abilityHit;

      // Check for Monk's Deflect protection before ability damage is dealt
      let monkDeflected = false;
      if (abilityHit && game && targetForRoll) {
        const deflect = this.tryMonkDeflect(game, caster, targetForRoll, attackRoll.total);
        if (deflect) {
          monkDeflected = true;
          abilityHit = false; // Prevent ability effects from happening
          results.push(deflect.logEntry);
        }
      }
      
      debugLog(` Ability ${ability.name} by ${caster.name}: Roll ${attackRoll.roll}+${caster.modifiedAccuracy} = ${attackRoll.total} vs Defense ${calculateEffectiveDefense(targetForRoll)} → ${abilityHit ? 'HIT' : (monkDeflected ? 'DEFLECTED' : 'MISS')}`);
      
      // Consume advantage effects after the attack roll
      this.consumeAdvantageEffects(caster, targetForRoll);
    } else {
      debugLog(` Ability ${ability.name} by ${caster.name}: Auto-success (no attack roll needed)`);
    }
    
    // Process all effects based on whether the ability hit or missed
    const originalTarget = primaryTarget; // Store the original target for conditional effects
    
    // Splash-on-kill (Pyromancer's Incinerate) needs the enemy slots, and the primary HP as it was before damage
    const killSplashEffect = allEffects.find(effect => effect.type === 'on_kill_splash');
    const enemyOrderBeforeDamage = killSplashEffect ? this.standingTeam(game, game.players.indexOf(opponent)) : null;
    const primaryWasAlive = primaryTarget.currentHP > 0;
    
    for (const effect of allEffects) {
      // Handled after the primary damage resolves, or as part of the primary damage roll
      if (effect.type === 'on_kill_splash' || effect.type === 'conditional_damage') continue;
      
      // Resolve the correct target for this effect
      let target = this.resolveEffectTarget(effect, primaryTarget, caster, casterPlayer, opponent, game, allyTarget);
      if (!target) continue; // Skip if no valid target found

      // If we're processing for a specific target, only process effects that affect that target
      if (specificTarget && target !== specificTarget) continue;
      // A bribed caster's ability never touches the bribing Hoarder (the callers already leave it out)
      if (this.isBribeProtected(caster, target)) continue;
      switch (effect.type) {
        case 'damage':
          if (abilityHit && target && target.currentHP > 0) {
            // Volley: the bigger die when no living enemy carries the caster's Arcane mark (checked before this hit
            // can make one)
            const damageValue = effect.value_no_marks && !this.hasLivingArcaneMark(game, caster, opponent) ? effect.value_no_marks : effect.value;
            const damageRoll = calculateDamage(damageValue, attackRoll?.isCritical || false, false, caster);
            let damage = damageRoll.total;
            
            // Check for conditional additional damage (like Piercer's +1D6 vs AC > 8)
            if (effect.conditional_damage && 
                ((['target_ac_gte_9', 'target_defense_gte_9'].includes(effect.condition) && calculateEffectiveDefense(target) >= 9) ||
                 (['target_ac_gt_8', 'target_defense_gt_8'].includes(effect.condition) && calculateEffectiveDefense(target) > 8))) {
              const bonusDamageRoll = calculateDamage(effect.conditional_damage, attackRoll?.isCritical || false, false, caster);
              damage += bonusDamageRoll.total;
              // Every die that was rolled is shown on the board
              damageRoll.rolls.push(...bonusDamageRoll.rolls);
              damageRoll.sides.push(...bonusDamageRoll.sides);
              const conditionText = effect.condition === 'target_ac_gt_8' ? 'AC > 8' : 'AC >= 9';
              debugLog(` Conditional damage bonus: +${bonusDamageRoll.total} (${conditionText})${attackRoll?.isCritical ? ' [CRIT]' : ''}`);
            }

            // Crusher's Pummel: an extra die when the roll (Accuracy included) is at least double the target's Defense.
            // No caster: flat bonuses like Dark Pact are already in the first roll and count once.
            if (effect.conditional_damage && effect.condition === 'roll_gte_double_defense' && attackRoll &&
                attackRoll.total >= 2 * calculateEffectiveDefense(target)) {
              const pummelBonus = calculateDamage(effect.conditional_damage, attackRoll.isCritical || false, false, null);
              damage += pummelBonus.total;
              damageRoll.rolls.push(...pummelBonus.rolls);
              damageRoll.sides.push(...pummelBonus.sides);
            }
            
            // Check for crit bonus damage (like Ace's Stacked Deck +1D6 on crit)
            if (attackRoll?.isCritical && ability.crit_bonus) {
              const critBonusDamageRoll = calculateDamage(ability.crit_bonus.value, true, false, caster);
              damage += critBonusDamageRoll.total;
              damageRoll.rolls.push(...critBonusDamageRoll.rolls);
              damageRoll.sides.push(...critBonusDamageRoll.sides);
              debugLog(` Crit bonus damage: +${critBonusDamageRoll.total} [CRIT]`);
            }
            
            // Arcane Arrows: bonus damage against enemies the caster has already damaged
            damage += this.rollArcaneArrowsBonus(caster, target, attackRoll?.isCritical || false, damageRoll);
            
            const oldHP = target.currentHP;
            
            // Negation, HP loss, Health Link, Paladin taunt, Vanish, Poison Aura and death all happen in dealDamage
            const dealt = this.dealDamage(game, target, damage, caster, { source: ability.name, isAttack: true });
            damage = dealt.final;
            results.push(...dealt.effects);
            this.recordArcaneArrowsTarget(caster, target, damage);
            
            // Cavalier's Ride Down: Apply debuff to enemies hit by Cavalier (none if Angel revived them from this hit)
            if (caster.name === 'Cavalier' && isSpecialOn(caster) && damage > 0 && !dealt.revived) {
              if (!target.statusEffects) target.statusEffects = {};
              target.statusEffects.rideDownDebuff = {
                source: caster.name,
                sourceId: caster.id,
                maxHP: target.HP // Store original max HP to detect full healing
              };
              debugLog(` ${target.name} debuffed by Cavalier's Ride Down - all attacks against them have advantage until healed to full HP`);
            }
            
            debugLog(` Damage to ${target.name}: ${damage} HP (${oldHP} → ${target.currentHP})`);
            
            // Process hit-confirmed triggers (like Elementalist's Wind Wall)
            this.processHitConfirmedTriggers(game, caster, target, 'ability');
            
            results.push({
              type: 'damage',
              target: target.name,
              damage,
              hit: true,
              isCritical: attackRoll?.isCritical || false,
              damageRoll: damageRoll.rolls,
              damageSides: damageRoll.sides,
              damageTotal: damage,
              attackRoll: attackRoll?.roll || null,
              attackTotal: attackRoll?.displayTotal || attackRoll?.total || null,
              advantageInfo: attackRoll?.advantageInfo || null,
              isTimekeeperCommand: attackRoll?.isTimekeeperCommand || false,
              commandingHero: attackRoll?.commandingHero || null,
              targetHP: target.currentHP
            });
          } else {
            results.push({
              type: 'damage',
              target: target.name,
              damage: 0,
              hit: false,
              attackRoll: attackRoll.roll,
              attackTotal: attackRoll.displayTotal || attackRoll.total,
              advantageInfo: attackRoll.advantageInfo,
              isTimekeeperCommand: attackRoll.isTimekeeperCommand || false,
              commandingHero: attackRoll.commandingHero || null,
              targetHP: target.currentHP,
              damageRoll: [], // Add empty array for consistency
              damageTotal: 0
            });
          }
          break;

        case 'lifesteal_damage':
          if (abilityHit && target && target.currentHP > 0) {
            const damageRoll = calculateDamage(effect.value, attackRoll.isCritical, false, caster);
            let damage = damageRoll.total;
            
            // Negation, HP loss, Health Link, Paladin taunt, Vanish, Poison Aura and death all happen in dealDamage
            const dealt = this.dealDamage(game, target, damage, caster, { source: ability.name, isAttack: true });
            damage = dealt.final;
            results.push(...dealt.effects);
            
            // Process hit-confirmed triggers (like Elementalist's Wind Wall)
            this.processHitConfirmedTriggers(game, caster, target, 'ability');
            
            const healing = damage; // Heal for full damage amount, not half
            caster.currentHP = Math.min(caster.HP, caster.currentHP + healing);
            
            // Ride Down clears on full HP; HP-based conditions recount
            this.afterHeal(game, caster);
            
            results.push({
              type: 'lifesteal_damage',
              target: target.name,
              damage,
              healing,
              hit: true,
              isCritical: attackRoll.isCritical,
              damageRoll: damageRoll.rolls,
              damageSides: damageRoll.sides,
              damageTotal: damage,
              attackRoll: attackRoll.roll,
              attackTotal: attackRoll.displayTotal || attackRoll.total,
              advantageInfo: attackRoll.advantageInfo,
              targetHP: target.currentHP,
              casterHP: caster.currentHP
            });
          } else {
            results.push({
              type: 'lifesteal_damage',
              target: target.name,
              damage: 0,
              healing: 0,
              hit: false,
              attackRoll: attackRoll.roll,
              attackTotal: attackRoll.displayTotal || attackRoll.total,
              advantageInfo: attackRoll.advantageInfo,
              targetHP: target.currentHP,
              casterHP: caster.currentHP,
              damageRoll: [], // Add empty array for consistency
              damageTotal: 0
            });
          }
          break;

        case 'heal':
          // For abilities with attack rolls, healing only happens if the ability hit
          // For pure healing abilities (self-healing, etc.), they always work
          if ((abilityHit || !needsAttackRoll) && target && target.currentHP > 0) {
            // Medic's Triage: below half HP is read before the heal
            const belowHalf = target.currentHP * 2 < target.HP;
            const healRoll = rollDiceString(effect.value);
            const healing = healRoll.total;
            const oldHP = target.currentHP;
            target.currentHP = Math.min(target.HP, target.currentHP + healing);
            
            // Ride Down clears on full HP; HP-based conditions recount
            this.afterHeal(game, target);
            
            console.log(`💚 Healing ${target.name}: ${healing} HP (${oldHP} → ${target.currentHP}) - ability ${abilityHit ? 'hit' : 'auto-success'}`);
            
            results.push({
              type: 'heal',
              target: target.name,
              healing,
              oldHP,
              newHP: target.currentHP,
              hit: abilityHit || !needsAttackRoll,
              healRoll: healRoll.rolls,
              healSides: healRoll.sides
            });

            if (effect.cleanse_below_half_hp && belowHalf) {
              const removed = this.cleanseDebuffs(game, target);
              results.push({ type: 'cleanse', caster: caster.name, target: target.name, removed, hit: true });
            }
          } else if (needsAttackRoll && !abilityHit && target) {
            // Healing missed because the ability missed
            console.log(`❌ Healing missed on ${target.name} (ability missed)`);
            results.push({
              type: 'heal_missed',
              target: target.name,
              healing: 0,
              hit: false
            });
          }
          break;

        case 'heal_to_full':
          // Special healing that restores target to full HP (like Reaper's Soul Harvest)
          if ((abilityHit || !needsAttackRoll) && target && target.currentHP > 0) {
            let shouldHeal = true;
            
            // Check if there's a condition that needs to be met
            if (effect.condition === 'target_dies_from_damage') {
              // Check if the original target died from the damage effects of this ability
              const damageResult = results.find(r => 
                r.type === 'damage' && 
                r.target === originalTarget?.name && 
                r.hit === true &&
                r.damage > 0
              );
              
              // Target died if: damage was dealt, hit was successful, and target is now at 0 HP
              const targetDied = damageResult && originalTarget && originalTarget.currentHP <= 0;
              
              debugLog(` Soul Harvest condition check: damageResult=${damageResult ? `${damageResult.damage} damage to ${damageResult.target}` : 'none'}, originalTarget HP=${originalTarget?.currentHP}, targetDied=${targetDied}`);
              
              shouldHeal = targetDied;
            }
            
            if (shouldHeal) {
              const oldHP = target.currentHP;
              const healing = target.HP - target.currentHP; // Calculate how much healing is needed
              target.currentHP = target.HP; // Heal to full HP
              
              // Ride Down clears on full HP; HP-based conditions recount
              this.afterHeal(game, target);
              
              console.log(`💚 Heal to Full ${target.name}: ${healing} HP (${oldHP} → ${target.currentHP}) - ${effect.condition ? 'condition met' : 'ability hit'}`);
              
              results.push({
                type: 'heal_to_full',
                target: target.name,
                healing,
                oldHP,
                newHP: target.currentHP,
                hit: abilityHit || !needsAttackRoll,
                condition: effect.condition,
                conditionMet: shouldHeal
              });
            } else if (effect.condition) {
              console.log(`❌ ${target.name} heal to full - condition '${effect.condition}' not met`);
            }
          }
          break;

        case 'conditional_heal':
          // Conditional healing that checks a condition before determining heal amount
          // For abilities with attack rolls, healing only happens if the ability hit
          if ((abilityHit || !needsAttackRoll)) {
            let shouldHeal = true; // Always heal for conditional_heal, just choose the value
            let healValue = effect.value_false || '1D4'; // Default value
            let conditionMet = false;
            
            // Check different conditions
            if (effect.condition === 'self_hp_lt_11' && target && target.currentHP > 0 && target.currentHP < 11) {
              healValue = effect.value_true || '1D8';
              conditionMet = true;
            } else if (effect.condition === 'self_hp_lt_11' && target && target.currentHP > 0) {
              // Condition not met (HP >= 11), use value_false
              healValue = effect.value_false || '1D4';
              conditionMet = false;
            } else if (effect.condition === 'target_dies_from_damage') {
              // Check if the original target died from the damage effects of this ability
              // Find the damage result for the original target from this ability
              const damageResult = results.find(r => 
                r.type === 'damage' && 
                r.target === originalTarget?.name && 
                r.hit === true &&
                r.damage > 0
              );
              
              // Target died if: damage was dealt, hit was successful, and target is now at 0 HP
              const targetDied = damageResult && originalTarget && originalTarget.currentHP <= 0;
              
              debugLog(` Soul Harvest condition check: damageResult=${damageResult ? `${damageResult.damage} damage to ${damageResult.target}` : 'none'}, originalTarget HP=${originalTarget?.currentHP}, targetDied=${targetDied}`);
              
              if (targetDied && target && target.currentHP > 0) {
                conditionMet = true;
                // Use heal_to_full for Soul Harvest when target dies
                if (effect.type === 'heal_to_full') {
                  const oldHP = target.currentHP;
                  const healing = target.HP - target.currentHP;
                  target.currentHP = target.HP;
                  
                  // Remove Cavalier's Ride Down debuff if healed to full HP
                  if (target.statusEffects && target.statusEffects.rideDownDebuff) {
                    delete target.statusEffects.rideDownDebuff;
                    debugLog(` ${target.name} healed to full HP - Cavalier's Ride Down debuff removed`);
                  }
                  
                  console.log(`💚 Soul Harvest Heal to Full ${target.name}: ${healing} HP (${oldHP} → ${target.currentHP}) - target died from damage`);
                  
                  results.push({
                    type: 'heal',
                    target: target.name,
                    healing,
                    oldHP,
                    newHP: target.currentHP,
                    hit: abilityHit || !needsAttackRoll,
                    condition: effect.condition,
                    conditionMet: true
                  });
                }
                shouldHeal = false; // Already handled heal_to_full above
              }
            }
            
            // Apply regular conditional healing if condition met and not already handled
            if (shouldHeal && target && target.currentHP > 0) {
              const healRoll = rollDiceString(healValue);
              const healing = healRoll.total;
              const oldHP = target.currentHP;
              target.currentHP = Math.min(target.HP, target.currentHP + healing);
              
              // Remove Cavalier's Ride Down debuff if healed to full HP
              if (target.currentHP === target.HP && target.statusEffects && target.statusEffects.rideDownDebuff) {
                delete target.statusEffects.rideDownDebuff;
                debugLog(` ${target.name} healed to full HP - Cavalier's Ride Down debuff removed`);
              }
              
              console.log(`💚 Conditional Healing ${target.name}: ${healing} HP (${oldHP} → ${target.currentHP}) - ability ${abilityHit ? 'hit' : 'auto-success'}`);
              
              results.push({
                type: 'heal',
                target: target.name,
                healing,
                oldHP,
                newHP: target.currentHP,
                hit: abilityHit || !needsAttackRoll,
                healRoll: healRoll.rolls,
                healSides: healRoll.sides,
                condition: effect.condition,
                conditionMet: conditionMet
              });
            }
          } else if (needsAttackRoll && !abilityHit && target) {
            // Conditional healing missed because the ability missed
            console.log(`❌ Conditional healing missed on ${target.name} (ability missed)`);
            results.push({
              type: 'heal_missed',
              target: target.name,
              healing: 0,
              hit: false,
              condition: effect.condition
            });
          }
          break;

        case 'apply_debuff':
          // Rule 25: a hero under Hack control deals its damage, but the Taunt part (Compel Duel, Charged Fist)
          // is skipped: it would point its own teammates at it
          if (effect.effect === 'taunt' && this.isControlled(game, caster)) break;
          if (abilityHit && target && effect.effect) {
            console.log(`✅ Applying debuff ${effect.effect} to ${target.name} (ability hit)`);
            
            // Special handling for grant_advantage - mark target for next attack
            let effectValue = effect.stacks || effect.value || 1; // Initialize effectValue for all cases
            
            if (effect.effect === 'grant_advantage') {
              target.statusEffects.grantAdvantage = {
                duration: effect.duration || 1,
                duration_unit: effect.duration_unit || 'attack',
                source: caster.name
              };
              debugLog(` ${target.name} marked for advantage on next attack (from ${caster.name})`);
            }
            // Special handling for taunt - need to pass caster's name
            else if (effect.effect === 'taunt' && effect.taunt_target === 'self') {
              effectValue = caster.name;
              applyStatusEffect(target, effect.effect, effectValue, effect.duration, null, caster.name);
            }
            // Special handling for stat_modifier - pass the stat and value
            else if (effect.effect === 'stat_modifier' && effect.stat) {
              applyStatusEffect(target, effect.effect, effectValue, effect.duration, effect.stat, caster.name, effect.duration_unit, ability.name, caster.id);
            }
            // Special handling for poison with match_damage
            else if (effect.effect === 'poison' && effect.value === 'match_damage') {
              // Find the damage that was just dealt in the same ability
              let damageDealt = 0;
              for (const prevResult of results) {
                if (prevResult.type === 'damage' && prevResult.target === target.name && prevResult.hit) {
                  damageDealt = prevResult.damage;
                  break;
                }
              }
              debugLog(` Applying ${damageDealt} poison stacks to ${target.name} (matching damage dealt)`);
              applyStatusEffect(target, effect.effect, damageDealt, effect.duration);
            }
            // Special handling for Hoarder's custom silence - prevent abilities against owner
            else if (effect.effect === 'cannot_target_owner_with_ability') {
              target.statusEffects.cannotTargetWithAbility = {
                owner: effect.owner || caster.name,
                ownerId: caster.id,
                duration: effect.duration || 1,
                duration_unit: effect.duration_unit || 'caster_turn',
                source: caster.name
              };
              debugLog(` ${target.name} cannot use abilities against ${effect.owner || caster.name} (Bribed until start of their next turn)`);
            }
            // Special handling for Angel's health_link
            else if (effect.effect === 'health_link') {
              target.statusEffects.health_link = {
                source: caster.name,
                sourceId: caster.id,
                duration: effect.duration || 999
              };
              debugLog(` ${target.name} is linked to ${caster.name} via Health Link`);
            }
            else {
              applyStatusEffect(target, effect.effect, effectValue, effect.duration);
            }
            
            results.push({
              type: 'status_applied',
              target: target.name,
              effect: effect.effect,
              value: effectValue,
              duration: effect.duration,
              stat: effect.stat || null,
              hit: true
            });
          } else if (target && effect.effect) {
            console.log(`❌ NOT applying debuff ${effect.effect} to ${target.name} (ability missed)`);
            results.push({
              type: 'status_missed',
              target: target.name,
              effect: effect.effect,
              hit: false
            });
          }
          break;

        case 'apply_buff':
          if (abilityHit && target && effect.effect) {
            console.log(`✅ Applying buff ${effect.effect} to ${target.name} (ability hit)`);
            applyStatusEffect(target, effect.effect, effect.value || 1);
            results.push({
              type: 'status_applied',
              target: target.name,
              effect: effect.effect,
              value: effect.value || 1,
              hit: true
            });
          } else if (target && effect.effect) {
            console.log(`❌ NOT applying buff ${effect.effect} to ${target.name} (ability missed)`);
            results.push({
              type: 'status_missed',
              target: target.name,
              effect: effect.effect
            });
          }
          break;

        case 'remove_debuff':
          // Remove debuffs from target (like Shroomguard's poison cleanse)
          if (abilityHit && target && effect.effect) {
            const effectToRemove = effect.effect;
            const removeCount = effect.count; // 'all' or a number
            
            if (target.statusEffects && target.statusEffects[effectToRemove] !== undefined) {
              const oldValue = target.statusEffects[effectToRemove];
              
              if (removeCount === 'all') {
                target.statusEffects[effectToRemove] = 0;
                debugLog(` Removed all ${effectToRemove} stacks from ${target.name} (was ${oldValue})`);
              } else {
                const removeAmount = parseInt(removeCount) || 0;
                target.statusEffects[effectToRemove] = Math.max(0, target.statusEffects[effectToRemove] - removeAmount);
                debugLog(` Removed ${removeAmount} ${effectToRemove} stacks from ${target.name} (${oldValue} → ${target.statusEffects[effectToRemove]})`);
              }
              
              results.push({
                type: 'debuff_removed',
                target: target.name,
                effect: effectToRemove,
                oldValue: oldValue,
                newValue: target.statusEffects[effectToRemove],
                hit: true
              });
            } else {
              debugLog(` ${target.name} has no ${effectToRemove} to remove`);
            }
          } else if (!target) {
            debugLog(` No valid target found for debuff removal`);
          }
          break;

        case 'recoil_damage':
          if (abilityHit) {
            const recoilRoll = rollDiceString(effect.value);
            const recoilDamage = recoilRoll.total;
            // Self-inflicted cost: not negatable, and there is no attacker or killer to credit
            this.dealDamage(game, caster, recoilDamage, null, { source: 'recoil', reducible: false, cause: 'recoil' });
            
            results.push({
              type: 'recoil_damage',
              target: caster.name,
              damage: recoilDamage,
              recoilRoll: recoilRoll.rolls,
              recoilSides: recoilRoll.sides,
              targetHP: caster.currentHP,
              hit: true
            });
          } else {
            results.push({
              type: 'recoil_damage',
              target: caster.name,
              damage: 0,
              hit: false,
              targetHP: caster.currentHP
            });
          }
          break;
          
        case 'extra_action':
          // This is now handled by the One-Two Punch system above
          console.log(`Extra action effect processed by One-Two Punch system`);
          break;

        // Add more effect types as needed
        default:
          console.log(`Unhandled effect type: ${effect.type}`);
      }
    }
    
    // After the roll is fully resolved, so a miss only helps the rolls that come after it
    if (rollMissed) this.processMissTriggers(caster);

    // If the primary target was killed by this ability, spread to adjacent enemies (each needs its own roll to hit)
    let killSplashEntries = [];
    if (killSplashEffect && abilityHit && primaryWasAlive && primaryTarget.currentHP <= 0) {
      killSplashEntries = this.processOnKillSplash(killSplashEffect, ability, caster, primaryTarget, enemyOrderBeforeDamage, game);
    }
    
    // Check for Twin Spell (Sorcerer's special ability)
    const specials = specialsOf(caster);
    const hasTwinSpell = specials.some(special => 
      special && special.name === 'Twin Spell' && 
      special.trigger === 'on_ability_hit' &&
      special.effects && special.effects.some(effect => effect.type === 'conditional_repeat_cast')
    );
    
    // Check for Monk's One-Two Punch follow-up attacks
    const hasOneTwoPunch = caster.name === 'Monk' && ability.name === 'One-Two Punch' && abilityHit;
    
    // Check if ability hit and Twin Spell should trigger
    if (hasTwinSpell && abilityHit) {
      // Check if Twin Spell has been used this round
      if (!casterPlayer.twinSpellUsed) {
        debugLog(` Twin Spell: ${caster.name}'s ability hit - can cast ability again!`);
        
        casterPlayer.twinSpellUsed = true; // Mark as used this round
        casterPlayer.twinSpellActive = true; // Grant extra ability use
        noteSound(game, { type: 'trigger', hero: caster, playerId: (this.getOwner(game, caster) || casterPlayer).id, special: 'Twin Spell' });
        
        // Add comprehensive special log entry for Twin Spell
        const twinSpellLogEntry = this.createSpecialLogEntry(
          caster, 
          'Twin Spell', 
          `reactive to successful ability hit`, 
          null, // no attack roll for reactive abilities
          [{
            type: 'grant_extra_action',
            target: caster.name,
            effect: 'extra_ability_use',
            message: `grants an additional ability use`
          }]
        );
        results.push(twinSpellLogEntry);
      }
    }
    
    // Check for Monk's One-Two Punch follow-up basic attacks
    if (hasOneTwoPunch && !casterPlayer.oneTwoPunchUsed) {
      // Grant exactly 1 additional attack (so Monk has max 2 total attacks)
      casterPlayer.monkAttacksRemaining++;
      
      debugLog(` One-Two Punch: ${caster.name}'s ability hit - granting 1 additional attack! Total attacks remaining: ${casterPlayer.monkAttacksRemaining}`);
      
      casterPlayer.oneTwoPunchUsed = true; // Mark as used this round
      casterPlayer.oneTwoPunchAttacksRemaining = casterPlayer.monkAttacksRemaining; // Legacy field for compatibility
      
      // Add a special result indicating One-Two Punch activated
      results.push({
        type: 'one_two_punch_activated',
        caster: caster.name,
        ability: ability.name,
        hit: true,
        totalAttacksRemaining: casterPlayer.monkAttacksRemaining
      });
    }
    
    // Skip general comprehensive logging for heroes that handle their own logging
    const skipGeneralLogging = (caster.name === 'Engineer' && ability.name === 'Call Turret') ||
                              (caster.name === 'Beast Tamer' && ability.name === 'Call Beast / Command Attack') ||
                              (caster.name === 'Shaman' && ability.name === 'Elemental Strike');
    
    let filteredResults;
    
    if (skipGeneralLogging) {
      // For special abilities that handle their own comprehensive logging, return results as-is
      filteredResults = results.filter(result => 
        result.type === 'special' ||
        result.type === 'special_comprehensive' ||
        result.type === 'twin_spell_activated' ||
        result.type === 'one_two_punch_activated' ||
        result.type === 'summon' ||
        result.type === 'damage' ||
        result.type === 'heal' ||
        result.type === 'lifesteal_healing' ||
        result.type === 'status_applied' ||
        result.type === 'attack_roll'
      );
    } else {
      // Add comprehensive ability log entry and filter out old-style entries to avoid duplicates
      const comprehensiveLogEntry = this.createAbilityLogEntry(ability, caster, primaryTarget, attackRoll, abilityHit, results, commandContext);
      
      // Filter results to only keep:
      // 1. The comprehensive entry
      // 2. Special comprehensive entries (from after-damage effects, Twin Spell, etc.)
      // 3. Essential system entries (like attack_roll, damage, heal, etc. for game state)
      filteredResults = results.filter(result => 
        result.type === 'special_comprehensive' ||
        result.type === 'twin_spell_activated' ||
        result.type === 'one_two_punch_activated' ||
        result.type === 'summon' ||
        result.type === 'damage' ||
        result.type === 'heal' ||
        result.type === 'cleanse' ||
        result.type === 'lifesteal_healing' ||
        result.type === 'status_applied' ||
        result.type === 'attack_roll'
      );
      
      // Add comprehensive entry at the beginning
      filteredResults.unshift(comprehensiveLogEntry);
      
      // Splash hits are logged after the main ability entry
      filteredResults.push(...killSplashEntries.filter(entry =>
        entry.type === 'ability_comprehensive' || entry.type === 'special_comprehensive'
      ));
    }
    
    return filteredResults;
  }

  // Pyromancer's Incinerate: when the target dies, roll to hit the enemies adjacent to it (chaining on further kills).
  // enemyOrder: the enemy slots in order. A hero that was already dead (or a controlled hero's empty slot, null)
  // stops the spread on that side: it never jumps to the next hero along.
  processOnKillSplash(effect, ability, caster, killedHero, enemyOrder, game) {
    const entries = [];
    const visited = new Set([killedHero]);
    const queue = [killedHero];
    
    while (queue.length > 0) {
      const fallen = queue.shift();
      const index = enemyOrder.indexOf(fallen);
      
      for (const neighbor of [enemyOrder[index - 1], enemyOrder[index + 1]]) {
        if (!neighbor || visited.has(neighbor) || neighbor.currentHP <= 0) continue;
        visited.add(neighbor);
        // A Hoarder whose Bribe the caster is under is skipped: no roll, no damage
        if (this.isBribeProtected(caster, neighbor)) continue;
        
        const advantageState = this.hasAdvantageDisadvantage(caster, neighbor, true, game);
        const attackRoll = calculateAttackRoll(caster.modifiedAccuracy, advantageState.advantage, advantageState.disadvantage, caster);
        let hit = attackRoll.total >= calculateEffectiveDefense(neighbor);
        this.consumeAdvantageEffects(caster, neighbor);

        let damage = 0;
        let died = false;
        let splashRoll = null;

        if (hit) {
          const deflect = this.tryMonkDeflect(game, caster, neighbor, attackRoll.total);
          if (deflect) {
            hit = false;
            entries.push(deflect.logEntry);
          }
        }

        if (hit) {
          const damageRoll = calculateDamage(effect.value, attackRoll.isCritical || false, false, caster);
          
          // Negation, HP loss, Health Link, Paladin taunt, Vanish, Poison Aura and death all happen in dealDamage
          const dealt = this.dealDamage(game, neighbor, damageRoll.total, caster, { source: ability.name, isAttack: true });
          splashRoll = damageRoll;
          damage = dealt.final;
          entries.push(...dealt.effects);
          
          died = dealt.died;
          if (died) queue.push(neighbor);
        }
        
        entries.push({
          type: 'ability_comprehensive',
          caster: caster.name,
          abilityName: ability.name,
          target: neighbor.name,
          message: `${caster.name}'s ${ability.name} spreads to ${neighbor.name}`,
          hit,
          isCritical: attackRoll.isCritical || false,
          damage: damage > 0 ? damage : undefined,
          damageRoll: splashRoll ? splashRoll.rolls : undefined,
          damageSides: splashRoll ? splashRoll.sides : undefined,
          attackRoll: attackRoll.roll,
          attackTotal: attackRoll.displayTotal || attackRoll.total,
          advantageInfo: attackRoll.advantageInfo,
          accuracy: caster.modifiedAccuracy,
          isSplash: true
        });
      }
    }
    
    return entries;
  }

  // The hurt ally (alive, below full HP) with the fewest HP left, the healer included.
  // Raw HP, not share. Ties go to the earlier hero in team order. null when nobody is hurt.
  pickHurtAllyWithFewestHP(team) {
    let picked = null;
    for (const h of team) {
      if (h.currentHP > 0 && h.currentHP < h.HP && (!picked || h.currentHP < picked.currentHP)) picked = h;
    }
    return picked;
  }

  // After any heal: a hero back at full HP loses Cavalier's Ride Down, then HP-based specials recount.
  afterHeal(game, hero) {
    if (hero.currentHP === hero.HP && hero.statusEffects?.rideDownDebuff) {
      delete hero.statusEffects.rideDownDebuff;
      debugLog(` ${hero.name} healed to full HP - Cavalier's Ride Down debuff removed`);
    }
    this.checkHPConditions(game, hero);
  }

  // The living hero in the slot right beside `target` on `opponent`'s side (step -1 = left, 1 = right), or null.
  // Slots never close up: a fallen neighbour (or the empty slot of a hero Hacker controls) means no one is hit
  // there, not the next hero along (David, 2026-12-13).
  enemyBeside(game, opponent, target, step) {
    const slots = this.standingTeam(game, game.players.indexOf(opponent));
    const index = slots.indexOf(target);
    const beside = index === -1 ? null : slots[index + step];
    return beside && beside.currentHP > 0 ? beside : null;
  }

  resolveEffectTarget(effect, primaryTarget, caster, casterPlayer, opponent, game, allyTarget = null) {
    // Determine target based on effect.target specification
    switch (effect.target) {
      case 'target':
      case 'any_enemy':
        return primaryTarget; // Use the selected enemy target
      
      case 'self':
        return caster; // Target the caster
      
      case 'lowest_health_ally':
        // The hurt ally with the fewest HP, caster included; nobody hurt means no heal
        return this.pickHurtAllyWithFewestHP(casterPlayer.team);

      case 'ally':
        // For healing allies, we need to automatically select a valid ally
        // Find the ally with the lowest HP percentage (most in need of healing)
        const allies = casterPlayer.team.filter(hero => hero.currentHP > 0 && hero !== caster);
        if (allies.length === 0) {
          // If no other allies, heal the caster themselves
          return caster;
        }
        
        // Find the ally with the lowest HP percentage (most in need of healing)
        const allyToHeal = allies.reduce((lowest, current) => {
          const lowestPercent = lowest.currentHP / lowest.HP;
          const currentPercent = current.currentHP / current.HP;
          return currentPercent < lowestPercent ? current : lowest;
        });
        
        debugLog(` Lowest health ally selected for healing: ${allyToHeal.name} (${allyToHeal.currentHP}/${allyToHeal.HP} HP)`);
        return allyToHeal;
      
      case 'selected_ally':
        // The ally the player picked (Medic's Triage), by name on the caster's side
        if (allyTarget) {
          return casterPlayer.team.find(hero => hero.name === allyTarget);
        }
        // No pick (Chrono Shift ordered it): the effect's fallback, Triage's is the hurt ally with the fewest HP
        if (effect.fallback_target) {
          return this.resolveEffectTarget({ ...effect, target: effect.fallback_target }, primaryTarget, caster, casterPlayer, opponent, game, null);
        }
        return caster;

      // Volley's extra targets: useAbility / runCommandedAbility / abilityEnemyTargets list them (multiTargets),
      // and each is hit through its own 'target' effect, so this effect never lands on anyone by itself
      case 'marked_enemies':
        return null;
      
      case 'random_ally_with_poison':
        // For Shroomguard's poison cleanse - select random ally that has poison stacks
        const alliesWithPoison = casterPlayer.team.filter(hero => 
          hero.currentHP > 0 && 
          hero.statusEffects && 
          hero.statusEffects.poison > 0
        );
        
        if (alliesWithPoison.length === 0) {
          debugLog(` No allies with poison stacks found for Shroomguard's cleanse`);
          return null; // No allies have poison
        }
        
        // Pick random ally with poison
        const randomIndex = Math.floor(random() * alliesWithPoison.length);
        const allyToCleanse = alliesWithPoison[randomIndex];
        
        debugLog(` Random ally with poison selected for cleansing: ${allyToCleanse.name} (${allyToCleanse.statusEffects.poison} poison stacks)`);
        return allyToCleanse;
      
      case 'all_enemies':
        return primaryTarget; // This will be processed differently in AOE logic
      
      // The enemy standing right next to the primary target (Cleave and Charged Fist left, Thunderclap right)
      case 'adjacent_enemy':
      case 'adjacent_enemy_left':
        return this.enemyBeside(game, opponent, primaryTarget, -1);

      case 'enemy_right_of_target':
      case 'adjacent_enemy_right':
        return this.enemyBeside(game, opponent, primaryTarget, 1);

      default:
        console.warn(`Unknown effect target type: ${effect.target}`);
        return primaryTarget;
    }
  }
  
  // Specials that answer the hero's own missed roll: Planar's Plane Walker gains Accuracy for the rest of the battle.
  // Planar has no basic attack, so only ability rolls reach this.
  processMissTriggers(caster) {
    for (const special of specialsOf(caster)) {
      if (!special || special.trigger !== 'on_self_miss') continue;
      for (const effect of special.effects || []) {
        if (effect.type !== 'gain_accuracy') continue;
        if (!caster.scalingBuffs) caster.scalingBuffs = {};
        caster.scalingBuffs.accuracy = (caster.scalingBuffs.accuracy || 0) + effect.value;
        this.updateHeroDisplayStats(caster);
      }
    }
  }

  processHitConfirmedTriggers(game, caster, target, actionType) {
    // Process triggers that activate when the caster successfully hits with an attack or ability
    if (!isSpecialOn(caster)) return;
    
    const specials = specialsOf(caster);
    
    for (const special of specials) {
      if (special.trigger === 'on_self_hit_confirmed' && special.effects) {
        debugLog(` ${caster.name}'s ${special.name} activated after successful ${actionType}!`);
        
        // Collect effects for comprehensive logging
        const specialEffects = [];
        
        for (const effect of special.effects) {
          if (effect.type === 'apply_buff' && effect.effect === 'ac_modifier' && effect.target === 'self') {
            // Apply AC buff to self (like Elementalist's Wind Wall)
            if (!caster.statusEffects) caster.statusEffects = {};
            
            // Track duration if specified
            const duration = effect.duration || 1;
            const durationUnit = effect.duration_unit || 'caster_turn';
            
            // Initialize or increment AC bonus
            if (!caster.statusEffects.windWallAC) {
              caster.statusEffects.windWallAC = {
                bonus: 0,
                duration: duration,
                durationUnit: durationUnit,
                source: caster.name
              };
            }
            
            // Add the AC bonus
            caster.statusEffects.windWallAC.bonus += effect.value;
            
            debugLog(` ${caster.name} gains +${effect.value} AC from ${special.name} (total: +${caster.statusEffects.windWallAC.bonus} AC)`);
            
            // Add to special effects for logging
            specialEffects.push({
              type: 'apply_buff',
              target: caster.name,
              effect: 'ac_modifier',
              value: effect.value,
              message: `gains +${effect.value} AC from successful ${actionType}`
            });
            
            // Update display stats
            this.updateHeroDisplayStats(caster);
          }
        }
        
        // Don't create battle log entries for hit confirmed triggers like Wind Wall
        // These are passive effects that don't need to clutter the log
        // if (specialEffects.length > 0) {
        //   const hitConfirmedLogEntry = this.createSpecialLogEntry(
        //     caster, 
        //     special.name, 
        //     `reactive to successful ${actionType}`, 
        //     null, // no attack roll for reactive abilities
        //     specialEffects
        //   );
        //   
        //   // Add to battle log
        //   if (game && game.battleLog) {
        //     game.battleLog.push(hitConfirmedLogEntry);
        //   }
        // }
      }
    }
  }

  processCasterDurationEffects(game, currentHero) {
    // Check if the current hero should lose untargetable status (Ninja's Vanish)
    if (currentHero.statusEffects?.untargetable && currentHero.statusEffects.untargetableUntil === currentHero.name) {
      console.log(`👻 ${currentHero.name}'s Vanish ends - no longer untargetable`);
      delete currentHero.statusEffects.untargetable;
      delete currentHero.statusEffects.untargetableAttacker;
      delete currentHero.statusEffects.untargetableAttackerId;
      delete currentHero.statusEffects.untargetableUntil;
      delete currentHero.statusEffects.untargetableDuration;
    }
    // Vanish is once per round: it can trigger again from Ninja's turn start
    if (currentHero.statusEffects) delete currentHero.statusEffects.vanishUsedThisRound;

    // Stat modifiers that last until this caster's turn starts expire now
    this.expireCasterStatModifiers(game, currentHero);
  }

  // Removes the 'caster_turn' stat modifiers (Ranger's Piercing Shot) the caster put on any hero,
  // at the caster's next turn or when it dies, and refreshes the Defense shown and used in rolls.
  expireCasterStatModifiers(game, casterHero) {
    game.players.forEach(player => {
      player.team.forEach(hero => {
        if (hero.statusEffects?.statModifierCasters && hero.statusEffects?.statModifierUnits) {
          const expiredModifiers = [];
          
          Object.keys(hero.statusEffects.statModifierCasters).forEach(modifierKey => {
            const caster = hero.statusEffects.statModifierCasters[modifierKey];
            const casterId = hero.statusEffects.statModifierCasterIds?.[modifierKey];
            const durationUnit = hero.statusEffects.statModifierUnits[modifierKey];
            
            // Match the caster by id: the enemy team may have a hero with the same name
            const isCaster = casterId ? casterId === casterHero.id : caster === casterHero.name;
            if (isCaster && durationUnit === 'caster_turn') {
              const [stat] = modifierKey.split('_');
              
              // Remove the stat modifier
              if (hero.statusEffects.statModifiers?.[stat]) {
                debugLog(` ${stat} modifier from ${caster} expired on ${hero.name}`);
                delete hero.statusEffects.statModifiers[stat];
              }
              
              // Clean up tracking data
              expiredModifiers.push(modifierKey);
            }
          });
          
          // Remove expired modifiers from tracking
          expiredModifiers.forEach(key => {
            delete hero.statusEffects.statModifierDurations?.[key];
            delete hero.statusEffects.statModifierCasters[key];
            if (hero.statusEffects.statModifierCasterIds) delete hero.statusEffects.statModifierCasterIds[key];
            delete hero.statusEffects.statModifierUnits[key];
          });
          if (expiredModifiers.length) this.updateHeroDisplayStats(hero);
        }
      });
    });
  }

  // Check if a hero has a conditional effect that's currently active
  hasConditionalEffect(hero, effectType) {
    if (!hero || !isSpecialOn(hero) || !hero.conditionalEffects) return false;

    const specials = specialsOf(hero);
    
    for (const special of specials) {
      // Check if this special is currently active
      if (hero.conditionalEffects[special.name] && special.effects) {
        for (const effect of special.effects) {
          if (effect.type === effectType) {
            return true;
          }
        }
      }
    }
    return false;
  }

  // Check if a hero has a passive modifier (like ignore_taunt)
  hasPassiveModifier(hero, modifierType) {
    if (!hero || !isSpecialOn(hero)) return false;

    const specials = specialsOf(hero);
    
    for (const special of specials) {
      if (special.effects) {
        for (const effect of special.effects) {
          if (effect.type === 'passive_modifier' && effect.effect === modifierType) {
            return true;
          }
        }
      }
    }
    return false;
  }

  // Helper method to check if hero has a special effect (the only copy: two dead ones with the same name, which
  // this later method overrode, were removed)
  hasSpecialEffect(hero, effectType) {
    const specials = specialsOf(hero);
    
    return specials.some(special => {
      if (!special.effects) return false;
      return special.effects.some(effect => effect.effect === effectType);
    });
  }

  processTurnStartEffects(game, hero, player) {
    // Clean up Wind Wall AC bonus at the start of Elementalist's turn
    if (hero.name === 'Elementalist' && hero.statusEffects?.windWallAC) {
      debugLog(` ${hero.name}'s Wind Wall AC bonus expires at turn start`);
      delete hero.statusEffects.windWallAC;
      this.updateHeroDisplayStats(hero);
    }
    
    // Clean up Hoarder's custom silence debuff at the start of Hoarder's turn
    if (hero.name === 'Hoarder') {
      game.players.forEach(p => {
        p.team.forEach(h => {
          const bribe = h.statusEffects?.cannotTargetWithAbility;
          if (bribe && (bribe.ownerId ? bribe.ownerId === hero.id : bribe.owner === 'Hoarder')) {
            debugLog(` ${h.name} can now use abilities against Hoarder (Bribe expired)`);
            delete h.statusEffects.cannotTargetWithAbility;
          }
        });
      });
    }
    
    if (!hero || !isSpecialOn(hero)) return;
    
    const specials = specialsOf(hero);
    
    for (const special of specials) {
      if (special.trigger === 'owner_turn_start') {
        debugLog(` Turn start: ${hero.name}'s ${special.name} activating...`);
        
        for (const effect of special.effects) {
          if (effect.type === 'damage' && effect.target === 'all_others') {
            // Plague Spreader's Aura of Death
            const { rollDiceString } = require('./utils');
            // Collect targets and their damage results for comprehensive logging
            const damageResults = [];
            const areaRolls = []; // { side, slot, rolls, sides }: the dice each hero took, for the battle log
            const areaHits = []; // { hero, playerId, lost }: the HP each hero lost to it, for the animation

            // Deal damage to all other heroes (both teams, excluding the caster), each with its own roll
            game.players.forEach((otherPlayer, side) => {
              otherPlayer.team.forEach((target, slot) => {
                if (target !== hero && target.currentHP > 0) {
                  const damageRoll = rollDiceString(effect.value);
                  const damage = damageRoll.total;
                  areaRolls.push({ side, slot, rolls: damageRoll.rolls, sides: damageRoll.sides });
                  // Negation, HP loss, Vanish, Poison Aura and death all happen in dealDamage
                  // (aura kills credit nobody, so a Bomber does not explode)
                  // (System Failure still blames the Plague Spreader: blame, rule 17)
                  const hpBeforeAura = target.currentHP;
                  const dealt = this.dealDamage(game, target, damage, hero, { source: special.name, killer: null, cause: 'aura_damage', blame: hero });
                  const finalDamage = dealt.final;
                  areaHits.push({ hero: target, playerId: otherPlayer.id, lost: Math.max(0, hpBeforeAura - target.currentHP) });
                  damageResults.push(...dealt.effects);
                  
                  // Add to damage results for comprehensive logging
                  damageResults.push({
                    type: 'damage',
                    target: target.name,
                    damage: finalDamage,
                    damageRoll: damageRoll,
                    newHP: target.currentHP,
                    maxHP: target.HP,
                    message: `deals ${damage} damage to ${target.name}`
                  });
                }
              });
            });
            
            // The animation's note: who the aura reached and what each lost (battleEvents.js soundFields)
            if (areaHits.length > 0) noteSound(game, { type: 'trigger', hero, playerId: player.id, special: special.name, hits: areaHits });

            // Add comprehensive special log entry for turn start effect
            if (damageResults.length > 0) {
              const turnStartLogEntry = this.createSpecialLogEntry(
                hero, 
                special.name, 
                { triggeredBy: 'turn start' }, // Multi-target ability
                null, // No attack roll for automatic damage
                damageResults
              );
              turnStartLogEntry.areaRolls = areaRolls;
              
              // Add to battle log (if we have a turn start effects system)
              if (!game.turnStartEffects) {
                game.turnStartEffects = [];
              }
              game.turnStartEffects.push(turnStartLogEntry);
            }
          }
        }
      }
    }
  }

  // Function to check and update HP-based conditional abilities
  checkHPConditions(game, hero) {
    if (!hero || !isSpecialOn(hero) || hero.currentHP <= 0) return;

    const specials = specialsOf(hero);
    let conditionsChanged = false;

    for (const special of specials) {
      if (!special.condition) continue;

      const wasActive = hero.conditionalEffects?.[special.name] || false;
      let isActive = false;

      // Check different HP-based conditions
      if (special.condition === 'self_hp_lt_10') {
        isActive = hero.currentHP < 10;
      } else if (special.condition === 'self_hp_lt_11') {
        isActive = hero.currentHP < 11;
      } else if (special.condition === 'self_hp_lt_9') {
        isActive = hero.currentHP <= 8; // Dragon Rider dismounts at 8 HP or below
      } else if (special.condition === 'beast_active') {
        isActive = hero.statusEffects && hero.statusEffects.beast_active;
      } else if (special.condition === 'beast_inactive') {
        isActive = !hero.statusEffects || !hero.statusEffects.beast_active;
      }
      // Add more conditions as needed for other thresholds

      // If condition status changed, update the hero
      if (wasActive !== isActive) {
        conditionsChanged = true;
        
        if (!hero.conditionalEffects) {
          hero.conditionalEffects = {};
        }
        
        hero.conditionalEffects[special.name] = isActive;
        
        if (isActive) {
          debugLog(` ${hero.name}'s ${special.name} activated (HP: ${hero.currentHP})`);
          
          // Apply conditional effects
          if (special.effects) {
            for (const effect of special.effects) {
              if (effect.type === 'stat_modifier' && effect.stat) {
                // Add stat modifier buffs
                if (!hero.conditionalBuffs) hero.conditionalBuffs = {};
                if (!hero.conditionalBuffs[special.name]) {
                  hero.conditionalBuffs[special.name] = [];
                }
                hero.conditionalBuffs[special.name].push({
                  stat: effect.stat,
                  value: effect.value,
                  source: special.name
                });
              } else if (effect.type === 'permanent_stat_modifier' && effect.stat) {
                // For Dragon Rider's permanent AC loss
                if (!hero.permanentBuffs) hero.permanentBuffs = {};
                if (!hero.permanentBuffs[special.name]) {
                  hero.permanentBuffs[special.name] = [];
                }
                hero.permanentBuffs[special.name].push({
                  stat: effect.stat,
                  value: effect.value,
                  source: special.name
                });
                debugLog(` ${hero.name} permanently loses ${Math.abs(effect.value)} ${effect.stat} from ${special.name}`);
              } else if (effect.type === 'disable_ability' && effect.permanent) {
                // For Dragon Rider's permanent ability disable
                if (!hero.permanentDisables) hero.permanentDisables = {};
                hero.permanentDisables.abilities = true;
                debugLog(` ${hero.name}'s abilities permanently disabled by ${special.name}`);
              }
            }
          }
        } else {
          // Check if this is a permanent condition that should never be reverted
          const isPermanentCondition = special.category === 'conditional_permanent' || 
                                     (special.name === 'Dismount' && hero.name === 'Dragon Rider');
          
          if (!isPermanentCondition) {
            debugLog(` ${hero.name}'s ${special.name} deactivated (HP: ${hero.currentHP})`);
            
            // Remove conditional effects
            if (hero.conditionalBuffs && hero.conditionalBuffs[special.name]) {
              delete hero.conditionalBuffs[special.name];
            }
          } else {
            debugLog(` ${hero.name}'s ${special.name} remains permanently active (cannot be restored by healing)`);
            // Keep the condition active even if HP is restored
            hero.conditionalEffects[special.name] = true;
          }
        }
      }
    }

    // If any conditions changed, update all passive effects in the game
    if (conditionsChanged) {
      this.applyPassiveEffects(game);
    }
  }

  // Get the next hero that should take a turn, maintaining player alternation
  getCurrentTurnInfo(game) {
    // First, check if we have a valid currentPlayerTurn - if not, initialize
    if (game.currentPlayerTurn === undefined) {
      game.currentPlayerTurn = 0; // Start with player 0
      game.playerHeroIndex = [0, 0]; // Track which absolute hero index for each player
    }
    
    // Find the current player's next available hero
    const currentPlayer = game.players[game.currentPlayerTurn];
    if (!currentPlayer || !currentPlayer.team) {
      return null;
    }
    
    // Check if current player has any alive heroes
    const hasAliveHeroes = currentPlayer.team.some(hero => {
      const hp = hero.currentHP !== undefined ? hero.currentHP : (typeof hero.HP === 'string' ? parseInt(hero.HP) : hero.HP);
      return hp > 0;
    });
    
    if (!hasAliveHeroes) {
      // Current player has no alive heroes, check win condition. Only a battle in progress can be decided
      // here: an ended game keeps its result (a forfeit in the draft has empty teams) and a draft has none yet.
      const winner = game.phase === 'battle' ? this.checkWinCondition(game) : null;
      if (winner) {
        game.phase = 'ended';
        game.winner = winner;
      }
      return null;
    }
    
    // Find the next alive hero starting from the current hero index
    let attempts = 0;
    const maxAttempts = currentPlayer.team.length;
    
    while (attempts < maxAttempts) {
      // Ensure hero index stays within team bounds
      if (game.playerHeroIndex[game.currentPlayerTurn] >= currentPlayer.team.length) {
        game.playerHeroIndex[game.currentPlayerTurn] = 0;
      }
      
      const currentHeroIndex = game.playerHeroIndex[game.currentPlayerTurn];
      const currentHero = currentPlayer.team[currentHeroIndex];
      
      // Check if this hero is alive
      const hp = currentHero.currentHP !== undefined ? currentHero.currentHP : (typeof currentHero.HP === 'string' ? parseInt(currentHero.HP) : currentHero.HP);
      
      if (hp > 0) {
        // Found an alive hero
        debugLog(` Current turn: Player ${game.currentPlayerTurn}, Hero ${currentHeroIndex} (${currentHero.name})`);
        
        return {
          playerIndex: game.currentPlayerTurn,
          heroIndex: currentHeroIndex,
          player: currentPlayer,
          hero: currentHero
        };
      }
      
      // This hero is dead, try the next one
      game.playerHeroIndex[game.currentPlayerTurn] = (game.playerHeroIndex[game.currentPlayerTurn] + 1) % currentPlayer.team.length;
      attempts++;
    }
    
    // Should never reach here if hasAliveHeroes was true, but handle it gracefully
    return null;
  }

  // Every turn hand-over (endTurn, or a Mech defeated by its own Self Destruct) counts the turn that starts,
  // for the tally's turns per side. A hand-over that ended the battle starts no turn.
  countTurnStarted(game, nextTurnInfo) {
    if (!nextTurnInfo || game.phase !== 'battle' || !Array.isArray(game.turnsTaken)) return;
    game.turnsTaken[nextTurnInfo.playerIndex] += 1;
  }

  // The turn in progress, counted over both sides (turn 1 is the first hero's turn)
  turnNumber(game) {
    return Array.isArray(game.turnsTaken) ? game.turnsTaken[0] + game.turnsTaken[1] : 0;
  }

  // What the client shows about sudden death; it never counts turns itself
  suddenDeathState(game) {
    const turn = this.turnNumber(game);
    return {
      startsAtTurn: SUDDEN_DEATH_START,
      warningAtTurn: SUDDEN_DEATH_WARNING,
      turn,
      warning: turn >= SUDDEN_DEATH_WARNING && turn < SUDDEN_DEATH_START,
      active: turn >= SUDDEN_DEATH_START,
      turnsLeft: Math.max(0, SUDDEN_DEATH_START - turn), // turns that start before sudden death does
      nextLoss: suddenDeathLoss(turn) // HP every hero loses at the end of this turn (0 before turn 40)
    };
  }

  // Sudden death, at the end of a turn from turn 40 on, after the turn's own end-of-turn work. Every standing
  // hero on both teams loses (turn - 39) HP at once: plain HP loss, so no Defense, shield, negation, Health Link
  // or "when damaged" special answers it, and summons (Beast, Turrets, Totems) are not hit. HP-based
  // conditions (Frenzy, Dismount...) follow the new HP. Then each hero at 0 goes through the normal death path
  // (credited to nobody); an Angel that fell in the same loss can't raise anyone. Applied once per turn, whichever
  // way the turn ends. A battle the turn's own end already decided is left alone (a win is never turned into a tie).
  // Returns the log item { type: 'sudden_death', turn, loss, hits: [{ side, slot, name, lost, hp }] } or null.
  applySuddenDeath(game) {
    if (!game || game.phase !== 'battle' || !Array.isArray(game.turnsTaken)) return null;
    const turn = this.turnNumber(game);
    const loss = suddenDeathLoss(turn);
    if (loss <= 0 || game.suddenDeathTurn === turn) return null;
    if (game.players.some(p => !(p.team || []).some(h => h.currentHP > 0))) return null;
    game.suddenDeathTurn = turn;

    const standing = [];
    const health = [0, 0]; // each side's standing health just before the loss: the tie-break below
    game.players.forEach((player, side) => player.team.forEach((hero, slot) => {
      if (hero.currentHP > 0) { standing.push({ hero, side, slot }); health[side] += hero.currentHP; }
    }));
    const hits = standing.map(({ hero, side, slot }) => {
      const before = hero.currentHP;
      hero.currentHP = Math.max(0, before - loss);
      return { side, slot, name: hero.name, lost: before - hero.currentHP, hp: hero.currentHP };
    });
    standing.forEach(({ hero }) => this.checkHPConditions(game, hero));
    standing.forEach(({ hero }) => {
      if (hero.currentHP <= 0) this.updatePassiveEffectsOnDeath(game, hero, null, 'sudden_death');
    });
    debugLog(` Sudden death at the end of turn ${turn}: every hero loses ${loss} HP`);
    const item = { type: 'sudden_death', turn, loss, hits };
    // More health wins (owner, 2026-12-02): when this loss leaves nobody standing on either team (after every death
    // and any Angel raise), the side whose standing heroes had more health just before it wins; equal is a tie.
    // checkWinCondition reads game.suddenDeathTieBreak, so the win settles through the normal win path.
    if (game.players.every(p => !p.team.some(h => h.currentHP > 0))) {
      const winnerSide = health[0] === health[1] ? null : (health[0] > health[1] ? 0 : 1);
      game.suddenDeathTieBreak = { turn, health: health.slice(), winnerSide };
      item.tieBreak = { health: health.slice(), winnerSide };
    }
    // The server's animation step for it (gameServer.js withBattleEvent), whichever action ended the turn
    if (Array.isArray(game.suddenDeathNotes)) game.suddenDeathNotes.push(item);
    return item;
  }

  // Advance to the next player's turn (strict alternation)
  advanceToNextValidTurn(game) {
    // A stolen hero is never still controlled when the next turn starts (endTurn has already handed it back)
    if (game.control) this.endControl(game, 'turn_end');

    // Initialize tracking if needed
    if (game.currentPlayerTurn === undefined) {
      game.currentPlayerTurn = 0;
      game.playerHeroIndex = [0, 0];
    }
    
    // Advance the current player's hero index to the next hero (using absolute team indices)
    const currentPlayer = game.players[game.currentPlayerTurn];
    if (currentPlayer && currentPlayer.team && currentPlayer.team.length > 0) {
      game.playerHeroIndex[game.currentPlayerTurn] = (game.playerHeroIndex[game.currentPlayerTurn] + 1) % currentPlayer.team.length;
    }
    
    // Clear resurrection animation flags from all heroes (one-time flag)
    game.players.forEach(player => {
      player.team.forEach(hero => {
        if (hero.resurrected) {
          delete hero.resurrected;
          debugLog(` Cleared resurrection animation flag for ${hero.name}`);
        }
        // Clear the revived-this-turn flag
        if (hero.statusEffects?.justResurrected) {
          delete hero.statusEffects.justResurrected;
          debugLog(` Cleared resurrection protection flag for ${hero.name}`);
        }
        // Clear the resurrection logged flag
        if (hero.resurrectionLogged) {
          delete hero.resurrectionLogged;
          debugLog(` Cleared resurrection logged flag for ${hero.name}`);
        }
        // Vanish: the hero that hit Ninja may Focus it only until the end of that turn
        if (hero.statusEffects) {
          delete hero.statusEffects.untargetableAttacker;
          delete hero.statusEffects.untargetableAttackerId;
        }
      });
    });
    
    // Switch to the other player
    game.currentPlayerTurn = 1 - game.currentPlayerTurn;
    
    debugLog(` Advanced turn: Now Player ${game.currentPlayerTurn}'s turn`);
    
    // Get the new turn info
    const nextTurnInfo = this.getCurrentTurnInfo(game);
    
    // Reset action flags for the new turn
    if (nextTurnInfo && nextTurnInfo.player) {
      nextTurnInfo.player.hasUsedAttack = false;
      nextTurnInfo.player.usedAttacks = 0;
      nextTurnInfo.player.hasUsedAbility = false;
      nextTurnInfo.player.twinSpellUsed = false;
      nextTurnInfo.player.twinSpellActive = false;
      nextTurnInfo.player.oneTwoPunchUsed = false;
      nextTurnInfo.player.oneTwoPunchAttacksRemaining = 0;
      // Don't reset monkDeflectUsed here - it only resets on Monk's turn
      
      // Initialize or reset usedAbilities array
      if (!nextTurnInfo.player.usedAbilities) {
        nextTurnInfo.player.usedAbilities = [];
      } else {
        nextTurnInfo.player.usedAbilities = [];
      }
      
      nextTurnInfo.player.selectedTarget = null;
      nextTurnInfo.player.focusLocked = false;
      nextTurnInfo.player.pendingChronoPick = null;

      debugLog(` Reset action flags for player ${game.currentPlayerTurn}`);
    }
    
    // Reset Monk attack count for the new hero
    if (nextTurnInfo && nextTurnInfo.hero) {
      if (nextTurnInfo.hero.name === 'Monk') {
        nextTurnInfo.player.monkAttacksRemaining = 1;
        debugLog(` Reset Monk attacks to 1 for ${nextTurnInfo.hero.name}'s turn`);
      } else {
        nextTurnInfo.player.monkAttacksRemaining = 0;
      }
      
      // Process turn start effects for the new hero
      this.processTurnStartEffects(game, nextTurnInfo.hero, nextTurnInfo.player);
    }
    
    return nextTurnInfo;
  }

  // Legacy method - now delegates to the new system
  buildTurnOrder(game) {
    // This method is kept for compatibility but the new system doesn't use it
    const allAliveHeroes = [];
    
    game.players.forEach((player, playerIndex) => {
      const aliveHeroes = player.team
        .map((hero, heroIndex) => ({ hero, playerIndex, heroIndex }))
        .filter(h => {
          const hp = h.hero.currentHP !== undefined ? h.hero.currentHP : (typeof h.hero.HP === 'string' ? parseInt(h.hero.HP) : h.hero.HP);
          return hp > 0;
        });
      allAliveHeroes.push(...aliveHeroes);
    });
    
    return allAliveHeroes;
  }

  selectTarget(playerId, targetId) {
    debugLog(` selectTarget called by player ${playerId} for target ${targetId}`);
    
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    
    debugLog(` Player ${playerId} mapped to game ${gameId}`);
    debugLog(` Game found: ${!!game}, Game phase: ${game?.phase}`);
    
    if (!game || game.phase !== 'battle') {
      debugLog(` Invalid game state: game=${!!game}, phase=${game?.phase}`);
      return { success: false, error: 'Invalid game state for target selection' };
    }

    const currentTurnInfo = this.getCurrentTurnInfo(game);
    if (!currentTurnInfo || currentTurnInfo.player.id !== playerId) {
      return { success: false, error: 'Not your turn' };
    }

    // The focus is chosen once per turn and is final as soon as it is chosen
    if (currentTurnInfo.player.focusLocked) {
      return { success: false, error: FOCUS_LOCKED };
    }

    // Check if hero is taunted - if so, must target the taunting hero (unless it ignores taunts, like Barbarian).
    // The acting hero is the stolen hero while Hacker is in control; a taunt on it is ignored then (rule 15)
    const currentHero = this.getActingHero(game, currentTurnInfo);
    const controlled = currentHero !== currentTurnInfo.hero;
    const canIgnoreTaunt = controlled || this.hasPassiveModifier(currentHero, 'ignore_taunt');
    const taunters = canIgnoreTaunt ? [] : this.livingTaunters(game, currentHero);
    // Taunted by two or more: the choice between them is the player's, and no other enemy will do
    if (taunters.length > 1 && !taunters.some(h => h.name === targetId || h.id === targetId)) {
      return { success: false, error: `${currentHero.name} is taunted and must focus ${this.tauntersText(taunters)}` };
    }
    if (taunters.length > 0) {
      // One taunter: the focus goes to it whatever was asked for. Several: to the one asked for.
      const tauntTarget = taunters.find(h => h.name === targetId || h.id === targetId) || taunters[0];
      currentTurnInfo.player.selectedTarget = tauntTarget.name;
      currentTurnInfo.player.focusLocked = true;
      return {
        success: true,
        gameId,
        selectedTarget: tauntTarget.name,
        forced: true,
        message: `${currentHero.name} must attack ${tauntTarget.name} due to taunt!`,
        gameState: this.getFullGameState(game)
      };
    }

    // Find the target hero (a controlled hero never focuses itself: it stands on Hacker's side now)
    const opponent = game.players[1 - currentTurnInfo.playerIndex];
    const target = opponent.team.find(h => (h.name === targetId || h.id === targetId) && h.currentHP > 0 &&
      !(controlled && h === currentHero));
    
    if (!target) {
      return { success: false, error: 'Invalid target - hero not found or dead' };
    }

    // Vanished heroes can't be focused, except by the attacker that triggered the Vanish
    if (target.statusEffects?.untargetable && target.statusEffects.untargetableAttackerId !== currentHero.id) {
      return { success: false, error: FOCUS_UNTARGETABLE };
    }

    // Set the focus; it is locked for the rest of the turn
    currentTurnInfo.player.selectedTarget = target.name;
    currentTurnInfo.player.focusLocked = true;
    
    // Check for Paladin's Shield of Faith special - triggers when opponent targets adjacent ally
    // (Removed from here - now handled at end of turn)
    
    return {
      success: true,
      gameId,
      selectedTarget: target.name,
      forced: false,
      gameState: this.getFullGameState(game)
    };
  }

  checkPaladinShieldOfFaith(game, attacker, damagedAlly, damage) {
    // Only proceed if damage was dealt by an enemy to an ally (not self-damage, recoil, etc.)
    if (!attacker || !damagedAlly || damage <= 0) return;
    
    debugLog(` Shield of Faith check: ${attacker.name} damaged ${damagedAlly.name} for ${damage} HP`);

    // Rule 25: Paladin never taunts a hero under Hack control (the taunt would bind its own next turn)
    if (this.isControlled(game, attacker)) return;
    
    // Find which team each hero belongs to (by identity: both teams may have a hero with the same name)
    const damagedAllyPlayerIndex = this.getTeamIndex(game, damagedAlly);
    const attackerPlayerIndex = this.getTeamIndex(game, attacker);
    
    // Only trigger if attacker and damaged ally are on different teams (enemy damage)
    if (damagedAllyPlayerIndex === -1 || attackerPlayerIndex === -1 || 
        damagedAllyPlayerIndex === attackerPlayerIndex) {
      debugLog(` Shield of Faith: Not enemy damage - ally player ${damagedAllyPlayerIndex}, attacker player ${attackerPlayerIndex} - SKIPPING`);
      return;
    }
    
    const defendingPlayer = game.players[damagedAllyPlayerIndex];
    
    debugLog(` Shield of Faith: ${attacker.name} (P${attackerPlayerIndex}) damaged ${damagedAlly.name} (P${damagedAllyPlayerIndex}) for ${damage} HP`);
    
    // Find living Paladins with Shield of Faith on the damaged ally's team
    const paladins = defendingPlayer.team.filter(hero => {
      if (hero.name !== 'Paladin' || hero.currentHP <= 0 || !isSpecialOn(hero)) return false;
      
      const specials = specialsOf(hero);
      return specials.some(special => special.name === 'Shield of Faith');
    });
    
    debugLog(` Found ${paladins.length} living Paladins with Shield of Faith on damaged ally's team`);
    
    if (paladins.length === 0) return;
    
    // Check if the damaged ally is adjacent to any Paladin
    for (const paladin of paladins) {
      const paladinIndex = defendingPlayer.team.indexOf(paladin);
      const allyIndex = defendingPlayer.team.indexOf(damagedAlly);
      
      debugLog(` ${paladin.name} at position ${paladinIndex}, ${damagedAlly.name} at position ${allyIndex}`);
      debugLog(` Distance: |${paladinIndex} - ${allyIndex}| = ${Math.abs(paladinIndex - allyIndex)}`);
      
      // Check if ally is adjacent to Paladin (index difference of 1)
      if (Math.abs(paladinIndex - allyIndex) === 1) {
        // Check if attacker is already taunted by this Paladin
        if (tauntsOf(attacker).some(taunt => taunt.target === paladin.name && taunt.appliedBy === paladin.name)) {
          debugLog(` ${attacker.name} is already taunted by ${paladin.name} - Shield of Faith will not trigger again`);
          break; // Skip queuing another taunt from the same Paladin
        }
        
        // Queue taunt to be applied at end of attacker's turn (not immediately)
        if (!game.pendingTaunts) {
          game.pendingTaunts = [];
        }
        
        // The same Paladin queues one taunt per attacker (a taunt queued by another taunter stays)
        game.pendingTaunts = game.pendingTaunts.filter(pendingTaunt =>
          !(pendingTaunt.target === attacker.name && pendingTaunt.targetPlayerIndex === attackerPlayerIndex &&
            (pendingTaunt.appliedById ? pendingTaunt.appliedById === paladin.id : pendingTaunt.appliedBy === paladin.name)));
        
        game.pendingTaunts.push({
          target: attacker.name,
          targetId: attacker.id,
          targetPlayerIndex: attackerPlayerIndex, // Track which team the target is on
          tauntTarget: paladin.name,
          duration: 1, // Lasts until end of attacker's NEXT turn (1 turn duration)
          appliedBy: paladin.name,
          appliedById: paladin.id,
          source: 'Shield of Faith'
        });
        
        debugLog(` ${paladin.name}'s Shield of Faith queued! ${attacker.name} will be taunted at end of turn for damaging adjacent ally ${damagedAlly.name}`);
        
        // Only one Paladin can trigger per damage instance
        break;
      } else {
        debugLog(` ${paladin.name} is not adjacent to ${damagedAlly.name} - no taunt triggered`);
      }
    }
  }

  // (There is deliberately no "find a hero by name anywhere" helper: both players can field the same
  // hero. Use findEnemyHeroByName / findAllyHeroByName, or compare hero objects.)





  validateTargetAgainstTaunt(currentHero, selectedTarget, game = null) {
    // Check if hero can ignore taunts (like Barbarian's Break the Line). A taunt on a hero under Hack control is
    // ignored while it is controlled ("they switched sides", rule 15); it is still there on its own next turn.
    const canIgnoreTaunt = this.hasPassiveModifier(currentHero, 'ignore_taunt') || (!!game && this.isControlled(game, currentHero));
    
    // If hero is taunted and cannot ignore taunts, they must target a taunting hero (any one of them)
    const required = canIgnoreTaunt ? [] : tauntNames(currentHero);
    if (required.length > 0 && !required.includes(selectedTarget)) {
      return {
        valid: false,
        error: `${currentHero.name} is taunted and must target ${required.join(' or ')}`
      };
    }
    return { valid: true };
  }

  // The living enemies taunting `hero`, oldest taunt first (a taunt whose taunter fell binds nothing)
  livingTaunters(game, hero) {
    return tauntNames(hero)
      .map(name => this.findEnemyHeroByName(game, hero, name))
      .filter(taunter => taunter && taunter.currentHP > 0);
  }

  tauntersText(taunters) {
    return taunters.map(h => h.name).join(' or ');
  }

  activateSpecial(playerId) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    
    if (!game || game.phase !== 'battle') {
      return { success: false, error: 'Invalid game state for special activation' };
    }

    const currentTurnInfo = this.getCurrentTurnInfo(game);
    if (!currentTurnInfo || currentTurnInfo.player.id !== playerId) {
      return { success: false, error: 'Not your turn' };
    }

    const player = currentTurnInfo.player;
    // The acting hero: the stolen hero while Hacker is in control (its special is used up for its owner, rule 6)
    const currentHero = this.getActingHero(game, currentTurnInfo);
    const controlledBefore = currentHero !== currentTurnInfo.hero;
    
    if (currentHero?.specialLost) {
      return { success: false, error: `${currentHero.name} lost its special to System Failure` };
    }
    if (!currentHero || !isSpecialOn(currentHero)) {
      return { success: false, error: 'Hero has no special ability' };
    }

    // Check if the special is an activated type
    const special = specialsOf(currentHero).find(s => s.category === 'activated_aoe' || s.category === 'activated_aoe_heal') || null;
    
    if (!special) {
      return { success: false, error: 'Special ability is not manually activatable' };
    }

    // Needs a focus like every action; activated specials hit everyone, so a fallen focus doesn't stop them.
    // C6b: a controlled hero with no enemy to Focus may still use it
    const focusError = this.focusError(game, player, false);
    if (focusError && !this.allowedWithoutFocus(game, player, currentHero, null)) return { success: false, error: focusError };

    // Check if already used (at hero level, persists through resurrection)
    if (!currentHero.permanentDisables) {
      currentHero.permanentDisables = {};
    }
    
    if (currentHero.permanentDisables.special) {
      return { success: false, error: 'Special ability already used this battle' };
    }

    debugLog(` ${currentHero.name} activating ${special.name}!`);

    const opponent = game.players[1 - currentTurnInfo.playerIndex];
    const results = [];

    // Initialize battle log if it doesn't exist
    if (!game.battleLog) {
      game.battleLog = [];
    }

    // Process the special ability effects
    for (const effect of special.effects || []) {
      if (effect.type === 'damage' && effect.target === 'all_heroes') {
        // Mech's Self Destruct - deal damage to ALL heroes (both teams)
        const { rollDiceString } = require('./utils');
        
        debugLog(` ${special.name}: Rolling damage for all heroes`);
        
        // Don't add initial activation log - individual hits/misses will be logged
        
        // Deal damage to all heroes on both teams
        game.players.forEach((targetPlayer, playerIndex) => {
          targetPlayer.team.forEach(target => {
            if (target.currentHP > 0) {
              // Roll attack for this target (each hero gets their own attack roll)
              const advantageDisadvantage = this.hasAdvantageDisadvantage(currentHero, target, false, game);
              const attackRoll = calculateAttackRoll(currentHero.modifiedAccuracy, advantageDisadvantage.advantage, advantageDisadvantage.disadvantage, currentHero);
              const hit = attackRoll.total >= calculateEffectiveDefense(target);
              
              debugLog(` ${special.name} targeting ${target.name}: Roll ${attackRoll.roll}+${currentHero.modifiedAccuracy} = ${attackRoll.total} vs AC ${calculateEffectiveDefense(target)} → ${hit ? 'HIT' : 'MISS'}`);
              
              let finalDamage = 0;
              let damageRoll = null;
              
              if (hit) {
                damageRoll = rollDiceString(effect.value);
                const damage = damageRoll.total;
                // Negation, HP loss, Vanish, Poison Aura and death all happen in dealDamage
                const dealt = this.dealDamage(game, target, damage, currentHero, { source: special.name, cause: 'special_damage' });
                finalDamage = dealt.final;
                
                // Add individual damage log entry for this hero
                game.battleLog.push({
                  type: 'damage',
                  source: currentHero.name,
                  target: target.name,
                  damage: finalDamage,
                  damageRoll: damageRoll,
                  attackRoll: attackRoll.roll,
                  attackTotal: attackRoll.total,
                  targetDefense: calculateEffectiveDefense(target),
                  accuracy: currentHero.modifiedAccuracy,
                  hit: true,
                  isCritical: attackRoll.isCritical || false,
                  newHP: target.currentHP,
                  maxHP: target.HP,
                  specialName: special.name,
                  isSpecial: true,
                  message: `${special.name} deals ${finalDamage} damage to ${target.name}`
                });
                
                results.push({
                  type: 'damage',
                  target: target.name,
                  damage: finalDamage,
                  damageRoll: damageRoll,
                  attackRoll: attackRoll.roll,
                  attackTotal: attackRoll.total,
                  newHP: target.currentHP,
                  maxHP: target.HP,
                  hit: true,
                  isCritical: attackRoll.isCritical || false,
                  message: `${special.name} deals ${finalDamage} damage to ${target.name}`
                });
              } else {
                // Miss - add log entry
                debugLog(` ${special.name} missed ${target.name}`);
                
                game.battleLog.push({
                  type: 'miss',
                  source: currentHero.name,
                  target: target.name,
                  attackRoll: attackRoll.roll,
                  attackTotal: attackRoll.total,
                  targetDefense: calculateEffectiveDefense(target),
                  accuracy: currentHero.modifiedAccuracy,
                  hit: false,
                  specialName: special.name,
                  isSpecial: true,
                  message: `${special.name} missed ${target.name}`
                });
                
                results.push({
                  type: 'miss',
                  target: target.name,
                  attackRoll: attackRoll.roll,
                  attackTotal: attackRoll.total,
                  hit: false,
                  message: `${special.name} missed ${target.name}`
                });
              }
            }
          });
        });

        // If the special has a self-destruct cost, kill the caster
        if (effect.cost?.type === 'self_destruct') {
          debugLog(` ${currentHero.name} self-destructs!`);
          currentHero.currentHP = 0;
          
          this.updatePassiveEffectsOnDeath(game, currentHero, null, 'self_destruct');
        }
      } else if (effect.type === 'heal' && effect.target === 'all_heroes') {
        // Diplomat's Peace Treaty - heal ALL heroes (both teams): its allies (Diplomat itself included) by value,
        // its enemies by enemy_value when the card has one (balance pass 3: 2D6 and 1D6). Allies are the heroes
        // of the side Diplomat fights for: Hacker's team while Diplomat is stolen (rule 5, sideOf).
        const { rollDiceString } = require('./utils');

        console.log(`🕊️ ${special.name}: Rolling healing for all heroes`);

        const areaRolls = []; // { side, slot, rolls, sides }: the dice each hero healed by, for the battle log
        let totalHealed = 0;
        const casterSide = this.sideOf(game, currentHero);

        // Heal all heroes on both teams, each with its own roll
        game.players.forEach((targetPlayer, playerIndex) => {
          targetPlayer.team.forEach((target, slot) => {
            if (target.currentHP > 0) {
              const isAlly = target === currentHero || this.sideOf(game, target) === casterSide;
              const healingRoll = rollDiceString(isAlly ? effect.value : (effect.enemy_value || effect.value));
              const healingAmount = healingRoll.total;
              areaRolls.push({ side: playerIndex, slot, rolls: healingRoll.rolls, sides: healingRoll.sides });
              const oldHP = target.currentHP;
              const missingHP = target.HP - target.currentHP;
              const actualHealing = Math.min(healingAmount, missingHP);
              target.currentHP = Math.min(target.HP, target.currentHP + healingAmount);
              totalHealed += actualHealing;
              
              console.log(`🕊️ ${target.name} healed for ${actualHealing} HP: ${oldHP} → ${target.currentHP}`);
              
              // Clear Cavalier's Ride Down debuff if healed to full HP
              if (target.currentHP === target.HP && target.statusEffects?.rideDownDebuff) {
                debugLog(` ${target.name} healed to full HP - removing Cavalier's Ride Down debuff`);
                delete target.statusEffects.rideDownDebuff;
              }
              
              // Don't push individual heal results - only use comprehensive entry below
            }
          });
        });
        
        // Add comprehensive log entry for Peace Treaty
        const peaceTreatyEntry = {
          type: 'special_comprehensive',
          caster: currentHero.name,
          specialName: special.name,
          isSpecial: true,
          healing: totalHealed,
          areaRolls,
          message: `${currentHero.name} used ${special.name} and healed all heroes`,
          hit: true,
          timestamp: Date.now()
        };
        
        results.push(peaceTreatyEntry);
        game.battleLog.push(peaceTreatyEntry);
      }
    }

    // Mark special as permanently used (persists through resurrection)
    currentHero.permanentDisables.special = true;
    player.hasUsedSpecial = true;

    // Check if the current hero died from self-destruct
    if (controlledBefore) {
      // Under control: a stolen Mech's Self Destruct ends control without ending the turn (Hacker's, or
      // Timekeeper's when it ordered the Hack), unless it took the turn hero down too (rule 21: it still loses its owner the game if it was its team's last hero)
      const winner = this.checkWinCondition(game);
      if (winner) {
        game.phase = 'ended';
        game.winner = winner;
      }
      this.settleControlAfterAction(game, playerId, currentTurnInfo.hero, true);
    } else if (currentHero.currentHP === 0) {
      // Check for game over condition first
      const winner = this.checkWinCondition(game);
      if (winner) {
        game.phase = 'ended';
        game.winner = winner;
        return {
          success: true,
          gameId,
          results,
          gameState: this.getFullGameState(game)
        };
      }
      
      // The Mech's turn is over: drop its focus so nobody sees a stale marker during the next turn
      player.selectedTarget = null;
      player.focusLocked = false;
      player.pendingChronoPick = null;

      // The Mech's turn ends here: sudden death applies as at any other turn's end
      const suddenDeath = this.applySuddenDeath(game);
      if (suddenDeath) {
        results.push(suddenDeath);
        const decided = this.checkWinCondition(game);
        if (decided) {
          game.phase = 'ended';
          game.winner = decided;
          return {
            success: true,
            gameId,
            results,
            gameState: this.getFullGameState(game)
          };
        }
      }

      // Advance to next player's turn since current hero died
      const nextTurnInfo = this.advanceToNextValidTurn(game);
      if (nextTurnInfo) {
        game.currentTurn = nextTurnInfo.playerIndex;

        // Caster-specific expiry at the new hero's turn start, as endTurn does
        this.processCasterDurationEffects(game, nextTurnInfo.hero);
        this.countTurnStarted(game, nextTurnInfo);
      }
    } else {
      // Check for game over condition
      const winner = this.checkWinCondition(game);
      if (winner) {
        game.phase = 'ended';
        game.winner = winner;
      }
    }

    return {
      success: true,
      gameId,
      results,
      ...this.takeControlEffects(game),
      gameState: this.getFullGameState(game)
    };
  }

  // True only when the active hero provably cannot attack, use an ability or activate a special.
  // Target-dependent blocks (taunt, bribe, untargetable) are ignored so a turn is never ended too early.
  hasNoActionsLeft(game) {
    if (!game || game.phase !== 'battle') return false;
    const info = this.getCurrentTurnInfo(game);
    if (!info || !info.hero || game.phase !== 'battle') return false;
    const { player } = info;
    // The acting hero: the stolen hero while Hacker is in control (then "no actions left" ends control)
    const hero = this.getActingHero(game, info);
    const controlled = hero !== info.hero;
    // A Chrono Shift ability pick is still open, so the turn is not over
    if (player.pendingChronoPick) return false;
    // Nothing can happen before a focus, and there may be no enemy left that can be focused. C6b: a controlled
    // hero with no one to Focus may still use a self-only ability or its activated special
    if (!player.selectedTarget && !this.canFocusAnyEnemy(game, player, hero)) {
      return !(controlled && this.canActWithoutFocus(player, hero));
    }
    // A stolen Hacker's Hack can't be used (C13)
    const abilityOpen = this.canHeroUseAbility(player, hero) &&
      !(controlled && (hero.Ability || []).every(a => this.isHackAbility(a)));
    // A fallen focus leaves only the self and area abilities and the activated specials
    if (player.selectedTarget && this.isFocusFallen(game, player)) {
      const usableAbility = abilityOpen &&
        hero.Ability.some(a => !lostWithFallenFocus(classifyAbility(a, hero)) && !(player.usedAbilities || []).includes(a.name) &&
          !(controlled && this.isHackAbility(a)));
      return !usableAbility && !this.canHeroActivateSpecial(hero);
    }
    return !this.canHeroAttack(player, hero) &&
      !abilityOpen &&
      !this.canHeroActivateSpecial(hero);
  }

  // The enemy hero `player` has focused (looked up only on the opposing team), or null
  focusedHero(game, player) {
    if (!player || !player.selectedTarget) return null;
    const index = game.players.indexOf(player);
    if (index === -1) return null;
    const opponent = game.players[1 - index];
    return (opponent && opponent.team.find(h => h.name === player.selectedTarget)) || null;
  }

  // True when a focus is set and that enemy is down (an Angel revive brings it back above 0 HP)
  isFocusFallen(game, player) {
    const focus = this.focusedHero(game, player);
    return !!focus && focus.currentHP <= 0;
  }

  // The refusal for an action, or null: no focus at all, or a damaging action with a fallen focus
  focusError(game, player, damaging) {
    if (!player.selectedTarget) return FOCUS_FIRST;
    if (damaging && this.isFocusFallen(game, player)) return FOCUS_FALLEN;
    return null;
  }

  // Whether selectTarget could succeed for this hero (a living taunter, or a living enemy it may target)
  canFocusAnyEnemy(game, player, hero) {
    const index = game.players.indexOf(player);
    const opponent = game.players[1 - index];
    if (!opponent) return false;
    // A controlled hero ignores a taunt on it (rule 15) and never focuses itself
    const controlled = this.isControlled(game, hero);
    if (!controlled && !this.hasPassiveModifier(hero, 'ignore_taunt') && this.livingTaunters(game, hero).length > 0) return true;
    return opponent.team.some(h => h.currentHP > 0 && !(controlled && h === hero) &&
      (!h.statusEffects?.untargetable || h.statusEffects.untargetableAttackerId === hero.id));
  }

  canHeroAttack(player, hero) {
    if (hero.BasicAttack === '—' || hasSpecialEffect(hero, 'disable_basic_attack')) return false;
    if (hero.statusEffects?.stun?.active || hero.statusEffects?.disableAttack?.active) return false;
    if (hero.name === 'Monk') return (player.monkAttacksRemaining || 0) > 0;
    if (!player.hasUsedAttack) return true;
    const attacksTwice = this.hasConditionalEffect(hero, 'extra_attack_per_turn') || this.hasSpecialEffect(hero, 'attack_twice');
    return attacksTwice && (player.usedAttacks || 0) < 2;
  }

  canHeroUseAbility(player, hero) {
    if (!Array.isArray(hero.Ability) || hero.Ability.length === 0) return false;
    const silenced = hero.statusEffects?.silenced;
    if (silenced === true || (silenced && typeof silenced === 'object' && silenced.active)) return false;
    if (hero.statusEffects?.stun?.active) return false;
    if (hero.permanentDisables?.abilities) return false;

    const canUseTwice = hasSpecialEffect(hero, 'use_ability_twice') ||
      hasSpecialEffect(hero, 'use_twice_per_turn') ||
      (hero.name === 'Sorcerer' && isSpecialOn(hero) && player.twinSpellActive);
    if (!canUseTwice) return !player.hasUsedAbility;

    const used = player.usedAbilities || [];
    if (hero.Ability.length > 1) return hero.Ability.some(a => !used.includes(a.name));
    return used.filter(name => name === hero.Ability[0].name).length < 2;
  }

  canHeroActivateSpecial(hero) {
    if (!isSpecialOn(hero) || hero.permanentDisables?.special) return false;
    const specials = specialsOf(hero);
    return specials.some(s => s.category === 'activated_aoe' || s.category === 'activated_aoe_heal');
  }

  endTurn(playerId) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    
    if (!game || game.phase !== 'battle') {
      return { success: false, error: 'Invalid game state' };
    }

    const currentTurnInfo = this.getCurrentTurnInfo(game);
    if (!currentTurnInfo || currentTurnInfo.player.id !== playerId) {
      return { success: false, error: 'Not your turn' };
    }

    // Hack: the turn ending (the timer, an auto end-turn) hands a stolen hero back first. End-of-turn work
    // below is for the turn hero only (Hacker, or Timekeeper when it ordered the Hack).
    const endedControl = this.endControl(game, 'turn_end');

    // Process end-of-turn effects for current hero
    const endTurnEffects = [];
    if (currentTurnInfo.hero) {
      // Poison ticks go through the shared damage pipeline (not negatable, no attacker). That runs
      // HP-based conditions, Shroomguard's Poison Aura and death processing (Hoarder, auras, etc.)
      const poisonReactions = [];
      const effects = processEndOfTurn(currentTurnInfo.hero, (poisoned, poisonDamage) => {
        poisonReactions.push(...this.dealDamage(game, poisoned, poisonDamage, null, {
          source: 'poison', reducible: false, cause: 'poison'
        }).effects);
      });
      endTurnEffects.push(...effects, ...poisonReactions);
      
      if (effects.some(e => e.type === 'poison_damage' && e.damage > 0)) {
        // Update display stats after HP condition changes
        this.updateHeroDisplayStats(currentTurnInfo.hero);
      }
      
      // Druid Healing Word special: Heal lowest health ally at end of turn
      if (currentTurnInfo.hero.name === 'Druid' && currentTurnInfo.hero.currentHP > 0 && isSpecialOn(currentTurnInfo.hero)) {
        const druidSpecial = specialsOf(currentTurnInfo.hero).find(s => s.name === 'Healing Word' && s.trigger === 'end_of_turn') || null;
        
        if (druidSpecial) {
          // Debug logging
          debugLog(` Druid Healing Word triggered for ${currentTurnInfo.hero.name}`);
          debugLog(` Current player index: ${currentTurnInfo.playerIndex}`);
          debugLog(` Current player team:`, currentTurnInfo.player.team.map(h => `${h.name}(${h.currentHP}/${h.HP})`));
          
          // The hurt ally with the fewest HP (Druid included)
          const lowestHealthAlly = this.pickHurtAllyWithFewestHP(currentTurnInfo.player.team);
          
          if (lowestHealthAlly) {
            debugLog(` Lowest health ally found: ${lowestHealthAlly.name} (${lowestHealthAlly.currentHP}/${lowestHealthAlly.HP})`);
            const { rollDiceString } = require('./utils');
            // The card's heal (1D6 since balance pass 3)
            const healEffect = (druidSpecial.effects || []).find(e => e && e.type === 'heal');
            const healingRoll = rollDiceString((healEffect && healEffect.value) || '1D6');
            const healingAmount = healingRoll.total;
            const oldHP = lowestHealthAlly.currentHP;
            lowestHealthAlly.currentHP = Math.min(lowestHealthAlly.HP, lowestHealthAlly.currentHP + healingAmount);
            this.afterHeal(game, lowestHealthAlly);
            
            debugLog(` ${currentTurnInfo.hero.name}'s Healing Word heals ${lowestHealthAlly.name} for ${healingAmount} HP (${oldHP} → ${lowestHealthAlly.currentHP})`);
            
            // Add comprehensive log entry for Healing Word with "used" in message
            const healingWordLogEntry = {
              type: 'healing_word',
              caster: currentTurnInfo.hero.name,
              target: lowestHealthAlly.name,
              healing: healingAmount,
              healRoll: healingRoll.rolls,
              healSides: healingRoll.sides,
              newHP: lowestHealthAlly.currentHP,
              maxHP: lowestHealthAlly.HP,
              message: `${currentTurnInfo.hero.name} used Healing Word and healed ${lowestHealthAlly.name} for ${healingAmount}`,
              timestamp: Date.now()
            };
            
            endTurnEffects.push(healingWordLogEntry);
          } else {
            debugLog(` Nobody is hurt, no healing needed`);
          }
        }
      }

      // Engineer Turret Damage: Deal damage to random enemies for each active turret at end of turn
      if (currentTurnInfo.hero.name === 'Engineer' && currentTurnInfo.hero.currentHP > 0 && 
          currentTurnInfo.hero.statusEffects && currentTurnInfo.hero.statusEffects.turret_count > 0) {
        
        const turretCount = currentTurnInfo.hero.statusEffects.turret_count;
        console.log(`🔧 ${currentTurnInfo.hero.name}'s ${turretCount} turret(s) activate at end of turn`);
        
        // Get all alive enemies; a Bribed Engineer's Turrets never shoot the Hoarder that bribed it
        // (with only that Hoarder left, the Turrets don't fire)
        const opponent = game.players.find(p => p.id !== currentTurnInfo.player.id);
        const aliveEnemies = opponent.team.filter(hero => hero.currentHP > 0 &&
          !this.isBribeProtected(currentTurnInfo.hero, hero));
        
        if (aliveEnemies.length > 0) {
          // Each turret deals 1D4 damage to a random enemy. Every shot is noted in order (the HP it took, 0 when it
          // was blocked), so the client plays one bolt, one number and one sound per Turret
          const turretHits = [];
          for (let i = 0; i < turretCount; i++) {
            const randomEnemy = aliveEnemies[Math.floor(random() * aliveEnemies.length)];
            const { rollDiceString } = require('./utils');
            const damageRoll = rollDiceString('1D4');
            const damageAmount = damageRoll.total;
            const oldHP = randomEnemy.currentHP;
            
            // Negation, HP loss, Vanish, Poison Aura and death all happen in dealDamage
            const turretShot = this.dealDamage(game, randomEnemy, damageAmount, currentTurnInfo.hero, { source: 'Engineer Turret' });
            const triggeredEffects = turretShot.effects;
            endTurnEffects.push(...triggeredEffects);
            if (turretShot.final > 0) noteSound(game, { type: 'turret', targetHero: randomEnemy, targetPlayerId: opponent.id });
            turretHits.push({ hero: randomEnemy, playerId: opponent.id, lost: Math.max(0, oldHP - randomEnemy.currentHP) });
            
            // Simple turret attack log entry
            const turretAttackLogEntry = {
              type: 'turret_attack',
              caster: currentTurnInfo.hero.name,
              target: randomEnemy.name,
              damage: damageAmount,
              damageRoll: damageRoll.rolls,
              damageSides: damageRoll.sides,
              newHP: randomEnemy.currentHP,
              maxHP: randomEnemy.HP,
              message: `${currentTurnInfo.hero.name} used Deploy Turret - Turret attacked ${randomEnemy.name} for ${damageAmount} damage`,
              timestamp: Date.now()
            };
            
            endTurnEffects.push(turretAttackLogEntry);
            // Nobody left to shoot: the remaining Turrets hold their fire
            for (let j = aliveEnemies.length - 1; j >= 0; j--) if (aliveEnemies[j].currentHP <= 0) aliveEnemies.splice(j, 1);
            if (aliveEnemies.length === 0) break;
          }
          noteSound(game, { type: 'trigger', hero: currentTurnInfo.hero, playerId: currentTurnInfo.player.id, special: 'Turrets', hits: turretHits });
        } else {
          console.log(`🔧 No alive enemies found for turret damage`);
        }
      }

      // Pyromancer Endless Burn: Pyromancer and all enemies each take their own damage roll at end of its turn
      const endTurnHero = currentTurnInfo.hero;
      if (endTurnHero.currentHP > 0 && !endTurnHero.permanentDisables?.special && isSpecialOn(endTurnHero)) {
        const endTurnSpecials = specialsOf(endTurnHero);
        const burnSpecial = endTurnSpecials.find(s => s.trigger === 'owner_turn_end' &&
          s.effects?.some(e => e.type === 'damage' && e.target === 'all_enemies'));
        
        if (burnSpecial) {
          const burnEffect = burnSpecial.effects.find(e => e.type === 'damage' && e.target === 'all_enemies');
          const { rollDiceString } = require('./utils');
          const burnOpponent = currentTurnInfo.player === game.players[0] ? game.players[1] : game.players[0];
          const areaRolls = []; // { side, slot, rolls, sides }: the dice each hero took, for the battle log
          const burnRoll = (owner, burned) => {
            const roll = rollDiceString(burnEffect.value);
            areaRolls.push({ side: game.players.indexOf(owner), slot: owner.team.indexOf(burned), rolls: roll.rolls, sides: roll.sides });
            return roll.total;
          };
          let burnDamage = 0;
          const burnHits = []; // { hero, playerId, lost }: the HP each hero lost to it, for the animation

          for (const enemy of burnOpponent.team.filter(h => h.currentHP > 0)) {
            const hpBeforeBurn = enemy.currentHP;
            const dealt = this.dealDamage(game, enemy, burnRoll(burnOpponent, enemy), endTurnHero, { source: burnSpecial.name, cause: 'special_damage' });
            burnDamage += dealt.final;
            endTurnEffects.push(...dealt.effects);
            burnHits.push({ hero: enemy, playerId: burnOpponent.id, lost: Math.max(0, hpBeforeBurn - enemy.currentHP) });
          }

          // The Pyromancer's own burn: no attacker, and a death is the Pyromancer's own doing
          const hpBeforeOwnBurn = endTurnHero.currentHP;
          const ownBurn = this.dealDamage(game, endTurnHero, burnRoll(currentTurnInfo.player, endTurnHero), null, { source: burnSpecial.name, cause: 'self_burn' });
          burnDamage += ownBurn.final;
          endTurnEffects.push(...ownBurn.effects);
          burnHits.push({ hero: endTurnHero, playerId: currentTurnInfo.player.id, lost: Math.max(0, hpBeforeOwnBurn - endTurnHero.currentHP) });
          // The animation's note: who burned and what each lost (battleEvents.js soundFields)
          noteSound(game, { type: 'trigger', hero: endTurnHero, playerId: currentTurnInfo.player.id, special: burnSpecial.name, hits: burnHits });
          
          endTurnEffects.push({
            type: 'special_comprehensive',
            caster: endTurnHero.name,
            specialName: burnSpecial.name,
            target: 'All enemies',
            damage: burnDamage,
            hit: true,
            areaRolls,
            message: `${endTurnHero.name} used ${burnSpecial.name} and burned itself and all enemies`,
            timestamp: Date.now()
          });
        }
      }
    }

    // Reset turn actions
    currentTurnInfo.player.hasUsedAttack = false;
    currentTurnInfo.player.usedAttacks = 0; // Reset attack counter for Berserker Frenzy
    currentTurnInfo.player.hasUsedAbility = false;
    currentTurnInfo.player.twinSpellUsed = false; // Reset Twin Spell usage for this player (legacy)
    currentTurnInfo.player.twinSpellActive = false; // Reset Twin Spell active state for this player
    currentTurnInfo.player.oneTwoPunchUsed = false; // Reset One-Two Punch usage for this player
    currentTurnInfo.player.monkAttacksRemaining = currentTurnInfo.hero.name === 'Monk' ? 1 : 0; // Reset Monk attack count
    currentTurnInfo.player.oneTwoPunchAttacksRemaining = 0; // Legacy field for compatibility
    // Only reset Monk Deflect at the start of Monk's turn
    if (currentTurnInfo.hero.name === 'Monk') {
      currentTurnInfo.player.monkDeflectUsed = false;
      debugLog(` Reset Monk Deflect for ${currentTurnInfo.hero.name}'s turn`);
    }
    

    
    // Initialize usedAbilities if it doesn't exist (for backward compatibility)
    if (!currentTurnInfo.player.usedAbilities) {
      currentTurnInfo.player.usedAbilities = [];
    } else {
      currentTurnInfo.player.usedAbilities = [];
    }
    currentTurnInfo.player.selectedTarget = null; // Clear target selection
    currentTurnInfo.player.focusLocked = false;
    currentTurnInfo.player.pendingChronoPick = null;

    // Remove first pick silence debuff at end of turn (first player disadvantage cleanup)
    if (currentTurnInfo.hero.statusEffects?.silenced && 
        currentTurnInfo.hero.statusEffects.silenced.source === "First Pick Disadvantage") {
      currentTurnInfo.hero.statusEffects.silenced = false;
      debugLog(` First Pick Silence removed from ${currentTurnInfo.hero.name} at end of turn`);
    }

    // Apply queued taunts from Paladin Shield of Faith
    if (game.pendingTaunts && game.pendingTaunts.length > 0) {
      debugLog(` Applying ${game.pendingTaunts.length} queued taunts at end of ${currentTurnInfo.hero.name}'s turn`);
      
      for (const pendingTaunt of game.pendingTaunts) {
        // Find the hero on the correct team using targetPlayerIndex
        const targetPlayer = game.players[pendingTaunt.targetPlayerIndex];
        const targetHero = targetPlayer ? targetPlayer.team.find(h =>
          pendingTaunt.targetId ? h.id === pendingTaunt.targetId : h.name === pendingTaunt.target) : null;
        // The Paladin is on the opposite side from the hero being taunted
        const paladinHero = game.players[1 - pendingTaunt.targetPlayerIndex]?.team.find(h =>
          pendingTaunt.appliedById ? h.id === pendingTaunt.appliedById : h.name === pendingTaunt.appliedBy);
        // A dead Paladin's taunt never lands
        if (!paladinHero || paladinHero.currentHP <= 0) {
          debugLog(` Skipping ${pendingTaunt.appliedBy}'s queued taunt on ${pendingTaunt.target}: the taunter is dead`);
          continue;
        }
        if (targetHero) {
          if (!targetHero.statusEffects) {
            targetHero.statusEffects = {};
          }
          
          // Already taunted by this Paladin: the taunt is renewed and not logged again. A taunt from another
          // enemy stays beside it (taunts.js): the hero may then Focus either taunter.
          const shouldLog = !isTauntedBy(targetHero, pendingTaunt.tauntTarget);
          if (!shouldLog) debugLog(` ${targetHero.name} already taunted by ${pendingTaunt.appliedBy} - no log entry added`);

          addTaunt(targetHero, {
            target: pendingTaunt.tauntTarget,
            duration: pendingTaunt.duration,
            appliedBy: pendingTaunt.appliedBy,
            source: pendingTaunt.source
          });
          
          debugLog(` ${pendingTaunt.appliedBy}'s Shield of Faith applied! ${targetHero.name} is now taunted to target ${pendingTaunt.tauntTarget}`);
          
          // Add comprehensive special log entry for Shield of Faith taunt
          if (shouldLog) {
            const shieldOfFaithLogEntry = this.createSpecialLogEntry(
              paladinHero,
              'Shield of Faith', 
              null, 
              null,
              [{
                type: 'apply_debuff',
                target: targetHero.name,
                effect: 'taunt',
                tauntTarget: pendingTaunt.tauntTarget,
                message: `taunted ${targetHero.name}`
              }]
            );
            endTurnEffects.push(shieldOfFaithLogEntry);
          }
        }
      }
      
      // Clear the pending taunts
      game.pendingTaunts = [];
    }

    // Sudden death: the last thing a turn's end does
    const suddenDeath = this.applySuddenDeath(game);

    // Advance to next turn
    const nextTurnInfo = this.advanceToNextValidTurn(game);
    if (nextTurnInfo) {
      game.currentTurn = nextTurnInfo.playerIndex;
      
      // Check for caster-specific duration expiry when a new hero's turn starts
      this.processCasterDurationEffects(game, nextTurnInfo.hero);
    }
    
    // Check for win condition
    const winner = this.checkWinCondition(game);
    if (winner) {
      game.phase = 'ended';
      game.winner = winner;
    }
    this.countTurnStarted(game, nextTurnInfo);

    // Include turn start effects and clear them after sending
    const turnStartEffects = game.turnStartEffects || [];
    game.turnStartEffects = []; // Clear for next turn
    
    return {
      success: true,
      gameId,
      currentTurn: game.currentTurn,
      endTurnEffects,
      turnStartEffects,
      suddenDeath, // null unless every hero lost HP to sudden death at this turn's end
      winner: game.winner,
      // Only the return this endTurn made itself; an action that ended control first returns its own
      ...(endedControl ? this.takeControlEffects(game) : {}),
      gameState: this.getFullGameState(game)
    };
  }

  checkWinCondition(game) {
    // Don't check win condition during draft phase
    if (game.phase === 'draft') {
      return null;
    }
    
    // Check if both players have no heroes left (tie condition)
    const player1AliveHeroes = game.players[0].team.filter(h => h.currentHP > 0);
    const player2AliveHeroes = game.players[1].team.filter(h => h.currentHP > 0);
    
    // Both teams fell to the same sudden-death loss: the side with more health just before it wins
    const tieBreak = game.suddenDeathTieBreak;
    if (player1AliveHeroes.length === 0 && player2AliveHeroes.length === 0 && tieBreak && tieBreak.winnerSide !== null) {
      const winnerId = game.players[tieBreak.winnerSide].id;
      this.handleGameCompletion(game.id, winnerId, 'victory').catch(error => {
        console.error('Error awarding victory points for game completion:', error);
      });
      return winnerId;
    }

    if (player1AliveHeroes.length === 0 && player2AliveHeroes.length === 0) {
      console.log('🤝 TIE GAME! Both players have no heroes left!');
      
      // Settle the tie (async, but don't wait). Survival pays no coins per match, but its ties are tallied
      this.handleGameCompletion(game.id, null, 'tie').catch(error => {
        console.error('Error awarding victory points for tie:', error);
      });
      
      return 'TIE';
    }
    
    for (let i = 0; i < game.players.length; i++) {
      const player = game.players[i];
      const aliveHeroes = player.team.filter(h => h.currentHP > 0);
      
      if (aliveHeroes.length === 0) {
        // This player has no heroes left, opponent wins
        const winnerId = game.players[1 - i].id;
        
        // Award victory points for game completion (async, but don't wait)
        this.handleGameCompletion(game.id, winnerId, 'victory').catch(error => {
          console.error('Error awarding victory points for game completion:', error);
        });
        
        return winnerId;
      }
    }
    return null;
  }

  surrenderGame(playerId) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    
    if (!game) {
      return { success: false, error: 'Game not found' };
    }

    // Only allow surrender during battle phase
    if (game.phase !== 'battle') {
      return { success: false, error: 'Can only surrender during battle' };
    }

    // Find the surrendering player and opponent
    const surrenderingPlayerIndex = game.players.findIndex(p => p.id === playerId);
    if (surrenderingPlayerIndex === -1) {
      return { success: false, error: 'Player not found in game' };
    }

    const opponentIndex = 1 - surrenderingPlayerIndex;

    // A hero under Hack control goes home, so the final state shows every card in its own place
    this.endControl(game, 'game_over');

    // The opponent already left (returned to lobby), so there is nobody to forfeit to; just close the game
    if (!game.players[opponentIndex]) {
      game.phase = 'ended';
      game.winner = null;
      return {
        success: true,
        gameId,
        winner: null,
        surrenderedBy: playerId,
        ...this.takeControlEffects(game),
        gameState: this.getFullGameState(game)
      };
    }

    const opponentId = game.players[opponentIndex].id;

    // Set game as ended with opponent as winner
    game.phase = 'ended';
    game.winner = opponentId;

    console.log(`🏳️ Player ${playerId} surrendered! Opponent ${opponentId} wins by forfeit.`);

    // Award victory points for game completion (async, but don't wait)
    this.handleGameCompletion(gameId, opponentId, 'surrender').catch(error => {
      console.error('Error awarding victory points for surrender:', error);
    });

    return {
      success: true,
      gameId,
      winner: opponentId,
      surrenderedBy: playerId,
      ...this.takeControlEffects(game),
      gameState: this.getFullGameState(game)
    };
  }

  // A Survival player leaves a match that is still on (return to lobby, in any phase before the end): the
  // opponent wins as on a surrender, so the server settles it once with checkSurvivalGameCompletion.
  // Returns the surrender-shaped result, or null when there is nothing to forfeit (no match, already over,
  // or nobody left to win it).
  forfeitSurvivalMatch(playerId) {
    const game = this.games.get(this.playerGameMap.get(playerId));
    if (!game || game.mode !== 'survival' || game.phase === 'ended' || game.winner) return null;
    const index = game.players.findIndex(p => p && p.id === playerId);
    const opponent = index === -1 ? null : game.players[1 - index];
    if (!opponent) return null;

    game.phase = 'ended';
    game.winner = opponent.id;
    this.endControl(game, 'game_over'); // a hero under Hack control goes home
    console.log(`🏳️ Player ${playerId} left the Survival match; ${opponent.id} wins by forfeit.`);
    this.handleGameCompletion(game.id, opponent.id, 'surrender').catch(error => {
      console.error('Error settling a Survival match left for the lobby:', error);
    });
    return {
      success: true,
      gameId: game.id,
      winner: opponent.id,
      surrenderedBy: playerId,
      gameState: this.getFullGameState(game)
    };
  }

  // Whether an account is a queue-bot account (queueBot/queueBot.js). gameServer replaces this when the queue bot
  // runs; bot accounts get no coins, quests, achievements or legacy (spec 2026-12-15-queue-bot-design.md section 6).
  isBotUser() {
    return false;
  }

  // The account a seat belongs to. Seats are keyed by socket id, which changes on every reconnect.
  userIdForPlayer(player) {
    if (!player) return null;
    return player.userId ?? this.userSessions.get(player.id) ?? null;
  }

  // A disconnect here keeps the seat open for the grace period instead of dropping the player
  isSeatHeldOnDisconnect(game) {
    return !!game && PVP_MODES.has(game.mode) && RECONNECTABLE_PHASES.has(game.phase) && game.players.length === 2;
  }

  // The live game this account dropped out of, if its seat is still being held
  findHeldSeat(userId) {
    if (userId === null || userId === undefined) return null;
    for (const game of this.games.values()) {
      if (!this.isSeatHeldOnDisconnect(game)) continue;
      const player = game.players.find(p => p.connected === false && sameAccount(this.userIdForPlayer(p), userId));
      if (!player) continue;
      const timer = game.disconnectionTimers && game.disconnectionTimers.get(player.id);
      if (timer && timer.surrendered) continue;
      return { game, player };
    }
    return null;
  }

  // Puts a returning player back in their seat on a new socket. The account (userId) must own the seat;
  // gameId is a hint (old clients send it), playerName is kept only for the old call signature.
  reconnectPlayer(socketId, gameId, playerName, userId) {
    if (userId === null || userId === undefined) {
      return { success: false, error: 'Please log in again to rejoin your game' };
    }

    let seat = null;
    const hinted = gameId ? this.games.get(gameId) : null;
    if (hinted && this.isSeatHeldOnDisconnect(hinted)) {
      const player = hinted.players.find(p => sameAccount(this.userIdForPlayer(p), userId));
      if (player && player.connected === false) seat = { game: hinted, player };
      else if (player && player.id === socketId) {
        return { success: true, gameId: hinted.id, game: hinted, oldPlayerId: socketId, gameState: this.getFullGameState(hinted), reconnected: true };
      }
    }
    if (!seat) seat = this.findHeldSeat(userId);
    if (!seat) {
      return { success: false, error: 'That game is no longer running' };
    }

    const { game, player } = seat;
    const timerData = game.disconnectionTimers && game.disconnectionTimers.get(player.id);
    if (timerData && timerData.surrendered) {
      return { success: false, error: 'You have already been surrendered due to disconnection' };
    }
    // This connection is already playing another live game; taking the seat would orphan that one
    const current = this.games.get(this.playerGameMap.get(socketId));
    if (current && current !== game && this.isSeatHeldOnDisconnect(current)) {
      return { success: false, error: 'You are already in another game' };
    }
    // The time spent away comes out of this player's budget for the game
    if (timerData) player.graceUsedMs = (player.graceUsedMs || 0) + Math.max(0, Date.now() - timerData.since);

    const oldId = player.id;
    if (timerData && timerData.timeoutId) clearTimeout(timerData.timeoutId);
    if (game.disconnectionTimers) game.disconnectionTimers.delete(oldId);
    this.rekeyPlayer(game, oldId, socketId);
    player.connected = true;
    player.userId = userId;
    console.log(`✅ Player ${player.name} reconnected to game ${game.id}`);

    return {
      success: true,
      gameId: game.id,
      game,
      oldPlayerId: oldId,
      // The other player ran out of time while we were both away: we win as soon as we are back
      pendingForfeit: !!game.pendingForfeitBy,
      gameState: this.getFullGameState(game),
      reconnected: true
    };
  }

  // Moves everything keyed by a player's old socket id over to their new one
  rekeyPlayer(game, oldId, newId) {
    if (oldId === newId) return;
    const player = game.players.find(p => p.id === oldId);
    if (player) player.id = newId;
    if (game.winner === oldId) game.winner = newId;
    this.playerGameMap.delete(oldId);
    this.playerGameMap.set(newId, game.id);
    for (const map of [this.survivalStates, this.gauntletRuns]) {
      if (map.has(oldId)) {
        map.set(newId, map.get(oldId));
        map.delete(oldId);
      }
    }
    const userId = this.userSessions.get(oldId);
    if (userId !== undefined && !this.userSessions.has(newId)) this.userSessions.set(newId, userId);
    this.userSessions.delete(oldId);
    for (const spectator of game.spectators || []) {
      if (spectator.spectatingPlayerId === oldId) spectator.spectatingPlayerId = newId;
    }
  }

  // Called for every player socket that closes. Returns { game, player } when the seat is held for a
  // reconnect (the countdown has started), or null when the caller should clean up as before.
  // since: when the player was last heard from (a dropped network is noticed some seconds late)
  handleDisconnect(playerId, since = Date.now()) {
    const gameId = this.playerGameMap.get(playerId);
    if (!gameId) return null;
    const game = this.games.get(gameId);
    const player = game ? game.players.find(p => p.id === playerId) : null;
    if (!game || !player) {
      this.playerGameMap.delete(playerId);
      return null;
    }

    if (this.isSeatHeldOnDisconnect(game)) {
      player.connected = false;
      if (player.userId === undefined || player.userId === null) player.userId = this.userSessions.get(playerId) ?? null;
      // The seat stays mapped so server-driven moves (the draft clock) still find the game
      this.startDisconnectionCountdown(game, playerId, since);
      return { game, player };
    }

    player.connected = false;
    this.playerGameMap.delete(playerId);
    return null;
  }

  // Takes a player out of a game. A game with nobody connected left in it is closed.
  removePlayerFromGame(game, playerId) {
    game.players = game.players.filter(p => p.id !== playerId);
    this.playerGameMap.delete(playerId);
    if (game.players.every(p => p.connected === false)) this.closeGame(game);
  }

  // Lets go of a seat nobody came back to: its old socket id no longer maps to the game or the account
  releaseSeat(game, playerId) {
    if (this.playerGameMap.get(playerId) === game.id) this.playerGameMap.delete(playerId);
    const userId = this.userSessions.get(playerId);
    this.userSessions.delete(playerId);
    // Survival runs are saved to the account as they change
    this.survivalStates.delete(playerId);
    // The server's hook saves the in-memory Gauntlet run (with whatever happened while the player was
    // away) before dropping it, whichever way the game ended
    // (It returns the save's promise, or null; callers that can wait for it do.)
    const saved = this.onSeatReleased ? this.onSeatReleased(playerId, userId) : null;
    this.gauntletRuns.delete(playerId);
    return saved || Promise.resolve();
  }

  // Deletes a game and everything still pointing at it
  closeGame(game) {
    this.clearDisconnectionTimers(game);
    for (const p of game.players) {
      if (p.connected === false) this.releaseSeat(game, p.id);
      else if (this.playerGameMap.get(p.id) === game.id) this.playerGameMap.delete(p.id);
    }
    if (game.tutorial) this.playerGameMap.delete(game.tutorial.botId);
    this.games.delete(game.id);
  }

  clearDisconnectionTimers(game) {
    if (!game.disconnectionTimers) return;
    for (const timer of game.disconnectionTimers.values()) {
      if (timer.timeoutId) clearTimeout(timer.timeoutId);
    }
    game.disconnectionTimers.clear();
  }

  clearAllDisconnectionTimers() {
    for (const game of this.games.values()) this.clearDisconnectionTimers(game);
  }

  hasDisconnectedPlayer(game) {
    return !!game && game.players.some(p => p.connected === false);
  }

  // Draft clock: each ban or pick round lasts DRAFT_TIME_MS. The server calls this about once a second.
  // Returns what happened so the server can tell the players.
  tickDraftTimers(now = Date.now()) {
    const events = [];
    for (const [gameId, game] of this.games) {
      if (game.phase !== 'draft') continue;
      const round = game.currentDraftPhase;
      if (!game.draftClock || game.draftClock.round !== round) {
        game.draftClock = { round, deadline: now + DRAFT_TIME_MS };
        events.push({ kind: 'timer', gameId, round, durationMs: DRAFT_TIME_MS, remainingMs: DRAFT_TIME_MS });
        continue;
      }
      if (now < game.draftClock.deadline) continue;

      for (const player of [...game.players]) {
        // Once the last undecided player has acted the round moves on; the next tick starts its clock
        if (game.phase !== 'draft' || game.currentDraftPhase !== round) break;
        const undecided = round === 0 ? !player.bannedCard : player.team.length < round;
        if (!undecided || !player.draftCards || player.draftCards.length === 0) continue;
        const card = player.draftCards[Math.floor(Math.random() * player.draftCards.length)];
        const result = round === 0 ? this.banCard(player.id, card.name) : this.pickCard(player.id, card.name);
        events.push({ kind: round === 0 ? 'ban' : 'pick', gameId, playerId: player.id, result });
      }
    }
    return events;
  }

  autoDraft(playerId) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    
    if (!game || (game.phase !== 'draft' && game.phase !== 'waiting')) {
      return { success: false, error: 'Invalid game state for auto-draft' };
    }

    // Get all available heroes (exclude banned ones)
    const bannedCards = game.players.map(p => p.bannedCard).filter(Boolean);
    const availableHeroes = this.heroes.filter(hero => !bannedCards.includes(hero.name));
    
    // Use regular shuffle for equal probability
    const shuffled = shuffleArray(availableHeroes);
    
    // Assign 3 random heroes to each player - properly reset each hero
    game.players[0].team = shuffled.slice(0, 3).map(hero => this.resetHeroToOriginalState(hero));
    game.players[1].team = shuffled.slice(3, 6).map(hero => this.resetHeroToOriginalState(hero));
    
    // Set default attack order (same as team order)
    game.players[0].attackOrder = game.players[0].team.map(h => h.name);
    game.players[1].attackOrder = game.players[1].team.map(h => h.name);
    
    // Skip to battle phase
    game.phase = 'initiative';
    game.currentDraftPhase = 3;
    
    console.log('Auto-draft completed:', {
      player1Team: game.players[0].team.map(h => h.name),
      player2Team: game.players[1].team.map(h => h.name)
    });
    
    return {
      success: true,
      gameId,
      gameState: this.getFullGameState(game),
      message: 'Auto-draft completed! Teams assigned randomly.'
    };
  }

  // How long this player may stay away now: each disconnect gets at most reconnectGraceMs, and the game
  // gives each player reconnectBudgetMs in total. Time already spent silent (since) counts against both.
  // Once the budget is gone a further disconnect still gets reconnectMinMs, so the badge is seen briefly.
  disconnectAllowanceMs(player, since, now = Date.now()) {
    const budgetLeft = this.reconnectBudgetMs - (player.graceUsedMs || 0);
    const allowed = Math.min(this.reconnectGraceMs, budgetLeft) - Math.max(0, now - since);
    return Math.max(Math.min(this.reconnectMinMs, this.reconnectGraceMs), allowed);
  }

  startDisconnectionCountdown(game, playerId, since = Date.now()) {
    if (!game.disconnectionTimers) {
      game.disconnectionTimers = new Map();
    }

    // No second countdown for the same seat
    if (game.disconnectionTimers.has(playerId)) {
      console.log(`⏱️ Disconnection countdown already active for player ${playerId}`);
      return;
    }

    const player = game.players.find(p => p.id === playerId);
    if (!player) return;

    const startTime = Date.now();
    const durationMs = this.disconnectAllowanceMs(player, since, startTime);
    console.log(`⏱️ Starting ${Math.round(durationMs / 1000)}-second disconnection countdown for ${player.name}`);

    const timeoutId = setTimeout(() => {
      this.handleDisconnectionTimeout(game.id, playerId).catch(err => console.error('Disconnection timeout failed:', err));
    }, durationMs);

    game.disconnectionTimers.set(playerId, {
      since: Math.min(since, startTime),
      startTime,
      durationMs,
      timeoutId,
      surrendered: false,
      playerName: player.name
    });

    if (this.io) {
      this.io.to(game.id).emit('disconnection-countdown-started', {
        gameId: game.id,
        playerId,
        playerName: player.name,
        remainingTime: Math.ceil(durationMs / 1000),
        remainingMs: durationMs,
        durationMs
      });
    }
  }

  // A player's countdown ran out. The player who stayed wins in any phase (draft, setup, initiative or
  // battle), exactly as if the other had surrendered. If the other player is away too but still inside
  // their own countdown, the win waits for them: it is theirs if they come back, and the game is
  // abandoned (no winner, nothing recorded) if they don't.
  async handleDisconnectionTimeout(gameId, playerId) {
    const game = this.games.get(gameId);
    if (!game || !game.disconnectionTimers) return null;
    const timerData = game.disconnectionTimers.get(playerId);
    if (!timerData || timerData.surrendered) return null;

    const player = game.players.find(p => p.id === playerId);
    if (!player || player.connected) {
      game.disconnectionTimers.delete(playerId);
      return null;
    }

    // The game already finished some other way (a win on the board, a surrender): just let the seat go
    if (!RECONNECTABLE_PHASES.has(game.phase)) {
      game.disconnectionTimers.delete(playerId);
      await this.releaseSeat(game, playerId);
      if (game.players.every(p => p.connected === false)) this.closeGame(game);
      return null;
    }

    timerData.surrendered = true; // from here on this seat cannot be taken back
    player.graceUsedMs = this.reconnectBudgetMs;
    const opponent = game.players.find(p => p.id !== playerId);
    const opponentTimer = opponent && game.disconnectionTimers.get(opponent.id);
    if (opponent && opponent.connected === false && opponentTimer && !opponentTimer.surrendered) {
      game.pendingForfeitBy = playerId;
      console.log(`⏳ ${player.name} ran out of time; ${opponent.name} wins if they come back in time`);
      return { success: true, gameId: game.id, outcome: 'pending' };
    }
    return this.finishDisconnectedGame(game, playerId);
  }

  // The player who was waiting for a win came back: the win is theirs now
  async resolvePendingForfeit(game) {
    const loserId = game.pendingForfeitBy;
    if (!loserId || !RECONNECTABLE_PHASES.has(game.phase)) return null;
    return this.finishDisconnectedGame(game, loserId);
  }

  // Ends a game whose player (loserId) never came back: a forfeit win for the opponent if they are
  // connected, otherwise abandoned with no winner.
  async finishDisconnectedGame(game, loserId) {
    const player = game.players.find(p => p.id === loserId);
    const opponent = game.players.find(p => p.id !== loserId);
    const opponentHere = !!opponent && opponent.connected !== false;
    delete game.pendingForfeitBy;

    let outcome;
    game.phase = 'ended';
    this.endControl(game, 'game_over'); // a hero under Hack control goes home
    if (opponentHere) {
      outcome = 'forfeit';
      game.winner = opponent.id;
      game.endReason = 'disconnect';
      console.log(`🏆 ${opponent.name} wins: ${player.name} did not come back in time`);
      // Victory points are paid like any other win (surrender uses the same path)
      this.handleGameCompletion(game.id, opponent.id, 'disconnect').catch(error => {
        console.error('Error awarding victory points for disconnection forfeit:', error);
      });
    } else {
      outcome = 'abandoned';
      game.winner = null;
      game.endReason = 'abandoned';
      console.log(`🚫 Game ${game.id} abandoned: nobody came back`);
    }

    const result = {
      success: true,
      gameId: game.id,
      outcome,
      winner: game.winner,
      surrenderedBy: loserId,
      byDisconnect: true,
      disconnectedPlayer: loserId,
      disconnectedPlayerName: player.name,
      gameState: this.getFullGameState(game)
    };

    if (this.io) {
      this.io.to(game.id).emit('game-ended-by-disconnection', {
        gameId: game.id,
        outcome,
        winner: game.winner,
        winnerName: outcome === 'forfeit' ? opponent.name : null,
        disconnectedPlayer: loserId,
        disconnectedPlayerName: player.name,
        gameState: result.gameState
      });
    }

    this.clearDisconnectionTimers(game);
    if (this.onDisconnectTimeout) {
      try {
        await this.onDisconnectTimeout(result, game);
      } catch (error) {
        console.error('Disconnection timeout handler failed:', error);
      }
    }

    // A seat nobody came back to is released. A game with nobody connected is closed.
    // A released seat's Gauntlet run is saved before we carry on
    await Promise.all(game.players.filter(p => p.connected === false).map(p => this.releaseSeat(game, p.id)));
    if (outcome !== 'forfeit' || game.players.every(p => p.connected === false)) this.closeGame(game);
    return result;
  }

  getDisconnectionTimer(gameId, playerId) {
    const game = this.games.get(gameId);
    if (!game || !game.disconnectionTimers) return null;

    const timerData = game.disconnectionTimers.get(playerId);
    if (!timerData) return null;

    const durationMs = timerData.durationMs || RECONNECT_GRACE_MS;
    const remainingMs = Math.max(0, durationMs - (Date.now() - timerData.startTime));

    return {
      playerId,
      playerName: timerData.playerName,
      remainingTime: Math.ceil(remainingMs / 1000),
      remainingMs,
      durationMs,
      surrendered: timerData.surrendered
    };
  }

  // Method to inject the io instance for socket communication
  setIo(io) {
    this.io = io;
  }

  getGameState(gameId) {
    const game = this.games.get(gameId);
    return game ? this.getFullGameState(game) : null;
  }

  isPlayerInActiveGame(playerId) {
    const gameId = this.playerGameMap.get(playerId);
    if (!gameId) return false;
    
    const game = this.games.get(gameId);
    if (!game) return false;
    
    // Player is in an active game if the game exists and is in a meaningful phase
    return game.phase !== 'waiting' && game.phase !== 'ended';
  }

  // Drops the player from any matchmaking queue; returns which queues they were in
  cancelQueues(playerId) {
    const result = { draft: false, survival: false };
    const draftIndex = this.draftQueue.findIndex(p => p.playerId === playerId);
    if (draftIndex !== -1) {
      this.draftQueue.splice(draftIndex, 1);
      result.draft = true;
    }
    const survivalIndex = this.survivalQueue.findIndex(p => p.playerId === playerId);
    if (survivalIndex !== -1) {
      this.survivalQueue.splice(survivalIndex, 1);
      result.survival = true;
    }
    return result;
  }

  getFullGameState(game) {
    const currentTurnInfo = this.getCurrentTurnInfo(game);
    const expectedCurrentTurn = currentTurnInfo ? currentTurnInfo.playerIndex : 0;
    
    if (game.currentTurn !== expectedCurrentTurn) {
      console.log(`🚨 TURN MISMATCH: game.currentTurn=${game.currentTurn}, expected=${expectedCurrentTurn}, currentHeroTurn=${game.currentHeroTurn}`);
      if (currentTurnInfo) {
        console.log(`🚨 Current hero: ${currentTurnInfo.hero.name} (Player ${currentTurnInfo.playerIndex})`);
      }
      // Fix the mismatch
      game.currentTurn = expectedCurrentTurn;
    }
    
    // Log draft cards to verify they're being sent
    if (game.phase === 'draft' || game.phase === 'setup') {
      console.log('📤 Sending game state with draft cards:');
      game.players.forEach((p, idx) => {
        if (p.draftCards && p.draftCards.length > 0) {
          console.log(`  Player ${idx + 1} has ${p.draftCards.length} draft cards:`, p.draftCards.map(h => h.name));
        } else {
          console.log(`  Player ${idx + 1} has NO draft cards`);
        }
      });
    }
    
    // The acting hero (the stolen hero while Hacker is in control) drives the action bar. Its own place is
    // sent as playerIndex / heroIndex, with controlled: true; the turn stays Hacker's (currentTurn).
    // No acting hero in the draft: it would be a hero from a team, and so give away a pick before the reveal
    // (players[0]'s first pick in pick round 1). See draftViewFor.
    const turnInfo = game.phase === 'draft' ? null : currentTurnInfo;
    const actingHero = turnInfo ? this.getActingHero(game, turnInfo) : null;
    const actingControlled = !!turnInfo && actingHero !== turnInfo.hero;
    const actingInfo = actingControlled ? { ...turnInfo, hero: actingHero } : turnInfo;

    return {
      id: game.id,
      mode: game.mode, // Include the game mode (survival, draft, random, etc.)
      firstPlayerIndex: game.firstPlayerIndex,
      isFriendly: !!game.isFriendly,
      phase: game.phase,
      players: game.players.map(p => ({
        id: p.id,
        name: p.name,
        connected: p.connected,
        team: p.team || [],
        draftCards: p.draftCards || [],
        currentHeroIndex: p.currentHeroIndex || 0,
        hasUsedAttack: p.hasUsedAttack || false,
        hasUsedAbility: p.hasUsedAbility || false,
        usedAbilities: p.usedAbilities || [],
        usedAttacks: p.usedAttacks || 0,
        selectedTarget: p.selectedTarget || null,
        focusLocked: !!p.focusLocked,
        bannedCard: p.bannedCard,
        attackOrder: p.attackOrder || [],
        initiativeRoll: p.initiativeRoll,
        monkAttacksRemaining: p.monkAttacksRemaining || 0,
        oneTwoPunchAttacksRemaining: p.oneTwoPunchAttacksRemaining || 0,
        profile_icon: p.profile_icon || 'Sorcerer',
        disconnectionTimer: game.disconnectionTimers ? this.getDisconnectionTimer(game.id, p.id) : null
      })),
      currentTurn: game.currentTurn,
      currentHeroTurn: game.currentHeroTurn || 0,
      activeHero: turnInfo ? {
        name: actingInfo.hero.name,
        playerIndex: actingControlled ? game.control.heroSide : turnInfo.playerIndex,
        heroIndex: actingControlled ? game.control.heroSlot : turnInfo.heroIndex,
        ...(actingControlled ? { controlled: true } : {}),
        // One { kind, damaging } per ability of the active hero, in order (Beast Tamer's depends on its beast)
        abilityTargeting: (actingInfo.hero.Ability || []).map(a => classifyAbility(a, actingInfo.hero)),
        // One per ability: true when a Bribe leaves it no one to hit at the current focus (the button says Bribed)
        abilityBribed: (actingInfo.hero.Ability || []).map(a => this.isAbilityBribed(game, actingInfo, a)),
        // Timekeeper only: the allies Chrono Shift can't order now, and why ({ name, error, label })
        ...(actingInfo.hero.name === 'Timekeeper' ? { chronoShiftBlocks: this.chronoShiftBlocks(game, actingInfo) } : {})
      } : null,
      // Hack: who is controlled and by whom ({ by: { side, slot, name }, hero: { side, slot, name } }), or null.
      // The board draws the stolen card over Hacker from this alone (reconnect and spectators included).
      control: this.controlState(game),
      // Sudden death: { startsAtTurn, warningAtTurn, turn, warning, active, turnsLeft, nextLoss }
      suddenDeath: this.suddenDeathState(game),
      currentDraftPhase: game.currentDraftPhase || 0,
      draftTurn: game.draftTurn || 0,
      winner: game.winner,
      endReason: game.endReason || null, // 'disconnect' when the loser never came back
      // Sudden death left nobody standing: { health: [side 0, side 1] just before the loss, winnerSide: 0 | 1 | null
      // (equal: a tie) }, for the end screen's sentence. null in every other match
      suddenDeathResult: game.suddenDeathTieBreak
        ? { health: game.suddenDeathTieBreak.health.slice(), winnerSide: game.suddenDeathTieBreak.winnerSide }
        : null,
      draftCards: game.draftCards,
      battleLog: game.battleLog || [], // Legacy sentences; old clients only. Include battle log for spectators and reconnection
      log: battleLog.tail(game), // The battle log as data: newest entries; clients keep the ones they already have
      // Paladin taunts waiting for end of turn (the site's "Taunt coming" badge); ids, not names
      pendingTaunts: (game.pendingTaunts || []).map(t => ({
        targetId: t.targetId,
        targetPlayerIndex: t.targetPlayerIndex,
        tauntTarget: t.tauntTarget,
        appliedById: t.appliedById
      }))
    };
  }

  // Draft secrecy: a player's ban, and their pick in each pick round, reach nobody else until both players have
  // made theirs. state is a getFullGameState(game) result; this returns the copy the given viewer may see.
  // The viewer's own choice shows at once. Anyone else (the opponent, a spectator, viewerId null) sees for a
  // player who has chosen this round: no ban (ban round) or the team without this round's pick, and the hand
  // from before the choice. Every player gets draftChosen (yes/no) so the waiting state still shows.
  // Outside the draft phase the state is returned as it is: once the round moves on both choices are revealed.
  draftViewFor(game, state, viewerId) {
    if (!state || state.phase !== 'draft' || !Array.isArray(state.players)) return state;
    const round = state.currentDraftPhase || 0;
    const draftCards = state.draftCards ? { ...state.draftCards } : state.draftCards;
    const players = state.players.map((p, index) => {
      const chosen = round === 0 ? !!p.bannedCard : (p.team || []).length >= round;
      const view = { ...p, draftChosen: chosen };
      if (p.id === viewerId || !chosen) return view;
      if (round === 0) view.bannedCard = null;
      else view.team = (p.team || []).slice(0, round - 1);
      const live = game && Array.isArray(game.players) ? game.players.find(x => x.id === p.id) : null;
      const before = live && live.draftHandBefore && live.draftHandBefore.round === round ? live.draftHandBefore.cards : [];
      view.draftCards = before.slice();
      if (draftCards) draftCards[index === 0 ? 'player1' : 'player2'] = view.draftCards.map(h => h.name);
      return view;
    });
    // activeHero names a hero from a team, so it is never sent in the draft (getFullGameState leaves it out too)
    return { ...state, players, draftCards, activeHero: null };
  }

  // A ban or pick result (or any payload with a gameState) as the given viewer may see it (see draftViewFor)
  draftResultFor(game, result, viewerId) {
    if (!result || !result.gameState || result.gameState.phase !== 'draft') return result;
    const gameState = this.draftViewFor(game, result.gameState, viewerId);
    const out = { ...result, gameState };
    if (Array.isArray(result.teams)) out.teams = gameState.players.map(p => (p.team || []).map(h => h.name));
    return out;
  }

  processCounterAttacks(game, defender, attacker, trigger) {
    const results = [];
    
    // Check if the defender has any counter-attack abilities
    if (!isSpecialOn(defender) || defender.currentHP <= 0) return results;
    // Under Hack control a counter only answers an enemy (the controlled hero is its old team's enemy, C8)
    if (game.control && this.sideOf(game, attacker) === this.sideOf(game, defender)) return results;

    const specials = specialsOf(defender);
    
    for (const special of specials) {
      if (special.trigger === trigger) {
        debugLog(` ${defender.name}'s ${special.name} activated! Counter-attacking ${attacker.name}`);
        
        for (const effect of special.effects) {
          if (effect.type === 'damage' && effect.target === 'attacker') {
            // Roll fixed damage (no attack roll needed for counter-attacks)
            const damageRoll = calculateDamage(effect.value, false, false, defender);
            const damage = damageRoll.total;
            
            // Negation, HP loss, Vanish, Poison Aura and death all happen in dealDamage
            const counter = this.dealDamage(game, attacker, damage, defender, { source: special.name, cause: 'counter-attack' });
            results.push(...counter.effects);
            
            debugLog(` ${special.name}: ${defender.name} counter-attacked ${attacker.name} for ${damage} damage (${attacker.currentHP} HP remaining)`);
            
            // Add comprehensive special log entry for counter-attack  
            const counterAttackLogEntry = this.createSpecialLogEntry(
              defender, 
              special.name, 
              `reactive counter-attack when attacked`, 
              damageRoll,
              [{
                type: 'damage',
                target: attacker.name,
                damage: damage,
                damageRoll: damageRoll,
                newHP: attacker.currentHP,
                maxHP: attacker.HP
              }]
            );
            results.push(counterAttackLogEntry);
            
            // Check if the attacker died from counter-attack
            if (counter.died) {
              debugLog(` ${attacker.name} was killed by ${defender.name}'s counter-attack!`);
              results.push({
                type: 'death',
                target: attacker.name,
                cause: 'counter_attack'
              });
            }
          }
        }
        break; // Only trigger one counter-attack per miss
      }
    }
    
    return results;
  }

  processDamageReductionSpecials(game, target, attacker, damage) {
    // Check if target has any damage reduction/negation effects (like Wizard's Arcane Shield)
    if (!isSpecialOn(target) || target.currentHP <= 0 || damage <= 0) {
      return { finalDamage: damage, specialEffects: [] };
    }

    const specials = specialsOf(target);
    const specialLogEntries = [];
    let finalDamage = damage;
    
    for (const special of specials) {
      // Check for Wizard's Arcane Shield
      if (special.trigger === 'on_take_damage_gt_7' && special.name === 'Arcane Shield') {
        // Check if damage is greater than 7 and shield hasn't been used
        if (damage > 7 && !target.statusEffects?.arcaneShieldUsed) {
          debugLog(` ${target.name}'s ${special.name} activated! Damage ${damage} reduced to 0`);
          
          // Mark shield as used for the battle
          if (!target.statusEffects) target.statusEffects = {};
          target.statusEffects.arcaneShieldUsed = true;
          
          // Remove the available status (hide the buff indicator)
          target.statusEffects.arcaneShieldAvailable = false;
          
          // Negate all damage
          finalDamage = 0;
          
          // Create comprehensive special log entry
          const specialLogEntry = this.createSpecialLogEntry(
            target, 
            special.name, 
            `defensive reaction to incoming damage of ${damage}`, 
            null, // no attack roll for defensive abilities
            [{
              type: 'negate_damage',
              target: target.name,
              originalDamage: damage,
              finalDamage: 0,
              message: `negates all damage with ${special.name}`
            }]
          );
          
          specialLogEntries.push(specialLogEntry);
          
          // Add to battle log
          if (game && game.battleLog) {
            game.battleLog.push(specialLogEntry);
          }
          
          break; // Only one damage reduction per attack
        }
      }
      
      // Check for Engineer's Protective Gear (turret sacrifice)
      if (special.trigger === 'on_take_damage' && special.name === 'Protective Gear') {
        // Check if Engineer has turrets to sacrifice
        const turretCount = target.statusEffects?.turret_count || 0;
        if (turretCount > 0) {
          console.log(`🔧 ${target.name}'s ${special.name} activated! Sacrificing turret to negate ${damage} damage`);
          
          // Sacrifice one turret
          target.statusEffects.turret_count = turretCount - 1;
          const gearOwner = game.players.find(p => (p.team || []).includes(target));
          if (gearOwner) noteSound(game, { type: 'sacrifice', hero: target, playerId: gearOwner.id });
          
          // Negate all damage
          finalDamage = 0;
          
          // Create clean log entry for turret sacrifice
          const protectiveGearLogEntry = {
            type: 'protective_gear',
            caster: target.name,
            target: attacker.name,
            message: `${target.name} sacrificed turret to negate ${attacker.name}'s damage`,
            isSpecial: true,
            timestamp: Date.now()
          };
          
          specialLogEntries.push(protectiveGearLogEntry);
          
          // Add to battle log
          if (game && game.battleLog) {
            game.battleLog.push(protectiveGearLogEntry);
          }
          
          break; // Only one damage reduction per attack
        }
      }
    }
    
    return { finalDamage, specialEffects: specialLogEntries };
  }

  processAfterDamageEffects(game, target, attacker, damage) {
    // Check if target has any after-damage effects (like Ninja's Vanish)
    if (!isSpecialOn(target) || target.currentHP <= 0 || damage <= 0) return [];

    const specials = specialsOf(target);
    const specialLogEntries = [];
    
    for (const special of specials) {
      if (special.trigger === 'on_take_damage_after') {
        // Vanish: only enemy damage triggers it, once per round (until Ninja's next turn starts)
        // (Sides follow Hack control: a controlled attacker is its old team's enemy, C8)
        const targetTeam = this.sideOf(game, target);
        const attackerTeam = this.sideOf(game, attacker);
        if (attackerTeam === -1 || attackerTeam === targetTeam) break;
        if (target.statusEffects?.vanishUsedThisRound) break;

        debugLog(` ${target.name}'s ${special.name} activated after taking ${damage} damage from ${attacker.name}`);
        debugLog(` processAfterDamageEffects - target:`, target.name, `attacker:`, attacker.name);
        
        // Add comprehensive special log entry
        const specialLogEntry = this.createSpecialLogEntry(
          target, 
          special.name, 
          `defensive reaction to taking ${damage} damage from ${attacker.name}`, 
          null, // no attack roll for defensive abilities
          [{
            type: 'apply_buff',
            target: target.name,
            effect: 'untargetable',
            message: `can't be Focused until its next turn`
          }]
        );
        
        debugLog(` Created special log entry:`, { caster: specialLogEntry.caster, specialName: specialLogEntry.specialName, message: specialLogEntry.message });
        
        specialLogEntries.push(specialLogEntry);
        
        // Add to battle log
        if (game && game.battleLog) {
          game.battleLog.push(specialLogEntry);
        }
        
        for (const effect of special.effects) {
          if (effect.type === 'apply_buff' && effect.effect === 'untargetable') {
            // Apply untargetable status
            if (!target.statusEffects) {
              target.statusEffects = {};
            }
            
            target.statusEffects.untargetable = true;
            target.statusEffects.vanishUsedThisRound = true;
            target.statusEffects.untargetableAttackerId = attacker.id; // Who can still target, until its turn ends
            target.statusEffects.untargetableAttacker = attacker.name; // The live site reads the name
            target.statusEffects.untargetableUntil = target.name; // Until this hero's turn starts
            console.log(`👻 ${target.name} becomes untargetable until their next turn (Vanish) - but ${attacker.name} can still target them`);
            
            // Set duration tracking
            if (effect.duration && effect.duration_unit === 'turn') {
              target.statusEffects.untargetableDuration = effect.duration;
            }
          }
        }
        break; // Only trigger once per damage instance
      }
    }
    
    return specialLogEntries;
  }

  processOnTakeDamageEffects(game, target, attacker, damage) {
    // Process on_take_damage triggers (like Shroomguard's Poison Aura)
    if (!isSpecialOn(target) || target.currentHP <= 0 || damage <= 0) return [];

    const specials = specialsOf(target);
    const specialLogEntries = [];
    
    for (const special of specials) {
      if (special.trigger === 'on_take_damage' && special.name === 'Poison Aura') {
        debugLog(` ${target.name}'s ${special.name} activated after taking ${damage} damage!`);
        
        // Collect all alive heroes from both teams
        const allHeroes = [];
        game.players.forEach(player => {
          player.team.forEach(hero => {
            if (hero.currentHP > 0) {
              allHeroes.push(hero);
            }
          });
        });
        
        // Apply poison to all alive heroes
        const poisonResults = [];
        allHeroes.forEach(hero => {
          if (!hero.statusEffects) {
            hero.statusEffects = {};
          }
          if (hero.statusEffects.poison === undefined) {
            hero.statusEffects.poison = 0;
          }
          
          // Skip if hero is immune to poison
          if (hero.Immunities && hero.Immunities.includes('poison')) {
            debugLog(` ${hero.name} is immune to poison - skipping`);
            hero.poisonBlocked = (hero.poisonBlocked || 0) + 1; // shown by the battle event (battleEvents.js)
            return;
          }
          
          hero.statusEffects.poison += 1;
          debugLog(` ${hero.name} received 1 poison stack (total: ${hero.statusEffects.poison})`);
          
          poisonResults.push({
            type: 'apply_debuff',
            target: hero.name,
            effect: 'poison',
            value: 1,
            message: `receives 1 Poison stack`
          });
        });
        
        // Create comprehensive special log entry
        const specialLogEntry = this.createSpecialLogEntry(
          target, 
          special.name, 
          `reactive to taking damage`, 
          null, // no attack roll for reactive abilities
          poisonResults
        );
        
        // Override the message to match the requested format
        specialLogEntry.message = `${target.name}'s Poison Aura gave EVERYONE 1 Poison Stack`;
        
        specialLogEntries.push(specialLogEntry);
        
        // Add to battle log
        if (game && game.battleLog) {
          game.battleLog.push(specialLogEntry);
        }
        
        break; // Only trigger once per damage instance
      }
    }
    
    return specialLogEntries;
  }

  // Arcane Archer's Arcane Arrows: bonus damage against enemies the owner has already damaged.
  // includeLost: David ruled that marks made before the special was lost stay and keep their bonus (like
  // Cavalier's Ride Down marks), so the bonus roll reads the special even when lost; recording new marks does not.
  getArcaneArrowsSpecial(hero, { includeLost = false } = {}) {
    if (!hero) return null;
    return specialsOf(hero, { includeLost }).find(s => s && s.condition === 'target_previously_damaged_by_owner') || null;
  }

  // into: the damage roll this bonus joins; its dice are added to it so the board shows them (its total is not changed)
  rollArcaneArrowsBonus(attacker, target, isCritical = false, into = null) {
    const special = this.getArcaneArrowsSpecial(attacker, { includeLost: true });
    const effect = special?.effects?.find(e => e.type === 'damage_modifier');
    if (!effect || !target || !this.hasArcaneMark(attacker, target)) return 0;
    
    // No caster passed so damage stacks and passive buffs are not applied a second time
    const bonusRoll = calculateDamage(String(effect.value).replace('+', ''), isCritical, false, null);
    const bonus = bonusRoll.total;
    if (into && Array.isArray(into.rolls) && Array.isArray(into.sides)) {
      into.rolls.push(...bonusRoll.rolls);
      into.sides.push(...bonusRoll.sides);
    }
    debugLog(` ${attacker.name}'s ${special.name}: +${bonus} damage against previously damaged ${target.name}`);
    return bonus;
  }

  // A mark is kept by hero id (damagedEnemyIds), so in a mirror match it never points at the other team's hero
  // of the same name. damagedEnemies (names) is still written for the card badge; it is read only for marks made
  // before ids were kept.
  hasArcaneMark(attacker, target) {
    if (!attacker || !target) return false;
    if (Array.isArray(attacker.damagedEnemyIds) && target.id) return attacker.damagedEnemyIds.includes(target.id);
    return !!attacker.damagedEnemies?.includes(target.name);
  }

  // Under Hack control the Archer marks its own teammates: its next hit that turn gets the bonus, and endControl
  // takes those marks away again (David, 2026-12-13)
  recordArcaneArrowsTarget(attacker, target, damage) {
    if (damage <= 0 || !target || !this.getArcaneArrowsSpecial(attacker)) return;
    if (!attacker.damagedEnemies) attacker.damagedEnemies = [];
    if (!attacker.damagedEnemies.includes(target.name)) attacker.damagedEnemies.push(target.name);
    if (target.id) {
      if (!attacker.damagedEnemyIds) attacker.damagedEnemyIds = [];
      if (!attacker.damagedEnemyIds.includes(target.id)) attacker.damagedEnemyIds.push(target.id);
    }
  }

  // ---------------------------------------------------------------------------
  // Hero identity. Both players can field the same hero (Random mirrors, Survival,
  // Gauntlet), so a hero must never be looked up by name across both teams. Compare
  // the hero objects themselves, or use these helpers to find which side a hero is on.
  // ---------------------------------------------------------------------------
  getTeamIndex(game, hero) {
    return game.players.findIndex(player => player.team.includes(hero));
  }

  getOwner(game, hero) {
    return game.players[this.getTeamIndex(game, hero)] || null;
  }

  // ---- Hack (Hacker): control of an enemy hero for part of a turn ----
  // The turn is Hacker's own, or Timekeeper's when its Chrono Shift ordered the Hack (spec 2026-12-02).
  // The stolen hero never leaves its own team array, so its stats, buffs and debuffs stay exact and its owner
  // still has a living hero. game.control remembers who is controlled and the turn's own fields:
  //   { hackerId, hackerSide, hackerSlot, heroId, heroSide, heroSlot, saved, marks, acted, turnAbility }
  // saved: the turn player's fields from before the steal (controlTurnFields); acted: the stolen hero has made
  // an action. getCurrentTurnInfo keeps returning the turn hero, so end-of-turn work never runs for the stolen
  // hero; the action handlers ask getActingHero who is acting.

  // The player fields that hold one hero's turn; saved at a steal and put back when control ends
  controlTurnFields() {
    return ['hasUsedAttack', 'usedAttacks', 'hasUsedAbility', 'usedAbilities', 'selectedTarget', 'focusLocked',
      'twinSpellUsed', 'twinSpellActive', 'oneTwoPunchUsed', 'oneTwoPunchAttacksRemaining',
      'monkAttacksRemaining', 'pendingChronoPick'];
  }

  isHackAbility(ability) {
    return !!ability && (ability.primary_effects || []).some(e => e && e.type === 'take_turn_as_enemy');
  }

  // The hero under control, or null
  controlledHero(game) {
    const control = game && game.control;
    if (!control) return null;
    const team = game.players[control.heroSide]?.team || [];
    const hero = team[control.heroSlot];
    return hero && (!control.heroId || hero.id === control.heroId) ? hero : (team.find(h => h.id === control.heroId) || null);
  }

  // The Hacker in control, or null
  controllingHacker(game) {
    const control = game && game.control;
    if (!control) return null;
    const team = game.players[control.hackerSide]?.team || [];
    const hero = team[control.hackerSlot];
    return hero && (!control.hackerId || hero.id === control.hackerId) ? hero : (team.find(h => h.id === control.hackerId) || null);
  }

  isControlled(game, hero) {
    return !!hero && !!game && !!game.control && this.controlledHero(game) === hero;
  }

  // The hero that acts for this turn info: the stolen hero while Hacker's player is in control, else the turn hero
  getActingHero(game, info = null) {
    const turn = info || (game ? this.getCurrentTurnInfo(game) : null);
    if (!turn) return null;
    const control = game && game.control;
    if (control && turn.player && turn.player === game.players[control.hackerSide]) {
      return this.controlledHero(game) || turn.hero;
    }
    return turn.hero;
  }

  // Which side a hero fights for: Hacker's side for the controlled hero, its own side for everyone else
  sideOf(game, hero) {
    if (this.isControlled(game, hero)) return game.control.hackerSide;
    return this.getTeamIndex(game, hero);
  }

  // The heroes standing on a side, in slot order. While a hero is controlled its old slot is empty (null) and it
  // stands in Hacker's slot, over Hacker.
  standingTeam(game, side) {
    const team = (game.players[side] && game.players[side].team) || [];
    const control = game.control;
    if (!control) return team.slice();
    const stolen = this.controlledHero(game);
    return team.map((hero, slot) => {
      if (side === control.heroSide && slot === control.heroSlot) return null;
      if (side === control.hackerSide && slot === control.hackerSlot) return stolen;
      return hero;
    });
  }

  // The player whose side a hero fights for in the rules (reactions, targeting, allies): Hacker's player for the
  // controlled hero, its owner for everyone else. The raw getOwner stays for the win check, snapshots, auras
  // and death bookkeeping.
  getOwnerForRules(game, hero) {
    return game.players[this.sideOf(game, hero)] || null;
  }

  // The living heroes standing on the other side from `hero` (never the hero itself)
  enemiesOf(game, hero) {
    const side = this.sideOf(game, hero);
    if (side === -1) return [];
    return this.standingTeam(game, 1 - side).filter(h => h && h !== hero && h.currentHP > 0);
  }

  // The living heroes standing on `hero`'s side, itself included
  alliesOf(game, hero) {
    const side = this.sideOf(game, hero);
    if (side === -1) return [];
    return this.standingTeam(game, side).filter(h => h && h.currentHP > 0);
  }

  // `team` without the controlled hero (a hero never hits itself); the same array when no one is controlled
  withoutControlled(game, team) {
    if (!game || !game.control || !Array.isArray(team)) return team;
    const stolen = this.controlledHero(game);
    return team.includes(stolen) ? team.filter(h => h !== stolen) : team;
  }

  // Fresh turn fields for the stolen hero, as if its own turn had just started (C1)
  resetControlTurn(player, hero) {
    player.hasUsedAttack = false;
    player.usedAttacks = 0;
    player.hasUsedAbility = false;
    player.usedAbilities = [];
    player.selectedTarget = null;
    player.focusLocked = false;
    player.twinSpellUsed = false;
    player.twinSpellActive = false;
    player.oneTwoPunchUsed = false;
    player.oneTwoPunchAttacksRemaining = 0;
    player.monkAttacksRemaining = hero && hero.name === 'Monk' ? 1 : 0;
    player.pendingChronoPick = null;
  }

  // A Hack hit: save the turn's fields, give the player a fresh turn for the stolen hero, clear the focus.
  // The turn is Hacker's own, or Timekeeper's when Chrono Shift ordered the Hack: getCurrentTurnInfo keeps
  // returning that turn hero throughout, so ending control resumes its turn. turnAbility: the turn hero's ability
  // that started control (Hack, or Chrono Shift), marked used when control ends.
  startControl(game, player, hacker, target) {
    const hackerSide = this.getTeamIndex(game, hacker);
    const heroSide = this.getTeamIndex(game, target);
    if (hackerSide === -1 || heroSide === -1 || hackerSide === heroSide) return false;
    const saved = {};
    for (const field of this.controlTurnFields()) {
      saved[field] = Array.isArray(player[field]) ? player[field].slice() : player[field];
    }
    game.control = {
      hackerId: hacker.id || null,
      hackerSide,
      hackerSlot: game.players[hackerSide].team.indexOf(hacker),
      heroId: target.id || null,
      heroSide,
      heroSlot: game.players[heroSide].team.indexOf(target),
      saved,
      // Arcane Archer's marks from before the steal: the ones it makes while stolen go when control ends
      marks: { damagedEnemies: target.damagedEnemies?.slice(), damagedEnemyIds: target.damagedEnemyIds?.slice() },
      acted: false,
      turnAbility: this.controlTurnAbility(game, hacker)
    };
    this.resetControlTurn(player, target);
    noteSound(game, {
      type: 'control', kind: 'steal', hero: target, playerId: game.players[heroSide].id,
      hacker, hackerPlayerId: player.id
    });
    return true;
  }

  // The name of the turn hero's ability that is starting control: Hack on Hacker's own turn, Chrono Shift when
  // Timekeeper ordered it
  controlTurnAbility(game, hacker) {
    const turn = this.getCurrentTurnInfo(game);
    const turnHero = turn && turn.hero ? turn.hero : hacker;
    const own = turnHero === hacker
      ? (hacker.Ability || []).find(a => this.isHackAbility(a))
      : (turnHero.Ability || []).find(a => a.name === 'Chrono Shift');
    return own ? own.name : 'Hack';
  }

  // Hands the stolen hero back: the turn's saved fields return with the ability that started control used.
  // reason: 'done' | 'button' | 'hero_fell' | 'hacker_fell' | 'turn_end' | 'game_over'. Pushes a control_return
  // item onto game.controlEffects (each action returns them as result.controlEffects). False if no control was on.
  endControl(game, reason) {
    const control = game && game.control;
    if (!control) return false;
    const player = game.players[control.hackerSide];
    const hero = this.controlledHero(game);
    const hacker = this.controllingHacker(game);
    if (player) {
      for (const field of this.controlTurnFields()) {
        const value = control.saved[field];
        player[field] = Array.isArray(value) ? value.slice() : value;
      }
      if (!Array.isArray(player.usedAbilities)) player.usedAbilities = [];
      const hack = (hacker && (hacker.Ability || []).find(a => this.isHackAbility(a))) || null;
      const usedName = control.turnAbility || (hack ? hack.name : 'Hack');
      player.hasUsedAbility = true;
      if (!player.usedAbilities.includes(usedName)) player.usedAbilities.push(usedName);
    }
    if (hero && control.marks) {
      for (const field of ['damagedEnemies', 'damagedEnemyIds']) {
        if (control.marks[field]) hero[field] = control.marks[field].slice();
        else delete hero[field];
      }
    }
    game.control = null;
    if (!Array.isArray(game.controlEffects)) game.controlEffects = [];
    game.controlEffects.push({
      type: 'control_return',
      reason,
      acted: !!control.acted,
      hero: { side: control.heroSide, slot: control.heroSlot, name: hero ? hero.name : null },
      by: { side: control.hackerSide, slot: control.hackerSlot, name: hacker ? hacker.name : null }
    });
    noteSound(game, {
      type: 'control', kind: 'return', reason, hero, playerId: game.players[control.heroSide]?.id,
      hacker, hackerPlayerId: player ? player.id : null
    });
    return true;
  }

  // The control items of this action ({} when there are none), then cleared, like deathTriggerEffects
  takeControlEffects(game) {
    const effects = (game && game.controlEffects) || [];
    if (!effects.length) return {};
    game.controlEffects = [];
    return { controlEffects: effects };
  }

  // After an action while a hero was controlled (or by the Hack that started it). Ends control when the
  // action calls for it, and ends the turn only when the turn hero fell (Hacker on its own turn, Timekeeper
  // when it ordered the Hack: then Hacker falling only ends control). acted: the stolen hero made the action
  // (false for Hack). Returns true when the turn was ended.
  settleControlAfterAction(game, playerId, turnHero, acted = true) {
    if (game.control) {
      if (acted) game.control.acted = true;
      const hero = this.controlledHero(game);
      const hacker = this.controllingHacker(game);
      let reason = null;
      if (!hacker || hacker.currentHP <= 0) reason = 'hacker_fell';
      else if (!hero || hero.currentHP <= 0) reason = 'hero_fell';
      else if (game.phase !== 'battle') reason = 'game_over';
      else if (this.hasNoActionsLeft(game)) reason = 'done';
      if (reason) this.endControl(game, reason);
    }
    if (turnHero && turnHero.currentHP <= 0 && game.phase === 'battle') {
      return !!this.endTurn(playerId).success;
    }
    return false;
  }

  // C6b: true when the controlled hero has no enemy it can Focus but can still use something that needs none
  // (a self-only ability, or an activated special such as Peace Treaty or Self Destruct)
  canActWithoutFocus(player, hero) {
    if (!player || !hero) return false;
    if (this.canHeroUseAbility(player, hero)) {
      const used = player.usedAbilities || [];
      const open = (hero.Ability || []).some(a => !this.isHackAbility(a) && classifyAbility(a, hero).kind === 'self' &&
        (hero.Ability.length > 1 ? !used.includes(a.name) : true));
      if (open) return true;
    }
    return this.canHeroActivateSpecial(hero);
  }

  // C6b for one action: a controlled hero with no focus and no enemy to Focus may use this ability (self-only),
  // or, with ability null, its activated special
  allowedWithoutFocus(game, player, hero, ability) {
    if (!this.isControlled(game, hero) || player.selectedTarget || this.canFocusAnyEnemy(game, player, hero)) return false;
    if (ability === null) return this.canHeroActivateSpecial(hero);
    return !!ability && !this.isHackAbility(ability) && classifyAbility(ability, hero).kind === 'self';
  }

  // The control part of the game state: who is controlled and by whom, or null
  controlState(game) {
    const control = game && game.control;
    if (!control) return null;
    const hero = this.controlledHero(game);
    const hacker = this.controllingHacker(game);
    return {
      by: { side: control.hackerSide, slot: control.hackerSlot, name: hacker ? hacker.name : null },
      hero: { side: control.heroSide, slot: control.heroSlot, name: hero ? hero.name : null }
    };
  }

  // Hack: rolls Hacker's Accuracy against the focus's Defense with the normal advantage and disadvantage (H1).
  // A hit starts control; a miss only uses Hack. A crit does nothing extra. Chrono Shift may order it
  // (commandContext): control then starts on Timekeeper's turn, and Timekeeper's turn carries on after it.
  // No nesting: nothing happens while a hero is already controlled (useAbility and chronoShiftRefusal refuse it).
  processHackAbility(ability, caster, primaryTarget, casterPlayer, opponent, game, attackRoll = null, commandContext = null) {
    const target = primaryTarget;
    // A fallen Hacker never starts control (Chrono Shift can name a fallen ally)
    if (!target || target === caster || target.currentHP <= 0 || caster.currentHP <= 0 || game.control) return [];
    let roll = attackRoll;
    if (!roll) {
      const advantage = this.hasAdvantageDisadvantage(caster, target, true, game);
      roll = calculateAttackRoll(caster.modifiedAccuracy, advantage.advantage, advantage.disadvantage, caster);
    }
    const hit = roll.total >= calculateEffectiveDefense(target);
    this.consumeAdvantageEffects(caster, target);
    const owner = this.getOwner(game, target);
    const controlled = hit ? this.startControl(game, casterPlayer, caster, target) : false;
    if (!hit) {
      noteSound(game, {
        type: 'control', kind: 'miss', hero: target, playerId: owner ? owner.id : null,
        hacker: caster, hackerPlayerId: casterPlayer.id
      });
    }
    const results = [{
      type: 'hack',
      target: target.name,
      hit,
      controlled,
      attackRoll: roll.roll,
      attackTotal: roll.displayTotal || roll.total,
      message: hit ? `${caster.name} hacked ${target.name}` : `${caster.name}'s Hack missed ${target.name}`
    }];
    return [this.createAbilityLogEntry(ability, caster, target, roll, hit, results, commandContext), ...results];
  }

  // Ends control from the Return control button (rule 20). The turn hero's own actions come back (Hacker's with
  // Hack used, or Timekeeper's with Chrono Shift used).
  returnControl(playerId) {
    const gameId = this.playerGameMap.get(playerId);
    const game = this.games.get(gameId);
    if (!game || game.phase !== 'battle') {
      return { success: false, error: 'Invalid game state' };
    }
    const currentTurnInfo = this.getCurrentTurnInfo(game);
    if (!currentTurnInfo || currentTurnInfo.player.id !== playerId) {
      return { success: false, error: 'Not your turn' };
    }
    if (!game.control || game.players[game.control.hackerSide] !== currentTurnInfo.player) {
      return { success: false, error: 'No hero is under your control' };
    }
    this.endControl(game, 'button');
    return {
      success: true,
      gameId,
      results: [],
      ...this.takeControlEffects(game),
      gameState: this.getFullGameState(game)
    };
  }

  // Hero with this name on the opposite side from `viewer` (taunters, Timekeeper targets). Sides follow Hack
  // control: a controlled viewer's enemies are its old team, never itself
  findEnemyHeroByName(game, viewer, name) {
    const index = this.sideOf(game, viewer);
    if (index === -1) return null;
    return this.withoutControlled(game, game.players[1 - index].team).find(h => h.name === name) || null;
  }

  // Why Timekeeper's Chrono Shift can't order this ally at this focus, or null: { error, label }. `error` is the
  // server's refusal, `label` the word the ally picker shows (null: the picker has its own message).
  // An ally that can't use its ability on its own turn can't be ordered to: Silenced, Stunned (includes
  // Silenced), Dismounted (abilities permanently disabled). A Bribed ally obeys the Bribe as on its own turn:
  // with the bribing Hoarder as the living focus, only a self ability may be ordered. abilityIndex: the
  // ability picked (an ally with several); without it the ally is refused only if none of them is allowed.
  chronoShiftRefusal(ally, focus, abilityIndex = null, game = null) {
    if (!ally) return null;
    if (ally.name === 'Timekeeper') {
      return { error: 'Timekeeper cannot command another Timekeeper to avoid paradoxes!', label: null };
    }
    // Chrono Shift may order Hacker to Hack (spec 2026-12-02, changes C13), but never inside control: a
    // Timekeeper that is itself stolen can't start a Hack (control is on only while the stolen hero acts)
    if (game && game.control && (ally.Ability || []).some(a => this.isHackAbility(a))) {
      return { error: "Hacker can't be ordered to Hack", label: "Can't be ordered" };
    }
    if (!Array.isArray(ally.Ability) || ally.Ability.length === 0) {
      return { error: `${ally.name} has no abilities to copy`, label: null };
    }
    if (ally.statusEffects?.stun?.active) return { error: `${ally.name} is stunned and cannot be ordered`, label: 'Stunned' };
    const silenced = ally.statusEffects?.silenced;
    if (silenced === true || (silenced && typeof silenced === 'object' && silenced.active)) {
      return { error: `${ally.name} is silenced and cannot be ordered`, label: 'Silenced' };
    }
    if (ally.permanentDisables?.abilities) {
      return {
        error: `${ally.name} can't use its ability and cannot be ordered`,
        label: ally.name === 'Dragon Rider' ? 'Dismounted' : 'Abilities disabled',
      };
    }
    const bribe = ally.statusEffects?.cannotTargetWithAbility;
    if (bribe && game && focus && focus.currentHP > 0) {
      // As on the ally's own turn: refused when the Bribe leaves the ability no one to hit
      const abilities = abilityIndex === null ? ally.Ability : [ally.Ability[abilityIndex]].filter(Boolean);
      const hasTarget = a => { const t = this.abilityEnemyTargets(game, ally, a, focus); return t === null || t.length > 0; };
      if (!abilities.some(hasTarget)) {
        return { error: `${ally.name} is bribed and cannot be ordered against ${bribe.owner}`, label: `Bribed by ${bribe.owner}` };
      }
    }
    return null;
  }

  // Who a multi-target ability hits, in this order: the focus, then the enemy beside it (Cleave, Thunderclap,
  // Charged Fist) or every living enemy the caster has marked (Arcane Archer's Volley), each once. Used by
  // useAbility, runCommandedAbility and abilityEnemyTargets so the three lists never differ. Marks are read by
  // hero id (hasArcaneMark): mirror-safe. A controlled hero is never among them.
  multiTargets(game, caster, ability, primaryTarget, casterPlayer, opponent) {
    const targets = [primaryTarget];
    for (const effect of ability.primary_effects || []) {
      if (effect.target === 'adjacent_enemy' || effect.target === 'adjacent_enemy_left' || effect.target === 'adjacent_enemy_right') {
        const adjacent = this.resolveEffectTarget(effect, primaryTarget, caster, casterPlayer, opponent, game, null);
        if (adjacent && !targets.includes(adjacent)) targets.push(adjacent);
      } else if (effect.target === 'marked_enemies') {
        for (const enemy of this.withoutControlled(game, opponent.team)) {
          if (enemy && enemy !== caster && enemy.currentHP > 0 && this.hasArcaneMark(caster, enemy) && !targets.includes(enemy)) targets.push(enemy);
        }
      }
    }
    return targets;
  }

  // Volley: whether any living enemy of `caster` (on `opponent`'s side) carries its Arcane mark
  hasLivingArcaneMark(game, caster, opponent) {
    if (!caster || !opponent) return false;
    return this.withoutControlled(game, opponent.team).some(h => h && h !== caster && h.currentHP > 0 && this.hasArcaneMark(caster, h));
  }

  // The hero an ally-aimed ability (Medic's Triage) lands on when no ally was named: its effect's fallback (the hurt
  // ally with the fewest HP). Null for any other ability, or when the fallback finds no one.
  abilityAllyFallback(ability, caster, casterPlayer, opponent, game) {
    if (!ability || !ability.requires_ally_target) return null;
    const effect = [...(ability.primary_effects || []), ...(ability.secondary_effects || [])]
      .find(e => e && e.target === 'selected_ally' && e.fallback_target);
    if (!effect) return null;
    return this.resolveEffectTarget({ ...effect, target: effect.fallback_target }, caster, caster, casterPlayer, opponent, game, null) || null;
  }

  // Cleanse (Medic's Triage): takes every debuff off `hero`. Returns the names of what was removed.
  // Poison, Taunt, Silence (First Pick Disadvantage too), Stun, Disarm, a lowered stat (Ranger's Piercing Shot),
  // Guiding Bolt's advantage mark, Ride Down, Health Link, Bribe, and every enemy Arcane Archer's mark on it.
  // Not removable (they are not statuses on the hero): auras such as Reaper's Aura of Dread, Hack control.
  cleanseDebuffs(game, hero) {
    const removed = [];
    if (!hero) return removed;
    if (!hero.statusEffects) hero.statusEffects = {};
    const se = hero.statusEffects;
    if (se.poison > 0) { se.poison = 0; removed.push('poison'); }
    if (se.taunt) { se.taunt = null; removed.push('taunt'); }
    if (se.silenced === true || (se.silenced && typeof se.silenced === 'object')) { se.silenced = false; removed.push('silence'); }
    if (se.stun) { delete se.stun; removed.push('stun'); }
    if (se.disableAttack) { delete se.disableAttack; removed.push('disarm'); }
    if (se.grantAdvantage) { se.grantAdvantage = null; removed.push('grant_advantage'); }
    if (se.rideDownDebuff) { se.rideDownDebuff = null; removed.push('ride_down'); }
    if (se.health_link) { delete se.health_link; removed.push('health_link'); }
    if (se.cannotTargetWithAbility) { delete se.cannotTargetWithAbility; removed.push('bribe'); }
    // Lowered stats: the whole lowered stat goes, with its tracking (as when it expires)
    const mods = se.statModifiers || {};
    Object.keys(mods).forEach(stat => {
      if (!(mods[stat] < 0)) return;
      delete mods[stat];
      ['statModifierDurations', 'statModifierCasters', 'statModifierCasterIds', 'statModifierUnits', 'statModifierAbilities'].forEach(field => {
        if (!se[field]) return;
        Object.keys(se[field]).forEach(k => { if (k.split('_')[0] === stat) delete se[field][k]; });
      });
      removed.push(`stat_modifier:${stat}`);
    });
    // Arcane marks are kept on the Archer: take this hero off every Archer's list (by id; the name list only
    // when no other hero of that name stands on the hero's side)
    if (game && Array.isArray(game.players)) {
      game.players.forEach(player => (player.team || []).forEach(archer => {
        if (!archer || archer === hero || !this.hasArcaneMark(archer, hero)) return;
        if (Array.isArray(archer.damagedEnemyIds) && hero.id) archer.damagedEnemyIds = archer.damagedEnemyIds.filter(id => id !== hero.id);
        if (Array.isArray(archer.damagedEnemies)) {
          const side = this.getTeamIndex(game, hero);
          const sameName = side === -1 ? [] : game.players[side].team.filter(h => h !== hero && h.name === hero.name);
          if (sameName.length === 0 || !Array.isArray(archer.damagedEnemyIds)) {
            archer.damagedEnemies = archer.damagedEnemies.filter(name => name !== hero.name);
          }
        }
        if (!removed.includes('arcane_mark')) removed.push('arcane_mark');
      }));
    }
    if (removed.length) this.updateHeroDisplayStats(hero);
    return removed;
  }

  // Medic's Last Rites: when a hero dies, each living Medic on its team (not the dead hero, not under Hack control,
  // special on) heals itself and every other living ally for 1D6, a separate roll each. The dead hero's team is its
  // real team; a teammate Hacker controls stands on the other side and is not healed. Summons never die as heroes,
  // so they never set it off. One log piece per Medic: { type: 'last_rites', medic, specialName, heals }.
  processLastRites(game, deadHero, team) {
    for (const medic of team) {
      if (!medic || medic === deadHero || medic.currentHP <= 0 || !isSpecialOn(medic)) continue;
      if (this.isControlled(game, medic)) continue;
      const special = specialsOf(medic).find(s => s && s.trigger === 'on_ally_death');
      const effect = special && (special.effects || []).find(e => e && e.type === 'heal');
      if (!effect) continue;
      const heals = [];
      for (const ally of this.withoutControlled(game, team)) {
        if (!ally || ally.currentHP <= 0) continue;
        const roll = rollDiceString(effect.value);
        const before = ally.currentHP;
        ally.currentHP = Math.min(ally.HP, ally.currentHP + roll.total);
        this.afterHeal(game, ally);
        heals.push({ hero: ally, healing: ally.currentHP - before, rolled: roll.total, healRoll: roll.rolls, healSides: roll.sides });
      }
      if (heals.length === 0) continue;
      debugLog(` ${medic.name}'s ${special.name}: ${heals.map(h => `${h.hero.name} +${h.healing}`).join(', ')}`);
      const owner = this.getOwner(game, medic);
      if (owner) noteSound(game, { type: 'trigger', hero: medic, playerId: owner.id, special: special.name });
      if (!game.deathTriggerEffects) game.deathTriggerEffects = [];
      game.deathTriggerEffects.push({ type: 'last_rites', medic, specialName: special.name, heals });
    }
  }

  // Hoarder's Bribe: true when `enemy` is the Hoarder whose Bribe `caster` is under (only while it lasts).
  // A bribed hero's abilities never touch that Hoarder: no roll, no damage, no status. Basic attacks still do.
  isBribeProtected(caster, enemy) {
    const bribe = caster?.statusEffects?.cannotTargetWithAbility;
    if (!bribe || !enemy) return false;
    return bribe.ownerId ? enemy.id === bribe.ownerId : enemy.name === bribe.owner;
  }

  // The enemies `caster`'s ability would land on at this focus, without a Hoarder its Bribe protects; null for a
  // self ability. Follows the target lists of useAbility and runCommandedAbility: every living enemy for an area
  // ability, the focus and its neighbour for Cleave / Thunderclap / Charged Fist, else the focus.
  abilityEnemyTargets(game, caster, ability, focus) {
    const targeting = classifyAbility(ability, caster);
    if (targeting.kind === 'self') return null;
    // Sides follow Hack control: a controlled caster's enemies are its old team, without itself
    const owner = this.getOwnerForRules(game, caster);
    const opponent = owner ? game.players.find(p => p !== owner) : null;
    if (!opponent) return [];
    let targets = [];
    if (targeting.kind === 'all') {
      targets = this.withoutControlled(game, opponent.team).filter(h => h.currentHP > 0);
    } else if (focus) {
      targets = (ability.target_type === 'multi_target' || ability.category === 'multi_target_damage')
        ? this.multiTargets(game, caster, ability, focus, owner, opponent)
        : [focus];
    }
    return targets.filter(t => !this.isBribeProtected(caster, t));
  }

  // The own-turn Bribe refusal of useAbility, for the state: bribed, a living focus, and no one left to hit
  isAbilityBribed(game, turnInfo, ability) {
    const hero = turnInfo.hero;
    if (!hero.statusEffects?.cannotTargetWithAbility) return false;
    const focus = this.focusedHero(game, turnInfo.player);
    if (!focus || focus.currentHP <= 0) return false;
    const targets = this.abilityEnemyTargets(game, hero, ability, focus);
    return targets !== null && targets.length === 0;
  }

  // The living allies a Timekeeper's Chrono Shift can't order at its current focus (itself excluded)
  chronoShiftBlocks(game, turnInfo) {
    const focus = this.focusedHero(game, turnInfo.player);
    return turnInfo.player.team
      .filter(h => h !== turnInfo.hero && h.currentHP > 0)
      .map(h => ({ hero: h, refusal: this.chronoShiftRefusal(h, focus, null, game) }))
      .filter(({ refusal }) => refusal)
      .map(({ hero, refusal }) => ({ name: hero.name, error: refusal.error, label: refusal.label }));
  }

  // Hero with this name on the same side as `viewer` (a controlled viewer's side is Hacker's: Chrono Shift)
  findAllyHeroByName(game, viewer, name) {
    const owner = this.getOwnerForRules(game, viewer);
    return owner ? owner.team.find(h => h.name === name) || null : null;
  }

  // Stable per-battle id ("<playerIndex>-<heroIndex>") used wherever an effect has to remember its source
  ensureHeroIds(game) {
    game.players.forEach((player, playerIndex) => {
      player.team.forEach((hero, heroIndex) => {
        if (!hero.id) hero.id = `${playerIndex}-${heroIndex}`;
      });
    });
  }

  /**
   * The single place a hero loses HP to damage. Every damage source (attacks, abilities,
   * summons, auras, counters, explosions, reflections, poison) goes through here so the
   * reactions always happen, in the same order:
   *   damage negation (Arcane Shield, Protective Gear) -> HP loss -> HP-based conditions
   *   -> Health Link (Angel) -> Paladin taunt -> Vanish -> Poison Aura -> death processing
   *
   * options:
   *   source     label for logs
   *   reducible  false for damage that must not be negated (poison ticks, self recoil)
   *   isAttack   true for attacks/abilities, which can trigger Paladin's Shield of Faith
   *   reflect    false to stop Health Link reflecting this damage again
   *   killer     who gets credit for a kill (Bomber explosion); defaults to the attacker
   *   cause      death cause label; defaults to source
   *
   * Returns { dealt, final, negated, died, revived, effects }: HP actually lost, the amount after
   * negation, whether it was fully negated, whether the target died, whether this hit killed it
   * and Angel revived it, and log entries.
   */
  dealDamage(game, target, amount, attacker = null, options = {}) {
    const result = { dealt: 0, final: 0, negated: false, died: false, revived: false, effects: [] };
    if (!target || target.currentHP <= 0 || !(amount > 0)) return result;

    const { source = 'damage', reducible = true, isAttack = false, reflect = true } = options;
    const killer = 'killer' in options ? options.killer : attacker;

    let finalDamage = amount;
    if (reducible) {
      const reduction = this.processDamageReductionSpecials(game, target, attacker, amount);
      finalDamage = reduction.finalDamage;
      result.effects.push(...reduction.specialEffects);
    }
    result.final = finalDamage;
    result.negated = finalDamage <= 0;

    if (finalDamage > 0) {
      const hpBefore = target.currentHP;
      target.currentHP = Math.max(0, hpBefore - finalDamage);
      result.dealt = hpBefore - target.currentHP;
      debugLog(` ${target.name} takes ${finalDamage} damage from ${source}: ${hpBefore} → ${target.currentHP}`);

      // Check HP-based conditional abilities (Dragon Rider Dismount, Berserker Frenzy, etc.)
      this.checkHPConditions(game, target);

      if (reflect && target.name === 'Angel') {
        this.processHealthLinkReflection(game, target, finalDamage);
      }

      if (isAttack && attacker) {
        this.checkPaladinShieldOfFaith(game, attacker, target, finalDamage);
      }

      // Reactions only make sense while the target is still standing
      if (target.currentHP > 0) {
        // Vanish: needs someone else to have hit the target
        if (attacker && attacker !== target) {
          result.effects.push(...this.processAfterDamageEffects(game, target, attacker, finalDamage));
        }
        result.effects.push(...this.processOnTakeDamageEffects(game, target, attacker, finalDamage));
      }

      // Every death is processed, also a second one in the turn Angel revived the hero.
      // A revive handles the death that caused it: the hero is alive again, so nothing reprocesses it.
      if (target.currentHP <= 0) {
        this.updatePassiveEffectsOnDeath(game, target, killer, options.cause || source, options.blame || null);
        result.revived = target.currentHP > 0;
      }
    }

    result.died = target.currentHP <= 0;
    return result;
  }

  processHealthLinkReflection(game, angel, actualDamageTaken) {
    // Find all enemies with health_link debuff
    if (!angel || !game || actualDamageTaken <= 0) return;

    debugLog(` Angel (${angel.name}) took ${actualDamageTaken} damage - checking for Health Link targets`);

    const reflectionTargets = [];

    // Check all players and their teams for a health_link applied by THIS Angel
    game.players.forEach(player => {
      player.team.forEach(hero => {
        const link = hero.statusEffects?.health_link;
        if (hero.currentHP > 0 && link && (!link.sourceId || link.sourceId === angel.id)) {
          debugLog(` Found Health Link target: ${hero.name}`);
          reflectionTargets.push(hero);
        }
      });
    });

    if (reflectionTargets.length === 0) {
      debugLog(` No Health Link targets found`);
      return;
    }

    // Reflect damage to all linked targets
    reflectionTargets.forEach(target => {
      const oldHP = target.currentHP;

      // Remove the link first so the reflection can never trigger itself again
      delete target.statusEffects.health_link;

      // Reflected damage can't be negated or reflected again, and a kill is credited as a reflection
      this.dealDamage(game, target, actualDamageTaken, angel, {
        source: 'Health Link reflection',
        cause: 'health_link_reflection',
        reducible: false,
        reflect: false
      });

      debugLog(` Health Link reflected ${actualDamageTaken} damage to ${target.name}: ${oldHP} → ${target.currentHP} HP`);

      // (the health_link debuff was removed above)
      
      // Add to battle log
      if (game.battleLog) {
        game.battleLog.push({
          type: 'health_link_reflection',
          source: angel.name,
          target: target.name,
          damage: actualDamageTaken,
          newHP: target.currentHP,
          maxHP: target.HP,
          specialName: 'Health Link',
          isSpecial: true,
          message: `Health Link reflected ${actualDamageTaken} damage from ${angel.name} to ${target.name}`,
          timestamp: Date.now()
        });
      }
      
    });
  }

  processAngelResurrection(game, dyingHero, killer) {
    // Find Angel on the dying hero's team
    if (!dyingHero || !game) return false;

    // CRITICAL: Prevent resurrection if already resurrected this action
    if (dyingHero.statusEffects?.justResurrected) {
      console.log(`⚠️ ${dyingHero.name} already resurrected this turn - cannot resurrect again`);
      return false; // Return false to allow death processing (Angel can't resurrect twice)
    }
    
    // Prevent duplicate resurrection logs if already logged
    if (dyingHero.resurrectionLogged) {
      console.log(`⚠️ ${dyingHero.name} resurrection already logged - skipping duplicate log`);
      return false;
    }

    // Find which player owns the dying hero
    let angelHero = null;
    let angelOwner = null;

    game.players.forEach(player => {
      player.team.forEach(hero => {
        // Check if this is Angel, is alive, on same team as dying hero, and hasn't used resurrect yet
        if (hero.name === 'Angel' && 
            hero.currentHP > 0 && 
            isSpecialOn(hero) &&
            hero !== dyingHero &&
            player.team.includes(dyingHero) &&
            !hero.statusEffects?.resurrectUsed) {
          angelHero = hero;
          angelOwner = player;
        }
      });
    });

    if (!angelHero) {
      debugLog(` No Angel available to resurrect ${dyingHero.name}`);
      return false;
    }

    debugLog(` Angel found! Resurrecting ${dyingHero.name}...`);

    // target: the hero brought back, so the site can play Resurrect's light on that card
    noteSound(game, { type: 'trigger', hero: angelHero, playerId: angelOwner.id, special: specialsOf(angelHero)[0]?.name || 'Resurrect', target: dyingHero });

    // Mark Angel's resurrect as used
    if (!angelHero.statusEffects) angelHero.statusEffects = {};
    angelHero.statusEffects.resurrectUsed = true;

    // Clear all status effects from the dying hero EXCEPT the resurrection flag.
    // Arcane Shield is once per battle: a used shield stays used, an unused one stays up.
    const shieldUsed = !!dyingHero.statusEffects?.arcaneShieldUsed;
    const shieldAvailable = dyingHero.statusEffects?.arcaneShieldAvailable === true;
    dyingHero.statusEffects = {
      justResurrected: true // Angel revived this hero this turn: it can't be revived again; cleared at turn end
    };
    if (shieldUsed) {
      dyingHero.statusEffects.arcaneShieldUsed = true;
      dyingHero.statusEffects.arcaneShieldAvailable = false;
    } else if (shieldAvailable) {
      dyingHero.statusEffects.arcaneShieldAvailable = true;
    }

    // Resurrect at half health (rounded up)
    const halfHealth = Math.ceil(dyingHero.HP / 2);
    dyingHero.currentHP = halfHealth;
    this.updateHeroDisplayStats(dyingHero); // the cleared statModifiers no longer lower its Defense

    debugLog(` ${dyingHero.name} resurrected at ${halfHealth} HP by Angel`);

    // Add resurrection animation flag
    dyingHero.resurrected = true;
    dyingHero.resurrectionLogged = true; // Flag to prevent duplicate logs

    // Add to battle log - ensure it's visible
    const resurrectionEntry = {
      type: 'special_comprehensive',
      caster: angelHero.name,
      specialName: 'Resurrection',
      target: dyingHero.name,
      message: `${angelHero.name} used Resurrection and restored ${dyingHero.name} to ${halfHealth} HP`,
      hit: true,
      healing: halfHealth,
      newHP: dyingHero.currentHP,
      maxHP: dyingHero.HP,
      isSpecial: true,
      timestamp: Date.now()
    };
    
    if (!game.battleLog) {
      game.battleLog = [];
    }
    game.battleLog.push(resurrectionEntry);
    
    console.log(`📜 Added resurrection entry to battle log:`, resurrectionEntry);

    return true; // Resurrection successful, prevent death
  }

  processBeastTamerAbility(ability, caster, primaryTarget, casterPlayer, opponent, game) {
    const results = [];
    
    // Check if beast is active (status effect)
    const beastActive = caster.statusEffects && caster.statusEffects.beast_active;
    if (!beastActive) {
      // Summon beast
      if (!caster.statusEffects) caster.statusEffects = {};
      caster.statusEffects.beast_active = true;
      
      // Add comprehensive special log entry for beast summoning
      console.log('🔍 Beast Tamer debug - caster:', caster?.name, 'type:', typeof caster);
      const summonSpecialLogEntry = this.createSpecialLogEntry(
        caster, 
        'Call Beast', 
        null, // no trigger context for summoning
        null, // no attack roll for summoning
        [{
          type: 'summon',
          caster: caster.name,
          message: 'summons a Beast companion',
          beastSummoned: true
        }]
      );
      results.push(summonSpecialLogEntry);
    } else {
      // Command beast to attack (auras like Bless change the modified accuracy)
      const advantageDisadvantageForAbility = this.hasAdvantageDisadvantage(caster, primaryTarget, true, game);
      const attackRoll = calculateAttackRoll(caster.modifiedAccuracy, advantageDisadvantageForAbility.advantage, advantageDisadvantageForAbility.disadvantage, caster);
      let abilityHit = attackRoll.total >= calculateEffectiveDefense(primaryTarget);
      
      // A Monk can deflect the beast's attack
      let deflect = null;
      if (abilityHit) {
        deflect = this.tryMonkDeflect(game, caster, primaryTarget, attackRoll.total);
        if (deflect) abilityHit = false;
      }
      this.consumeAdvantageEffects(caster, primaryTarget);
      
      // Roll the damage once so the log, the result and the HP lost always agree.
      // Negation, HP loss, Health Link, Paladin taunt, Vanish, Poison Aura and death all happen in dealDamage.
      let damageRoll = null;
      let dealt = null;
      if (abilityHit) {
        damageRoll = calculateDamage('2D8', attackRoll.isCritical, false, caster);
        dealt = this.dealDamage(game, primaryTarget, Math.max(0, damageRoll.total), caster, { source: 'Command Beast', isAttack: true });
      }
      const damageAmount = dealt ? dealt.final : 0;
      
      // Add comprehensive special log entry for beast command attack  
      const commandSpecialLogEntry = this.createSpecialLogEntry(
        caster, 
        'Command Beast', 
        { target: primaryTarget.name }, // Include target in trigger context
        attackRoll,
        abilityHit ? [{
          type: 'damage',
          target: primaryTarget.name,
          damage: damageAmount,
          damageRoll: damageRoll,
          newHP: primaryTarget.currentHP,
          maxHP: primaryTarget.HP
        }] : []
      );
      results.push(commandSpecialLogEntry);
      
      results.push({
        type: 'attack_roll',
        caster: caster.name,
        target: primaryTarget.name,
        roll: attackRoll,
        accuracy: caster.modifiedAccuracy,
        targetAC: calculateEffectiveDefense(primaryTarget),
        hit: abilityHit,
        hasAdvantage: advantageDisadvantageForAbility.advantage,
        isCritical: attackRoll.isCritical
      });
      if (abilityHit) {
        results.push({
          type: 'damage',
          caster: caster.name,
          target: primaryTarget.name,
          damage: damageAmount,
          damageRoll: damageRoll,
          newHP: primaryTarget.currentHP,
          maxHP: primaryTarget.HP,
          message: `Beast deals ${damageAmount} damage to ${primaryTarget.name}!`
        });
        results.push(...dealt.effects);
      } else if (deflect) {
        results.push(deflect.logEntry);
      } else {
        results.push({
          type: 'miss',
          caster: caster.name,
          target: primaryTarget.name,
          message: `Beast's attack misses ${primaryTarget.name}!`
        });
      }
    }
    
    // Return only special comprehensive entries and essential system entries to avoid duplicates
    const filteredResults = results.filter(result => 
      result.type === 'special_comprehensive' ||
      result.type === 'attack_roll' ||
      result.type === 'damage' ||
      result.type === 'miss' ||
      result.type === 'summon'
    );
    
    return filteredResults;
  }

  // Chrono Shift: Timekeeper does not roll. The chosen ally uses its ability on the focus and makes
  // every roll itself, with its own accuracy, exactly as if it had used the ability on its own turn.
  processTimekeeperAbility(ability, caster, primaryTarget, casterPlayer, opponent, game, allyTarget) {
    const results = [];

    // No ally named yet: the ally is picked in the frontend
    if (!allyTarget) {
      results.push({
        type: 'chrono_shift_hit',
        caster: caster.name,
        message: `${caster.name} used ${ability.name}! Now select an ally to command.`,
        target: primaryTarget.name,
        needsAllySelection: true
      });
      return results;
    }

    const allyToCommand = this.findAllyHeroByName(game, caster, allyTarget);
    if (!allyToCommand) {
      results.push({ type: 'error', message: 'Invalid ally selection for Chrono Shift' });
      return results;
    }

    const allyAbilities = allyToCommand.Ability;
    if (!allyAbilities || allyAbilities.length === 0) {
      results.push({ type: 'error', message: `${allyToCommand.name} has no abilities to copy` });
      return results;
    }

    // Prevent infinite recursion by blocking Timekeeper from commanding another Timekeeper
    if (allyToCommand.name === 'Timekeeper') {
      results.push({ type: 'error', message: 'Timekeeper cannot command another Timekeeper to avoid paradoxes!' });
      return results;
    }

    // If the ally has multiple abilities, return them for selection
    if (allyAbilities.length > 1) {
      results.push({
        type: 'ability_selection_required',
        caster: caster.name,
        ally: allyToCommand.name,
        availableAbilities: allyAbilities.map((ability, index) => ({
          index: index,
          name: ability.name,
          description: ability.description,
          category: ability.category
        })),
        message: `${caster.name} commands ${allyToCommand.name}! Select which ability to use.`,
        timekeeperTarget: primaryTarget.name
      });
      // useTimekeeperSelectedAbility accepts exactly one pick for this ally this turn
      casterPlayer.pendingChronoPick = { ally: allyToCommand.name };
      return results;
    }

    const allyAbility = allyAbilities[0];
    // Classified before it runs, since casting changes the ally's status (Beast Tamer's beast_active)
    const style = castOf(allyAbility, allyToCommand);
    const commandResults = this.runCommandedAbility(caster, allyToCommand, allyAbility, primaryTarget, casterPlayer, opponent, game);
    if (!commandResults) {
      results.push({ type: 'error', message: 'No valid targets for AOE ability' });
      return results;
    }

    // Mark the results as the ally's, made on Timekeeper's order
    commandResults.forEach(result => {
      if (result.caster === allyToCommand.name) {
        if (result.message) {
          result.message = result.message.replace(
            `${allyToCommand.name} used ${allyAbility.name}`,
            `${allyToCommand.name} used ${allyAbility.name} (Commanded by ${caster.name})`
          );
        }
        result.commandedBy = caster.name;
        result.wasCommanded = true;
      }
    });
    noteSound(game, this.commandSoundNote(allyToCommand, casterPlayer, allyAbility, commandResults, style, primaryTarget));

    // Keep the entries the log and the client read (comprehensive logging is done by processAbilityEffects)
    return commandResults.filter(result =>
      result.type === 'ability_comprehensive' ||
      result.type === 'attack_roll' ||
      result.type === 'ability_activation' ||
      result.type === 'ability_use' ||
      result.type === 'damage' ||
      result.type === 'heal' ||
      result.type === 'miss' ||
      result.type === 'hack' ||
      result.type === 'error'
    );
  }

  // An ally uses its ability on Timekeeper's order: the same targets and the same separate rolls as on its
  // own turn (one per enemy for hit-all abilities, one for the target and one for its neighbour for
  // Cleave / Thunderclap / Charged Fist). Haste applies like on any ability. Null when there is no one to hit.
  runCommandedAbility(caster, ally, allyAbility, primaryTarget, casterPlayer, opponent, game) {
    const isAOEAbility = allyAbility.target_type === 'all_enemies' ||
                        (allyAbility.primary_effects && allyAbility.primary_effects.some(effect => effect.target === 'all_enemies'));
    const isMultiTargetAbility = allyAbility.target_type === 'multi_target' || allyAbility.category === 'multi_target_damage';
    const commandContext = {
      isCommandedByTimekeeper: true,
      commandingHero: caster.name,
      preventRecursion: true
    };
    const commandResults = [];

    if (isAOEAbility) {
      const allEnemyTargets = this.withoutControlled(game, opponent.team).filter(h => h.currentHP > 0 && !this.isBribeProtected(ally, h));
      if (allEnemyTargets.length === 0) return null;
      for (const target of allEnemyTargets) {
        commandResults.push(...this.processAbilityEffects(allyAbility, ally, target, casterPlayer, opponent, game, null, null, null, commandContext));
      }
    } else if (isMultiTargetAbility) {
      const allTargets = this.multiTargets(game, ally, allyAbility, primaryTarget, casterPlayer, opponent);
      for (const target of allTargets.filter(t => !this.isBribeProtected(ally, t))) {
        commandResults.push(...this.processAbilityEffects(allyAbility, ally, target, casterPlayer, opponent, game, target, null, null, commandContext));
      }
    } else if (classifyAbility(allyAbility, ally).kind === 'self') {
      // A self or ally ability (Triage) lands on the ally itself, or its fallback: no second pick on an order
      const onHero = this.abilityAllyFallback(allyAbility, ally, casterPlayer, opponent, game) || ally;
      commandResults.push(...this.processAbilityEffects(allyAbility, ally, onHero, casterPlayer, opponent, game, null, null, null, commandContext));
    } else {
      commandResults.push(...this.processAbilityEffects(allyAbility, ally, primaryTarget, casterPlayer, opponent, game, null, null, null, commandContext));
    }
    debugLog(` ${ally.name} uses ${allyAbility.name} (commanded by ${caster.name})`);
    return commandResults;
  }

  // Sound note for an ally commanded to use an ability: hit and crit come from the ally's own results.
  // style: the ability's cast style and variant (classifyCast, taken before it ran); target: the focus it was
  // ordered at. With them the client plays the ally's own ability animation after Chrono Shift's.
  commandSoundNote(ally, allyPlayer, allyAbility, commandResults, style = null, target = null) {
    const own = commandResults.filter(r => r.caster === ally.name);
    const comprehensive = own.find(r => r.type === 'ability_comprehensive');
    const hit = comprehensive
      ? comprehensive.hit !== false
      : !(commandResults.length > 0 && commandResults.every(r => r.type === 'miss'));
    const crit = commandResults.some(r => r.isCritical);
    const note = { type: 'command', hero: ally, playerId: allyPlayer.id, kind: 'ability', abilityName: allyAbility.name, hit, crit };
    if (style) { note.cast = style.cast; note.variant = style.variant; }
    if (target) note.target = target;
    return note;
  }

  processTimekeeperSelectedAbility(ability, caster, primaryTarget, casterPlayer, opponent, game, allyToCommand, selectedAbilityIndex) {
    const selectedAbility = allyToCommand.Ability[selectedAbilityIndex];

    const style = castOf(selectedAbility, allyToCommand);
    // The ally uses its own accuracy and makes its own rolls
    const commandResults = this.runCommandedAbility(caster, allyToCommand, selectedAbility, primaryTarget, casterPlayer, opponent, game);
    if (!commandResults) {
      return [{ type: 'error', message: 'No valid targets for AOE ability' }];
    }

    noteSound(game, this.commandSoundNote(allyToCommand, casterPlayer, selectedAbility, commandResults, style, primaryTarget));

    // Timekeeper's own entry first, then the ally's ability results
    const chronoShiftEntry = {
      type: 'ability_comprehensive',
      caster: caster.name,
      abilityName: ability.name,
      target: '', // Don't show a target for Chrono Shift activation
      message: `${caster.name} used ${ability.name}`,
      hit: true, // Chrono Shift always succeeds
      isCritical: false
    };
    return [chronoShiftEntry, ...commandResults.filter(result => result.type === 'ability_comprehensive')];
  }

  processEngineerAbility(ability, caster, primaryTarget, casterPlayer, opponent, game) {
    console.log(`🔧 processEngineerAbility called: ${caster.name} uses ${ability.name}`);
    const results = [];
    
    // Initialize turret count if needed
    if (!caster.statusEffects) caster.statusEffects = {};
    if (!caster.statusEffects.turret_count) caster.statusEffects.turret_count = 0;

    // Initialize passiveBuffs for immediate visual display
    if (!caster.passiveBuffs) caster.passiveBuffs = [];

    // Determine if turret can be summoned (max 3)
    const canSummonTurret = caster.statusEffects.turret_count < 3;
    let effects = [];
    let summaryMessage = '';

    if (canSummonTurret) {
      caster.statusEffects.turret_count++;
      
      // Add/update immediate visual buff for turret count
      const existingTurretBuff = caster.passiveBuffs.find(buff => buff.name && buff.name.startsWith('Turrets'));
      if (existingTurretBuff) {
        // Update existing buff
        existingTurretBuff.name = `Turrets (${caster.statusEffects.turret_count})`;
        existingTurretBuff.description = `${caster.statusEffects.turret_count} mechanical turret${caster.statusEffects.turret_count > 1 ? 's' : ''} active - deal${caster.statusEffects.turret_count === 1 ? 's' : ''} 1D4 damage per turret at end of turn`;
        existingTurretBuff.value = caster.statusEffects.turret_count;
      } else {
        // Add new visual buff
        caster.passiveBuffs.push({
          name: `Turrets (${caster.statusEffects.turret_count})`,
          sourceName: 'Engineer',
          description: `${caster.statusEffects.turret_count} mechanical turret${caster.statusEffects.turret_count > 1 ? 's' : ''} active - deal${caster.statusEffects.turret_count === 1 ? 's' : ''} 1D4 damage per turret at end of turn`,
          type: 'status',
          value: caster.statusEffects.turret_count
        });
      }
      
      // Create comprehensive log entry
      summaryMessage = `Summoned mechanical turret (${caster.statusEffects.turret_count}/3)`;
      
      effects.push({
        type: 'summon',
        description: `Summoned turret ${caster.statusEffects.turret_count}`,
        details: `${caster.statusEffects.turret_count} mechanical turret${caster.statusEffects.turret_count > 1 ? 's' : ''} active`
      });
      
      // Add turret effect result for other systems
      results.push({
        type: 'summon',
        caster: caster.name,
        turretSummoned: true,
        turretCount: caster.statusEffects.turret_count
      });
    } else {
      summaryMessage = 'Maximum turrets already deployed (3/3)';

      effects.push({
        type: 'limit_reached',
        description: 'Cannot summon more turrets',
        details: 'Maximum of 3 turrets already active'
      });
    }

    // Create comprehensive log entry
    const comprehensiveLogEntry = {
      type: 'ability_comprehensive',
      caster: caster.name,
      ability: ability.name,
      target: null, // Self-targeting ability
      message: `${caster.name} used ${ability.name}`,
      summary: summaryMessage,
      effects: effects,
      hitStatus: null, // Auto-success ability
      rollInfo: null,
      timestamp: Date.now()
    };
    
    results.unshift(comprehensiveLogEntry);
    
    // Force immediate game state update via socket
    console.log(`🔧 Engineer ability used - forcing immediate socket update for turret buff visibility`);
    
    console.log(`🔧 processEngineerAbility returning ${results.length} results:`, results);
    return results;
  }

  processShamanAbility(ability, caster, primaryTarget, casterPlayer, opponent, game) {
    const results = [];
    
    // Initialize totem count if needed
    if (!caster.statusEffects) caster.statusEffects = {};
    if (!caster.statusEffects.totem_count) caster.statusEffects.totem_count = 0;
    
    // First, make the attack roll to see if ability hits (auras like Bless change the modified accuracy)
    const advantageDisadvantageForAbility = this.hasAdvantageDisadvantage(caster, primaryTarget, true, game);
    const attackRoll = calculateAttackRoll(caster.modifiedAccuracy, advantageDisadvantageForAbility.advantage, advantageDisadvantageForAbility.disadvantage, caster);
    let abilityHit = attackRoll.total >= calculateEffectiveDefense(primaryTarget);
    
    // Always show the attack roll
    results.push({
      type: 'attack_roll',
      caster: caster.name,
      target: primaryTarget.name,
      roll: attackRoll,
      accuracy: caster.modifiedAccuracy,
      targetAC: calculateEffectiveDefense(primaryTarget),
      hit: abilityHit,
      hasAdvantage: advantageDisadvantageForAbility.advantage,
      hasDisadvantage: advantageDisadvantageForAbility.disadvantage,
      isCritical: attackRoll.isCritical
    });
    
    // A Monk can deflect the strike, which stops the damage (the Totem still comes)
    let deflected = false;
    if (abilityHit) {
      const deflect = this.tryMonkDeflect(game, caster, primaryTarget, attackRoll.total);
      if (deflect) {
        deflected = true;
        abilityHit = false;
        results.push(deflect.logEntry);
      }
    }

    // Summon a totem (max 3), hit or miss (balance pass 2026-12-02)
    if (caster.statusEffects.totem_count < 3) {
      caster.statusEffects.totem_count++;
      results.push({
        type: 'summon',
        caster: caster.name,
        message: `${caster.name} summons a Totem! (${caster.statusEffects.totem_count}/3)`,
        totemSummoned: true,
        totemCount: caster.statusEffects.totem_count
      });
    }

    if (abilityHit) {
      // Only deal damage if ability hits

      // Deal 1D4 damage for each totem
      const totemCount = caster.statusEffects.totem_count;
      if (totemCount > 0) {
        // Roll 1D4 for each totem
        let totalDamage = 0;
        const damageRolls = [];
        for (let i = 0; i < totemCount; i++) {
          const damageRoll = calculateDamage('1D4', attackRoll.isCritical, false, caster);
          totalDamage += damageRoll.total;
          damageRolls.push(damageRoll);
        }
        
        noteSound(game, { type: 'dice', dice: damageRolls.map(roll => roll.total) });
        // Negation, HP loss, Health Link, Paladin taunt, Vanish, Poison Aura and death all happen in dealDamage
        const dealt = this.dealDamage(game, primaryTarget, Math.max(0, totalDamage), caster, { source: 'Elemental Strike', isAttack: true });
        const actualDamage = dealt.final;
        const onDamageTriggers = dealt.effects;
        
        results.push({
          type: 'damage',
          caster: caster.name,
          target: primaryTarget.name,
          damage: actualDamage,
          hit: true,
          damageRoll: { total: totalDamage, rolls: damageRolls },
          newHP: primaryTarget.currentHP,
          maxHP: primaryTarget.HP,
          message: `${caster.name}'s ${totemCount} Totem${totemCount > 1 ? 's' : ''} deal${totemCount === 1 ? 's' : ''} ${actualDamage} damage to ${primaryTarget.name}!`,
          totemCount: totemCount
        });
        
        // Add any reaction results (negation, Poison Aura, Vanish)
        if (onDamageTriggers && onDamageTriggers.length > 0) {
          results.push(...onDamageTriggers);
        }
      }
    } else if (!deflected) {
      results.push({
        type: 'miss',
        caster: caster.name,
        target: primaryTarget.name,
        message: `${caster.name}'s Elemental Strike misses ${primaryTarget.name}!`
      });
    }
    
    // Create comprehensive log entry for Shaman ability
    const comprehensiveLogEntry = this.createAbilityLogEntry(ability, caster, primaryTarget, attackRoll, abilityHit, results, null);
    
    // Return only essential system entries plus comprehensive entry
    const filteredResults = results.filter(result => 
      result.type === 'attack_roll' ||
      result.type === 'damage' ||
      result.type === 'miss' ||
      result.type === 'summon' ||
      result.type === 'special_comprehensive' ||
      result.type === 'status_applied'
    );
    
    // Add comprehensive entry at the beginning
    filteredResults.unshift(comprehensiveLogEntry);
    
    return filteredResults;
  }

  processDiplomatAbility(ability, caster, primaryTarget, casterPlayer, opponent, game) {
    const results = [];
    console.log(`🤝 processDiplomatAbility called: ${caster.name} uses ${ability.name} on ${primaryTarget.name}`);
    
    // Create initial comprehensive log entry for Diplomat using Declare War
    const declareWarEntry = {
      type: 'ability_comprehensive',
      caster: caster.name,
      abilityName: ability.name,
      target: primaryTarget.name,
      message: `${caster.name} used ${ability.name}`,
      hit: true,
      isCritical: false
    };
    results.push(declareWarEntry);
    
    // Find Diplomat's position in the team: where it stands, by object (a Diplomat under Hack control stands in
    // Hacker's slot, so Hacker's neighbours attack, C7 / C12; mirror matches can't mix up two Diplomats)
    const standing = this.standingTeam(game, game.players.indexOf(casterPlayer));
    const diplomatIndex = standing.indexOf(caster);
    console.log(`🤝 Diplomat position: ${diplomatIndex}`);
    
    // Find adjacent allies (position ±1)
    const adjacentAllies = [];
    
    // Check left ally (index - 1)
    if (diplomatIndex > 0) {
      const leftAlly = standing[diplomatIndex - 1];
      if (leftAlly && leftAlly.currentHP > 0 && leftAlly !== caster) {
        adjacentAllies.push({ ally: leftAlly, position: 'left' });
        console.log(`🤝 Found left ally: ${leftAlly.name}`);
      }
    }
    
    // Check right ally (index + 1)
    if (diplomatIndex < standing.length - 1) {
      const rightAlly = standing[diplomatIndex + 1];
      if (rightAlly && rightAlly.currentHP > 0 && rightAlly !== caster) {
        adjacentAllies.push({ ally: rightAlly, position: 'right' });
        console.log(`🤝 Found right ally: ${rightAlly.name}`);
      }
    }
    
    console.log(`🤝 Total adjacent allies found: ${adjacentAllies.length}`);
    
    // If no adjacent allies, ability still succeeds but does nothing
    if (adjacentAllies.length === 0) {
      results.push({
        type: 'ability_effect',
        message: 'No adjacent allies to command',
        caster: caster.name
      });
      return results;
    }
    
    // Make each adjacent ally perform a basic attack on the primary target. With only one adjacent ally, that ally
    // attacks twice (balance pass 3): two separate commanded basic attacks, each rolled and logged like one ally's
    // attack in the two-ally case. A target that fell to the first attack is treated as in the two-ally case
    // (the second roll is made and can't hit it); an ally that fell (Retaliation) or can't attack makes no more.
    const attacks = adjacentAllies.length === 1 ? [adjacentAllies[0], adjacentAllies[0]] : adjacentAllies;
    const stopped = new Set(); // allies already shown as unable to attack: their second attack says nothing more
    for (const { ally, position } of attacks) {
      if (stopped.has(ally)) continue;
      if (ally.currentHP <= 0) {
        stopped.add(ally);
        continue;
      }
      console.log(`🤝 Commanding ${ally.name} (${position} of Diplomat) to attack ${primaryTarget.name}`);

      // Check if ally can attack (not disarmed or stunned, has basic attack)
      if (ally.statusEffects?.disableAttack?.active || ally.statusEffects?.stun?.active) {
        stopped.add(ally);
        const why = ally.statusEffects?.stun?.active ? 'stunned' : 'disarmed';
        console.log(`❌ ${ally.name} cannot attack (${why})`);
        results.push({
          type: 'attack_prevented',
          message: `${ally.name} is ${why} and cannot attack`,
          attacker: ally.name
        });
        continue;
      }
      
      // Check if ally has a basic attack
      if (ally.BasicAttack === '—' || ally.BasicAttack === '-' || hasSpecialEffect(ally, 'disable_basic_attack')) {
        stopped.add(ally);
        console.log(`❌ ${ally.name} has no basic attack`);
        results.push({
          type: 'attack_prevented',
          message: `${ally.name} has no basic attack`,
          attacker: ally.name
        });
        continue;
      }
      
      // Perform the attack using the ally's own accuracy
      const advantageDisadvantage = this.hasAdvantageDisadvantage(ally, primaryTarget, false, game);
      const attackRoll = calculateAttackRoll(ally.modifiedAccuracy, advantageDisadvantage.advantage, advantageDisadvantage.disadvantage, ally);
      let attackHit = attackRoll.total >= calculateEffectiveDefense(primaryTarget);
      
      // A Monk can deflect a commanded attack like any other
      const deflect = attackHit ? this.tryMonkDeflect(game, ally, primaryTarget, attackRoll.total) : null;
      if (deflect) {
        attackHit = false;
        results.push(deflect.logEntry);
      }
      
      const rollText = attackRoll.advantageInfo 
        ? `${attackRoll.advantageInfo.roll1} and ${attackRoll.advantageInfo.roll2} (${attackRoll.advantageInfo.type}, chose ${attackRoll.advantageInfo.chosen})`
        : attackRoll.roll;
      debugLog(` ${ally.name} attacks ${primaryTarget.name}: Roll ${rollText}+${ally.modifiedAccuracy} = ${attackRoll.total} vs Defense ${calculateEffectiveDefense(primaryTarget)} → ${attackHit ? 'HIT' : 'MISS'}${attackRoll.crit ? ' (CRITICAL!)' : ''}`);
      
      // Create attack result
      if (attackHit && primaryTarget.currentHP > 0) {
        // Calculate damage
        const damageRoll = calculateDamage(ally.BasicAttack, attackRoll.isCritical, false, ally);
        let damage = damageRoll.total + this.rollArcaneArrowsBonus(ally, primaryTarget, attackRoll.isCritical, damageRoll);
        
        const oldHP = primaryTarget.currentHP;
        
        // Apply damage
        const dealt = this.dealDamage(game, primaryTarget, damage, ally, { source: 'Basic Attack', isAttack: true });
        damage = dealt.final;
        const onDamageTriggers = dealt.effects;
        this.recordArcaneArrowsTarget(ally, primaryTarget, damage);
        
        debugLog(` ${ally.name} deals ${damage} damage to ${primaryTarget.name} (${oldHP} → ${primaryTarget.currentHP})`);
        
        // Check for on-attack special triggers (like Cavalier's Ride Down; none if Angel revived the target from this hit)
        if (ally.name === 'Cavalier' && isSpecialOn(ally) && damage > 0 && !dealt.revived) {
          if (!primaryTarget.statusEffects) primaryTarget.statusEffects = {};
          primaryTarget.statusEffects.rideDownDebuff = {
            source: ally.name,
            sourceId: ally.id,
            maxHP: primaryTarget.HP
          };
          debugLog(` ${primaryTarget.name} debuffed by Cavalier's Ride Down`);
        }
        
        // Process hit-confirmed triggers (like Elementalist's Wind Wall)
        this.processHitConfirmedTriggers(game, ally, primaryTarget, 'attack');
        
        // Create a visible battle log entry for the ally's attack
        const allyAttackLog = {
          type: 'attack',
          attacker: ally.name,
          target: primaryTarget.name,
          damage: damage,
          hit: true,
          isCritical: attackRoll.isCritical,
          damageRoll: damageRoll.rolls,
          damageSides: damageRoll.sides,
          damageTotal: damage,
          attackRoll: attackRoll.roll,
          attackTotal: attackRoll.displayTotal || attackRoll.total,
          advantageInfo: attackRoll.advantageInfo,
          targetHP: primaryTarget.currentHP,
          commandedBy: caster.name,
          action: `${ally.name} used Basic Attack (attack: ${attackRoll.roll}+${ally.modifiedAccuracy} = ${attackRoll.total})`,
          message: `${ally.name} used Basic Attack (commanded by ${caster.name})`
        };
        
        results.push(allyAttackLog);
        noteSound(game, { type: 'command', hero: ally, playerId: (this.getOwner(game, ally) || casterPlayer).id, kind: 'attack', hit: true, crit: !!attackRoll.isCritical,
          lost: Math.max(0, oldHP - Math.max(0, primaryTarget.currentHP)) });
        
        // Also add to battle log for immediate visibility
        if (game.battleLog) {
          game.battleLog.push(allyAttackLog);
        }
        
        // Add any on_take_damage trigger results
        if (onDamageTriggers && onDamageTriggers.length > 0) {
          results.push(...onDamageTriggers);
        }
      } else {
        // Attack missed
        const allyMissLog = {
          type: 'attack',
          attacker: ally.name,
          target: primaryTarget.name,
          damage: 0,
          hit: false,
          attackRoll: attackRoll.roll,
          attackTotal: attackRoll.displayTotal || attackRoll.total,
          advantageInfo: attackRoll.advantageInfo,
          targetHP: primaryTarget.currentHP,
          damageRoll: [],
          damageTotal: 0,
          commandedBy: caster.name,
          action: `${ally.name} used Basic Attack (attack: ${attackRoll.roll}+${ally.modifiedAccuracy} = ${attackRoll.total})`,
          message: `${ally.name} used Basic Attack (commanded by ${caster.name})`
        };
        
        results.push(allyMissLog);
        noteSound(game, { type: 'command', hero: ally, playerId: (this.getOwner(game, ally) || casterPlayer).id, kind: 'attack', hit: false, crit: false, lost: 0 });
        
        // Also add to battle log for immediate visibility
        if (game.battleLog) {
          game.battleLog.push(allyMissLog);
        }
        
        // Check for Retaliation if attack missed by AC
        const targetPlayer = this.getOwner(game, primaryTarget);
        if (targetPlayer) {
          const warden = targetPlayer.team.find(h => h.name === 'Warden' && h.currentHP > 0 && isSpecialOn(h));
          if (warden && primaryTarget === warden && attackRoll.total < calculateEffectiveDefense(warden)) {
            // Warden's Retaliation counter
            const counterDamageRoll = calculateDamage('1D6', false, false, warden);
            const counterDamage = counterDamageRoll.total;
            
            const onDamageTriggers = this.dealDamage(game, ally, counterDamage, warden, { source: 'Retaliation', cause: 'counter_attack' }).effects;
            
            debugLog(` ${warden.name}'s Retaliation counters ${ally.name} for ${counterDamage} damage`);
            
            const shieldBashEntry = this.createSpecialLogEntry(
              warden,
              'Retaliation',
              { target: ally.name },
              counterDamageRoll,
              [
                {
                  type: 'damage',
                  target: ally.name,
                  damage: counterDamage,
                  damageRoll: counterDamageRoll,
                  newHP: ally.currentHP,
                  maxHP: ally.HP
                },
                ...onDamageTriggers
              ]
            );
            results.push(shieldBashEntry);
          }
        }
      }
      
      // Consume advantage effects after the attack
      this.consumeAdvantageEffects(ally, primaryTarget);
    }
    
    return results;
  }

  // Survival State Management Methods
  // A run: { wins, losses, usedHeroes, isActive, paid }. A run is paid for (20 coins) before its first match
  // and settled once when it ends: 7th win, 3rd loss or abandon.

  // Runs a task after every earlier Survival task of the same account, so a start, a match result and an
  // abandon never interleave (two starts cannot both charge; a 7th win and an abandon cannot both pay).
  _survivalExclusive(playerId, task) {
    const userId = this.userSessions.get(playerId);
    const key = userId !== undefined && userId !== null ? `u:${userId}` : `s:${playerId}`;
    const previous = this.survivalLocks.get(key) || Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.catch(() => {});
    this.survivalLocks.set(key, tail);
    tail.then(() => { if (this.survivalLocks.get(key) === tail) this.survivalLocks.delete(key); });
    return run;
  }

  // A run with wins, losses or used heroes was started before runs were paid for: it counts as paid.
  _survivalStarted(state) {
    return state.wins > 0 || state.losses > 0 || state.usedHeroes.length > 0;
  }

  _survivalStateFromUser(user) {
    return {
      wins: user.survival_wins || 0,
      losses: user.survival_losses || 0,
      usedHeroes: user.survival_used_heroes || [],
      isActive: true,
      paid: !!user.survival_paid,
      run: user.survival_run || 0
    };
  }

  // The run saved on the account (the truth; a socket's cache can be behind). An older run with progress and
  // no paid flag is marked paid, as a new run id. Resolves null when the account cannot be read.
  async _loadSavedSurvivalRun(userId) {
    let user = await this.database.getUserById(userId);
    if (!user) return null;
    if (!user.survival_paid && this._survivalStarted(this._survivalStateFromUser(user))) {
      try {
        await this.database.markOlderSurvivalRunPaid(userId);
        user = await this.database.getUserById(userId);
      } catch (error) {
        console.error(`❌ Error saving the paid flag of an older survival run for user ${userId}:`, error);
      }
    }
    return this._survivalStateFromUser(user);
  }

  async getSurvivalState(playerId) {
    // Check if we have it in memory first
    if (this.survivalStates.has(playerId)) {
      const state = this.survivalStates.get(playerId);
      if (typeof state.paid !== 'boolean') state.paid = this._survivalStarted(state);
      return state;
    }

    // If not in memory, try to load from database
    const userId = this.userSessions.get(playerId);
    if (userId && this.database) {
      try {
        const state = await this._loadSavedSurvivalRun(userId);
        if (state) {
          // Another call may have loaded (and changed) it meanwhile: keep that one
          if (this.survivalStates.has(playerId)) return this.survivalStates.get(playerId);
          this.survivalStates.set(playerId, state);
          return state;
        }
      } catch (error) {
        console.error(`❌ Error loading survival state from database for player ${playerId}:`, error);
      }
    }

    // Fallback to default state if database load fails
    const defaultState = { wins: 0, losses: 0, usedHeroes: [], isActive: true, paid: false, run: 0 };
    this.survivalStates.set(playerId, defaultState);
    return defaultState;
  }

  /**
   * Starts a paid Survival run: charges SURVIVAL_ENTRY coins once, marks the run paid and gives it a new run id,
   * in one guarded write. Resolves { success: true, state } or { success: false, message }.
   */
  startSurvivalRun(playerId) {
    return this._survivalExclusive(playerId, async () => {
      const userId = this.userSessions.get(playerId);
      if (!userId || !this.database) return { success: false, message: 'Log in to play Survival.' };

      const saved = await this._loadSavedSurvivalRun(userId);
      if (!saved) return { success: false, message: 'Log in to play Survival.' };
      if (saved.paid) {
        this.survivalStates.set(playerId, saved);
        return { success: false, message: 'Already in a run.' };
      }
      const paid = await this.database.payForSurvivalRun(userId, SURVIVAL_ENTRY);
      if (!paid) {
        const user = await this.database.getUserById(userId);
        if (!user) return { success: false, message: 'Log in to play Survival.' };
        return { success: false, message: user.survival_paid ? 'Already in a run.' : 'Need 20 coins.' };
      }

      await this.database.updateSurvivalState(userId, 0, 0, []);
      const fresh = this._survivalStateFromUser(await this.database.getUserById(userId));
      this.survivalStates.set(playerId, fresh);
      return { success: true, state: { ...fresh } };
    });
  }

  // Ends the run in memory after its settlement. The database row was cleared by the settlement's claim
  // (claimSurvivalRun); a result that claimed nothing must not wipe a newer run saved there.
  async _endSurvivalRun(playerId) {
    this.survivalStates.set(playerId, { wins: 0, losses: 0, usedHeroes: [], isActive: true, paid: false, run: 0 });
  }

  async _saveSurvivalState(playerId, state) {
    this.survivalStates.set(playerId, state);
    const userId = this.userSessions.get(playerId);
    if (userId && this.database) {
      try {
        await this.database.updateSurvivalState(userId, state.wins, state.losses, state.usedHeroes);
      } catch (error) {
        console.error(`❌ Error saving survival state to database for user ${userId}:`, error);
      }
    }
  }

  // Inside the Survival lock: the run a match result applies to. It is always the run SAVED on the account
  // (a socket's cache can be behind it, e.g. after a reconnect). `runId` is the run the match was made in
  // (stamped on the player by addSurvivalPlayer). A result for a run that is no longer the saved paid run
  // (settled, or replaced by a newer run) is stale and must be ignored. Without a runId (or a database) it
  // applies to the saved run, or the cached one.
  async _survivalRunForResult(playerId, runId) {
    const userId = this.userSessions.get(playerId);
    if (!userId || !this.database) return { state: await this.getSurvivalState(playerId), stale: false };
    let saved = null;
    try {
      saved = await this._loadSavedSurvivalRun(userId);
    } catch (error) {
      console.error(`❌ Error reading the saved survival run of user ${userId}:`, error);
    }
    if (!saved) return { state: await this.getSurvivalState(playerId), stale: false };
    this.survivalStates.set(playerId, saved);
    const otherRun = runId !== undefined && runId !== null && runId !== saved.run;
    return { state: saved, stale: !saved.paid || otherRun };
  }

  // A Survival tie: no win, no loss, no hero used. Resolves the run saved on the account (read inside the lock,
  // like a win or a loss) with runEnded false.
  survivalTie(playerId) {
    return this._survivalExclusive(playerId, async () => {
      const { state } = await this._survivalRunForResult(playerId);
      return { ...state, runEnded: false };
    });
  }

  updateSurvivalWin(playerId, teamHeroes, runId) {
    return this._survivalExclusive(playerId, async () => {
      const { state, stale } = await this._survivalRunForResult(playerId, runId);
      if (stale) return { ...state, runEnded: false, stale: true };
      const heroNames = teamHeroes.map(h => h.name);
      state.wins += 1;
      state.usedHeroes = [...new Set([...state.usedHeroes, ...heroNames])];

      // The 7th win completes a perfect run: settle it, then start fresh
      if (state.wins >= 7) {
        const settlement = await this.settleSurvivalRun(playerId, state.wins);
        await this._endSurvivalRun(playerId);
        return { wins: state.wins, losses: state.losses, usedHeroes: state.usedHeroes, isActive: true, paid: false, runEnded: true, settlement };
      }

      await this._saveSurvivalState(playerId, state);
      return { ...state, runEnded: false };
    });
  }

  updateSurvivalLoss(playerId, teamHeroes, runId) {
    return this._survivalExclusive(playerId, async () => {
      const { state, stale } = await this._survivalRunForResult(playerId, runId);
      if (stale) return { ...state, runEnded: false, stale: true };
      // Heroes are NOT banned when losing - only winners ban their heroes
      state.losses += 1;

      // The 3rd loss ends the run: settle it, then start fresh
      if (state.losses >= 3) {
        const settlement = await this.settleSurvivalRun(playerId, state.wins);
        await this._endSurvivalRun(playerId);
        return { wins: state.wins, losses: state.losses, usedHeroes: state.usedHeroes, isActive: true, paid: false, runEnded: true, settlement };
      }

      await this._saveSurvivalState(playerId, state);
      return { ...state, runEnded: false };
    });
  }

  // Abandoning ends the run: it is settled for its wins (0 wins pays nothing) and the paid flag is cleared.
  resetSurvivalState(playerId) {
    return this._survivalExclusive(playerId, async () => {
      // The account's saved run is the one abandoned, whatever this socket had cached
      const { state: current } = await this._survivalRunForResult(playerId);
      const settlement = await this.settleSurvivalRun(playerId, current.wins);
      await this._endSurvivalRun(playerId);
      const state = this.survivalStates.get(playerId);
      return { ...state, victoryPointsAwarded: settlement.coins, settlement };
    });
  }

  /**
   * Settles a finished Survival run once: SURVIVAL_PRIZE[wins] coins, SURVIVAL_PACKS[wins] special packs (each a
   * holographic the player lacks, the second never the first's hero, or 200 shards when none is left), the best
   * run, the perfect-run counter (it feeds the 7-win achievement only), the run's progress, the unseen pack
   * openings, and clears the paid flag.
   * The caller holds the Survival lock. Never throws: a payout problem must not break the run reset.
   * Resolves { wins, coins, packs, shards, newBalance, bestRun, newBest }.
   */
  async settleSurvivalRun(playerId, wins) {
    const settlement = { wins, coins: 0, packs: [], shards: 0, newBalance: null, bestRun: 0, newBest: false };
    const userId = this.userSessions.get(playerId);
    if (!userId || !this.database) return settlement;
    const database = this.database;
    // Claim the run in the database first: only the call that clears its paid flag pays it. A stale copy of
    // the run (an old socket's cache, a retry after a crash) finds it already claimed and pays nothing.
    // The coin prize is added by that same write, so a claimed run always has its coins.
    const prize = SURVIVAL_PRIZE[wins] || 0;
    let claimed = false;
    try {
      claimed = await database.claimSurvivalRun(userId, prize);
    } catch (error) {
      console.error(`❌ Could not claim the survival run of user ${userId}:`, error);
    }
    const cached = this.survivalStates.get(playerId);
    if (cached) cached.paid = false;
    if (!claimed) return settlement;
    settlement.coins = prize;
    const step = async (label, task) => {
      try {
        await task();
      } catch (error) {
        console.error(`❌ Survival settlement (${label}) failed for user ${userId}:`, error);
      }
    };

    const packCount = SURVIVAL_PACKS[wins] || 0;
    const exclude = [];
    for (let i = 0; i < packCount; i++) {
      await step('pack', async () => {
        const user = await database.getUserById(userId);
        const { card, shards } = rollSpecialPack({
          heroes: this.heroes, owned: user.available_heroes, holo: user.holo_heroes, exclude, random: this.random
        });
        const addHolo = card ? [card.name] : [];
        const addHeroes = card && card.kind === 'holo' ? [card.name] : [];
        const saved = await database.savePack(userId, { cost: 0, shards, addHeroes, addHolo });
        if (!saved.success) throw new Error(saved.error);
        settlement.shards += shards;
        if (card) {
          exclude.push(card.name);
          const hero = this.allHeroes.find(h => h.name === card.name) || null;
          settlement.packs.push({ name: card.name, kind: card.kind, holo: true, hero });
        } else {
          settlement.packs.push({ name: null, kind: 'shards', holo: false, hero: null });
        }
      });
      if (this.progress) await step('pack progress', () => this.progress.afterPack(userId));
    }
    if (settlement.packs.length) await step('pack reveal', () => database.addSurvivalPackReveal(userId, settlement.packs));

    if (wins > 0) {
      await step('best run', async () => {
        const stats = await database.updateSurvivalStats(userId, wins);
        settlement.bestRun = stats.newHighest;
        settlement.newBest = stats.highestUpdated;
      });
    } else {
      await step('best run', async () => {
        settlement.bestRun = (await database.getPlayerStats(userId)).highest_survival_run || 0;
      });
    }
    if (wins >= 7) await step('perfect run', () => database.addCounters(userId, { perfect_runs: 1 }));
    // "Best Survival run" and the weekly Survival quest
    if (wins > 0 && this.progress) await step('run progress', () => this.progress.recordSurvivalRun(userId, wins));

    await step('balance', async () => {
      settlement.newBalance = (await database.getUserById(userId)).victory_points;
    });
    return settlement;
  }

  // Victory Points Management Methods
  setUserSession(playerId, userId) {
    this.userSessions.set(playerId, userId);
    debugLog(` Mapped player ${playerId} to user ${userId} for victory points`);
  }

  async awardVictoryPoints(playerId, points, reason = 'game_win') {
    if (!this.database) {
      console.warn('⚠️ No database available for victory points');
      return { success: false, error: 'Database not available' };
    }

    const userId = this.userSessions.get(playerId);
    if (!userId) {
      console.warn(`⚠️ No user mapping found for player ${playerId}`);
      return { success: false, error: 'User not found' };
    }

    try {
      console.log(`🏆 Awarding ${points} victory points to user ${userId} (player ${playerId}) for ${reason}`);
      await this.database.updateUserVictoryPoints(userId, points);
      
      // Get updated user data to return current victory points
      const updatedUser = await this.database.getUserById(userId);
      
      return {
        success: true,
        pointsAwarded: points,
        totalVictoryPoints: updatedUser.victory_points,
        reason: reason
      };
    } catch (error) {
      console.error('❌ Error awarding victory points:', error);
      return { success: false, error: error.message };
    }
  }

  async handleGameCompletion(gameId, winnerId, reason = 'victory') {
    const game = this.games.get(gameId);
    if (!game) {
      console.warn(`⚠️ Game ${gameId} not found for victory point processing`);
      return { success: false, error: 'Game not found' };
    }

    // checkWinCondition runs on every state read, so it can report a finished game many times.
    // Pay each finished game once.
    if (game.rewardsSettled) {
      return { success: true, message: 'Rewards already settled for this game' };
    }
    game.rewardsSettled = true;
    // Quests, bonuses and achievements, behind the same guard and before Survival's return (they count per match)
    game.progressSettled = this.settleProgress(game, winnerId, reason);

    console.log(`🎮 Processing game completion for game ${gameId}, winner: ${winnerId}, mode: ${game.mode}, reason: ${reason}`);

    // For survival mode, victory points are handled differently
    if (game.mode === 'survival') {
      // Each player's ending, for the battle XP the server pays (Survival pays coins only when a run ends)
      game.survivalEndings = this.battleEndings(game, winnerId, reason);
      console.log(`🏆 Survival mode detected - victory points will be handled when run ends, not per battle`);
      return { success: true, message: 'Survival mode - victory points handled on run end' };
    }

    // Friend rooms (and friend challenges) pay Random's amounts whatever their mode
    if (BATTLE_COIN_MODES.has(game.mode) || game.isFriendly) {
      return this.payBattle(game, winnerId, reason);
    }

    // Handle tie games
    if (reason === 'tie') {
      console.log(`🤝 Tie game detected - awarding 1 victory point to each player`);
      
      // Award 1 victory point to each player
      const results = [];
      for (const player of game.players) {
        const result = await this.awardVictoryPoints(player.id, 1, `${game.mode}_mode_tie`);
        results.push(result);
        
        if (result.success) {
          console.log(`🏆 Awarded 1 victory point to player ${player.id} for tie`);
        } else {
          console.error(`❌ Failed to award tie victory points to player ${player.id}:`, result.error);
        }
      }
      
      return { 
        success: results.every(r => r.success),
        message: 'Tie - 1 victory point awarded to each player',
        results
      };
    }

    // For regular modes (draft/random), calculate victory points
    const winner = game.players.find(p => p.id === winnerId);
    if (!winner) {
      console.error(`❌ Winner ${winnerId} not found in game players`);
      return { success: false, error: 'Winner not found' };
    }
    
    let totalPoints;
    
    // Different victory point calculation for random vs draft mode
    if (game.mode === 'random') {
      if (reason === 'surrender') {
        // Surrender in random mode: 1 VP if opponent has 2+ dead heroes, else 2 VP
        const deadHeroes = winner.team.filter(hero => hero.currentHP <= 0).length;
        totalPoints = deadHeroes >= 2 ? 1 : 2;
        console.log(`🏆 Random mode surrender: ${deadHeroes} dead heroes = ${totalPoints} VP`);
      } else {
        // Normal victory in random mode: 1 VP per hero alive (1-3 total)
        const survivingHeroes = winner.team.filter(hero => hero.currentHP > 0).length;
        totalPoints = survivingHeroes;
        console.log(`🏆 Random mode victory: ${survivingHeroes} surviving heroes = ${totalPoints} VP`);
      }
    } else {
      // Draft mode: 2 base VP + 1 per surviving hero
      const survivingHeroes = winner.team.filter(hero => hero.currentHP > 0).length;
      const basePoints = 2;
      const bonusPoints = survivingHeroes;
      totalPoints = basePoints + bonusPoints;
      console.log(`🏆 Draft mode victory: ${basePoints} base + ${bonusPoints} surviving heroes = ${totalPoints} VP`);
    }
    
    const result = await this.awardVictoryPoints(winnerId, totalPoints, `${game.mode}_mode_${reason}`);
    
    if (result.success) {
      console.log(`🏆 Awarded ${totalPoints} victory points to winner ${winnerId} for ${game.mode} mode ${reason}`);
    } else {
      console.error(`❌ Failed to award victory points to winner ${winnerId}:`, result.error);
    }

    return result;
  }

  // Random, Draft and Survival matches count for quests and achievements; friend rooms, the tutorial and
  // Gauntlet never do.
  countsForProgress(game) {
    return !!game && PROGRESS_MODES.has(game.mode) && !game.isFriendly;
  }

  // Counts a finished battle for both players: the tally of its log, then each account's quests, bonuses and
  // achievements (ProgressService.recordBattle, once per account; handleGameCompletion's guard makes it once
  // per battle). Resolves { playerId: { bonusCoins, lines } } for the seats it counted ({} for a battle that
  // does not count). Never throws.
  async settleProgress(game, winnerId, reason) {
    // The seats' accounts now: a disconnected loser's seat is released straight after this call
    const accounts = (game && game.players ? game.players : []).map(p => this.userIdForPlayer(p));
    // The logging wrapper writes the action that ended the battle synchronously after the action returns,
    // so one microtask later the log is complete
    await Promise.resolve();
    const settled = {};
    try {
      if (!this.progress || !this.countsForProgress(game)) return settled;
      const players = game.players;
      const winnerSide = winnerId ? players.findIndex(p => p && p.id === winnerId) : -1;
      const tallyInput = {
        log: game.log || [],
        teams: [0, 1].map(i => ((players[i] && players[i].team) || []).map(h => ({ name: h.name, hp: h.currentHP, maxHp: h.maxHP ?? h.HP }))),
        winnerSide: winnerSide >= 0 ? winnerSide : null,
        fullWin: reason === 'victory' && winnerSide >= 0,
        turnsTaken: game.turnsTaken || null,
      };
      const tally = tallyBattle(tallyInput);
      // Each hero's legacy stats (looks.js); a win by surrender counts as a win
      const legacy = tallyLegacy(tallyInput);
      // A forfeit during the draft has no battle: the win counts and nothing else does
      const battled = Array.isArray(game.turnsTaken);
      for (let side = 0; side < 2; side++) {
        const player = players[side];
        const userId = accounts[side];
        if (!player || !userId || this.isBotUser(userId)) continue;
        try {
          const ownHeroesDown = (player.team || []).filter(h => h.currentHP <= 0).length;
          settled[player.id] = await this.progress.recordBattle({
            userId,
            mode: game.mode,
            ending: endingFor({ reason, isWinner: player.id === winnerId, ownHeroesDown }),
            wentSecond: (game.firstPlayerIndex === 0 || game.firstPlayerIndex === 1) && game.firstPlayerIndex !== side,
            team: battled ? (player.team || []).map(h => h.name) : [],
            tally: battled ? tally[side] : { counters: {}, feats: [] },
            legacy: battled ? legacy[side] : null,
          });
        } catch (error) {
          console.error(`❌ Error recording battle progress for user ${userId}:`, error);
        }
      }
    } catch (error) {
      console.error('❌ Error settling battle progress:', error);
    }
    return settled;
  }

  // The promise settleProgress returned for this game, or null if it was not settled (or is gone)
  getProgressSettled(gameId) {
    const game = this.games.get(gameId);
    return (game && game.progressSettled) || null;
  }

  // How each player's random or draft battle ended, and the coins it paid:
  // { endings: { playerId: ending }, coins: Promise<{ playerId: { coins, battleCoins, total, lines } }> }, or null.
  getPayout(gameId) {
    const game = this.games.get(gameId);
    return (game && game.payout) || null;
  }

  // { playerId: ending } for every player of a finished battle (economy.endingFor)
  battleEndings(game, winnerId, reason) {
    const endings = {};
    for (const player of game.players.filter(Boolean)) {
      const ownHeroesDown = (player.team || []).filter(h => h.currentHP <= 0).length;
      endings[player.id] = endingFor({ reason, isWinner: player.id === winnerId, ownHeroesDown });
    }
    return endings;
  }

  // Works out every player's ending at once (so the server can read it straight away), then pays the
  // coins. A friend room pays Random's amounts whatever its mode, and nothing to anyone when a friend
  // quit early. Per player: coins = battle + bonus coins (first win, streak; already paid by the progress
  // service), battleCoins = the battle's own, total = the coin balance after the payout (null if it could not
  // be read), lines = the end screen's coin lines (the battle's first, then the bonuses).
  payBattle(game, winnerId, reason) {
    const players = game.players.filter(Boolean);
    const endings = this.battleEndings(game, winnerId, reason);
    const friendQuitEarly = !!game.isFriendly && Object.values(endings).includes('quit_early');
    const coinMode = game.isFriendly ? 'random' : game.mode;
    const coins = (async () => {
      // The battle's progress (with the day-one credit) is recorded first: the server waits for these coins
      // before it adds the win to player_stats, so the credit never already holds this battle's win
      let progress = {};
      try {
        if (game.progressSettled) progress = (await game.progressSettled) || {};
      } catch (error) {
        // settleProgress never rejects; if it did, the battle's coins are still paid
        console.error('❌ Error reading battle progress:', error);
      }
      const paid = {};
      for (const player of players) {
        const heroesAlive = player.team.filter(h => h.currentHP > 0).length;
        const amount = friendQuitEarly ? 0 : battleCoins(coinMode, endings[player.id], heroesAlive);
        const bonus = progress[player.id] || {};
        const bonusCoins = bonus.bonusCoins || 0;
        const line = friendQuitEarly ? null : battleLine(endings[player.id], heroesAlive, amount);
        paid[player.id] = {
          coins: amount + bonusCoins,
          battleCoins: amount,
          total: await this.payBattleCoins(player, amount, `${game.mode}_mode_${reason}`),
          lines: [...(line ? [line] : []), ...(bonus.lines || [])],
        };
      }
      return paid;
    })();
    game.payout = { endings, coins };
    console.log(`🏆 Battle endings for game ${game.id}: ${JSON.stringify(endings)}`);
    return coins.then(paid => ({ success: true, endings, coins: paid }));
  }

  // Pays one player and returns their coin balance afterwards (null if unknown). Never throws.
  async payBattleCoins(player, amount, reason) {
    const userId = this.userIdForPlayer(player);
    if (!this.database || !userId || this.isBotUser(userId)) return null;
    try {
      if (amount > 0) {
        console.log(`🏆 Awarding ${amount} coins to user ${userId} (player ${player.id}) for ${reason}`);
        await this.database.updateUserVictoryPoints(userId, amount);
      }
      const user = await this.database.getUserById(userId);
      return user ? user.victory_points : null;
    } catch (error) {
      console.error('❌ Error paying battle coins:', error);
      return null;
    }
  }

  async returnToLobby(playerId) {
    console.log(`🏠 Processing return to lobby for player ${playerId}`);
    
    const gameId = this.playerGameMap.get(playerId);
    if (!gameId) {
      debugLog(` Player ${playerId} not in any game - returning success`);
      return { 
        success: true, 
        preservedSurvivalState: await this.getSurvivalState(playerId) 
      };
    }

    const game = this.games.get(gameId);
    if (!game) {
      console.log(`⚠️ Game ${gameId} not found for player ${playerId} - cleaning up mapping`);
      this.playerGameMap.delete(playerId);
      return { 
        success: true, 
        preservedSurvivalState: await this.getSurvivalState(playerId) 
      };
    }

    // A Survival match still on was forfeited first by the server (forfeitSurvivalMatch), so its result,
    // XP and run change came through the same path as a surrender
    const isSurvivalMode = game.mode === 'survival';

    // Remove player from game (a game left with nobody connected is deleted)
    this.removePlayerFromGame(game, playerId);

    const preservedState = isSurvivalMode ? await this.getSurvivalState(playerId) : null;
    
    console.log(`✅ Player ${playerId} successfully returned to lobby${isSurvivalMode ? ' with survival state preserved' : ''}`);
    
    return { 
      success: true, 
      preservedSurvivalState: preservedState 
    };
  }

  // ==================== SPECTATOR METHODS ====================

  /**
   * Add a spectator to a game
   * @param {string} spectatorSocketId - The socket ID of the spectator
   * @param {string} spectatorUsername - The username of the spectator
   * @param {string} gameId - The game ID to spectate
   * @param {string} spectatingPlayerId - The player ID whose perspective to view
   * @returns {Object} - Result with success flag and game state or error message
   */
  addSpectator(spectatorSocketId, spectatorUsername, gameId, spectatingPlayerId) {
    const game = this.games.get(gameId);
    
    if (!game) {
      return { success: false, error: 'Game not found' };
    }

    // Check if game is in a spectatable phase (battle or ended, not draft/waiting)
    if (game.phase === 'draft' || game.phase === 'waiting' || game.phase === 'setup' || game.phase === 'initiative') {
      return { success: false, error: 'Cannot spectate games during draft phase' };
    }

    // Check spectator limit
    if (!game.spectators) {
      game.spectators = [];
    }

    if (game.spectators.length >= 20) {
      return { success: false, error: 'Spectator limit reached (20 max)' };
    }

    // Check if player being spectated exists in the game
    const playerExists = game.players.some(p => p.id === spectatingPlayerId);
    if (!playerExists) {
      return { success: false, error: 'Player not found in this game' };
    }

    // Check if already spectating
    const alreadySpectating = game.spectators.some(s => s.socketId === spectatorSocketId);
    if (alreadySpectating) {
      return { success: false, error: 'Already spectating this game' };
    }

    // Add spectator
    game.spectators.push({
      socketId: spectatorSocketId,
      username: spectatorUsername,
      spectatingPlayerId: spectatingPlayerId
    });

    console.log(`👁️ ${spectatorUsername} started spectating game ${gameId} (watching ${spectatingPlayerId}). Total spectators: ${game.spectators.length}`);

    return {
      success: true,
      gameId: gameId,
      gameState: this.getFullGameState(game),
      spectatingPlayerId: spectatingPlayerId,
      spectatorCount: game.spectators.length,
      spectatorList: game.spectators // Send full spectator objects with socketId, username, spectatingPlayerId
    };
  }

  /**
   * Remove a spectator from a game
   * @param {string} spectatorSocketId - The socket ID of the spectator to remove
   * @returns {Object} - Result with success flag
   */
  removeSpectator(spectatorSocketId) {
    // Find which game the spectator is in
    for (const [gameId, game] of this.games.entries()) {
      if (!game.spectators) continue;

      const spectatorIndex = game.spectators.findIndex(s => s.socketId === spectatorSocketId);
      if (spectatorIndex !== -1) {
        const spectator = game.spectators[spectatorIndex];
        game.spectators.splice(spectatorIndex, 1);
        
        console.log(`👁️ ${spectator.username} stopped spectating game ${gameId}. Remaining spectators: ${game.spectators.length}`);

        return {
          success: true,
          gameId: gameId,
          spectatorCount: game.spectators.length,
          spectatorList: game.spectators // Send full spectator objects
        };
      }
    }

    return { success: false, error: 'Not currently spectating any game' };
  }

  /**
   * Get list of all spectatable games
   * @returns {Array} - Array of spectatable game info
   */
  getSpectatableGames() {
    const spectatableGames = [];

    for (const [gameId, game] of this.games.entries()) {
      // Only include games that are in battle or ended phase (not draft/waiting)
      if (game.phase === 'battle' || game.phase === 'ended') {
        spectatableGames.push({
          gameId: gameId,
          mode: game.mode,
          phase: game.phase,
          roomName: game.roomName || null,
          players: game.players.map(p => ({
            id: p.id,
            name: p.name
          })),
          spectatorCount: game.spectators ? game.spectators.length : 0,
          maxSpectators: 20
        });
      }
    }

    return spectatableGames;
  }

  /**
   * Check if a player is currently in a spectatable game
   * @param {string} playerId - The player ID to check
   * @returns {Object|null} - Game info if player is in a spectatable game, null otherwise
   */
  getPlayerSpectatableGame(playerId) {
    const gameId = this.playerGameMap.get(playerId);
    if (!gameId) return null;

    const game = this.games.get(gameId);
    if (!game) return null;

    // Only return if game is spectatable (battle or ended phase)
    if (game.phase !== 'battle' && game.phase !== 'ended') {
      return null;
    }

    return {
      gameId: gameId,
      mode: game.mode,
      phase: game.phase,
      roomName: game.roomName || null,
      players: game.players.map(p => ({
        id: p.id,
        name: p.name
      })),
      spectatorCount: game.spectators ? game.spectators.length : 0,
      maxSpectators: 20
    };
  }

  /**
   * Get spectator count and list for a game
   * @param {string} gameId - The game ID
   * @returns {Object} - Spectator count and list
   */
  getSpectatorInfo(gameId) {
    const game = this.games.get(gameId);
    if (!game || !game.spectators) {
      return { count: 0, list: [] };
    }

    return {
      count: game.spectators.length,
      list: game.spectators.map(s => s.username)
    };
  }

  /**
   * Check if a socket is spectating
   * @param {string} socketId - The socket ID to check
   * @returns {Object|null} - Spectator info if spectating, null otherwise
   */
  isSpectating(socketId) {
    for (const [gameId, game] of this.games.entries()) {
      if (!game.spectators) continue;

      const spectator = game.spectators.find(s => s.socketId === socketId);
      if (spectator) {
        return {
          gameId: gameId,
          spectatingPlayerId: spectator.spectatingPlayerId,
          username: spectator.username
        };
      }
    }
    return null;
  }

  // =================================================================
  // GAUNTLET MODE METHODS
  // =================================================================

  /**
   * Get matchmaking bracket based on current trial
   */
  getGauntletBracket(currentTrial) {
    if (currentTrial === 1) return 'A';
    if (currentTrial >= 2 && currentTrial <= 4) return 'B';
    if (currentTrial >= 5 && currentTrial <= 7) return 'C';
    if (currentTrial >= 8 && currentTrial <= 10) return 'D';
    if (currentTrial >= 11 && currentTrial <= 13) return 'E';
    return 'A'; // Default to bracket A
  }

  /**
   * Initialize a new Gauntlet run for a player
   */
  async initializeGauntletRun(playerId, playerName) {
    const { GAUNTLET_STARTER_HEROES } = require('./database');
    
    // Get player's available heroes
    const userId = this.userSessions.get(playerId);
    let availableHeroes = [];
    
    if (userId && this.database) {
      try {
        const user = await this.database.getUserById(userId);
        availableHeroes = user.available_heroes || [];
      } catch (error) {
        console.error('Error getting user heroes:', error);
        availableHeroes = this.heroes.map(h => h.name);
      }
    } else {
      availableHeroes = this.heroes.map(h => h.name);
    }

    // Select 6 random starter heroes from the GAUNTLET_STARTER_HEROES list
    const starterPool = GAUNTLET_STARTER_HEROES.filter(name => 
      this.heroes.some(h => h.name === name && !h.disabled)
    );
    const shuffledStarters = shuffleArray([...starterPool]);
    const selectedStarterNames = shuffledStarters.slice(0, 6);

    // Create HeroInstances for the initial roster
    const initialRoster = selectedStarterNames.map(heroName => {
      const heroTemplate = this.heroes.find(h => h.name === heroName);
      if (!heroTemplate) return null;
      
      const heroInstance = this.resetHeroToOriginalState(heroTemplate);
      return {
        hero_id: heroTemplate.name,
        heroData: heroInstance,
        current_hp: heroInstance.currentHP,
        max_hp: heroInstance.HP,
        alive: true,
        temporary_resurrection_active: false
      };
    }).filter(Boolean);

    // Create the run state
    const runState = {
      playerId,
      playerName,
      current_trial: 1,
      trials_won: 0, // battles actually won; skipped trials don't count. Rewards are paid for these.
      rewardsPaid: false,
      roster: initialRoster, // Array of HeroInstances
      dead_hero_ids: new Set(),
      rerolls_remaining: 3,
      shop_actions_remaining: 1,
      battle_team_indices: [], // Will be set in preparation phase
      phase: 'preparation', // preparation, queueing, battle
      availableHeroPool: availableHeroes, // Expanded pool after initial 6
      isActive: true
    };

    this.gauntletRuns.set(playerId, runState);
    console.log(`🎮 Initialized Gauntlet run for ${playerName}: 6 starter heroes selected`);

    return {
      success: true,
      runState: this.serializeGauntletRunState(runState)
    };
  }

  /**
   * Validate and rebuild a Survival team sent by the client. The client only gets to choose WHICH
   * heroes: stats always come from the hero list, ownership comes from the database, and heroes already
   * used by a win this run are refused. Returns { success, team } (fresh hero objects) or { success: false, error }.
   */
  async prepareSurvivalTeam(playerId, rawTeam) {
    const fail = error => ({ success: false, error });
    
    const userId = this.userSessions.get(playerId);
    if (!userId || !this.database) return fail('You must be logged in to play Survival');
    if (!Array.isArray(rawTeam) || rawTeam.length !== 3) return fail('A Survival team needs exactly 3 heroes');
    
    const names = rawTeam.map(entry => (entry && typeof entry.name === 'string' ? entry.name : null));
    if (names.some(name => !name)) return fail('Invalid team');
    if (new Set(names).size !== names.length) return fail('A team cannot use the same hero twice');
    
    const user = await this.database.getUserById(userId);
    if (!user) return fail('Account not found');
    const owned = user.available_heroes || [];
    if (owned.length < SURVIVAL_UNLOCK_HEROES) {
      return fail(`Survival unlocks when you own ${SURVIVAL_UNLOCK_HEROES} heroes`);
    }
    
    // The run is read from the account, never from this socket's cache (which can be behind it). A run with
    // progress from before paid runs counts as paid (and is saved as paid, with a run id).
    const state = await this._loadSavedSurvivalRun(userId);
    if (!state || !state.paid) return { success: false, error: 'Start a run first.', message: 'Start a run first.' };
    this.survivalStates.set(playerId, state);
    const templates = [];
    for (const name of names) {
      const template = this.heroes.find(h => h.name === name && !h.disabled);
      if (!template) return fail(`${name} is not available`);
      if (!owned.includes(name)) return fail(`You do not own ${name}`);
      if (state.usedHeroes.includes(name)) return fail(`${name} was already used by a win this run`);
      templates.push(template);
    }
    
    const team = templates.map(template => this.resetHeroToOriginalState(template));
    // runId: the run this team plays in, stamped on the match's player so its result lands on that run only
    return { success: true, team: stampHolo(team, user), runId: state.run };
  }

  /**
   * What gets saved when a player leaves a Gauntlet run: the SERVER's copy of the run, never anything
   * the client sends. Returns null if the player has no active run.
   */
  getGauntletSaveState(playerId) {
    const runState = this.gauntletRuns.get(playerId);
    if (!runState) return null;
    return {
      current_trial: runState.current_trial,
      trials_won: runState.trials_won || 0,
      rerolls_remaining: runState.rerolls_remaining,
      shop_actions_remaining: runState.shop_actions_remaining,
      dead_hero_ids: Array.from(runState.dead_hero_ids),
      roster: runState.roster.map(instance => ({
        hero_id: instance.hero_id,
        current_hp: instance.current_hp,
        max_hp: instance.max_hp,
        alive: instance.alive,
        temporary_resurrection_active: instance.temporary_resurrection_active
      }))
    };
  }

  /**
   * Rebuild a saved Gauntlet run on the server. Saved values are treated as untrusted: heroes are
   * rebuilt from the hero list (unknown ones dropped), HP and counters are clamped to legal ranges.
   */
  async restoreGauntletRun(playerId, playerName, saved) {
    if (!saved || !Array.isArray(saved.roster)) {
      return { success: false, error: 'Invalid saved run' };
    }
    const int = (value, min, max, fallback) => {
      const n = Number.parseInt(value, 10);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
    };
    
    const roster = [];
    const seen = new Set();
    for (const entry of saved.roster) {
      const name = entry && (entry.hero_id || entry.hero?.name);
      const template = this.heroes.find(h => h.name === name && !h.disabled);
      if (!template || seen.has(name) || roster.length >= 7) continue;
      seen.add(name);
      
      const heroData = this.resetHeroToOriginalState(template);
      const maxHp = heroData.HP;
      const hp = int(entry.current_hp, 0, maxHp, maxHp);
      heroData.currentHP = hp;
      roster.push({
        hero_id: name,
        heroData,
        current_hp: hp,
        max_hp: maxHp,
        alive: entry.alive !== false && hp > 0,
        temporary_resurrection_active: entry.temporary_resurrection_active === true
      });
    }
    
    const currentTrial = int(saved.current_trial, 1, 13, 1);
    const deadHeroIds = new Set(
      (Array.isArray(saved.dead_hero_ids) ? saved.dead_hero_ids : [])
        .filter(name => this.heroes.some(h => h.name === name))
    );
    
    let availableHeroPool = this.heroes.map(h => h.name);
    const userId = this.userSessions.get(playerId);
    if (userId && this.database) {
      try {
        const user = await this.database.getUserById(userId);
        availableHeroPool = user.available_heroes || [];
      } catch (error) {
        console.error('Error getting user heroes:', error);
      }
    }
    
    this.gauntletRuns.set(playerId, {
      playerId,
      playerName,
      current_trial: currentTrial,
      // A skip moves the trial on without a win, so wins can never exceed trials passed
      trials_won: int(saved.trials_won, 0, currentTrial - 1, 0),
      rewardsPaid: false,
      roster,
      dead_hero_ids: deadHeroIds,
      rerolls_remaining: int(saved.rerolls_remaining, 0, 3, 0),
      shop_actions_remaining: int(saved.shop_actions_remaining, 0, 1, 0),
      battle_team_indices: [],
      phase: 'preparation',
      availableHeroPool,
      isActive: true
    });
    
    return { success: true, runState: this.serializeGauntletRunState(this.gauntletRuns.get(playerId)) };
  }

  /**
   * Serialize gauntlet run state for sending to client
   */
  serializeGauntletRunState(runState) {
    return {
      current_trial: runState.current_trial,
      roster: runState.roster.map(instance => ({
        hero_id: instance.hero_id,
        hero: instance.heroData,
        current_hp: instance.current_hp,
        max_hp: instance.max_hp,
        alive: instance.alive,
        temporary_resurrection_active: instance.temporary_resurrection_active
      })),
      dead_hero_ids: Array.from(runState.dead_hero_ids),
      trials_won: runState.trials_won || 0,
      rerolls_remaining: runState.rerolls_remaining,
      shop_actions_remaining: runState.shop_actions_remaining,
      battle_team_indices: runState.battle_team_indices,
      pending_offer: this.gauntletOfferEntries(runState),
      phase: runState.phase
    };
  }

  /**
   * Get current Gauntlet run state
   */
  getGauntletRunState(playerId) {
    const runState = this.gauntletRuns.get(playerId);
    if (!runState) {
      return { success: false, error: 'No active Gauntlet run' };
    }

    return {
      success: true,
      runState: this.serializeGauntletRunState(runState)
    };
  }

  /**
   * Perform a shop action in Gauntlet
   */
  async performGauntletShopAction(playerId, action, data) {
    const runState = this.gauntletRuns.get(playerId);
    if (!runState) {
      return { success: false, error: 'No active Gauntlet run' };
    }

    if (runState.shop_actions_remaining <= 0) {
      return { success: false, error: 'No shop actions remaining' };
    }

    let result = { success: false };

    switch (action) {
      case 'heal':
        result = this.gauntletShopHeal(runState, data.heroIndex);
        break;
      case 'temp_res':
        result = this.gauntletShopTempRes(runState, data.heroId);
        break;
      case 'buy_pack':
        result = await this.gauntletShopBuyPack(runState, data.selectedHeroId, data.sacrificeIndex, data.useReroll);
        break;
      case 'skip_trial':
        result = this.gauntletShopSkipTrial(runState);
        break;
      default:
        return { success: false, error: 'Invalid shop action' };
    }

    // Only an action that was carried out uses up the camp action: seeing the offer, or being asked
    // which hero to replace, is not yet a choice.
    if (result.success && result.action !== 'show_offer' && result.action !== 'need_sacrifice') {
      runState.shop_actions_remaining = 0;
    }

    return {
      ...result,
      runState: this.serializeGauntletRunState(runState)
    };
  }

  gauntletShopHeal(runState, heroIndex) {
    if (!Number.isInteger(heroIndex) || heroIndex < 0 || heroIndex >= runState.roster.length) {
      return { success: false, error: 'Invalid hero index' };
    }

    const heroInstance = runState.roster[heroIndex];
    if (!heroInstance.alive) {
      return { success: false, error: 'Cannot heal a hero who has fallen' };
    }
    if (heroInstance.current_hp >= heroInstance.max_hp) {
      return { success: false, error: 'That hero is already at full health' };
    }

    heroInstance.current_hp = heroInstance.max_hp;
    heroInstance.heroData.currentHP = heroInstance.max_hp;

    return {
      success: true,
      message: `${heroInstance.hero_id} is back to full health.`
    };
  }

  // A fallen hero keeps their slot in the roster. Reviving brings that same hero back, in place, for one battle.
  gauntletShopTempRes(runState, heroId) {
    const instance = runState.roster.find(r => r.hero_id === heroId && !r.alive);
    if (!instance) {
      return { success: false, error: 'That hero has not fallen' };
    }

    const heroTemplate = this.heroes.find(h => h.name === heroId);
    if (!heroTemplate) {
      return { success: false, error: 'Hero not found' };
    }

    instance.heroData = this.resetHeroToOriginalState(heroTemplate);
    instance.current_hp = instance.heroData.currentHP;
    instance.max_hp = instance.heroData.HP;
    instance.alive = true;
    instance.temporary_resurrection_active = true;
    runState.dead_hero_ids.delete(heroId);

    return {
      success: true,
      message: `${heroId} returns for one battle.`
    };
  }

  /**
   * The two-hero offer. One offer is held at a time (runState.pending_offer): asking again shows the
   * same two heroes, a reroll costs one of the run's three and draws a new pair, and only a hero
   * from the held offer can be taken.
   */
  async gauntletShopBuyPack(runState, selectedHeroId, sacrificeIndex, useReroll) {
    if (useReroll) {
      if (!runState.pending_offer) {
        return { success: false, error: 'There is no offer to reroll' };
      }
      if (runState.rerolls_remaining <= 0) {
        return { success: false, error: 'No rerolls remaining' };
      }
      runState.rerolls_remaining--;
      runState.pending_offer = null;
    }

    // No hero chosen yet: show the offer
    if (!selectedHeroId) {
      const offer = runState.pending_offer ? this.gauntletOfferEntries(runState) : this.generateGauntletHeroOffer(runState);
      if (!offer) {
        return { success: false, error: 'There are no more heroes to offer' };
      }
      return {
        success: true,
        action: 'show_offer',
        offer,
        rerolls_remaining: runState.rerolls_remaining
      };
    }

    if (!runState.pending_offer || !runState.pending_offer.includes(selectedHeroId)) {
      return { success: false, error: 'That hero was not offered' };
    }
    const heroTemplate = this.heroes.find(h => h.name === selectedHeroId);
    if (!heroTemplate) {
      return { success: false, error: 'Hero not found' };
    }

    // A full roster gives up one hero (fallen heroes can be replaced too)
    if (runState.roster.length >= 6) {
      if (sacrificeIndex === undefined || sacrificeIndex === null) {
        return {
          success: true,
          action: 'need_sacrifice',
          selectedHero: selectedHeroId
        };
      }
      if (!Number.isInteger(sacrificeIndex) || sacrificeIndex < 0 || sacrificeIndex >= runState.roster.length) {
        return { success: false, error: 'Invalid hero to replace' };
      }

      const [sacrificedHero] = runState.roster.splice(sacrificeIndex, 1);
      runState.dead_hero_ids.add(sacrificedHero.hero_id);
    }

    const heroData = this.resetHeroToOriginalState(heroTemplate);
    runState.roster.push({
      hero_id: selectedHeroId,
      heroData,
      current_hp: heroData.currentHP,
      max_hp: heroData.HP,
      alive: true,
      temporary_resurrection_active: false
    });
    runState.pending_offer = null;

    return {
      success: true,
      message: `${selectedHeroId} joins your roster.`
    };
  }

  gauntletShopSkipTrial(runState) {
    // Skip not available after trial 10
    if (runState.current_trial >= 10) {
      return { success: false, error: 'Cannot skip trial after trial 10' };
    }

    runState.current_trial = Math.min(runState.current_trial + 1, 13);
    console.log(`⏭️ Skipped trial, now at trial ${runState.current_trial}`);

    return {
      success: true,
      message: `Skipped to Trial ${runState.current_trial}!`
    };
  }

  /**
   * Draw a new 2-hero offer and hold it on the run. Heroes already on the roster or lost earlier in the
   * run are never offered. Returns null when fewer than two heroes qualify.
   */
  generateGauntletHeroOffer(runState) {
    const onRoster = new Set(runState.roster.map(r => r.hero_id));
    const candidatePool = runState.availableHeroPool.filter(heroName =>
      !onRoster.has(heroName) &&
      !runState.dead_hero_ids.has(heroName) &&
      this.heroes.some(h => h.name === heroName && !h.disabled)
    );

    if (candidatePool.length < 2) {
      runState.pending_offer = null;
      return null;
    }

    runState.pending_offer = shuffleArray([...candidatePool]).slice(0, 2);
    return this.gauntletOfferEntries(runState);
  }

  gauntletOfferEntries(runState) {
    return (runState.pending_offer || [])
      .map(name => ({ name, data: this.heroes.find(h => h.name === name) }))
      .filter(entry => entry.data);
  }

  /**
   * Set battle team for next trial
   */
  setGauntletBattleTeam(playerId, teamIndices) {
    const runState = this.gauntletRuns.get(playerId);
    if (!runState) {
      return { success: false, error: 'No active Gauntlet run' };
    }

    // Validate team size and shape: three different whole roster slots
    if (!Array.isArray(teamIndices) || teamIndices.length !== 3) {
      return { success: false, error: 'Team must have exactly 3 heroes' };
    }
    if (!teamIndices.every(Number.isInteger) || new Set(teamIndices).size !== 3) {
      return { success: false, error: 'Team must have 3 different heroes' };
    }

    // Validate all heroes are alive or temp-resurrected
    for (const index of teamIndices) {
      if (index < 0 || index >= runState.roster.length) {
        return { success: false, error: 'Invalid hero index' };
      }

      const hero = runState.roster[index];
      if (!hero.alive && !hero.temporary_resurrection_active) {
        return { success: false, error: 'All team members must be alive' };
      }
    }

    runState.battle_team_indices = teamIndices;
    debugLog(` Set battle team: [${teamIndices.join(', ')}]`);

    return {
      success: true,
      runState: this.serializeGauntletRunState(runState)
    };
  }

  /**
   * Queue for Gauntlet trial matchmaking
   */
  queueForGauntletTrial(playerId, holoHeroes = [], profileIcon = 'Sorcerer') {
    const runState = this.gauntletRuns.get(playerId);
    if (!runState) {
      return { success: false, error: 'No active Gauntlet run' };
    }

    if (runState.phase === 'queueing' || runState.phase === 'battle') {
      return { success: false, error: runState.phase === 'queueing' ? 'Already in queue' : 'Already in a battle' };
    }

    if (runState.battle_team_indices.length !== 3) {
      return { success: false, error: 'Must select battle team first' };
    }

    const bracket = this.getGauntletBracket(runState.current_trial);
    
    // Initialize queue for bracket if needed
    if (!this.gauntletQueues.has(bracket)) {
      this.gauntletQueues.set(bracket, []);
    }

    const queue = this.gauntletQueues.get(bracket);
    
    // Check if already in queue
    if (queue.some(p => p.playerId === playerId)) {
      return { success: false, error: 'Already in queue' };
    }

    // Add to queue
    queue.push({
      playerId,
      playerName: runState.playerName,
      currentTrial: runState.current_trial,
      bracket,
      holoHeroes,
      profileIcon,
      timestamp: Date.now()
    });

    runState.phase = 'queueing';

    debugLog(` ${runState.playerName} queued for Trial ${runState.current_trial} (Bracket ${bracket})`);

    // Try to match immediately
    return this.tryMatchGauntletPlayers(bracket);
  }

  /**
   * The three heroes a run takes into battle: fresh copies (no leftover effects) that keep the HP
   * the run holds, so damage carries from one trial to the next. A hero is never sent in at 0 HP.
   */
  buildGauntletTeam(runState) {
    return runState.battle_team_indices.map(index => {
      const instance = runState.roster[index];
      const hero = this.resetHeroToOriginalState(instance.heroData);
      hero.currentHP = Math.max(1, Math.min(instance.current_hp, hero.maxHP));
      return hero;
    });
  }

  /**
   * Try to match players in a Gauntlet bracket
   */
  tryMatchGauntletPlayers(bracket) {
    const queue = this.gauntletQueues.get(bracket);
    if (!queue || queue.length < 2) {
      return {
        success: true,
        waiting: true,
        message: 'Waiting for opponent...'
      };
    }

    // Match the first two players in queue
    const player1Data = queue.shift();
    const player2Data = queue.shift();

    const player1Run = this.gauntletRuns.get(player1Data.playerId);
    const player2Run = this.gauntletRuns.get(player2Data.playerId);

    if (!player1Run || !player2Run) {
      console.error('Error: Player run state not found');
      return { success: false, error: 'Player state not found' };
    }

    // Create game
    const gameId = uuidv4();
    const game = this.createNewGame(gameId, 'gauntlet');

    // Prepare teams from battle_team_indices (only these battle copies are marked holo, never the run)
    const player1Team = stampHolo(this.buildGauntletTeam(player1Run), player1Data.holoHeroes);
    const player2Team = stampHolo(this.buildGauntletTeam(player2Run), player2Data.holoHeroes);

    // Create players
    const player1 = {
      id: player1Data.playerId,
      name: player1Data.playerName,
      profile_icon: player1Data.profileIcon || 'Sorcerer',
      connected: true,
      team: player1Team,
      attackOrder: player1Team.map(h => h.name),
      currentHeroIndex: 0,
      hasUsedAttack: false,
      hasUsedAbility: false,
      usedAbilities: [],
      selectedTarget: null,
      isGauntletPlayer: true,
      gauntletTrial: player1Run.current_trial
    };

    const player2 = {
      id: player2Data.playerId,
      name: player2Data.playerName,
      profile_icon: player2Data.profileIcon || 'Sorcerer',
      connected: true,
      team: player2Team,
      attackOrder: player2Team.map(h => h.name),
      currentHeroIndex: 0,
      hasUsedAttack: false,
      hasUsedAbility: false,
      usedAbilities: [],
      selectedTarget: null,
      isGauntletPlayer: true,
      gauntletTrial: player2Run.current_trial
    };

    game.players = [player1, player2];
    game.phase = 'initiative';

    this.games.set(gameId, game);
    this.playerGameMap.set(player1Data.playerId, gameId);
    this.playerGameMap.set(player2Data.playerId, gameId);

    player1Run.phase = 'battle';
    player2Run.phase = 'battle';

    debugLog(` Matched Gauntlet battle: ${player1Data.playerName} (Trial ${player1Run.current_trial}) vs ${player2Data.playerName} (Trial ${player2Run.current_trial})`);

    // Auto-roll initiative
    const initiative = this.autoRollGauntletInitiative(game);

    return {
      success: true,
      matched: true,
      gameId,
      players: [player1, player2],
      initiative
    };
  }

  /**
   * Auto-roll initiative for Gauntlet battle
   */
  autoRollGauntletInitiative(game) {
    let player1Roll = rollDice(20);
    let player2Roll = rollDice(20);

    // Handle ties
    let rerollCount = 0;
    while (player1Roll === player2Roll && rerollCount < 10) {
      player1Roll = rollDice(20);
      player2Roll = rollDice(20);
      rerollCount++;
    }

    game.players[0].initiativeRoll = player1Roll;
    game.players[1].initiativeRoll = player2Roll;

    const winner = player1Roll > player2Roll ? game.players[0] : game.players[1];

    return {
      rolls: { player1: player1Roll, player2: player2Roll },
      winner: winner.id,
      needsChoice: true
    };
  }

  /**
   * Cancel Gauntlet trial queue
   */
  cancelGauntletQueue(playerId) {
    const runState = this.gauntletRuns.get(playerId);
    if (!runState) {
      return { success: false, error: 'No active Gauntlet run' };
    }

    const bracket = this.getGauntletBracket(runState.current_trial);
    const queue = this.gauntletQueues.get(bracket);

    if (queue) {
      const index = queue.findIndex(p => p.playerId === playerId);
      if (index !== -1) {
        queue.splice(index, 1);
        console.log(`❌ Removed ${runState.playerName} from Gauntlet queue`);
      }
    }

    runState.phase = 'preparation';

    return {
      success: true,
      runState: this.serializeGauntletRunState(runState)
    };
  }

  /**
   * Process post-battle effects for Gauntlet
   */
  async processGauntletPostBattle(playerId, won, teamUsed) {
    const runState = this.gauntletRuns.get(playerId);
    if (!runState) {
      return { success: false, error: 'No active Gauntlet run' };
    }

    // Update trial number if won
    if (won) {
      runState.trials_won = Math.min((runState.trials_won || 0) + 1, 13);
      runState.current_trial = Math.min(runState.current_trial + 1, 13);
      console.log(`🏆 ${runState.playerName} won! Advanced to Trial ${runState.current_trial}`);
    } else {
      console.log(`💔 ${runState.playerName} lost, staying at Trial ${runState.current_trial}`);
    }

    // Process hero deaths and temp resurrections (nobody leaves the roster, so indices stay valid)
    for (const index of runState.battle_team_indices) {
      const instance = runState.roster[index];
      const usedHero = teamUsed.find(h => h.name === instance.hero_id);

      if (usedHero) {
        // Update HP
        instance.current_hp = usedHero.currentHP;
        instance.heroData.currentHP = usedHero.currentHP;

        // Check for death
        if (usedHero.currentHP <= 0) {
          instance.alive = false;
          runState.dead_hero_ids.add(instance.hero_id);
          debugLog(` ${instance.hero_id} died in battle`);
        }

        // A revived hero falls again after the battle they were revived for
        if (instance.temporary_resurrection_active) {
          instance.temporary_resurrection_active = false;
          instance.alive = false;
          instance.current_hp = 0;
          instance.heroData.currentHP = 0;
          runState.dead_hero_ids.add(instance.hero_id);
        }
      }
    }

    // Reset for next trial
    runState.shop_actions_remaining = 1;
    runState.battle_team_indices = [];
    runState.phase = 'hero_offer';
    runState.pending_offer = null;

    // Check if run should end (fewer than 3 usable heroes)
    const usableHeroes = runState.roster.filter(h => h.alive || h.temporary_resurrection_active).length;
    const runEnded = usableHeroes < 3;

    if (runEnded) {
      console.log(`🏁 Gauntlet run ended for ${runState.playerName} at Trial ${runState.current_trial}`);
      return {
        success: true,
        runEnded: true,
        finalTrial: runState.current_trial,
        trialsWon: runState.trials_won
      };
    }

    return {
      success: true,
      runEnded: false,
      heroOffer: this.generateGauntletHeroOffer(runState),
      runState: this.serializeGauntletRunState(runState)
    };
  }

  /**
   * Complete hero offer phase
   */
  async completeGauntletHeroOffer(playerId, selectedHeroId, sacrificeIndex, useReroll, skip = false) {
    const runState = this.gauntletRuns.get(playerId);
    if (!runState) {
      return { success: false, error: 'No active Gauntlet run' };
    }

    if (runState.phase !== 'hero_offer') {
      return { success: false, error: 'Not in hero offer phase' };
    }

    if (skip) {
      runState.pending_offer = null;
      runState.phase = 'preparation';
      return { success: true, runState: this.serializeGauntletRunState(runState) };
    }

    const result = await this.gauntletShopBuyPack(runState, selectedHeroId, sacrificeIndex, useReroll);

    if (result.success && result.action !== 'show_offer' && result.action !== 'need_sacrifice') {
      runState.phase = 'preparation';
    }

    return {
      ...result,
      runState: this.serializeGauntletRunState(runState)
    };
  }

  /**
   * Abandon Gauntlet run
   */
  async abandonGauntletRun(playerId) {
    const runState = this.gauntletRuns.get(playerId);
    if (!runState) {
      return { success: false, error: 'No active Gauntlet run' };
    }

    const finalTrial = runState.current_trial;
    const trialsWon = runState.trials_won || 0;

    // Update best trial if needed (a trial only counts once its battle was won)
    const userId = this.userSessions.get(playerId);
    if (userId && this.database && trialsWon > 0) {
      try {
        await this.database.updateBestGauntletTrial(userId, trialsWon);
      } catch (error) {
        console.error('Error updating best gauntlet trial:', error);
      }
    }

    // Calculate and award rewards (for battles won, and only if this run hasn't been paid already)
    const rewards = await this.settleGauntletRun(playerId);

    // Clean up
    this.gauntletRuns.delete(playerId);

    // Remove from any queues
    for (const [bracket, queue] of this.gauntletQueues.entries()) {
      const index = queue.findIndex(p => p.playerId === playerId);
      if (index !== -1) {
        queue.splice(index, 1);
      }
    }

    console.log(`🚪 ${runState.playerName} abandoned Gauntlet run at Trial ${finalTrial}`);

    return {
      success: true,
      finalTrial,
      trialsWon,
      rewards
    };
  }

  /**
   * Pays a Gauntlet run's reward once, for the battles it won. A run that never won a battle pays
   * nothing (so starting and abandoning can't be farmed), and a run already paid at its end pays nothing
   * when it is abandoned afterwards. Returns { xp, victoryPoints, xpUpdate }.
   */
  async settleGauntletRun(playerId) {
    const runState = this.gauntletRuns.get(playerId);
    if (!runState || runState.rewardsPaid) {
      return { xp: 0, victoryPoints: 0, xpUpdate: null };
    }
    runState.rewardsPaid = true;
    return this.calculateAndAwardGauntletRewards(playerId, runState.trials_won || 0);
  }

  /**
   * Award the table reward for this many battles won (1-13). Applies the XP and VP exactly once and
   * returns the XP update (level, leveledUp) so callers only need to tell the player, not pay again.
   */
  async calculateAndAwardGauntletRewards(playerId, trialsWon) {
    if (!this.database) {
      return { xp: 0, victoryPoints: 0, xpUpdate: null };
    }

    const rewards = await this.database.calculateGauntletRewards(trialsWon);
    const userId = this.userSessions.get(playerId);
    rewards.xpUpdate = null;

    if (userId) {
      try {
        // Award XP
        if (rewards.xp > 0) {
          rewards.xpUpdate = await this.database.updatePlayerXP(userId, rewards.xp);
        }

        // Award Victory Points
        if (rewards.victoryPoints > 0) {
          await this.database.updateUserVictoryPoints(userId, rewards.victoryPoints);
        }

        console.log(`🎁 Awarded rewards for ${trialsWon} Gauntlet win(s): ${rewards.xp} XP, ${rewards.victoryPoints} VP`);
      } catch (error) {
        console.error('Error awarding Gauntlet rewards:', error);
      }
    }

    return rewards;
  }
}

// Every action that changes a battle writes its entries to the game's log, whoever called it (a player,
// a bot, the tutorial, a turn timer). The state is copied before the action and compared after it.
// returnControl (Hacker's Return control button) only writes the control-return line: kind 'control'.
// gm.recordBattleLog === false (bot arena only) skips the snapshot and the log write but keeps everything that
// affects the game: both getCurrentTurnInfo calls, logRunning, and handing back and clearing deathTriggerEffects.
const LOGGED = { basicAttack: 'attack', useAbility: 'ability', useTimekeeperSelectedAbility: 'ability', activateSpecial: 'special', endTurn: 'turn', returnControl: 'control' };

// A System Failure item names the heroes as objects while the action is logged; what is sent on is their place
const heroPlace = (gm, game, h) => {
  if (!h || typeof h !== 'object' || h.currentHP === undefined) return h;
  const side = gm.getTeamIndex(game, h);
  return { name: h.name, side, slot: side === -1 ? -1 : game.players[side].team.indexOf(h) };
};
Object.keys(LOGGED).forEach(method => {
  const run = GameManager.prototype[method];
  GameManager.prototype[method] = function (...args) {
    const game = this.games.get(this.playerGameMap.get(args[0]));
    let before = null;
    let meta = null;
    let outer = false;
    const logging = this.recordBattleLog !== false;
    let unlogged = false; // a battle action run with the log switched off
    try {
      const turn = game && game.phase === 'battle' ? this.getCurrentTurnInfo(game) : null;
      if (turn && !logging) {
        unlogged = true;
        outer = !game.logRunning;
        if (outer) game.logRunning = true;
        if (outer) game.deathTriggerEffects = [];
      } else if (turn) {
        before = battleLog.snapshot(game);
        const kind = LOGGED[method];
        // While Hacker controls an enemy hero, that hero acts, from its own side and slot (getActingHero)
        const acting = (kind !== 'turn' && this.getActingHero(game, turn)) || turn.hero;
        const actingSide = acting === turn.hero ? turn.playerIndex : this.getTeamIndex(game, acting);
        const slot = game.players[actingSide].team.indexOf(acting);
        const specials = specialsOf(acting);
        const activated = specials.find(sp => sp && String(sp.category || '').startsWith('activated'));
        meta = {
          kind,
          actorKey: kind === 'turn' ? null : `${actingSide}:${slot}`,
          abilityName: method === 'useAbility' ? acting.Ability?.[args[1]]?.name
            : method === 'useTimekeeperSelectedAbility' ? 'Chrono Shift' : null,
          specialName: activated ? activated.name : null,
          turn: { n: game.logTurn || 0, side: turn.playerIndex, hero: turn.hero.name }
        };
        // The Hacker in control: its entries carry controlledBy, and its side gets the credit (rule 23)
        if (acting !== turn.hero && game.control) {
          const hacker = this.controllingHacker(game);
          meta.controlledBy = { name: hacker ? hacker.name : 'Hacker', side: game.control.hackerSide, slot: game.control.hackerSlot };
        }
        // An action that ends the turn itself runs endTurn inside it: the outer action only owns what
        // happened up to that point
        outer = !game.logRunning;
        if (outer) game.logRunning = true;
        else if (!game.logCut) game.logCut = before;
        // Death triggers (Explosion, System Failure) belong to the action they happened in: start each one clean,
        // so one left over from an earlier action (useAbility, a turn change) is never reported again
        if (outer) game.deathTriggerEffects = [];
      }
    } catch (err) {
      console.error('battle log snapshot failed:', err.message);
      before = null;
    }

    let result;
    try {
      result = run.apply(this, args);
    } finally {
      if (game && outer) game.logRunning = false;
    }
    // An action that does not return its death triggers (a turn change, a special, Chrono Shift's pick) still
    // reports the ones it caused; then they are cleared
    if (game && outer) {
      const pending = Array.isArray(game.deathTriggerEffects) ? game.deathTriggerEffects : [];
      if (result && pending.length && !Array.isArray(result.deathTriggerEffects)) result.deathTriggerEffects = pending;
      game.deathTriggerEffects = [];
    }

    if (before && meta && result && result.success && !(result.results || []).some(r => r.type === 'ability_selection_required')) {
      try {
        if (meta.kind === 'turn') game.logTurn = (game.logTurn || 0) + 1;
        const next = game.phase === 'battle' ? this.getCurrentTurnInfo(game) : null;
        meta.turnAfter = next ? { n: game.logTurn || 0, side: next.playerIndex, hero: next.hero.name } : meta.turn;
        if (outer && game.logCut) { meta.after = game.logCut; }
        battleLog.record(game, meta.kind, before, result, meta);
        if (result.gameState) result.gameState.log = battleLog.tail(game);
      } catch (err) {
        console.error('battle log failed:', err.message);
      }
    }
    // Log off: the same turn check the log write makes after a successful action (it can end the game)
    if (unlogged && result && result.success && !(result.results || []).some(r => r.type === 'ability_selection_required')) {
      try {
        if (game.phase === 'battle') this.getCurrentTurnInfo(game);
      } catch (err) {
        console.error('turn check failed:', err.message);
      }
    }
    if (game && outer && result && Array.isArray(result.deathTriggerEffects)) {
      result.deathTriggerEffects.forEach(item => {
        if (item && item.type === 'system_failure') {
          item.hacker = heroPlace(this, game, item.hacker);
          item.killer = heroPlace(this, game, item.killer);
        }
      });
    }
    if (game && outer) delete game.logCut;
    return result;
  };
});

module.exports = GameManager;

GameManager.DRAFT_TIME_MS = DRAFT_TIME_MS;
GameManager.SUDDEN_DEATH_START = SUDDEN_DEATH_START;
GameManager.SUDDEN_DEATH_WARNING = SUDDEN_DEATH_WARNING;
