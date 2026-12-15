// Each player's bot level (1-10): how strong the queue bot plays against them. Up one after they beat a bot,
// down one after they lose (or leave early), so over a few matches it settles where they win about half.
const START_LEVEL = 6;
const MIN_LEVEL = 1;
const MAX_LEVEL = 10;

function nextLevel(level, playerWon) {
  return Math.min(MAX_LEVEL, Math.max(MIN_LEVEL, level + (playerWon ? 1 : -1)));
}

module.exports = { START_LEVEL, MIN_LEVEL, MAX_LEVEL, nextLevel };
