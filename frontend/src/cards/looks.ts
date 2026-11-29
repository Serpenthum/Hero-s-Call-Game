// Hero looks on the client (spec: docs/superpowers/specs/2026-11-29-hero-looks-design.md). The server decides
// everything; this mirrors backend/looks.js so screens that show the player's own collection draw each hero as
// equipped, and the binder lists only what the player has. Keep the two in step.

export type Border = 'none' | 'gilded';
export type Rarity = 'plain' | 'holo' | 'enchanted';
export type LegacyKey = 'veteran' | 'venomous' | 'executioner' | 'tank' | 'laststand';
export type LegacyChoice = LegacyKey | 'none';

export interface Look { border: Border; rarity: Rarity; legacy: LegacyChoice }
/** A legacy as a card shows it: which one, and its stat. */
export interface CardLegacy { key: LegacyKey; value: number }

export type LegacyStats = Partial<Record<'wins' | 'poison' | 'defeats' | 'taunt_taken' | 'lone_wins', number>>;

/** The account fields looks read (all optional: an older server sends none). */
export interface LooksAccount {
  available_heroes?: string[];
  holo_heroes?: string[];
  enchanted_heroes?: string[];
  gilded_heroes?: string[];
  hero_looks?: Record<string, Partial<Look>>;
  hero_legacy?: Record<string, LegacyStats>;
}

interface LegacyInfo {
  key: LegacyKey;
  name: string;
  stat: keyof LegacyStats;
  threshold: number;
  heroes: string[] | null; // null: every hero
  unit: (n: number) => string; // "47 wins"
}

const num = (n: number) => n.toLocaleString('en-US');
const plural = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;

export const LEGACIES: LegacyInfo[] = [
  { key: 'veteran', name: 'Veteran', stat: 'wins', threshold: 20, heroes: null, unit: n => plural(n, 'win', 'wins') },
  {
    key: 'venomous', name: 'Venomous', stat: 'poison', threshold: 50,
    heroes: ['Assassin', 'Plague Spreader', 'Shroomguard', 'Serpent', 'Venom'], unit: n => `${num(n)} poison`,
  },
  { key: 'executioner', name: 'Executioner', stat: 'defeats', threshold: 20, heroes: null, unit: n => plural(n, 'final blow', 'final blows') },
  // Tank: damage from enemies this hero taunted
  { key: 'tank', name: 'Tank', stat: 'taunt_taken', threshold: 100, heroes: ['Paladin', 'Warden', 'Mech', 'Guardian'], unit: n => `${num(n)} taunted damage` },
  { key: 'laststand', name: 'Last Stand', stat: 'lone_wins', threshold: 10, heroes: null, unit: n => plural(n, 'lone win', 'lone wins') },
];

const LEGACY_BY_KEY = new Map(LEGACIES.map(l => [l.key, l]));
export const legacyInfo = (key: LegacyKey) => LEGACY_BY_KEY.get(key)!;
export const isLegacyKey = (key: unknown): key is LegacyKey => typeof key === 'string' && LEGACY_BY_KEY.has(key as LegacyKey);

/** The plaque's words: "Veteran · 47 wins". */
export const plaqueText = (legacy: CardLegacy) => `${legacyInfo(legacy.key).name} · ${legacyInfo(legacy.key).unit(legacy.value)}`;

export const GILDED_CRAFT_PRICE = 300;

const has = (list: string[] | undefined, name: string) => !!list?.includes(name);
const statOf = (user: LooksAccount | null | undefined, hero: string, l: LegacyInfo) => user?.hero_legacy?.[hero]?.[l.stat] ?? 0;

export function legacyUnlocked(user: LooksAccount | null | undefined, hero: string, key: LegacyKey): boolean {
  const l = LEGACY_BY_KEY.get(key);
  if (!l || (l.heroes && !l.heroes.includes(hero))) return false;
  return statOf(user, hero, l) >= l.threshold;
}

export interface Available { borders: Border[]; rarities: Rarity[]; legacies: LegacyChoice[] }

/** Every border, finish and legacy this player could equip on this hero (nothing for a hero they do not own). */
export function availableLooks(user: LooksAccount | null | undefined, hero: string): Available {
  if (!has(user?.available_heroes, hero)) return { borders: [], rarities: [], legacies: [] };
  return {
    borders: ['none', ...(has(user?.gilded_heroes, hero) ? ['gilded' as const] : [])],
    rarities: ['plain', ...(has(user?.holo_heroes, hero) ? ['holo' as const] : []), ...(has(user?.enchanted_heroes, hero) ? ['enchanted' as const] : [])],
    legacies: ['none', ...LEGACIES.filter(l => legacyUnlocked(user, hero, l.key)).map(l => l.key)],
  };
}

/** The look the hero shows: the saved choice, or the default (best finish, Standard border, no legacy). */
export function resolveLook(user: LooksAccount | null | undefined, hero: string): Look {
  const avail = availableLooks(user, hero);
  const saved = user?.hero_looks?.[hero] || {};
  const best: Rarity = avail.rarities.includes('enchanted') ? 'enchanted' : avail.rarities.includes('holo') ? 'holo' : 'plain';
  return {
    border: saved.border && avail.borders.includes(saved.border) ? saved.border : 'none',
    rarity: saved.rarity && avail.rarities.includes(saved.rarity) ? saved.rarity : best,
    legacy: saved.legacy && avail.legacies.includes(saved.legacy) ? saved.legacy : 'none',
  };
}

/** The legacy a card shows for this look, with its stat. */
export function cardLegacy(user: LooksAccount | null | undefined, hero: string, choice: LegacyChoice): CardLegacy | undefined {
  if (choice === 'none') return undefined;
  return { key: choice, value: statOf(user, hero, legacyInfo(choice)) };
}

export interface LookProps { holo: boolean; enchanted: boolean; gilded: boolean; legacy?: CardLegacy }

/** HeroCard props for one of the player's own heroes, as equipped. */
export function lookProps(user: LooksAccount | null | undefined, hero: string, look: Look = resolveLook(user, hero)): LookProps {
  return {
    holo: look.rarity === 'holo',
    enchanted: look.rarity === 'enchanted',
    gilded: look.border === 'gilded',
    legacy: cardLegacy(user, hero, look.legacy),
  };
}

/** A hero object marked as equipped (for screens that keep the marks on the hero, as match heroes have them). */
export function withLooks<T extends { name: string }>(user: LooksAccount | null | undefined, hero: T): T & Partial<LookProps> {
  const { holo, enchanted, gilded, legacy } = lookProps(user, hero.name);
  const out: T & Partial<LookProps> = { ...hero };
  delete out.holo; delete out.enchanted; delete out.gilded; delete out.legacy;
  if (holo) out.holo = true;
  if (enchanted) out.enchanted = true;
  if (gilded) out.gilded = true;
  if (legacy) out.legacy = legacy;
  return out;
}

/** The looks fields of an account reply (an older server sends none: read as empty). */
export function looksFrom(reply: LooksAccount | null | undefined): Required<Pick<LooksAccount, 'enchanted_heroes' | 'gilded_heroes' | 'hero_looks' | 'hero_legacy'>> {
  return {
    enchanted_heroes: Array.isArray(reply?.enchanted_heroes) ? reply!.enchanted_heroes : [],
    gilded_heroes: Array.isArray(reply?.gilded_heroes) ? reply!.gilded_heroes : [],
    hero_looks: reply?.hero_looks && typeof reply.hero_looks === 'object' ? reply.hero_looks : {},
    hero_legacy: reply?.hero_legacy && typeof reply.hero_legacy === 'object' ? reply.hero_legacy : {},
  };
}
