// How a drag changes the Survival team. The team is up to 3 names in battle order, with no gaps.

/** Where a dragged hero came from: the hero grid, or one of the team spots */
export type DragFrom = { kind: 'grid' } | { kind: 'slot'; index: number };
/** Where it was dropped: a team spot, back on the grid, or nowhere that counts */
export type DropOn = { kind: 'slot'; index: number } | { kind: 'grid' } | { kind: 'none' };

export const TEAM_SIZE = 3;

/**
 * The team after `name` is dragged from `from` and dropped on `to`:
 * - grid → a spot: the hero takes that spot (the hero there goes back); an empty spot past the end fills the next
 *   free one. A hero already on the team moves to that spot instead.
 * - spot → spot: the two swap (onto an empty spot, the hero moves to the end).
 * - spot → grid: the hero leaves the team.
 * - anything → nowhere: no change.
 */
export function moveHero(team: string[], name: string, from: DragFrom, to: DropOn): string[] {
  if (to.kind === 'none') return team;
  const at = team.indexOf(name);
  if (to.kind === 'grid') return from.kind === 'slot' && at >= 0 ? team.filter(n => n !== name) : team;

  const index = to.index;
  if (index < 0 || index >= TEAM_SIZE) return team;
  if (at >= 0) {
    // On the team already (dragged from its spot, or from its card in the grid): swap with the target spot
    if (index === at) return team;
    if (index >= team.length) return [...team.filter(n => n !== name), name];
    const next = [...team];
    next[at] = team[index];
    next[index] = name;
    return next;
  }
  if (from.kind === 'slot') return team; // a spot that no longer holds this hero: nothing to move
  if (index >= team.length) return team.length < TEAM_SIZE ? [...team, name] : team;
  const next = [...team];
  next[index] = name;
  return next;
}
