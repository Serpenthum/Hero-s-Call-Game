// Each hero's own achievement from a battle's log: career counts under 'hero:<Hero Name>' and feats by id.
// Credit goes by side and slot, never by hero name (the same hero can be on both teams).
// heroTally(input: TallyInput, side: 0 | 1) -> { counters, feats }   (see tally.js for TallyInput)
//
// Each rule reads the log for one hero at one position p = { side, slot }, the slot it holds in the team.
// A career rule returns a count; a feat rule returns true when the feat was done in this battle.

const heroId = name => `h_${name.toLowerCase().replace(/ /g, '_')}`;
const at = (ref, p) => !!ref && ref.side === p.side && ref.slot === p.slot;
const posKey = h => `${h.side}:${h.slot}`;
const hasId = entry => entry.actionId !== null && entry.actionId !== undefined;
const onEnemy = (row, p) => row.target.side === 1 - p.side;
const onOwn = (row, p) => row.target.side === p.side;
const isHit = row => row.outcome === 'hit' || row.outcome === 'crit';
const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
const hasChip = (row, text) => (row.chips || []).some(c => c && c.text === text);

// Everything that did something, in log order: each entry, then its reactions. An effect entry (a Poison tick,
// an unexplained HP change) is left out: its actor is the hero it happened to, not the one who did it. So is what a
// hero did while Hacker controlled it (controlledBy): it counts for no achievement of that hero (only Hacker's).
function holders(log) {
  const out = [];
  log.forEach(entry => {
    if (!entry) return;
    if (entry.kind !== 'effect' && !entry.controlledBy) out.push({ entry, holder: entry });
    (entry.reactions || []).forEach(r => { if (r && !r.controlledBy) out.push({ entry, holder: r }); });
  });
  return out;
}

// The entries one attack, ability or special wrote share an actionId; a turn change's entries share their turn
const groupOf = entry => (hasId(entry)
  ? `action:${entry.actionId}`
  : `turn:${entry.turn ? entry.turn.n : '?'}:${entry.turn ? entry.turn.side : '?'}`);
// An entry and every other entry of the same action (an entry with no actionId stands alone)
const actionOf = (ctx, entry) => (hasId(entry) ? ctx.log.filter(e => e && e.actionId === entry.actionId) : [entry]);

const rowsOf = holder => (holder.rows || []).filter(row => row && row.target);
const allRows = entry => [...rowsOf(entry), ...(entry.reactions || []).flatMap(r => (r ? rowsOf(r) : []))];
// A reaction row's `taken` is the HP it really moved; its `amount` shows the roll (a Turret shot that was blocked)
const moved = row => (typeof row.taken === 'number' ? row.taken : row.amount);
const damageOn = (rows, p) => sum(rows.filter(row => onEnemy(row, p) && typeof moved(row) === 'number' && moved(row) < 0), row => -moved(row));
const healsOn = (rows, keep) => sum(rows.filter(row => keep(row) && row.outcome === 'heal' && typeof row.amount === 'number' && row.amount > 0), row => row.amount);
// Enemy heroes some rows defeated, each once (battleLog marks every damaging row on a hero who fell)
const defeatedBy = (rows, p) => new Set(rows.filter(row => onEnemy(row, p) && row.killed).map(row => posKey(row.target))).size;
const enemiesHit = (rows, p) => new Set(rows.filter(row => onEnemy(row, p) && isHit(row)).map(row => posKey(row.target))).size;
const chipsOn = (rows, p, text) => rows.filter(row => onEnemy(row, p) && hasChip(row, text)).length;

// What the hero at p did: its entries and reactions named `action`, or everything it did when no action is given
const by = (ctx, p, action) => ctx.holders.filter(({ holder }) => at(holder.actor, p) && (!action || holder.action === action));
const entriesBy = (ctx, p, action) => by(ctx, p, action).filter(({ entry, holder }) => holder === entry).map(({ entry }) => entry);
const countOf = (ctx, p, action) => by(ctx, p, action).length;

// Poison stacks the hero gave with its own ability (Poison Aura's stacks are already out of the chips' `gained`)
const poisonGiven = (ctx, p, ability) => sum(entriesBy(ctx, p, ability).flatMap(rowsOf), row => sum(
  (row.chips || []).filter(c => c && c.tone === 'poison' && at(c.by, p) && typeof c.gained === 'number' && c.gained > 0),
  c => c.gained
));

