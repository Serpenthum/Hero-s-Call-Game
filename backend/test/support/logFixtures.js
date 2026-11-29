// Hand-made battle log pieces for tally tests, shaped like battleLog.js writes them.

const hero = (side, slot, name) => ({ name, side, slot });

const row = (target, outcome, amount, extra = {}) => ({
  target, roll: null, outcome, amount, dice: null, parts: null, chips: [], killed: false,
  hpBefore: null, maxHpBefore: null, ...extra
});

function entry({
  actor, action, kind, rows = [], reactions = [], actionId = null, orderedBy = null, standing = [3, 3],
  totems, turn, when = null, actorHpBefore = null, actorMaxHp = null
}) {
  const made = {
    id: null, turn: turn || (actor ? { n: 1, side: actor.side, hero: actor.name } : null),
    actor: actor || null, action, kind, when, note: null, rows, reactions, falls: [], revives: [],
    orderedBy, actionId, standing, actorHpBefore, actorMaxHp
  };
  if (totems !== undefined) made.totems = totems;
  return made;
}

const reaction = (actor, action, rows = [], extra = {}) => ({ actor, action, text: null, rows, ...extra });

module.exports = { hero, row, entry, reaction };
