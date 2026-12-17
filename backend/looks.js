// Hero looks: each owned hero's border, rarity and legacy (spec: docs/superpowers/specs/2026-11-29-hero-looks-design.md).
// All cosmetic: nothing here changes a battle. Pure functions, no database.
//
// Account fields read here (from database.getUserById):
//   available_heroes, holo_heroes, enchanted_heroes, gilded_heroes: string[]
//   hero_looks: { [hero]: { border, rarity, legacy } }   (only heroes the player changed)
//   hero_legacy: { [hero]: { wins, poison, defeats, taunt_taken, lone_wins } }
const { creditedRows } = require('./tally');

const GILDED_CRAFT_PRICE = 300;

// Legacies in the order the binder lists them. stat: the hero_legacy count it reads; heroes: who can earn it
// (null = every hero). Names not yet enabled are listed so they work the day they are. Each legacy is an
// achievement (the Achievements book's Legacies tab): name and text are its line there, and its reward is the
// legacy itself, for the hero that reaches the threshold (no shards).
const LEGACIES = [
  { key: 'veteran', name: 'Veteran', text: 'Win 20 battles with one hero', stat: 'wins', threshold: 20, heroes: null },
  {
    key: 'venomous', name: 'Venomous', text: 'Give 50 Poison with one hero', stat: 'poison', threshold: 50,
    heroes: ['Assassin', 'Plague Spreader', 'Shroomguard', 'Serpent', 'Venom'],
  },
  { key: 'executioner', name: 'Executioner', text: 'Defeat 20 enemy heroes with one hero', stat: 'defeats', threshold: 20, heroes: null },
  {
    key: 'tank', name: 'Tank', text: 'Take 100 damage from enemies your hero taunted', stat: 'taunt_taken', threshold: 100,
    heroes: ['Paladin', 'Warden', 'Mech', 'Guardian'],
  },
  { key: 'laststand', name: 'Last Stand', text: 'Win 10 battles with one hero as your last hero standing', stat: 'lone_wins', threshold: 10, heroes: null },
];
const LEGACY_BY_KEY = new Map(LEGACIES.map(l => [l.key, l]));
const LEGACY_STATS = ['wins', 'poison', 'defeats', 'taunt_taken', 'lone_wins'];
const BORDERS = ['none', 'gilded'];
const RARITIES = ['plain', 'holo', 'enchanted'];

const list = value => (Array.isArray(value) ? value : []);
const statsOf = (user, hero) => ((user && user.hero_legacy && user.hero_legacy[hero]) || {});

function legacyUnlocked(user, hero, key) {
  const legacy = LEGACY_BY_KEY.get(key);
  if (!legacy) return false;
  if (legacy.heroes && !legacy.heroes.includes(hero)) return false;
  return (statsOf(user, hero)[legacy.stat] || 0) >= legacy.threshold;
}

// What this player has for this hero: every border, rarity and legacy they could equip on it.
function availableLooks(user, hero) {
  const owned = list(user && user.available_heroes).includes(hero);
  if (!owned) return { borders: [], rarities: [], legacies: [] };
  return {
    borders: ['none', ...(list(user.gilded_heroes).includes(hero) ? ['gilded'] : [])],
    rarities: ['plain',
      ...(list(user.holo_heroes).includes(hero) ? ['holo'] : []),
      ...(list(user.enchanted_heroes).includes(hero) ? ['enchanted'] : [])],
    legacies: ['none', ...LEGACIES.filter(l => legacyUnlocked(user, hero, l.key)).map(l => l.key)],
  };
}

// The look the hero shows. A saved choice the player no longer has falls back to the default: the best finish
// they own (Enchanted, else Holographic, else Plain), the Standard border, no legacy.
function resolveLook(user, hero) {
  const has = availableLooks(user, hero);
  const saved = (user && user.hero_looks && user.hero_looks[hero]) || {};
  const best = has.rarities.includes('enchanted') ? 'enchanted' : has.rarities.includes('holo') ? 'holo' : 'plain';
  return {
    border: has.borders.includes(saved.border) ? saved.border : 'none',
    rarity: has.rarities.includes(saved.rarity) ? saved.rarity : best,
    legacy: has.legacies.includes(saved.legacy) ? saved.legacy : 'none',
  };
}

