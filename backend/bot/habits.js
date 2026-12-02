// The human-play checks (Node allowed; bot v2 plan, Task 7). Seven figures from the turn traces of the habits run
// (play.js job.trace) that say whether the bot plays the way the owner would. They are reported, not pass marks.
// Every hero is found by its card facts, never by name; the printed labels name the hero each figure was written
// for (Diplomat, Dual Defender, Mech, Dragon Rider).
// Units: the two placement figures count team-sides of finished games (as placement.js does); the turn figures
// count turns, or team-sides of traced games that did not break.
const { cardOf } = require('./facts');
const { isFinished } = require('./tally');
const { defenderView } = require('./placement');

// habitCards(heroes) -> { [name]: Card }: cardOf for each enabled hero, plus two facts only these checks need, read
// from the structured effect data: commandsNeighbours (an ability makes the adjacent allies act) and lendsRight
// (an effect aimed at the ally on its right).
function habitCards(heroes) {
  const out = {};
  for (const h of heroes) {
    if (h.disabled === true) continue;
    const abilityEffects = (Array.isArray(h.Ability) ? h.Ability : [])
      .flatMap(a => [...[].concat(a.primary_effects || []), ...[].concat(a.secondary_effects || [])]);
    out[h.name] = {
      ...cardOf(h),
      commandsNeighbours: abilityEffects.some(e => e && e.type === 'command_adjacent_allies'),
      lendsRight: JSON.stringify(h).includes('"target":"ally_right"')
    };
  }
  return out;
}

const share = (hits, games) => ({ share: games > 0 ? hits / games : null, games });

// Heroes whose card says yes to `test`
const heroesWhere = (cards, test) => new Set(Object.keys(cards).filter(name => cards[name] && test(cards[name])));

// The traced games that did not break
const tracedRecords = records => records.filter(r => r && r.status !== 'error' && Array.isArray(r.trace));

// Where `step` first stands in `steps` (Infinity when it is not there)
const firstAt = (steps, test) => {
  const i = steps.findIndex(test);
  return i === -1 ? Infinity : i;
};
const focusOf = step => (step.startsWith('focus:') ? step.slice('focus:'.length) : null);

// A neighbour hero whose ability makes the adjacent allies act stands in the middle (slot 1)
function diplomatMiddle(records, cards) {
  const wanted = heroesWhere(cards, c => c.neighbour && c.commandsNeighbours);
  let hits = 0;
  let games = 0;
  for (const r of records) {
    if (!isFinished(r)) continue;
    for (const team of r.teams || []) {
      if (!team || team.length !== 3 || !team.some(h => wanted.has(h))) continue;
      games++;
      if (wanted.has(team[1])) hits++;
    }
  }
  return share(hits, games);
}

// A hero that lends to the ally on its right has its lowest-Defense ally there (defenderView's onShare, added up
// over every such hero)
function defenderLowOnRight(records, cards) {
  const defenseOf = name => (cards[name] ? Number(cards[name].defense) || 0 : 0);
  let on = 0;
  let all = 0;
  for (const hero of heroesWhere(cards, c => c.lendsRight)) {
    const view = defenderView(records, defenseOf, hero);
    if (!view) continue;
    on += view.on.games;
    all += view.on.games + view.off.games;
  }
  return share(on, all);
}

// Every traced turn of a hero in `heroes` with a 'special' step
function specialTurns(records, heroes) {
  const out = [];
  for (const r of tracedRecords(records)) {
    for (const turn of r.trace) if (heroes.has(turn.hero) && turn.steps.includes('special')) out.push(turn);
  }
  return out;
}

// Of the turns an all-heroes heal special was used, the share where it came before any ability or attack
function healAllSpecialFirst(records, cards) {
  const heroes = heroesWhere(cards, c => c.activatedSpecial && c.activatedSpecial.kind === 'heal' && c.activatedSpecial.all);
  const turns = specialTurns(records, heroes);
  const hits = turns.filter(t => t.steps.indexOf('special') <
    firstAt(t.steps, s => s === 'ability' || s === 'attack')).length;
  return share(hits, turns.length);
}

// Of the turns a self-destruct special was used, the share where both the attack and the ability came before it,
// and the hero's mean health at the start of those turns
function selfDestruct(records, cards) {
  const heroes = heroesWhere(cards, c => c.activatedSpecial && c.activatedSpecial.selfDestruct);
  const turns = specialTurns(records, heroes);
  const hits = turns.filter(t => {
    const at = t.steps.indexOf('special');
    return t.steps.indexOf('attack') !== -1 && t.steps.indexOf('attack') < at &&
      t.steps.indexOf('ability') !== -1 && t.steps.indexOf('ability') < at;
  }).length;
  const health = turns.reduce((sum, t) => sum + t.health, 0);
  return {
    last: share(hits, turns.length),
    health: { mean: turns.length > 0 ? health / turns.length : null, games: turns.length }
  };
}

