// Hero news (David, 2026-12-15): the pop-up an existing player sees once, the first time they log in after heroes
// are added or changed. Accounts made after a release never see it (createUser marks the newest release seen).
//
// Add a release at the END of RELEASES each time heroes go live or change:
//   id:        a new name, never reused or edited after it ships (players' "seen up to" points at it)
//   newHeroes: heroes switched on in this release, in the order the pop-up shows them (3 to a screen)
//   changes:   one per changed hero, shown one to a screen as old card -> new card:
//     hero:    its name
//     before:  the card as it was: HP, Defense, Accuracy, BasicAttack, Ability [{ name, description }],
//              Special { name, description } (copy them from heros.json BEFORE editing it)
//     text:    'buff' or 'nerf': how changed ability or special wording is coloured (numbers colour themselves).
//              Needed only when some wording changed.
// test/heroNews.test.js checks every entry against heros.json.
const RELEASES = [
  { id: '2026-12-crusher-planar', newHeroes: ['Crusher', 'Planar'], changes: [] },
  { id: '2026-12-balance-4', newHeroes: [], changes: [
    { hero: 'Hacker', before: { HP: 14, Defense: 4, Accuracy: '+3', BasicAttack: '1D8',
      Ability: [{ name: 'Hack', description: 'Take control of the enemy hero. It can\'t attack itself.' }],
      Special: { name: 'System Failure', description: 'When Hacker is defeated, the hero that defeated it loses its special.' } } },
    { hero: 'Beast Tamer', before: { HP: 18, Defense: 6, Accuracy: '+2', BasicAttack: '1D6',
      Ability: [{ name: 'Call Beast / Command Attack', description: 'Summon the Beast. If the Beast is already summoned, it deals 2D8 damage to the target instead.' }],
      Special: { name: 'Pack Tactics', description: 'While the Beast is summoned, Beast Tamer\'s attacks have advantage.' } } },
    { hero: 'Elementalist', before: { HP: 18, Defense: 7, Accuracy: '+3', BasicAttack: '1D6',
      Ability: [{ name: 'Thunderclap', description: 'Deal 1D4 damage to the target and 1D4 damage to the enemy on its right.' }],
      Special: { name: 'Wind Wall', description: 'Each time Elementalist hits with an attack or ability, it gains +1 Defense until its next turn.' } } },
    { hero: 'Shaman', before: { HP: 18, Defense: 6, Accuracy: '+2', BasicAttack: '1D6',
      Ability: [{ name: 'Elemental Strike', description: 'Summon a Totem (max 3), even on a miss. Deal 1D4 damage per Totem.' }],
      Special: { name: 'Totemic Bond', description: 'While Shaman is alive, all allies gain +1 Defense.' } } },
    { hero: 'Ninja', before: { HP: 16, Defense: 7, Accuracy: '+3', BasicAttack: '1D4',
      Ability: [{ name: 'Sharpened Shuriken', description: 'Deal 2D6 damage.' }],
      Special: { name: 'Vanish', description: 'Once per round, after an enemy damages Ninja, it can\'t be Focused until its next turn.' } } },
    { hero: 'Pyromancer', before: { HP: 16, Defense: 6, Accuracy: '+1', BasicAttack: '1D6',
      Ability: [{ name: 'Incinerate', description: 'Deal 1D6 damage. If this defeats the target, deal 1D6 damage to enemies adjacent to it.' }],
      Special: { name: 'Endless Burn', description: 'At the end of Pyromancer\'s turn, it and all enemies take 1D4 damage.' } } },
    { hero: 'Cleric', before: { HP: 21, Defense: 10, Accuracy: '+2', BasicAttack: '1D4',
      Ability: [{ name: 'Guiding Bolt', description: 'Deal 1D6 damage. The next attack or ability against the target has advantage.' }],
      Special: { name: 'Bless', description: 'While Cleric is alive, all allies gain +1 Accuracy.' } } },
    { hero: 'Wizard', before: { HP: 15, Defense: 5, Accuracy: '+3', BasicAttack: '2D4',
      Ability: [{ name: 'Fireball', description: 'Deal 1D4 damage to all enemies.' }],
      Special: { name: 'Arcane Shield', description: 'Once per game, when Wizard would take more than 7 damage, block it.' } } },
    { hero: 'Ace', before: { HP: 18, Defense: 7, Accuracy: '+2', BasicAttack: '1D6',
      Ability: [{ name: 'Stacked Deck', description: 'Deal 2D4 damage. On a crit, deal an extra 1D4 damage.' }],
      Special: { name: 'Ace Up The Sleeve', description: 'When Ace rolls a 1 on an attack or ability, it automatically hits and crits.' } } },
    { hero: 'Shroomguard', before: { HP: 19, Defense: 6, Accuracy: '+2', BasicAttack: '1D8',
      Ability: [{ name: 'Cleansing Spores', description: 'Deal 1D4 damage and remove all Poison from a random Poisoned ally.' }],
      Special: { name: 'Poison Aura', description: 'When Shroomguard takes damage, give all heroes 1 Poison stack.' } } },
    { hero: 'Silencer', before: { HP: 18, Defense: 6, Accuracy: '+2', BasicAttack: '1D6',
      Ability: [{ name: 'Silence', description: 'Deal 1D4 damage and Silence the target on its next turn.' }],
      Special: { name: 'Anti-Magic Field', description: 'Enemy abilities against Silencer have disadvantage.' } } },
    { hero: 'Ranger', before: { HP: 16, Defense: 7, Accuracy: '+3', BasicAttack: '1D8',
      Ability: [{ name: 'Piercing Shot', description: 'Deal 1D6 damage. The target has -1 Defense until Ranger\'s next turn.' }],
      Special: { name: 'Eagle Eye', description: 'Ranger\'s attacks and abilities have advantage.' } } },
    { hero: 'Dual Defender', before: { HP: 20, Defense: 10, Accuracy: '+1', BasicAttack: '1D4',
      Ability: [{ name: 'Shield Bash', description: 'Deal 1D4 damage and Disarm the target on its next turn.' }],
      Special: { name: 'Defend', description: 'While Dual Defender is alive, the ally to its right uses Dual Defender\'s Defense.' } } },
    { hero: 'Arcane Archer', text: 'buff', before: { HP: 18, Defense: 6, Accuracy: '+3', BasicAttack: '1D4',
      Ability: [{ name: 'Far Shot', description: 'Deal 1D4 damage. If Arcane Archer is at full HP, deal an extra 1D8 damage.' }],
      Special: { name: 'Arcane Arrows', description: 'Arcane Archer\'s attacks and abilities deal an extra 1D4 damage to enemies it has already damaged.' } } },
    { hero: 'Medic', text: 'buff', before: { HP: 20, Defense: 6, Accuracy: '+1', BasicAttack: '1D4',
      Ability: [{ name: 'Med Bots', description: 'Summon a Med Bot (max 3).' }],
      Special: { name: 'Emergency Heal', description: 'At the end of Medic\'s turn, heal the lowest-HP ally for 1D4 per Med Bot.' } } },
  ] },
  { id: '2026-12-balance-5', newHeroes: [], changes: [
    { hero: 'Dragon Rider', before: { HP: 22, Defense: 10, Accuracy: '+2', BasicAttack: '1D6',
      Ability: [{ name: 'Fire Breath', description: 'Deal 3D4 damage.' }],
      Special: { name: 'Dismount', description: 'When Dragon Rider drops below 11 HP, it permanently loses 3 Defense and can\'t use its ability.' } } },
    { hero: 'Shaman', before: { HP: 19, Defense: 6, Accuracy: '+2', BasicAttack: '1D6',
      Ability: [{ name: 'Elemental Strike', description: 'Summon a Totem (max 3), even on a miss. Deal 1D4 damage per Totem.' }],
      Special: { name: 'Totemic Bond', description: 'While Shaman is alive, all allies gain +1 Defense.' } } },
    { hero: 'Sorcerer', before: { HP: 15, Defense: 5, Accuracy: '+2', BasicAttack: '1D6',
      Ability: [{ name: 'Chromatic Orb', description: 'Deal 1D8 damage.' }],
      Special: { name: 'Twin Spell', description: 'Once per round, when Sorcerer\'s ability hits, it can use its ability again.' } } },
    { hero: 'Mech', text: 'buff', before: { HP: 23, Defense: 7, Accuracy: '+2', BasicAttack: '1D6',
      Ability: [{ name: 'Charged Fist', description: 'Deal 1D4 damage to the target and 1D4 damage to the enemy on its left. Each enemy hit is Taunted: it must Focus Mech on its next turn.' }],
      Special: { name: 'Self Destruct', description: 'Mech can destroy itself to deal 2D6 damage to all heroes, including allies.' } } },
  ] },
  { id: '2026-12-balance-5b', newHeroes: [], changes: [
    { hero: 'Dragon Rider', before: { HP: 22, Defense: 9, Accuracy: '+2', BasicAttack: '1D6',
      Ability: [{ name: 'Fire Breath', description: 'Deal 3D4 damage.' }],
      Special: { name: 'Dismount', description: 'When Dragon Rider drops below 11 HP, it permanently loses 3 Defense and can\'t use its ability.' } } },
  ] },
];