// Whether { border, rarity, legacy } is one the player can equip on this hero. Resolves an error text or null.
function lookError(user, hero, look) {
  const has = availableLooks(user, hero);
  if (!has.rarities.length) return "You don't have this hero yet.";
  if (!look || typeof look !== 'object') return 'Choose a look.';
  if (!has.borders.includes(look.border)) return "You don't have this border for this hero.";
  if (!has.rarities.includes(look.rarity)) return "You don't have this finish for this hero.";
  if (!has.legacies.includes(look.legacy)) return "You haven't unlocked this legacy for this hero.";
  return null;
}

// Copies of a team's heroes marked with the owner's equipped looks: holo / enchanted / gilded flags and
// legacy { key, value }. Keys not equipped are removed (whatever the input said). user null: everything plain
// (AI teams). Never touches the objects passed in.
function stampLooks(heroes, user) {
  return (heroes || []).map(hero => {
    const copy = { ...hero };
    delete copy.holo; delete copy.enchanted; delete copy.gilded; delete copy.legacy;
    if (!user) return copy;
    const look = resolveLook(user, hero.name);
    if (look.rarity === 'holo') copy.holo = true;
    if (look.rarity === 'enchanted') copy.enchanted = true;
    if (look.border === 'gilded') copy.gilded = true;
    if (look.legacy !== 'none') {
      const legacy = LEGACY_BY_KEY.get(look.legacy);
      copy.legacy = { key: legacy.key, value: statsOf(user, hero.name)[legacy.stat] || 0 };
    }
    return copy;
  });
}

// Every hero-legacy pair the player has unlocked, over enabled heroes (the "Unlock legacies" achievement).
function legaciesUnlockedCount(user, enabledNames) {
  let n = 0;
  for (const hero of enabledNames) {
    if (!list(user && user.available_heroes).includes(hero)) continue;
    n += LEGACIES.filter(l => legacyUnlocked(user, hero, l.key)).length;
  }
  return n;
}

// ---- Counting legacy stats from a finished battle ----

const isSide = s => s === 0 || s === 1;
const posKey = h => `${h.side}:${h.slot}`;
const REVIVES = new Set(['Resurrect', 'Rebirth']);
// A reaction row's `taken` is the HP it really moved; its `amount` shows the roll
const moved = row => (typeof row.taken === 'number' ? row.taken : row.amount);