// Each side's turns in a traced game, in order
const sideTurns = (r, side) => r.trace.filter(t => t.side === side);

// Of the team-sides that focused anyone, the share whose first focus was the enemy with the highest danger when
// that turn began (a tie for the highest counts)
function firstFocusIsTopDanger(records) {
  let hits = 0;
  let games = 0;
  for (const r of tracedRecords(records)) {
    for (const side of [0, 1]) {
      for (const turn of sideTurns(r, side)) {
        const step = turn.steps.find(s => focusOf(s) !== null);
        if (!step) continue;
        const name = focusOf(step);
        const top = Math.max(...turn.enemies.filter(e => e.health > 0).map(e => e.danger));
        const target = turn.enemies.find(e => e.name === name);
        games++;
        if (target && target.danger >= top) hits++;
        break;
      }
    }
  }
  return share(hits, games);
}

// A case: at the start of a side's turn its focus (the last enemy it focused) still stands but lost its ability
// since that side's turn before, while another standing enemy has a higher danger. Counted when the side focuses
// someone else within its next two turns (this turn and the one after).
function focusLeavesSpentHero(records) {
  let hits = 0;
  let cases = 0;
  for (const r of tracedRecords(records)) {
    for (const side of [0, 1]) {
      const turns = sideTurns(r, side);
      let focus = null;
      for (let i = 0; i < turns.length; i++) {
        const turn = turns[i];
        if (focus !== null && i > 0) {
          const now = turn.enemies.find(e => e.name === focus);
          const before = turns[i - 1].enemies.find(e => e.name === focus);
          const lost = now && before && now.health > 0 && before.canAbility && !now.canAbility;
          const higher = now && turn.enemies.some(e => e.name !== focus && e.health > 0 && e.danger > now.danger);
          if (lost && higher) {
            cases++;
            const moved = turns.slice(i, i + 2).some(t => t.steps.some(s => focusOf(s) !== null && focusOf(s) !== focus));
            if (moved) hits++;
          }
        }
        for (const s of turn.steps) if (focusOf(s) !== null) focus = focusOf(s);
      }
    }
  }
  return share(hits, cases);
}

// habitsSummary(records, cards) -> the seven figures, each { share, games } (selfDestructHealth { mean, games });
// share / mean null with no games. cards: { [name]: Card } as habitCards gives (cardOf plus commandsNeighbours and
// lendsRight).
function habitsSummary(records, cards) {
  const blast = selfDestruct(records, cards);
  return {
    diplomatMiddle: diplomatMiddle(records, cards),
    defenderLowOnRight: defenderLowOnRight(records, cards),
    healAllSpecialFirst: healAllSpecialFirst(records, cards),
    selfDestructLast: blast.last,
    selfDestructHealth: blast.health,
    firstFocusIsTopDanger: firstFocusIsTopDanger(records),
    focusLeavesSpentHero: focusLeavesSpentHero(records)
  };
}

// The printed lines, one per figure, named for the heroes the owner described
const pctOf = x => (x === null ? '-' : `${(x * 100).toFixed(1)}%`);
function habitsLines(summary) {
  const s = summary;
  return [
    `Diplomat in the middle:                          ${pctOf(s.diplomatMiddle.share)} of ${s.diplomatMiddle.games} teams`,
    `Dual Defender, lowest-Defense ally on its right: ${pctOf(s.defenderLowOnRight.share)} of ${s.defenderLowOnRight.games} teams`,
    `Diplomat's heal-all special before ability/attack: ${pctOf(s.healAllSpecialFirst.share)} of ${s.healAllSpecialFirst.games} turns`,
    `Mech blows up after its attack and ability:      ${pctOf(s.selfDestructLast.share)} of ${s.selfDestructLast.games} turns`,
    `Mech's health when it blows up:                  ${s.selfDestructHealth.mean === null ? '-' : s.selfDestructHealth.mean.toFixed(1)} on average (${s.selfDestructHealth.games} turns)`,
    `First focus is the most dangerous enemy:         ${pctOf(s.firstFocusIsTopDanger.share)} of ${s.firstFocusIsTopDanger.games} teams`,
    `Focus leaves a hero that lost its ability (Dragon Rider) within two turns: ${pctOf(s.focusLeavesSpentHero.share)} of ${s.focusLeavesSpentHero.games} cases`
  ];
}

module.exports = { habitCards, habitsSummary, habitsLines };