// Hits on enemies by the hero's allies (not by the hero itself) that carry a roll
const allyHits = (ctx, p) => ctx.holders
  .filter(({ holder }) => holder.actor && holder.actor.side === p.side && holder.actor.slot !== p.slot)
  .flatMap(({ holder }) => rowsOf(holder))
  .filter(row => onEnemy(row, p) && isHit(row) && row.roll);

const career = count => ({ kind: 'career', count });
const feat = done => ({ kind: 'feat', done });

const HERO_RULES = {
  Ace: career((ctx, p) => sum(by(ctx, p), ({ holder }) => rowsOf(holder).filter(row => row.roll && row.roll.auto === 'Ace Up The Sleeve').length)),

  // An ally this Angel raised with Resurrect that afterwards deals a defeating blow on an enemy
  Angel: feat((ctx, p) => {
    const raised = new Map(); // ally position -> where in the log it was raised
    return ctx.holders.some(({ holder }, i) => {
      if (holder.action === 'Resurrect' && at(holder.actor, p)) {
        rowsOf(holder).filter(row => onOwn(row, p) && row.outcome === 'heal' && !at(row.target, p))
          .forEach(row => { if (!raised.has(posKey(row.target))) raised.set(posKey(row.target), i); });
        return false;
      }
      if (!holder.actor || !raised.has(posKey(holder.actor)) || raised.get(posKey(holder.actor)) >= i) return false;
      return rowsOf(holder).some(row => onEnemy(row, p) && row.killed);
    });
  }),

  // Every enemy each Volley hit (a Volley at three enemies that hits two counts 2)
  'Arcane Archer': career((ctx, p) => sum(entriesBy(ctx, p, 'Volley'), e => rowsOf(e).filter(row => onEnemy(row, p) && isHit(row)).length)),

  Assassin: career((ctx, p) => poisonGiven(ctx, p, 'Poison Strike')),
  Barbarian: career((ctx, p) => sum(entriesBy(ctx, p, 'Reckless Swing'), e => defeatedBy(rowsOf(e), p))),
  'Beast Tamer': career((ctx, p) => sum(entriesBy(ctx, p, 'Command Attack'), e => damageOn(rowsOf(e), p))),
  Berserker: feat((ctx, p) => by(ctx, p).some(({ holder }) =>
    rowsOf(holder).some(row => onEnemy(row, p) && typeof row.amount === 'number' && row.amount <= -10))),
  // Its own HP cost is a row on itself, so only enemy rows count
  'Blood Hunter': career((ctx, p) => sum(entriesBy(ctx, p, 'Crimson Rite'), e => damageOn(rowsOf(e), p))),

  // Explosion hits the hero that defeated Bomber. When both Bombers fall in one action the log can name the same
  // Bomber on both Explosions, so the reaction's actor is not trusted: an Explosion is this Bomber's when it
  // defeated an enemy of this Bomber in an action (or turn change) where this Bomber fell. A Bomber defeated by
  // its own side explodes on its own side, which gives nothing.
  Bomber: feat((ctx, p) => {
    const fellIn = new Set(ctx.log.filter(e => e && allRows(e).some(row => at(row.target, p) && row.killed)).map(groupOf));
    return ctx.log.some(e => e && fellIn.has(groupOf(e)) && [e, ...(e.reactions || [])].some(h =>
      h && h.action === 'Explosion' && rowsOf(h).some(row => onEnemy(row, p) && row.killed)));
  }),

  // Two basic attacks in one turn that both landed (an attack an ally ordered is not one of Brawler's two)
  Brawler: career((ctx, p) => {
    const perTurn = new Map();
    entriesBy(ctx, p, 'Attack').forEach(e => {
      if (e.kind !== 'attack' || e.orderedBy || !e.turn || !rowsOf(e).some(row => onEnemy(row, p) && isHit(row))) return;
      const k = `${e.turn.n}:${e.turn.side}`;
      perTurn.set(k, (perTurn.get(k) || 0) + 1);
    });
    return [...perTurn.values()].filter(n => n >= 2).length;
  }),

  Cavalier: career((ctx, p) => allyHits(ctx, p).filter(row => (row.roll.reasons || []).includes('Ride Down')).length),

  // Only a full win, with Champion the one hero standing on the winning side at the end (a revived hero stands)
  Champion: feat((ctx, p) => {
    if (ctx.winnerSide !== p.side || !ctx.fullWin) return false;
    const standing = (ctx.teams[p.side] || []).map((h, slot) => ({ h, slot })).filter(({ h }) => h && h.hp > 0);
    return standing.length === 1 && standing[0].slot === p.slot;
  }),

  // An ally's hit that would have missed without Bless's bonus (an automatic hit needed no roll)
  Cleric: career((ctx, p) => allyHits(ctx, p).filter(row => {
    const r = row.roll;
    const bless = (r.accBonuses || []).find(b => b && b.source === 'Bless');
    if (r.auto || !bless || typeof r.total !== 'number' || typeof r.vs !== 'number') return false;
    return r.total >= r.vs && r.total - bless.value < r.vs;
  }).length),

  // The extra 1D6 lands when the roll is at least double the target's Defense (`roll.vs`, as for Piercer)
  Crusher: career((ctx, p) => sum(entriesBy(ctx, p, 'Pummel'), e => rowsOf(e).filter(row =>
    onEnemy(row, p) && isHit(row) && row.roll && typeof row.roll.vs === 'number' && row.roll.total >= 2 * row.roll.vs).length)),

  // Allies' attacks ordered by this Diplomat's Declare War (not while Hacker controlled it)
  Diplomat: career((ctx, p) => sum(ctx.log.filter(e => e && !e.controlledBy && e.action === 'Attack' && at(e.orderedBy, p)), e => damageOn(rowsOf(e), p))),
  'Dragon Rider': career((ctx, p) => sum(entriesBy(ctx, p, 'Fire Breath'), e => defeatedBy(rowsOf(e), p))),
  Druid: career((ctx, p) => sum([...by(ctx, p, 'Wildshape'), ...by(ctx, p, 'Healing Word')],
    ({ holder }) => healsOn(rowsOf(holder), row => onOwn(row, p)))),
  // Shield Bash was called Stun before 2026-11-29: a game started before then still names it Stun
  'Dual Defender': career((ctx, p) => sum([...entriesBy(ctx, p, 'Shield Bash'), ...entriesBy(ctx, p, 'Stun')],
    e => chipsOn(rowsOf(e), p, 'Disarmed'))),
  Elementalist: career((ctx, p) => entriesBy(ctx, p, 'Thunderclap').filter(e => enemiesHit(rowsOf(e), p) >= 2).length),
  Engineer: feat((ctx, p) => sum(by(ctx, p, 'Turret'), ({ holder }) => damageOn(rowsOf(holder), p)) >= 10),
  Fighter: feat((ctx, p) => entriesBy(ctx, p, 'Cleave').some(e => defeatedBy(rowsOf(e), p) >= 2)),

  // Enemies defeated by heroes this Hacker controlled: the rows of their entries (and of allies they ordered),
  // each hero once per action
  Hacker: career((ctx, p) => {
    const perAction = new Map();
    ctx.log.filter(e => e && e.kind !== 'effect' && at(e.controlledBy, p)).forEach(e => {
      const g = groupOf(e);
      if (!perAction.has(g)) perAction.set(g, []);
      perAction.get(g).push(...rowsOf(e));
    });
    return sum([...perAction.values()], rows => defeatedBy(rows, p));
  }),

  // Each set of dice collected. A Collect Weapons with no action to ride on is logged as its own entry without
  // `sets`; its note lists one "+dice from hero" per set.
  Hoarder: career((ctx, p) => sum(by(ctx, p, 'Collect Weapons'), ({ holder }) => {
    if (typeof holder.sets === 'number') return Math.max(0, holder.sets);
    const text = holder.text || holder.note;
    return typeof text === 'string' && text ? text.split(', ').length : 1;
  })),

  Mech: feat((ctx, p) => entriesBy(ctx, p, 'Self Destruct').some(e => defeatedBy(rowsOf(e), p) >= 2)),
  // HP Triage really healed: the row shows the roll, so a heal past full HP counts only up to full
  Medic: career((ctx, p) => sum(entriesBy(ctx, p, 'Triage'), e => sum(rowsOf(e).filter(row =>
    onOwn(row, p) && row.outcome === 'heal' && typeof row.amount === 'number' && row.amount > 0), row =>
    (typeof row.hpBefore === 'number' && typeof row.maxHpBefore === 'number'
      ? Math.max(0, Math.min(row.amount, row.maxHpBefore - row.hpBefore)) : row.amount)))),
  Monk: feat((ctx, p) => countOf(ctx, p, 'Deflect') >= 2),
  Ninja: career((ctx, p) => countOf(ctx, p, 'Vanish')),
  Paladin: career((ctx, p) => countOf(ctx, p, 'Shield of Faith')),

  // The extra 1D6 lands when the target's Defense is above 8. `roll.vs` is the target's Defense before the action
  // (modifiedDefense), which is what the engine's check reads (calculateEffectiveDefense).
  Piercer: career((ctx, p) => sum(entriesBy(ctx, p, 'Piercing Strike'), e => rowsOf(e).filter(row =>
    onEnemy(row, p) && isHit(row) && row.roll && typeof row.roll.vs === 'number' && row.roll.vs > 8).length)),

  Planar: career((ctx, p) => sum(entriesBy(ctx, p, 'Plane of Silence'), e => chipsOn(rowsOf(e), p, 'Silenced'))),

  // Only Poison from Plague Spreader's own Poison Touch (not Assassin's, not a Shroomguard's aura)
  'Plague Spreader': feat((ctx, p) => poisonGiven(ctx, p, 'Poison Touch') >= 8),

  // Incinerate and its splash: every entry of that one action by this Pyromancer
  Pyromancer: feat((ctx, p) => entriesBy(ctx, p, 'Incinerate').some(e =>
    defeatedBy(actionOf(ctx, e).filter(x => at(x.actor, p)).flatMap(rowsOf), p) >= 2)),

  Ranger: career((ctx, p) => sum(by(ctx, p), ({ holder }) => damageOn(rowsOf(holder), p))),

  // At most once a battle
  Reaper: career((ctx, p) => (entriesBy(ctx, p, 'Soul Harvest').some(e =>
    rowsOf(e).some(row => at(row.target, p) && hasChip(row, 'healed to full'))) ? 1 : 0)),

  Shaman: career((ctx, p) => entriesBy(ctx, p, 'Elemental Strike').filter(e => e.totems === 3 && enemiesHit(rowsOf(e), p) > 0).length),

  // Allies whose Poison it removed; the mark can sit on any row of the action, so the whole action is read
  Shroomguard: career((ctx, p) => sum(entriesBy(ctx, p, 'Cleansing Spores'), e => new Set(actionOf(ctx, e).flatMap(allRows)
    .filter(row => onOwn(row, p) && hasChip(row, 'Poison cleansed')).map(row => posKey(row.target))).size)),

  Silencer: career((ctx, p) => sum(entriesBy(ctx, p, 'Silence'), e => chipsOn(rowsOf(e), p, 'Silenced'))),
  Sorcerer: career((ctx, p) => countOf(ctx, p, 'Twin Spell')),
  Swordsman: career((ctx, p) => sum(by(ctx, p), ({ holder }) => rowsOf(holder).filter(row => onEnemy(row, p) && row.outcome === 'crit').length)),
  // Defeats by allies acting on this Timekeeper's Chrono Shift (not while Hacker controlled it)
  Timekeeper: career((ctx, p) => sum(ctx.log.filter(e => e && !e.controlledBy && at(e.orderedBy, p)), e => defeatedBy(rowsOf(e), p))),
  // Retaliation was called Shield Bash before 2026-11-29. The old name counts only as a reaction (never an action
  // entry) on the Warden's own seat, so Dual Defender's Shield Bash ability can't count here.
  Warden: career((ctx, p) => countOf(ctx, p, 'Retaliation') +
    by(ctx, p, 'Shield Bash').filter(({ entry, holder }) => holder !== entry).length),
  Warlock: career((ctx, p) => sum(entriesBy(ctx, p, 'Vitality Drain'), e => healsOn(rowsOf(e), row => at(row.target, p)))),
  Wizard: feat((ctx, p) => entriesBy(ctx, p, 'Fireball').some(e => defeatedBy(rowsOf(e), p) >= 2))
};

function heroTally(input, side) {
  const out = { counters: {}, feats: [] };
  if (side !== 0 && side !== 1) return out;
  const { log, teams, winnerSide = null, fullWin = false } = input || {};
  const ctx = { log: Array.isArray(log) ? log : [], teams: Array.isArray(teams) ? teams : [[], []], winnerSide, fullWin };
  ctx.holders = holders(ctx.log);
  (ctx.teams[side] || []).forEach((h, slot) => {
    const rule = h && HERO_RULES[h.name];
    if (!rule) return;
    const p = { side, slot };
    if (rule.kind === 'career') {
      const n = rule.count(ctx, p);
      const k = `hero:${h.name}`;
      if (n > 0) out.counters[k] = (out.counters[k] || 0) + n;
    } else if (rule.done(ctx, p) && !out.feats.includes(heroId(h.name))) {
      out.feats.push(heroId(h.name));
    }
  });
  return out;
}

module.exports = { heroTally, HERO_RULES };