// tallyLegacy(input) -> [sideStats, sideStats], sideStats = { [hero]: { wins, poison, defeats, taunt_taken, lone_wins } }
// input is the achievements tally's input (tally.js): { log, teams, winnerSide, fullWin }, plus `won` (true when
// the side won, a win by surrender included; defaults to winnerSide). Credit goes by side and slot.
// What a hero did while Hacker controlled it (controlledBy) counts for no hero's legacy.
function tallyLegacy(input) {
  const { log = [], teams = [[], []], winnerSide = null, fullWin = false } = input || {};
  const nameAt = (side, slot) => { const h = (teams[side] || [])[slot]; return h ? h.name : null; };
  const sides = [0, 1].map(side => {
    const out = {};
    (teams[side] || []).forEach(h => { if (h) out[h.name] = Object.fromEntries(LEGACY_STATS.map(s => [s, 0])); });
    return out;
  });
  const add = (side, slot, stat, n) => {
    const name = isSide(side) ? nameAt(side, slot) : null;
    if (name && sides[side][name] && n > 0) sides[side][name][stat] += n;
  };

  const credited = creditedRows(log);
  // Taunted damage (Tank): HP a hero lost to an enemy that hero had taunted, from that enemy's own action (the
  // entry's rows, not its reactions), up to the HP it had (no overkill)
  (log || []).forEach(entry => {
    if (!entry || !entry.tauntedBy || entry.controlledBy || !entry.actor || !isSide(entry.actor.side)) return;
    (entry.rows || []).forEach(row => {
      if (!row || !row.target || row.target.side !== 1 - entry.actor.side) return;
      // Any of its taunters counts (tauntedByAlso: the others, when it was taunted by several)
      const struck = nameAt(row.target.side, row.target.slot);
      if (struck !== entry.tauntedBy && !(entry.tauntedByAlso || []).includes(struck)) return;
      const m = moved(row);
      if (typeof m !== 'number' || m >= 0) return;
      const lost = typeof row.hpBefore === 'number' ? Math.min(-m, Math.max(row.hpBefore, 0)) : -m;
      add(row.target.side, row.target.slot, 'taunt_taken', lost);
    });
  });

  // Poison given to enemies: chips name the giver; Poison Aura lists its stacks on the Shroomguard's reaction
  (log || []).forEach(entry => {
    if (!entry) return;
    const holders = [entry, ...(entry.reactions || []).filter(Boolean)];
    holders.forEach(holder => {
      (holder.rows || []).forEach(row => (row && row.target ? row.chips || [] : []).forEach(c => {
        if (c && c.tone === 'poison' && c.by && isSide(c.by.side) && row.target.side === 1 - c.by.side && c.gained > 0) {
          add(c.by.side, c.by.slot, 'poison', c.gained);
        }
      }));
      if (holder.action === 'Poison Aura' && holder.actor && Array.isArray(holder.poisonGiven)) {
        holder.poisonGiven.forEach(g => {
          if (g && g.side === 1 - holder.actor.side && g.gained > 0) add(holder.actor.side, holder.actor.slot, 'poison', g.gained);
        });
      }
    });
  });

  // Defeats: as the achievements tally counts them, credited to the hero whose row dealt the blow. A defeat by
  // Poison (or by a hero's own side) credits no hero. A revived hero defeated again counts again.
  const down = new Map();
  credited.forEach(({ entry, reaction, row, side }) => {
    const target = posKey(row.target);
    const holder = reaction || entry;
    if (row.outcome === 'heal' && REVIVES.has(holder.action)) { down.delete(target); return; }
    if (!row.killed || down.has(target)) return;
    down.set(target, true);
    if (holder.action === 'Poison' || !holder.actor || !isSide(side) || row.target.side !== 1 - side) return;
    if (holder.controlledBy) return;
    add(holder.actor.side, holder.actor.slot, 'defeats', 1);
  });

  // Wins and lone wins
  const won = [0, 1].map(side => (Array.isArray(input && input.won) ? !!input.won[side] : winnerSide === side));
  [0, 1].forEach(side => {
    if (!won[side]) return;
    const team = teams[side] || [];
    team.forEach((h, slot) => add(side, slot, 'wins', 1));
    const alive = team.map((h, slot) => ({ h, slot })).filter(({ h }) => h && h.hp > 0);
    if (fullWin && winnerSide === side && alive.length === 1) add(side, alive[0].slot, 'lone_wins', 1);
  });
  return sides;
}

// The Achievements book's Legacies tab: one line per legacy, with each eligible owned enabled hero's progress.
// heroes: [{ hero, value, done }], heroes that unlocked it first, then the closest to it.
function legacyAchievements(user, enabledNames) {
  const owned = new Set(list(user && user.available_heroes));
  return LEGACIES.map(l => {
    const heroes = enabledNames
      .filter(hero => owned.has(hero) && (!l.heroes || l.heroes.includes(hero)))
      .map(hero => {
        const value = statsOf(user, hero)[l.stat] || 0;
        return { hero, value, done: value >= l.threshold };
      })
      .sort((a, b) => Number(b.done) - Number(a.done) || b.value - a.value || a.hero.localeCompare(b.hero));
    return {
      id: `l_${l.key}`, kind: 'legacy', legacy: l.key, name: l.name, text: l.text, target: l.threshold,
      heroes: l.heroes ? l.heroes.filter(h => enabledNames.includes(h)) : null, progress: heroes,
      unlocked: heroes.filter(h => h.done).length, done: heroes.some(h => h.done),
    };
  });
}

// The legacies a battle's counts unlocked: [{ hero, legacy, value }] for each hero-legacy pair that was under its
// threshold before `deltas` and is at or over it after. `user` is the account before the battle was added.
function legaciesUnlockedBy(user, deltas) {
  const out = [];
  for (const [hero, add] of Object.entries(deltas || {})) {
    if (!list(user && user.available_heroes).includes(hero)) continue;
    for (const l of LEGACIES) {
      if (l.heroes && !l.heroes.includes(hero)) continue;
      const before = statsOf(user, hero)[l.stat] || 0;
      const after = before + ((add && add[l.stat]) || 0);
      if (before < l.threshold && after >= l.threshold) out.push({ hero, legacy: l, value: after });
    }
  }
  return out;
}

module.exports = {
  legacyAchievements, legaciesUnlockedBy,
  GILDED_CRAFT_PRICE, LEGACIES, LEGACY_STATS, BORDERS, RARITIES,
  legacyUnlocked, availableLooks, resolveLook, lookError, stampLooks, legaciesUnlockedCount, tallyLegacy,
};
