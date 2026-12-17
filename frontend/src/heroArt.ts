// Hero art addresses (David, 2026-12-17: new art must show at once, not after the browser's day-long cache).
// vite.config.ts fingerprints every picture in frontend/hero-images at build time; the fingerprint goes on the
// picture's address, so a changed picture gets a new address and every browser fetches it at once, while an
// unchanged one keeps its address and stays cached. No imports: lobbyRules.ts (pure) uses it too.
declare const __HERO_ART__: Record<string, string> | undefined;

const fingerprints: Record<string, string> = typeof __HERO_ART__ === 'undefined' ? {} : __HERO_ART__;

/** The picture's file name: lowercased hero name with everything but letters and digits removed. */
export const heroArtName = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The address of a hero's picture under `base`, with its fingerprint when the build knows one. */
export function heroArtUrl(name: string, base: string): string {
  const file = heroArtName(name);
  const version = fingerprints[file];
  return `${base}/hero-images/${file}.webp${version ? `?v=${version}` : ''}`;
}
