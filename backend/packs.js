// The pack rule: one card, picked with equal chance from every enabled hero, owned or not. Then one
// 1 in 10 roll makes it holographic (a holographic replaces the card rather than adding one), then its own
// 1 in 15 roll makes it Enchanted. Both can hit: the player gets both finishes. A card that gives nothing new
// (the hero, and every finish it rolled, already owned) is a repeat worth 10 shards.
// The order of random() calls is fixed (hero, holographic roll, Enchanted roll) so a given sequence always
// gives the same pack, and packs rolled before Enchanted existed read the same.
const PACK_PRICE = 20;
const REPEAT_SHARDS = 10;
const HOLO_CHANCE = 0.1;
const ENCHANTED_CHANCE = 1 / 15;
const CRAFT_PRICE = 100;
// Crafting the holographic of a hero the player already owns.
const HOLO_CRAFT_PRICE = 200;

// card: { name, kind, holo, enchanted }. kind says what is new: 'new' (the hero), 'holo' (the hero as
// holographic), 'holo_upgrade' (the holographic of an owned hero), 'enchanted' (the hero as Enchanted),
// 'enchanted_upgrade' (Enchanted on an owned hero), 'repeat' (nothing). A new Enchanted names the kind even
// when a holographic came with it (holo: true says so).
function rollPack({ heroes, owned, holo, enchanted = [], random }) {
  const enabled = heroes.filter(h => !h.disabled).map(h => h.name);
  const name = enabled[Math.floor(random() * enabled.length)];
  const isHolo = random() < HOLO_CHANCE;
  const isEnchanted = random() < ENCHANTED_CHANCE;

  const newHolo = isHolo && !holo.includes(name);
  const newEnchanted = isEnchanted && !enchanted.includes(name);
  const ownedHero = owned.includes(name);
  let kind;
  if (newEnchanted) kind = ownedHero ? 'enchanted_upgrade' : 'enchanted';
  else if (newHolo) kind = ownedHero ? 'holo_upgrade' : 'holo';
  else if (!ownedHero) kind = 'new';
  else kind = 'repeat';

  return {
    card: { name, kind, holo: isHolo, enchanted: isEnchanted },
    shards: kind === 'repeat' ? REPEAT_SHARDS : 0,
  };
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

module.exports = {
  rollPack, rollSpecialPack, SPECIAL_PACK_FALLBACK_SHARDS, PACK_PRICE, REPEAT_SHARDS, HOLO_CHANCE, ENCHANTED_CHANCE,
  CRAFT_PRICE, HOLO_CRAFT_PRICE,
};
