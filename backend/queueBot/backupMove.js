// The queue bot's backup move: what the server plays itself when the owner's PC gives no answer (link down, slow,
// or a commit mismatch). A cheap rule, never a look-ahead, so the server stays fast. Always one of the moves
// listCandidates offers (bot/moves.js); the engine is still the final judge.
//
// - Draft, initiative: the first candidate.
// - Setup: the attack order as the team stands.
// - Battle: a Chrono Shift pick waiting -> its first candidate. Otherwise, with no focus set yet, focus the living
//   enemy with the least health that the acting hero may focus (never a Vanished one it can't, never the stolen
//   hero itself under Hack control). Then attack if offered and the focus stands. Otherwise end the turn, or
//   while this side's Hacker controls a hero, return control (the same step the site shows in its place).
const { listCandidates } = require('../bot/moves');

const sameMove = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function focusable(hero, acting) {
  if (!hero || !(hero.currentHP > 0)) return false;
  if (hero === acting) return false;
  const status = hero.statusEffects;
  return !(status && status.untargetable && (!acting || status.untargetableAttackerId !== acting.id));
}

function battleMove(gameManager, game, side, candidates) {
  const player = game.players[side];
  const chrono = candidates.find(c => c.type === 'chronoPick');
  if (chrono) return chrono;

  const acting = gameManager.getActingHero(game);
  const enemies = gameManager.standingTeam(game, 1 - side).filter(Boolean);
  if (!player.selectedTarget) {
    let best = null;
    for (const move of candidates) {
      if (move.type !== 'focus') continue;
      const hero = enemies.find(h => h.name === move.target);
      if (!focusable(hero, acting)) continue;
      if (!best || hero.currentHP < best.hero.currentHP) best = { move, hero };
    }
    if (best) return best.move;
  }

  const target = player.selectedTarget && enemies.find(h => h.name === player.selectedTarget);
  const attack = candidates.find(c => c.type === 'attack');
  if (attack && target && target.currentHP > 0) return attack;

  const underControl = game.control && game.control.hackerSide === side;
  if (underControl) {
    const back = candidates.find(c => c.type === 'returnControl');
    if (back) return back;
  }
  return candidates.find(c => c.type === 'endTurn') || null;
}

// backupMove(gameManager, game, side) -> Move | null (null when the side has nothing to choose)
function backupMove(gameManager, game, side) {
  const candidates = listCandidates(gameManager, game, side);
  if (candidates.length === 0) return null;
  switch (game.phase) {
    case 'battle':
      return battleMove(gameManager, game, side, candidates);
    case 'setup': {
      const names = game.players[side].team.map(h => h.name);
      return candidates.find(c => sameMove(c.names, names)) || candidates[0];
    }
    default:
      return candidates[0];
  }
}

module.exports = { backupMove };
