// The profile window's numbers and the picture chooser's pages: pure functions, no React.
import type { AchievementsView, Hero } from '../types';
import config from '../config';

// Where a hero's square picture lives
export const heroPicture = (name: string) =>
  `${config.IMAGE_BASE_URL}/hero-images/${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.webp`;

// Whole percent of games won; "0%" before any game
export function winRate(wins: number, losses: number): string {
  const games = wins + losses;
  if (games <= 0) return '0%';
  return `${Math.round((wins / games) * 100)}%`;
}

// The heroes used most, most first (ties by name); only heroes still in the list and used at least once
export function mostPlayed(usage: Record<string, number>, heroes: Hero[], n = 3): { hero: Hero; times: number }[] {
  const byName = new Map(heroes.map(h => [h.name, h]));
  const found: { hero: Hero; times: number }[] = [];
  for (const [name, times] of Object.entries(usage ?? {})) {
    const hero = byName.get(name);
    if (hero && times > 0) found.push({ hero, times });
  }
  found.sort((a, b) => b.times - a.times || a.hero.name.localeCompare(b.hero.name));
  return found.slice(0, n);
}

export type CollectionRow = {
  key: 'heroes' | 'holo' | 'enchanted' | 'achievements';
  label: string;
  have: number | null;
  of: number | null;
};

// The Collection box, in the spec's order. No book (failed, 404, or not loaded yet): every count is null.
export function collectionRows(view: AchievementsView | null, heroes: Hero[]): CollectionRow[] {
  const enabled = view ? heroes.filter(h => !h.disabled).length : null;
  // A career line's value is how far along it is; a line an older server doesn't send reads as unknown
  const general = (id: string): number | null => {
    if (!view) return null;
    const line = view.tabs.general.find(a => a.id === id);
    return line ? line.value ?? 0 : null;
  };
  return [
    { key: 'heroes', label: 'Heroes', have: general('g_heroes'), of: enabled },
    { key: 'holo', label: 'Holographics', have: general('g_holo'), of: enabled },
    { key: 'enchanted', label: 'Enchanted', have: general('g_enchanted'), of: enabled },
    { key: 'achievements', label: 'Achievements', have: view ? view.stepsDone : null, of: view ? view.stepsTotal : null },
  ];
}

// The pictures a player may pick: owned and enabled heroes in name order, plus the current picture always
// (an old account's icon may be a hero no longer owned or enabled)
export function pictureChoices(heroes: Hero[], owned: string[], current: string): Hero[] {
  const ownedSet = new Set(owned);
  return heroes
    .filter(h => (ownedSet.has(h.name) && !h.disabled) || h.name === current)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// How many pictures fit on one chooser page. Computer cell: pic 92, gapX 12, gapY 14; phone: pic 56.
export function chooserGrid(
  width: number,
  height: number,
  cell: { pic: number; label: number; gapX: number; gapY: number },
  maxCols = 8,
): { cols: number; rows: number; perPage: number } {
  const cols = Math.max(1, Math.min(maxCols, Math.floor((width + cell.gapX) / (cell.pic + cell.gapX))));
  const rows = Math.max(1, Math.floor((height + cell.gapY) / (cell.pic + cell.label + cell.gapY)));
  return { cols, rows, perPage: cols * rows };
}

// The page (from 0) holding the current picture; the first page when it isn't in the list
export function startPage(choices: Hero[], current: string, perPage: number): number {
  const index = choices.findIndex(h => h.name === current);
  if (index < 0) return 0;
  return Math.floor(index / Math.max(1, perPage));
}
