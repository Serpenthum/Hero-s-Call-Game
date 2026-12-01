// Legal-move list for the bot (brain module: no Node-only features).
// Candidates follow the rules the site uses to show buttons; the engine is the final judge of each one.
// A move maps one-to-one to a socket message (see playMove).

// A game that reaches this many turns (both sides' turns started) is stopped: a try scores 0.5, a real arena
// game is 'unfinished'.
const TURN_CAP = 200;

// Copy of needsAlly in frontend/src/battle/actionButtons.ts: the abilities for which the site asks for an ally.
function needsAlly(hero, ability) {
  if (!hero || !ability) return false;
  if (hero.name === 'Timekeeper' && ability.name === 'Chrono Shift') return true;
  return !!(ability.requires_ally_target ||
    (ability.secondary_effects && ability.secondary_effects.some(effect => effect.target === 'selected_ally')));
}

const alive = hero => !!hero && hero.currentHP > 0;

function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const out = [];
  items.forEach((item, i) => {
    const rest = items.slice(0, i).concat(items.slice(i + 1));
    permutations(rest).forEach(p => out.push([item].concat(p)));
  });
  return out;
}

function battleCandidates(gm, game, side) {
  const turn = gm.getCurrentTurnInfo(game);
  if (!turn || turn.playerIndex !== side || game.phase !== 'battle') return [];
  const player = game.players[side];
  // The stolen hero while this side's Hacker controls one, else the turn hero
  const acting = gm.getActingHero(game, turn);
  const out = [];
  if (!player.focusLocked) {
    gm.standingTeam(game, 1 - side).filter(alive).forEach(h => out.push({ type: 'focus', target: h.name }));
  }
  if (acting && gm.canHeroAttack(player, acting)) out.push({ type: 'attack' });
  if (acting && gm.canHeroUseAbility(player, acting)) {
    const allies = gm.standingTeam(game, side).filter(alive);
    acting.Ability.forEach((ability, index) => {
      if (!needsAlly(acting, ability)) out.push({ type: 'ability', index, ally: null });
      else allies.forEach(a => out.push({ type: 'ability', index, ally: a.name }));
    });
  }
  if (player.pendingChronoPick && acting) {
    const ally = gm.findAllyHeroByName(game, acting, player.pendingChronoPick.ally);
    ((ally && ally.Ability) || []).forEach((_, index) =>
      out.push({ type: 'chronoPick', ally: player.pendingChronoPick.ally, index }));
  }
  if (acting && gm.canHeroActivateSpecial(acting)) out.push({ type: 'special' });
  if (game.control && game.control.hackerSide === side) out.push({ type: 'returnControl' });
  out.push({ type: 'endTurn' });
  return out;
}

function initiativeWinner(game) {
  const [a, b] = game.players;
  if (!a || !b || a.initiativeRoll === undefined || b.initiativeRoll === undefined) return null;
  return a.initiativeRoll > b.initiativeRoll ? 0 : 1;
}

// Whether a seat still has a draft or setup choice to make
function stillToAct(game, side) {
  const player = game.players[side];
  if (!player) return false;
  if (game.phase === 'draft') {
    if (game.currentDraftPhase === 0) return !player.bannedCard;
    return player.team.length < game.currentDraftPhase;
  }
  if (game.phase === 'setup') return !player.isReady;
  return false;
}

// listCandidates(gm, game, side) -> Move[]: what `side` may try now, by phase
function listCandidates(gm, game, side) {
  const player = game.players[side];
  if (!player) return [];
  switch (game.phase) {
    case 'battle':
      return battleCandidates(gm, game, side);
    case 'draft': {
      const cards = (player.draftCards || []).map(h => h.name);
      if (game.currentDraftPhase === 0 && !player.bannedCard) return cards.map(card => ({ type: 'ban', card }));
      if (player.team.length < game.currentDraftPhase) return cards.map(card => ({ type: 'pick', card }));
      return [];
    }
    case 'setup':
      if (player.isReady) return [];
      return permutations(player.team.map(h => h.name)).map(names => ({ type: 'order', names }));
    case 'initiative':
      if (initiativeWinner(game) !== side) return [];
      return [{ type: 'goFirst', value: true }, { type: 'goFirst', value: false }];
    default:
      return [];
  }
}

// playMove(gm, game, side, move) -> the engine's result ({ success, error?, ... }). The game must be registered
// in gm under its player ids. Throws only if the engine throws.
function playMove(gm, game, side, move) {
  const player = game.players[side];
  const id = player.id;
  switch (move.type) {
    case 'focus': return gm.selectTarget(id, move.target);
    case 'attack': return gm.basicAttack(id, player.selectedTarget);
    case 'ability': return gm.useAbility(id, move.index, player.selectedTarget, move.ally);
    case 'chronoPick': return gm.useTimekeeperSelectedAbility(id, player.selectedTarget, move.ally, move.index);
    case 'special': return gm.activateSpecial(id);
    case 'returnControl': return gm.returnControl(id);
    case 'endTurn': return gm.endTurn(id);
    case 'ban': return gm.banCard(id, move.card);
    case 'pick': return gm.pickCard(id, move.card);
    case 'order': return gm.setAttackOrder(id, move.names);
    case 'goFirst': return gm.chooseTurnOrder(id, move.value);
    default: return { success: false, error: `Unknown move ${move.type}` };
  }
}

// The server's 3 s auto end-turn, without the delay: ends the turn when the acting hero has nothing left to do
// and no hero is under Hack control. Returns whether it ended a turn.
function autoEndIfIdle(gm, game) {
  if (game.phase !== 'battle' || game.control || !gm.hasNoActionsLeft(game)) return false;
  const info = gm.getCurrentTurnInfo(game);
  if (!info) return false;
  const result = gm.endTurn(info.player.id);
  return !!(result && result.success);
}

// Turns started by both sides, the one in progress included (0 before the battle)
function turnsOf(game) {
  return Array.isArray(game.turnsTaken) ? game.turnsTaken[0] + game.turnsTaken[1] : 0;
}

// sideToAct(gm, game) -> 0 | 1 | null: the seat whose choice the game is waiting for
function sideToAct(gm, game) {
  switch (game.phase) {
    case 'battle': {
      const info = gm.getCurrentTurnInfo(game);
      return info && game.phase === 'battle' ? info.playerIndex : null;
    }
    case 'initiative':
      return initiativeWinner(game);
    case 'draft':
    case 'setup':
      if (stillToAct(game, 0)) return 0;
      if (stillToAct(game, 1)) return 1;
      return null;
    default:
      return null;
  }
}

// moveKey(move) -> a string naming the move (equal moves, equal keys)
function moveKey(move) {
  switch (move.type) {
    case 'focus': return `focus:${move.target}`;
    case 'ability': return `ability:${move.index}:${move.ally === null || move.ally === undefined ? '' : move.ally}`;
    case 'chronoPick': return `chronoPick:${move.ally}:${move.index}`;
    case 'ban': return `ban:${move.card}`;
    case 'pick': return `pick:${move.card}`;
    case 'order': return `order:${move.names.join(',')}`;
    case 'goFirst': return `goFirst:${move.value}`;
    default: return move.type;
  }
}

module.exports = {
  TURN_CAP, needsAlly, permutations, listCandidates, playMove, autoEndIfIdle, turnsOf, sideToAct, moveKey
};
