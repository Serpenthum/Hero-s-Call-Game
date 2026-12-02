// David's checklist (Node allowed; no file access). Bot v2 plan, Task 10; spec step 3 "David's checklist".
// Ten combos and counters David expects, each checked against the raw games of a report run: the teams of the
// line's hero where the line holds against the same hero's teams where it does not. Hero names are allowed here:
// the checklist is a test of the learner and the bot, not a play rule. Rates use pair units, ties 0.5 (tally.js).
// Verdict, the same rule as "position matters" (placement.js): 'too few games' under 150 games on either side;
// 'found' when the with rate beats the without rate by more than the two margins added together; else 'not found'.
const { isFinished, scoreOf, pairKeyOf, unitTally, rateOf } = require('./tally');

const CHECK_MIN_GAMES = 150;
const DAMAGE_ROLES = ['roleBurst', 'roleAOE', 'roleDPS'];

const has = (ctx, name, fact) => ((ctx.facts && ctx.facts[name]) || []).includes(fact);
const anyHas = (ctx, list, fact) => list.some(n => has(ctx, n, fact));
const highDamage = (ctx, name) => has(ctx, name, 'abilityHigh') || has(ctx, name, 'basicHigh');
const alliesOf = (team, hero) => team.filter(n => n !== hero);
const besideOf = (team, hero) => {
  const i = team.indexOf(hero);
  return [team[i - 1], team[i + 1]].filter(n => n !== undefined);
};

// The thirds of all three-hero health totals (the same cut as teamScore.js teamHealthLow|Mid|High)
function healthCuts(cards) {
  const hp = Object.values(cards || {}).map(c => Number(c.health) || 0);
  const totals = [];
  for (let i = 0; i < hp.length; i++) {
    for (let j = i + 1; j < hp.length; j++) for (let k = j + 1; k < hp.length; k++) totals.push(hp[i] + hp[j] + hp[k]);
  }
  if (!totals.length) return [0, 0];
  totals.sort((a, b) => a - b);
  const third = Math.ceil(totals.length / 3);
  return [totals[third - 1], totals[totals.length - third]];
}

// makeContext(scorer) -> { facts, cards, highHealth(team) }
function makeContext({ facts, cards }) {
  const [, high] = healthCuts(cards);
  const healthOf = n => (cards && cards[n] ? Number(cards[n].health) || 0 : 0);
  return { facts, cards, highHealth: team => team.length === 3 && team.reduce((s, n) => s + healthOf(n), 0) > high };
}

// CHECKLIST: { label, hero, has(team, other, ctx), among?(team, other, ctx) }. `hero`: the teams compared are the
// teams with that hero; null means every team for which `among` holds.
const CHECKLIST = [
  {
    label: 'Dual Defender with a low-Defense ally on its right',
    hero: 'Dual Defender',
    has: (team, other, ctx) => { const r = team[team.indexOf('Dual Defender') + 1]; return r !== undefined && has(ctx, r, 'defenseLow'); }
  },
  {
    label: 'Monk with a low-Defense ally',
    hero: 'Monk',
    has: (team, other, ctx) => anyHas(ctx, alliesOf(team, 'Monk'), 'defenseLow')
  },
  {
    label: 'Timekeeper beside a high-ability ally',
    hero: 'Timekeeper',
    has: (team, other, ctx) => anyHas(ctx, besideOf(team, 'Timekeeper'), 'abilityHigh')
  },
  {
    label: 'Three damage heroes (roles Burst, AOE, DPS) against a high-health team',
    hero: null,
    among: (team, other, ctx) => team.length === 3 && team.every(n => DAMAGE_ROLES.some(r => has(ctx, n, r))),
    has: (team, other, ctx) => ctx.highHealth(other)
  },
  {
    label: 'Piercer against one or two tanks',
    hero: 'Piercer',
    has: (team, other, ctx) => { const t = other.filter(n => has(ctx, n, 'roleTank')).length; return t === 1 || t === 2; }
  },
  {
    label: 'Hacker against a high-damage or area-damage enemy',
    hero: 'Hacker',
    has: (team, other, ctx) => other.some(n => highDamage(ctx, n) || has(ctx, n, 'area'))
  },
  {
    label: 'Silencer against a high-ability enemy',
    hero: 'Silencer',
    has: (team, other, ctx) => anyHas(ctx, other, 'abilityHigh')
  },
  {
    label: 'Diplomat in the middle',
    hero: 'Diplomat',
    has: team => team.length === 3 && team[1] === 'Diplomat'
  },
  {
    label: 'Hoarder with a high-damage teammate, or Champion or Angel',
    hero: 'Hoarder',
    has: (team, other, ctx) => alliesOf(team, 'Hoarder').some(n => highDamage(ctx, n) || n === 'Champion' || n === 'Angel')
  },
  {
    label: 'Dragon Rider against a team with Hacker',
    hero: 'Dragon Rider',
    has: (team, other) => other.includes('Hacker')
  }
];

// verdictOfCheck(withCell, withoutCell, minGames) -> 'too few games' | 'found' | 'not found'
function verdictOfCheck(w, wo, minGames = CHECK_MIN_GAMES) {
  if (w.games < minGames || wo.games < minGames) return 'too few games';
  return w.winRate - wo.winRate > w.margin + wo.margin ? 'found' : 'not found';
}

// checkItems(records, scorer, { items, minGames }) -> [{ label, hero, withRate, withoutRate, withMargin,
// withoutMargin, withGames, withoutGames, verdict }]; games are team-sides of finished games
function checkItems(records, scorer, { items = CHECKLIST, minGames = CHECK_MIN_GAMES } = {}) {
  const ctx = makeContext(scorer);
  const tallies = items.map(() => ({ tally: unitTally(), games: { with: 0, without: 0 } }));
  for (const r of records) {
    if (!isFinished(r) || !r.teams) continue;
    const pairKey = pairKeyOf(r);
    [0, 1].forEach(side => {
      const team = r.teams[side] || [];
      const other = r.teams[1 - side] || [];
      const score = scoreOf(r, side);
      items.forEach((item, i) => {
        if (item.hero ? !team.includes(item.hero) : !(item.among && item.among(team, other, ctx))) return;
        const key = item.has(team, other, ctx) ? 'with' : 'without';
        tallies[i].tally.add(key, pairKey, score);
        tallies[i].games[key]++;
      });
    });
  }
  return items.map((item, i) => {
    const { tally, games } = tallies[i];
    const cell = key => ({ ...rateOf(tally.units(key)), games: games[key] });
    const w = cell('with');
    const wo = cell('without');
    return {
      label: item.label, hero: item.hero,
      withRate: w.winRate, withoutRate: wo.winRate, withMargin: w.margin, withoutMargin: wo.margin,
      withGames: w.games, withoutGames: wo.games, verdict: verdictOfCheck(w, wo, minGames)
    };
  });
}

module.exports = { CHECKLIST, CHECK_MIN_GAMES, checkItems, verdictOfCheck, makeContext };