const indexOf = id => RELEASES.findIndex(r => r.id === id);

function latestReleaseId(releases = RELEASES) {
  return releases.length > 0 ? releases[releases.length - 1].id : null;
}

// The releases after the one the account has seen. Never seen anything (an account from before hero news): all.
// An id no longer in the list (should never happen): nothing, rather than replaying old news.
function unseenReleases(seenId, releases = RELEASES) {
  if (seenId === null || seenId === undefined || seenId === '') return releases.slice();
  const at = releases.findIndex(r => r.id === seenId);
  return at === -1 ? [] : releases.slice(at + 1);
}

// What the client is sent: new heroes that are switched on, and the changes, release by release
function newsFor(seenId, heroes, releases = RELEASES) {
  const enabled = new Set(heroes.filter(h => !h.disabled).map(h => h.name));
  return unseenReleases(seenId, releases).map(r => ({
    id: r.id,
    newHeroes: r.newHeroes.filter(name => enabled.has(name)),
    changes: r.changes.filter(c => enabled.has(c.hero)).map(c => ({ hero: c.hero, before: c.before, text: c.text || null }))
  })).filter(r => r.newHeroes.length > 0 || r.changes.length > 0);
}

// Whether marking `id` seen moves the account forward (never back to an older release)
function isLaterThan(id, seenId) {
  const at = indexOf(id);
  if (at === -1) return false;
  if (seenId === null || seenId === undefined || seenId === '') return true;
  return at > indexOf(seenId);
}

module.exports = { RELEASES, latestReleaseId, unseenReleases, newsFor, isLaterThan };
