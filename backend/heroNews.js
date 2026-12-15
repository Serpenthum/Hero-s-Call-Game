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
