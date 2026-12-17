// Hero news (David, 2026-12-15): the pop-up an existing player sees once after heroes are added or changed.
// The server (backend/heroNews.js, GET /api/hero-news) sends the releases this account has not seen; this file
// turns them into screens: new heroes 3 to a screen, then one screen per changed hero (old card -> new card), with
// every changed number or wording marked as a buff (green) or a nerf (red).
import type { Hero } from '../types';

export type Verdict = 'buff' | 'nerf';

// The old card a change carries (backend/heroNews.js "before")
export interface OldCard {
  HP: number;
  Defense: number;
  Accuracy: string;
  BasicAttack: string;
  Ability: { name: string; description: string }[];
  Special?: { name: string; description: string } | { name: string; description: string }[];
}

export interface NewsRelease {
  id: string;
  newHeroes: string[];
  changes: { hero: string; before: OldCard; text: Verdict | null }[];
}

// A run of words in a card text: changed words are marked with the change's verdict
export interface TextPiece { text: string; mark: Verdict | null }

// One ability or special line of the NEW card, with its changes marked
export interface TextLine { name: string; nameMark: Verdict | null; pieces: TextPiece[]; changed: Verdict | null }

export interface StatMark { verdict: Verdict; amount: string } // amount like "+2", "-1", "1D4 → 1D6"

export interface ChangeView {
  hero: string;
  before: OldCard;
  after: Hero;
  stats: Partial<Record<'HP' | 'Defense' | 'Accuracy' | 'BasicAttack', StatMark>>;
  ability: TextLine[];
  special: TextLine[];
}

export type NewsPage =
  | { kind: 'new'; heroes: Hero[] }
  | { kind: 'change'; change: ChangeView };

export const NEW_HEROES_PER_PAGE = 3;

const toNumber = (value: string | number | undefined): number => {
  const n = parseInt(String(value ?? '').replace('+', ''), 10);
  return Number.isFinite(n) ? n : 0;
};

// The average a basic attack deals: "2D6 +1" is 8, "—" (no basic attack) is 0
export function averageDamage(attack: string | undefined): number {
  const text = String(attack ?? '');
  let total = 0;
  for (const m of text.matchAll(/(\d*)\s*[dD]\s*(\d+)/g)) total += (Number(m[1] || 1) * (Number(m[2]) + 1)) / 2;
  const rest = text.replace(/(\d*)\s*[dD]\s*(\d+)/g, '');
  for (const m of rest.matchAll(/[+-]\s*\d+/g)) total += Number(m[0].replace(/\s/g, ''));
  return total;
}

