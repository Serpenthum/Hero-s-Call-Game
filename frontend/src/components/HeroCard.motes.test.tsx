// @vitest-environment jsdom
// Enchanted motes (cards/CardMotes.tsx) with card motion on: every card face gets them, the tiny one too.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../config', () => ({ default: { IMAGE_BASE_URL: 'http://img.test', API_BASE_URL: '', SOCKET_URL: '' } }));
vi.mock('../battleAnimations', () => ({ getAnimSpeed: () => 'normal' }));

import HeroCard from './HeroCard';
import type { Hero } from '../types';

const monk: Hero = { name: 'Monk', HP: 18, Defense: 8, Accuracy: '+2', BasicAttack: '1D6', Ability: [], Special: [] };

const memoryStorage = () => {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
  };
};
const draw = (props: Partial<React.ComponentProps<typeof HeroCard>>) =>
  renderToStaticMarkup(<HeroCard hero={monk} readable="none" disableHPAnimations {...props} />);

describe('Enchanted motes', () => {
  beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('rise off full-size and tiny Enchanted cards alike, and never off plain ones', () => {
    expect(draw({ enchanted: true })).toContain('class="card-motes"');
    expect(draw({ enchanted: true, tiny: true })).toContain('class="card-motes"');
    expect(draw({})).not.toContain('card-motes');
  });
});
