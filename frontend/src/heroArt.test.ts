import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { heroArtName, heroArtUrl } from './heroArt';

describe('hero art addresses', () => {
  it('puts the picture fingerprint on the address, so changed art is fetched at once', () => {
    expect(heroArtUrl('Arcane Archer', '/base')).toMatch(/^\/base\/hero-images\/arcanearcher\.webp\?v=[0-9a-f]{10}$/);
    expect(heroArtUrl('dragonriderdismounted', '')).toMatch(/^\/hero-images\/dragonriderdismounted\.webp\?v=[0-9a-f]{10}$/);
  });

  it('every picture in frontend/hero-images has a fingerprint, and different pictures differ', () => {
    const files = readdirSync(join(__dirname, '..', 'hero-images')).filter(f => f.toLowerCase().endsWith('.webp'));
    const versions = files.map(f => heroArtUrl(f.slice(0, -5), '').split('?v=')[1]);
    expect(versions.every(Boolean)).toBe(true);
    expect(new Set(versions).size).toBeGreaterThan(files.length / 2);
  });

  it('a name with no picture keeps the plain address', () => {
    expect(heroArtUrl("Dragon's Kin 2", '/base')).toBe('/base/hero-images/dragonskin2.webp');
    expect(heroArtName("Dragon's Kin 2")).toBe('dragonskin2');
  });
});
