// Sudden death, as the server sends it in the game state (backend/gameManager.js suddenDeathState). The client
// never counts turns itself: everything here reads that field.

export interface SuddenDeathState {
  startsAtTurn: number; // 40
  warningAtTurn: number; // 35
  turn: number; // the turn in progress, both sides' turns counted
  warning: boolean; // turns 35 to 39
  active: boolean; // turn 40 on
  turnsLeft: number; // turns that start before sudden death does
  nextLoss: number; // HP every hero loses at the end of this turn (0 before turn 40)
}

export type SuddenDeathStage = 'warning' | 'active' | null;

export function suddenDeathStage(sd: SuddenDeathState | null | undefined): SuddenDeathStage {
  if (!sd) return null; // an old server
  if (sd.active) return 'active';
  if (sd.warning) return 'warning';
  return null;
}

export const SUDDEN_DEATH_RULE = 'every hero loses health at the end of each turn, more each time';

// "Sudden death in 5 turns", "Sudden death in 1 turn"
export const warningText = (sd: SuddenDeathState) =>
  `Sudden death in ${sd.turnsLeft} turn${sd.turnsLeft === 1 ? '' : 's'}`;

// The second line while sudden death is on: what the end of this turn takes
export const nextLossText = (sd: SuddenDeathState) =>
  `This turn: every hero loses ${sd.nextLoss} health`;

// The standing line on a short screen (a sideways phone), where the sidebar is narrow
export const shortLineText = (sd: SuddenDeathState) => `Sudden death: −${sd.nextLoss} health this turn`;

// When each notice was first shown in this page session, by game and stage: a sidebar that is rebuilt (a remount)
// only shows what is left of its time, and nothing after that. A reload (a reconnect from a fresh page) or another
// game starts clean.
const announced = new Map<string, number>();
export function announcedAt(gameId: string | null | undefined, stage: Exclude<SuddenDeathStage, null>, now: number): number {
  const key = `${gameId ?? ''}:${stage}`;
  const at = announced.get(key);
  if (at !== undefined) return at;
  announced.set(key, now);
  return now;
}
/** Tests only */
export function resetAnnounced(): void {
  announced.clear();
}
