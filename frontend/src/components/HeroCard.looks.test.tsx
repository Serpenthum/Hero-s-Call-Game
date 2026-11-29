// Hero looks on the card face: Gilded, Enchanted and the legacy plaque (cards/looks.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../config', () => ({ default: { IMAGE_BASE_URL: 'http://img.test', API_BASE_URL: '', SOCKET_URL: '' } }));
vi.mock('../battleAnimations', () => ({ getAnimSpeed: () => 'off' }));

import HeroCard from './HeroCard';
import { setHoloEffects } from '../holoSetting';
import { availableLooks, lookProps, plaqueText, resolveLook, withLooks } from '../cards/looks';
import type { Hero } from '../types';

const monk: Hero = { name: 'Monk', HP: 18, Defense: 8, Accuracy: '+2', BasicAttack: '1D6', Ability: [], Special: [] };

const memoryStorage = () => {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
  };
};
const draw = (props: Partial<React.ComponentProps<typeof HeroCard>>, hero: Hero = monk) =>
  renderToStaticMarkup(<HeroCard hero={hero} readable="none" disableHPAnimations {...props} />);

describe('HeroCard looks', () => {
  beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('Gilded draws the gold ring and four filigree corners, and leaves the frame to the battle states', () => {
    const html = draw({ gilded: true });
    expect(html).toMatch(/class="[^"]*card-gilded/);
    expect(html).toContain('class="card-gild"');
    expect(html.match(/card-filigree card-filigree-/g)).toHaveLength(4);
    expect(draw({})).not.toContain('card-gild');
  });

  it('Enchanted draws its aura; with holographic effects off it is drawn plain', () => {
    expect(draw({ enchanted: true })).toContain('class="card-aura"');
    expect(draw({ enchanted: true })).toMatch(/class="[^"]*card-enchanted/);
    setHoloEffects(false);
    const off = draw({ enchanted: true });
    expect(off).not.toContain('card-aura');
    expect(off).not.toMatch(/card-enchanted/);
  });

  it('a legacy shows one plaque at the bottom with its stat, coloured by its class, and nothing on tiny cards', () => {
    const html = draw({ legacy: { key: 'venomous', value: 1284 } });
    expect(html).toContain('<div class="card-plaque">Venomous · 1,284 poison</div>');
    expect(html).toMatch(/card-legacy card-legacy-venomous/);
    expect(draw({ legacy: { key: 'veteran', value: 1 } })).toContain('Veteran · 1 win<');
    expect(draw({ legacy: { key: 'tank', value: 2310 }, tiny: true })).not.toContain('card-plaque');
  });

  it('a match hero carries its own marks; a prop overrides them, and legacy null hides the plaque', () => {
    const stamped = { ...monk, gilded: true, enchanted: true, legacy: { key: 'executioner' as const, value: 64 } };
    const html = draw({}, stamped);
    expect(html).toContain('card-gild');
    expect(html).toContain('card-aura');
    expect(html).toContain('Executioner · 64 final blows');
    expect(draw({ gilded: false, legacy: null }, stamped)).not.toContain('card-gild');
    expect(draw({ legacy: null }, stamped)).not.toContain('card-plaque');
  });

  it('the plaque words for every legacy', () => {
    expect(plaqueText({ key: 'veteran', value: 47 })).toBe('Veteran · 47 wins');
    expect(plaqueText({ key: 'executioner', value: 1 })).toBe('Executioner · 1 final blow');
    expect(plaqueText({ key: 'tank', value: 2310 })).toBe('Tank · 2,310 damage taken');
    expect(plaqueText({ key: 'laststand', value: 6 })).toBe('Last Stand · 6 lone wins');
  });
});

describe('looks rules on the client (mirror backend/looks.js)', () => {
  const account = {
    available_heroes: ['Assassin', 'Monk'], holo_heroes: ['Monk'], enchanted_heroes: ['Assassin'], gilded_heroes: ['Monk'],
    hero_looks: { Monk: { border: 'gilded' as const, rarity: 'plain' as const, legacy: 'veteran' as const } },
    hero_legacy: { Monk: { wins: 12 }, Assassin: { poison: 50, wins: 3 } },
  };

  it('lists only what the player has for each hero', () => {
    expect(availableLooks(account, 'Monk')).toEqual({ borders: ['none', 'gilded'], rarities: ['plain', 'holo'], legacies: ['none', 'veteran'] });
    expect(availableLooks(account, 'Assassin')).toEqual({ borders: ['none'], rarities: ['plain', 'enchanted'], legacies: ['none', 'venomous'] });
    expect(availableLooks(account, 'Wizard')).toEqual({ borders: [], rarities: [], legacies: [] });
  });

  it('shows the saved choice, else the best finish', () => {
    expect(resolveLook(account, 'Monk')).toEqual({ border: 'gilded', rarity: 'plain', legacy: 'veteran' });
    expect(resolveLook(account, 'Assassin')).toEqual({ border: 'none', rarity: 'enchanted', legacy: 'none' });
    expect(lookProps(account, 'Monk')).toEqual({ holo: false, enchanted: false, gilded: true, legacy: { key: 'veteran', value: 12 } });
  });

  it('withLooks marks a hero object as equipped and clears stale marks', () => {
    expect(withLooks(account, { name: 'Assassin', holo: true })).toEqual({ name: 'Assassin', enchanted: true });
  });
});
