// Legal-move list for the bot (brain module: no Node-only features).
// Candidates follow the rules the site uses to show buttons; the engine is the final judge of each one.
// A move maps one-to-one to a socket message (see playMove).
const { copyGame, loadInto } = require('./copyGame');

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
    // Taunted by two or more enemies: only those can be focused (one taunter: any focus is turned onto it)
    const controlled = acting && acting !== turn.hero;
    const taunters = acting && !controlled && !gm.hasPassiveModifier(acting, 'ignore_taunt') ? gm.livingTaunters(game, acting) : [];
    const choices = taunters.length > 1 ? taunters : gm.standingTeam(game, 1 - side).filter(alive);
    choices.forEach(h => out.push({ type: 'focus', target: h.name }));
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

// Whole-turn lines (bot v2, dial.play.lines). At most MAX_LINES lines a turn; a line holds at most MAX_LINE_MOVES
// moves (a safety net: focus is chosen once a turn and each action once, so a real turn, Hack control included,
// stays far under it); building a turn's lines plays at most MAX_LINE_PLAYS moves on copies, shared evenly by
// the first moves so each gets its lines built.
const MAX_LINES = 60;
const MAX_LINE_MOVES = 12;
const MAX_LINE_PLAYS = 600;

// A line ends at End turn or Return control (control ends, the brain thinks again from there)
const endsLine = move => move.type === 'endTurn' || move.type === 'returnControl';

// Whether `side` is still in the battle turn that was turn number `turn` (turnsOf) when the line started
function sameTurn(gm, game, side, turn) {
  if (game.phase !== 'battle' || turnsOf(game) !== turn) return false;
  const info = gm.getCurrentTurnInfo(game);
  return !!info && info.playerIndex === side;
}

// Over `max` lines: every first move keeps its first line, the other slots go to lines picked at even steps
// through the rest. Build order is kept.
function cutLines(lines, max) {
  if (lines.length <= max) return lines;
  const keep = new Set();
  const seen = new Set();
  lines.forEach((line, i) => {
    const key = moveKey(line[0]);
    if (!seen.has(key) && keep.size < max) {
      seen.add(key);
      keep.add(i);
    }
  });
  const rest = lines.map((_, i) => i).filter(i => !keep.has(i));
  const slots = max - keep.size;
  for (let j = 0; j < slots; j++) keep.add(rest[Math.floor(j * rest.length / slots)]);
  return lines.filter((_, i) => keep.has(i));
}

// Plays `move` on a copy of `node`, then every way to go on from there, adding finished lines to `lines`. A
// refused move ends that branch with no line; a move after which the turn is over by itself (a fall, the game
// won) finishes its line without an ending move. Dice are rolled on the copies from the current random source.
function extendLine(gm, node, side, turn, prefix, move, budget, lines) {
  const line = prefix.concat([move]);
  budget.plays--;
  const copy = loadInto(gm, copyGame(node));
  const result = playMove(gm, copy, side, move);
  if (!result || !result.success) return;
  if (!sameTurn(gm, copy, side, turn)) {
    lines.push(line);
    return;
  }
  for (const next of battleCandidates(gm, copy, side)) {
    if (endsLine(next)) lines.push(line.concat([next]));
    else if (line.length + 2 <= MAX_LINE_MOVES && budget.plays > 0) {
      extendLine(gm, copy, side, turn, line, next, budget, lines);
    }
  }
}

// turnLines(gm, game, side) -> Move[][]: every distinct sequence of moves for the acting hero's turn, each ending
// in End turn or Return control, built by playing candidates on copies of `game` (which must be loaded in `gm`;
// it is never changed, the copies are loaded in its place). At most MAX_LINES (cutLines). A line is a plan, not a
// promise: its later moves were found under the dice of one copy.
function turnLines(gm, game, side) {
  const firsts = battleCandidates(gm, game, side);
  const turn = turnsOf(game);
  const opening = firsts.filter(move => !endsLine(move)).length;
  const share = Math.max(1, Math.floor(MAX_LINE_PLAYS / Math.max(1, opening)));
  const lines = [];
  for (const move of firsts) {
    if (endsLine(move)) lines.push([move]);
    else extendLine(gm, game, side, turn, [], move, { plays: share }, lines);
  }
  return cutLines(lines, MAX_LINES);
}

// playLine(gm, game, side, line) -> how many of the line's moves the engine took. Moves are played in order and
// stop at the first one refused, or once the turn is over.
function playLine(gm, game, side, line) {
  const turn = turnsOf(game);
  let played = 0;
  for (const move of line) {
    if (played > 0 && !sameTurn(gm, game, side, turn)) break;
    const result = playMove(gm, game, side, move);
    if (!result || !result.success) break;
    played++;
  }
  return played;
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
  TURN_CAP, MAX_LINES, MAX_LINE_MOVES, MAX_LINE_PLAYS, needsAlly, permutations, listCandidates, playMove,
  autoEndIfIdle, turnsOf, sideToAct, moveKey, turnLines, playLine
};
