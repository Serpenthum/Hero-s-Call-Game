// Taunts on a hero. A hero can be taunted by more than one enemy at a time: it must then Focus one of them, its
// choice. Each taunt keeps its own duration and ends by itself (its time is up, or its taunter falls).
//
// Shape (unchanged for a single taunt, so older clients and saved states still read it):
//   statusEffects.taunt = { target, duration, appliedBy, source, also?: [{ target, duration, appliedBy, source }] }
// `target` is the name of the taunting hero, always on the other team. The first taunt is the object itself; every
// further one is in `also`, oldest first. Read and write only through these helpers.

// The same list from a statusEffects object alone (a snapshot of one)
function tauntsIn(statusEffects) {
  return tauntsOf({ statusEffects });
}

function tauntsOf(hero) {
  const taunt = hero && hero.statusEffects && hero.statusEffects.taunt;
  if (!taunt || !taunt.target) return [];
  const { also, ...first } = taunt;
  return [first, ...(Array.isArray(also) ? also.filter(t => t && t.target) : [])];
}

function setTaunts(hero, taunts) {
  if (!hero.statusEffects) hero.statusEffects = {};
  if (!taunts.length) {
    hero.statusEffects.taunt = null;
    return;
  }
  const [first, ...rest] = taunts.map(({ also, ...t }) => t);
  hero.statusEffects.taunt = rest.length ? { ...first, also: rest } : first;
}

// Names of the heroes taunting `hero`, oldest taunt first
function tauntNames(hero) {
  return tauntsOf(hero).map(t => t.target);
}

function isTauntedBy(hero, taunterName) {
  return tauntsOf(hero).some(t => t.target === taunterName);
}

// Adds a taunt. A second taunt from the same taunter renews the first (no second entry).
// Returns 'added' or 'renewed'.
function addTaunt(hero, taunt) {
  const taunts = tauntsOf(hero);
  const at = taunts.findIndex(t => t.target === taunt.target);
  if (at === -1) taunts.push(taunt); else taunts[at] = taunt;
  setTaunts(hero, taunts);
  return at === -1 ? 'added' : 'renewed';
}

// Removes every taunt `matches` says yes to. Returns how many went.
function removeTaunts(hero, matches) {
  const taunts = tauntsOf(hero);
  const kept = taunts.filter(t => !matches(t));
  if (kept.length !== taunts.length) setTaunts(hero, kept);
  return taunts.length - kept.length;
}

// End of the taunted hero's turn: each taunt with a duration counts down, and those at 0 end.
// Returns how many ended.
function tickTaunts(hero) {
  const taunts = tauntsOf(hero);
  if (!taunts.length) return 0;
  const kept = [];
  taunts.forEach(t => {
    if (!t.duration) { kept.push(t); return; } // no duration: it lasts until something removes it
    if (t.duration - 1 > 0) kept.push({ ...t, duration: t.duration - 1 });
  });
  setTaunts(hero, kept);
  return taunts.length - kept.length;
}

module.exports = { tauntsOf, tauntsIn, setTaunts, tauntNames, isTauntedBy, addTaunt, removeTaunts, tickTaunts };
