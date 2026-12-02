// What one side may see (brain module: no Node-only features). Spec "Hidden information in a match" and
// "What the brain is given". The live server is being changed to send neither player the other's ban or
// same-round pick until both have chosen; a board hides the same things.
const { copyGame } = require('./copyGame');

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// buildBoard(game, side) -> a copy of `game` with what `side` can't see removed. `game` is never changed.
// - Draft: the opponent's ban is cleared until `side` has banned too. The opponent's hand is emptied and the
//   game's list of both hands cleared (a hand one card shorter would show the ban or this round's pick). The
//   opponent's pick for the round `side` hasn't picked in yet is dropped. Both players' draftHandBefore (the
//   engine's record of a hand before this round's choice) is deleted: in the ban round it showed the second seat
//   the five cards it will later pick from. What a seat does know goes in board.draftKnown = { theirHand }: null
//   in the ban round; in a pick round the names of the opponent's hand as the round began (seat `side` held it
//   in the round before, so it saw every card of it), whether or not the opponent has picked from it yet.
// - Setup: once the opponent has set its attack order, its team and order are shown in hero-name order (the
//   engine keeps no draw order after setAttackOrder; name order gives nothing away).
// - Initiative and battle: the whole game (nothing else is hidden but future dice).
function buildBoard(game, side) {
  const board = copyGame(game);
  const me = game.players[side];
  const opponent = board.players[1 - side];
  if (!me || !opponent) return board;
  if (game.phase === 'draft') {
    const round = game.currentDraftPhase || 0;
    const live = game.players[1 - side];
    let theirHand = null;
    if (round > 0) {
      const before = live.draftHandBefore && live.draftHandBefore.round === round ? live.draftHandBefore.cards : live.draftCards;
      theirHand = (before || []).map(h => h.name);
    }
    board.draftKnown = { theirHand };
    for (const p of board.players) if (p) delete p.draftHandBefore;
    if (!me.bannedCard) opponent.bannedCard = null;
    opponent.draftCards = [];
    board.draftCards = null;
    if (opponent.team.length > me.team.length) opponent.team = opponent.team.slice(0, me.team.length);
  } else if (game.phase === 'setup') {
    if (opponent.isReady) {
      opponent.team = opponent.team.slice().sort(byName);
      opponent.attackOrder = opponent.team.map(h => h.name);
    }
  }
  return board;
}

module.exports = { buildBoard };
