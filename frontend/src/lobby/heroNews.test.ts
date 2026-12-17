import { describe, expect, it } from 'vitest';
import type { Hero } from '../types';
import { averageDamage, diffWords, lastReleaseId, newsPages, statMarks, type NewsRelease, type OldCard } from './heroNews';

const hero = (name: string, extra: Partial<Hero> = {}): Hero => ({
  name, HP: 16, Defense: 6, Accuracy: '+1', BasicAttack: '—',
  Ability: [{ name: 'Plane of Silence', description: 'Deal 1D6 damage to the target and 1D6 damage to the enemy on its right.' }],
  Special: { name: 'Plane Walker', description: 'No basic attack.' },
  ...extra,
} as unknown as Hero);

const oldPlanar: OldCard = {
  HP: 14, Defense: 5, Accuracy: '+0', BasicAttack: '—',
  Ability: [{ name: 'Plane of Silence', description: 'Deal 1D4 damage to the target and 1D4 damage to the enemy on its right.' }],
  Special: { name: 'Plane Walker', description: 'No basic attack.' },
};

describe('hero news pages', () => {
  const heroes = ['A', 'B', 'C', 'D', 'Planar'].map(n => hero(n));

  it('puts new heroes 3 to a screen, then one screen per change, release by release', () => {
    const releases: NewsRelease[] = [
      { id: 'r1', newHeroes: ['A', 'B', 'C', 'D'], changes: [{ hero: 'Planar', before: oldPlanar, text: 'buff' }] },
      { id: 'r2', newHeroes: ['Gone'], changes: [] },
    ];
    const pages = newsPages(releases, heroes);
    expect(pages.map(p => (p.kind === 'new' ? p.heroes.map(h => h.name).join('') : `change:${p.change.hero}`)))
      .toEqual(['ABC', 'D', 'change:Planar']);
    expect(lastReleaseId(releases)).toBe('r2');
    expect(lastReleaseId([])).toBeNull();
  });

  it('a hero changed in several missed releases gets one screen, from the card the player last saw to today', () => {
    const mid: OldCard = { ...oldPlanar, HP: 15 };
    const releases: NewsRelease[] = [
      { id: 'r1', newHeroes: [], changes: [{ hero: 'Planar', before: oldPlanar, text: null }] },
      { id: 'r2', newHeroes: [], changes: [{ hero: 'Planar', before: mid, text: 'buff' }] },
    ];
    const pages = newsPages(releases, heroes);
    expect(pages).toHaveLength(1);
    const [page] = pages;
    if (page.kind !== 'change') throw new Error('expected a change screen');
    expect(page.change.before).toBe(oldPlanar);
    expect(page.change.stats.HP).toEqual({ verdict: 'buff', amount: '+2' });
    expect(page.change.ability[0].changed).toBe('buff');
  });

  it('a hero changed and then put back gets no screen', () => {
    const today = hero('Planar');
    const putBack: OldCard = { HP: 16, Defense: 6, Accuracy: '+1', BasicAttack: '—', Ability: today.Ability, Special: today.Special } as OldCard;
    const releases: NewsRelease[] = [
      { id: 'r1', newHeroes: [], changes: [{ hero: 'Planar', before: putBack, text: null }] },
      { id: 'r2', newHeroes: [], changes: [{ hero: 'Planar', before: { ...putBack, HP: 17 }, text: null }] },
    ];
    expect(newsPages(releases, heroes)).toEqual([]);
  });

  it('a hero new in a missed release gets only its new-hero screen, not its later changes', () => {
    const releases: NewsRelease[] = [
      { id: 'r1', newHeroes: ['Planar'], changes: [] },
      { id: 'r2', newHeroes: [], changes: [{ hero: 'Planar', before: oldPlanar, text: 'buff' }] },
    ];
    const pages = newsPages(releases, heroes);
    expect(pages.map(p => p.kind)).toEqual(['new']);
  });

  it('a changed card marks every number that went up green and down red', () => {
    expect(statMarks(oldPlanar, hero('Planar'))).toEqual({
      HP: { verdict: 'buff', amount: '+2' },
      Defense: { verdict: 'buff', amount: '+1' },
      Accuracy: { verdict: 'buff', amount: '+1' },
    });
    expect(statMarks({ ...oldPlanar, HP: 21, BasicAttack: '1D8' }, hero('Planar', { HP: 19, BasicAttack: '1D6' } as Partial<Hero>))).toMatchObject({
      HP: { verdict: 'nerf', amount: '-2' },
      BasicAttack: { verdict: 'nerf', amount: '1D8 → 1D6' },
    });
  });

  it('marks only the changed words of an ability', () => {
    const [page] = newsPages([{ id: 'r', newHeroes: [], changes: [{ hero: 'Planar', before: oldPlanar, text: 'buff' }] }], heroes);
    if (page.kind !== 'change') throw new Error('expected a change');
    const marked = page.change.ability[0].pieces.filter(p => p.mark).map(p => p.text);
    expect(marked).toEqual(['1D6', '1D6']);
    expect(page.change.ability[0].pieces.map(p => p.text).join('')).toBe(heroes[4].Ability[0].description);
    expect(page.change.special[0].changed).toBeNull();
  });

  it('runs of changed words join into one mark', () => {
    expect(diffWords('Below 10 HP it attacks', 'Below 12 more HP it attacks', 'nerf')).toEqual([
      { text: 'Below ', mark: null }, { text: '12 more', mark: 'nerf' }, { text: ' HP it attacks', mark: null },
    ]);
  });

  it('works out the average of a basic attack', () => {
    expect(averageDamage('1D6')).toBe(3.5);
    expect(averageDamage('2D6 +1')).toBe(8);
    expect(averageDamage('—')).toBe(0);
  });
});
