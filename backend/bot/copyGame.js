// Copying a game for look-ahead tries (brain module: no Node-only features).
// The five presentation/connection fields are taken off before cloning: the timers Map can hold Node
// Timeout objects, which structuredClone refuses. No rule reads log, battleLog or soundNotes.

// copyGame(game) -> a deep copy that shares nothing with the original
function copyGame(game) {
  const { disconnectionTimers, spectators, log, battleLog, soundNotes, ...rest } = game;
  const copy = structuredClone(rest);
  copy.disconnectionTimers = new Map();
  copy.spectators = [];
  copy.log = [];
  copy.battleLog = [];
  copy.soundNotes = [];
  return copy;
}

// loadInto(gm, game) -> game: makes game the only game in a scratch manager, under its id and both player ids.
function loadInto(gm, game) {
  gm.games.clear();
  gm.playerGameMap.clear();
  gm.games.set(game.id, game);
  game.players.forEach(player => gm.playerGameMap.set(player.id, game.id));
  return game;
}

module.exports = { copyGame, loadInto };
