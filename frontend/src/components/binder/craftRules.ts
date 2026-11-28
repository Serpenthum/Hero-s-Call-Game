// Crafting a hero with shards: what it costs, and whether the player can craft one now.
// The server holds the same price (backend/packs.js CRAFT_PRICE) and has the last word.

export const CRAFT_PRICE = 100;

// An owned hero is never crafted. Otherwise the player can craft with CRAFT_PRICE shards, or is short by the rest.
export function craftState(shards: number, owned: boolean): { canCraft: boolean; shortfall: number } {
  if (owned) return { canCraft: false, shortfall: 0 };
  const shortfall = Math.max(0, CRAFT_PRICE - shards);
  return { canCraft: shortfall === 0, shortfall };
}

// Crafting a holographic: the finish on a hero the player already owns. The server holds the same price
// (backend/packs.js HOLO_CRAFT_PRICE) and has the last word.
export const HOLO_CRAFT_PRICE = 200;

// Shown only for an owned hero without its holographic; then it can be crafted with HOLO_CRAFT_PRICE shards, or is
// short by the rest.
export function holoCraftState(shards: number, owned: boolean, holo: boolean): { show: boolean; canCraft: boolean; shortfall: number } {
  if (!owned || holo) return { show: false, canCraft: false, shortfall: 0 };
  const shortfall = Math.max(0, HOLO_CRAFT_PRICE - shards);
  return { show: true, canCraft: shortfall === 0, shortfall };
}