const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`);

// Higher HP, Defense, Accuracy or average basic attack is a buff
export function statMarks(before: OldCard, after: Hero): ChangeView['stats'] {
  const marks: ChangeView['stats'] = {};
  const numbers: ['HP' | 'Defense' | 'Accuracy', number, number][] = [
    ['HP', toNumber(before.HP), toNumber(after.HP)],
    ['Defense', toNumber(before.Defense), toNumber(after.Defense)],
    ['Accuracy', toNumber(before.Accuracy), toNumber(after.Accuracy)],
  ];
  for (const [key, was, now] of numbers) {
    if (was !== now) marks[key] = { verdict: now > was ? 'buff' : 'nerf', amount: signed(now - was) };
  }
  const wasAttack = String(before.BasicAttack ?? '').trim();
  const nowAttack = String(after.BasicAttack ?? '').trim();
  if (wasAttack !== nowAttack) {
    const diff = averageDamage(nowAttack) - averageDamage(wasAttack);
    if (diff !== 0) marks.BasicAttack = { verdict: diff > 0 ? 'buff' : 'nerf', amount: `${wasAttack} → ${nowAttack}` };
  }
  return marks;
}

// Word-level difference: the new text in pieces, the words not in the old text marked
export function diffWords(oldText: string, newText: string, verdict: Verdict): TextPiece[] {
  const a = oldText.split(/(\s+)/).filter(Boolean);
  const b = newText.split(/(\s+)/).filter(Boolean);
  // Longest common subsequence over words (spaces included, so pieces join back exactly)
  const rows = a.length + 1, cols = b.length + 1;
  const lcs = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const pieces: TextPiece[] = [];
  const push = (text: string, mark: Verdict | null) => {
    const last = pieces[pieces.length - 1];
    // A space between two marked words joins them into one marked run
    if (last && (last.mark === mark || (/^\s+$/.test(text) && mark === null && last.mark !== null))) {
      last.text += text;
    } else {
      pieces.push({ text, mark });
    }
  };
  let i = 0, j = 0;
  while (j < b.length) {
    if (i < a.length && a[i] === b[j]) { push(b[j], null); i++; j++; }
    else if (i < a.length && lcs[i + 1][j] >= lcs[i][j + 1]) { i++; }
    else { push(b[j], /^\s+$/.test(b[j]) ? null : verdict); j++; }
  }
  // Trailing spaces glued onto a marked run belong outside it
  return pieces.flatMap(p => {
    const m = p.mark ? /^(.*?)(\s*)$/s.exec(p.text) : null;
    return m && m[2] ? [{ text: m[1], mark: p.mark }, { text: m[2], mark: null }] : [p];
  }).filter(p => p.text.length > 0).reduce<TextPiece[]>((out, p) => {
    const last = out[out.length - 1];
    if (last && last.mark === p.mark) last.text += p.text;
    else out.push({ ...p });
    return out;
  }, []);
}

const asList = <T,>(value: T | T[] | undefined): T[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

function textLines(oldLines: { name: string; description: string }[], newLines: { name: string; description: string }[],
  verdict: Verdict | null): TextLine[] {
  return newLines.map((line, index) => {
    const was = oldLines[index];
    const v = verdict ?? 'buff';
    const nameChanged = !was || was.name !== line.name;
    const textChanged = !was || was.description !== line.description;
    return {
      name: line.name,
      nameMark: nameChanged && verdict ? v : null,
      pieces: textChanged && verdict ? diffWords(was ? was.description : '', line.description, v) : [{ text: line.description, mark: null }],
      changed: (nameChanged || textChanged) && verdict ? v : null,
    };
  });
}

export function changeView(change: NewsRelease['changes'][number], after: Hero): ChangeView {
  return {
    hero: change.hero,
    before: change.before,
    after,
    stats: statMarks(change.before, after),
    ability: textLines(change.before.Ability || [], after.Ability || [], change.text),
    special: textLines(asList(change.before.Special), asList(after.Special), change.text),
  };
}

const sameLines = (a: { name: string; description: string }[], b: { name: string; description: string }[]) =>
  a.length === b.length && a.every((line, i) => line.name === b[i].name && line.description === b[i].description);

// Whether an old card and today's card are the same (a change that was later put back)
export function sameCard(before: OldCard, after: Hero): boolean {
  return toNumber(before.HP) === toNumber(after.HP)
    && toNumber(before.Defense) === toNumber(after.Defense)
    && toNumber(before.Accuracy) === toNumber(after.Accuracy)
    && String(before.BasicAttack ?? '').trim() === String(after.BasicAttack ?? '').trim()
    && sameLines(before.Ability || [], after.Ability || [])
    && sameLines(asList(before.Special), asList(after.Special));
}

// The screens, in release order: each release's new heroes 3 to a screen, then its changes one to a screen.
// A hero the client doesn't know (its list not loaded, or switched off since) is left out.
// One screen per hero however many missed releases changed it (David, 2026-12-17): the old card is the one the
// player last saw (the oldest unseen release's), compared with today's card. A hero changed and then put back
// gets no screen; a hero new in a missed release gets only its new-hero screen.
export function newsPages(releases: NewsRelease[], allHeroes: Hero[]): NewsPage[] {
  const byName = new Map(allHeroes.map(h => [h.name, h]));
  const isNew = new Set(releases.flatMap(r => r.newHeroes));
  const lastText = new Map<string, Verdict>();
  for (const release of releases) {
    for (const change of release.changes) if (change.text) lastText.set(change.hero, change.text);
  }
  const shown = new Set<string>();
  const pages: NewsPage[] = [];
  for (const release of releases) {
    const fresh = release.newHeroes.map(name => byName.get(name)).filter((h): h is Hero => !!h);
    for (let at = 0; at < fresh.length; at += NEW_HEROES_PER_PAGE) {
      pages.push({ kind: 'new', heroes: fresh.slice(at, at + NEW_HEROES_PER_PAGE) });
    }
    for (const change of release.changes) {
      const after = byName.get(change.hero);
      if (!after || isNew.has(change.hero) || shown.has(change.hero)) continue;
      shown.add(change.hero);
      if (sameCard(change.before, after)) continue;
      pages.push({ kind: 'change', change: changeView({ ...change, text: lastText.get(change.hero) ?? null }, after) });
    }
  }
  return pages;
}

// The release to mark seen when the pop-up closes: the newest one shown
export function lastReleaseId(releases: NewsRelease[]): string | null {
  return releases.length > 0 ? releases[releases.length - 1].id : null;
}
