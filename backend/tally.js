// The tally: reads a finished battle's log once and says, for each side, what happened in it. The quest and
// achievement services count what it returns. Pure: no database, no clock.
//
// TallyInput = { log: Entry[], teams: [HeroEnd[], HeroEnd[]], winnerSide: 0 | 1 | null, fullWin, turnsTaken: [n, n] }
//   HeroEnd = { name, hp, maxHp } (the teams at the end)   winnerSide: null for a tie
//   fullWin: the winner defeated every enemy hero (a win by surrender is not one)
// SideTally = { counters: { damage, defeats, crits, heals, abilities, win_one_left, 'hero:<Hero Name>'... }, feats: [id] }
//
// Credit always goes by side and slot, never by hero name: the same hero can be on both teams.
const { heroTally } = require('./tallyHeroes');

const COUNTERS = ['damage', 'defeats', 'crits', 'heals', 'abilities', 'win_one_left'];
const REVIVES = new Set(['Resurrect', 'Rebirth']); // bringing a hero back is not a heal
const isSide = s => s === 0 || s === 1;
const posKey = h => `${h.side}:${h.slot}`;

// Every row in the log with the side it is credited to. A reaction's rows go to the reaction's actor, other rows
// to the entry's actor; Poison's rows go to the poisoned hero's enemy (the poisoned hero is the tick's actor).
// What a hero did while Hacker controlled it (controlledBy) goes to Hacker's side (rule 23).
function creditedRows(log) {
  const out = [];
  (log || []).forEach(entry => {
    if (!entry) return;
    const add = (holder, reaction) => (holder.rows || []).forEach(row => {
      if (!row || !row.target) return;
      let side = null;
      if (holder.action === 'Poison') side = isSide(row.target.side) ? 1 - row.target.side : null;
      else if (holder.controlledBy && isSide(holder.controlledBy.side)) side = holder.controlledBy.side;
      else if (holder.actor && isSide(holder.actor.side)) side = holder.actor.side;
      out.push({ entry, reaction, row, side });
    });
    add(entry, null);
    (entry.reactions || []).forEach(r => { if (r) add(r, r); });
  });
  return out;
}

// One action: the entries an attack, ability or special wrote (they share an actionId). Start- and end-of-turn
// effects are never one action, so each of those entries stands alone.
const isAction = entry => entry.actionId !== null && entry.actionId !== undefined && !entry.when;

function tallyBattle(input) {
  const { log = [], teams = [[], []], winnerSide = null, fullWin = false, turnsTaken = null } = input || {};
  const sides = [0, 1].map(() => ({ counters: Object.fromEntries(COUNTERS.map(c => [c, 0])), feats: [] }));
  const feat = (side, id) => { if (!sides[side].feats.includes(id)) sides[side].feats.push(id); };
  const credited = creditedRows(log);

  credited.forEach(({ entry, reaction, row, side }) => {
    if (!isSide(side)) return;
    const c = sides[side].counters;
    const onEnemy = row.target.side === 1 - side;
    const amount = typeof row.amount === 'number' ? row.amount : 0;
    // Damage: HP enemy heroes lost on your rows, at the amount the row shows (Poison is already credited above)
    if (onEnemy && amount < 0) c.damage += -amount;
    if (row.outcome === 'crit') c.crits += 1;
    const holder = reaction || entry;
    if (row.outcome === 'heal' && row.target.side === side && amount > 0 && !REVIVES.has(holder.action)) c.heals += amount;
  });

  // Abilities: each ability entry by your heroes; an ability an ally ordered (Chrono Shift) is not a second use.
  // A hero Hacker controlled used it for Hacker's side.
  log.forEach(entry => {
    if (!entry || entry.kind !== 'ability' || !entry.actor || !isSide(entry.actor.side)) return;
    const side = entry.controlledBy && isSide(entry.controlledBy.side) ? entry.controlledBy.side : entry.actor.side;
    if (entry.orderedBy === null || entry.orderedBy === undefined) sides[side].counters.abilities += 1;
  });

  // Defeats: a hero falls once until the log shows it revived (Resurrect, Rebirth), however many rows are marked
  // `killed` (battleLog marks every damaging row on a hero who fell). The defeat counts for the enemy side when
  // one of its rows in that action (or turn effect) was a blow; a hero defeated by itself or its own side counts
  // for nobody. A revived hero defeated again counts again.
  const down = new Map(); // side:slot -> { group, counted } while the hero is down
  const perAction = new Map(); // action id -> defeats per side in that one action
  credited.forEach(({ entry, reaction, row, side }) => {
    const target = posKey(row.target);
    const holder = reaction || entry;
    if (row.outcome === 'heal' && REVIVES.has(holder.action)) { down.delete(target); return; }
    if (!row.killed) return;
    const group = isAction(entry) ? `action:${entry.actionId}` : entry;
    const fell = down.get(target);
    // Already down: only an enemy blow in the same action can still take a fall nobody was credited with
    if (fell && (fell.group !== group || fell.counted)) return;
    const byEnemy = isSide(side) && row.target.side === 1 - side;
    down.set(target, { group, counted: byEnemy });
    if (!byEnemy) return;
    sides[side].counters.defeats += 1;
    const fullHp = typeof row.hpBefore === 'number' && row.hpBefore === row.maxHpBefore;
    if (row.outcome === 'crit' && fullHp) feat(side, 'r_full_hp_crit');
    if (typeof group !== 'string') return; // a turn effect is not one action
    if (!perAction.has(group)) perAction.set(group, [0, 0]);
    perAction.get(group)[side] += 1;
  });
  perAction.forEach(perSide => perSide.forEach((n, side) => {
    if (n >= 2) feat(side, 'r_two_one_action');
    if (n >= 3) feat(side, 'r_three_one_action');
  }));

  // How the battle ended: only a full win (every enemy hero defeated) gives these
  if (isSide(winnerSide) && fullWin) {
    const w = winnerSide;
    const team = teams[w] || [];
    const alive = team.filter(h => h && h.hp > 0).length;
    if (team.length && alive === team.length) feat(w, 'r_all_alive');
    if (team.some(h => h && h.hp === 1)) feat(w, 'r_one_hp');
    if (Array.isArray(turnsTaken) && typeof turnsTaken[w] === 'number' && turnsTaken[w] <= 8) feat(w, 'r_eight_turns');
    if (log.some(e => e && Array.isArray(e.standing) && e.standing[w] === 1 && e.standing[1 - w] === 3)) feat(w, 'r_last_vs_three');
    if (alive === 1) sides[w].counters.win_one_left = 1;
  }

  // Each hero's own achievements
  [0, 1].forEach(side => {
    const extra = heroTally(input, side) || {};
    Object.entries(extra.counters || {}).forEach(([k, n]) => {
      sides[side].counters[k] = (sides[side].counters[k] || 0) + n;
    });
    (extra.feats || []).forEach(id => feat(side, id));
  });
  return sides;
}

module.exports = { tallyBattle, creditedRows };
