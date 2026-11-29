// The pack rule: one card, picked with equal chance from every enabled hero, owned or not. Then one
// 1 in 10 roll makes it holographic; a holographic replaces the card rather than adding one. A hero the
// player already has (or a holographic they already have) is a repeat worth 10 shards.
// The order of random() calls is fixed (hero, then holographic roll) so a given sequence always gives
// the same pack.
const PACK_PRICE = 20;
const REPEAT_SHARDS = 10;
const HOLO_CHANCE = 0.1;
const CRAFT_PRICE = 100;
// Crafting the holographic of a hero the player already owns.
const HOLO_CRAFT_PRICE = 200;

function rollPack({ heroes, owned, holo, random }) {
  const enabled = heroes.filter(h => !h.disabled).map(h => h.name);
  const name = enabled[Math.floor(random() * enabled.length)];
  const isHolo = random() < HOLO_CHANCE;

  let kind;
  if (!isHolo) kind = owned.includes(name) ? 'repeat' : 'new';
  else if (holo.includes(name)) kind = 'repeat';
  else kind = owned.includes(name) ? 'holo_upgrade' : 'holo';

  return { card: { name, kind, holo: isHolo }, shards: kind === 'repeat' ? REPEAT_SHARDS : 0 };
}

// Shards paid by a special pack when every enabled hero is already holographic.
const SPECIAL_PACK_FALLBACK_SHARDS = HOLO_CRAFT_PRICE;

// The Survival special pack: always one holographic the player does not have yet. This is the
// "non-common card" draw; later rarities extend this pool. The pool is every enabled hero not
// already holographic and not in `exclude` (a second pack passes the first pack's pick). A hero the
// player owns becomes a holo upgrade. If the pool is empty the pack pays shards instead.
function rollSpecialPack({ heroes, owned, holo, exclude = [], random }) {
  const pool = heroes
    .filter(h => !h.disabled)
    .map(h => h.name)
    .filter(name => !holo.includes(name) && !exclude.includes(name));
  if (pool.length === 0) return { card: null, shards: SPECIAL_PACK_FALLBACK_SHARDS };
  const name = pool[Math.floor(random() * pool.length)];
  const kind = owned.includes(name) ? 'holo_upgrade' : 'holo';
  return { card: { name, kind, holo: true }, shards: 0 };
}

module.exports = { rollPack, rollSpecialPack, SPECIAL_PACK_FALLBACK_SHARDS, PACK_PRICE, REPEAT_SHARDS, HOLO_CHANCE, CRAFT_PRICE, HOLO_CRAFT_PRICE };
