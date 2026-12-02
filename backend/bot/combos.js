// The "Combos and counters" page data (Node allowed; no file access). Bot v2 plan, Task 10.
// combosPage(learnOut, records, scorer) turns the learner's terms (bot/learn.js, its learn.json) into plain
// sentences, keeps the combo and counter terms whose range leaves out zero, and adds the raw win rates of the teams
// with and without each one, the games, and the heroes seen with it most. Then David's checklist (checklist.js).
// Strongest first: a term's weight times its typical size in a game (a vs: count can be 4 or 9 where a with: pair
// is 1), so the order is how much each one moves a typical game.
//
// What "with" and "without" compare (team-sides of finished games, pair units, ties 0.5):
//   with:A+B   teams with a pair of heroes making it, against every other team
//   next:L>R   teams with a hero L directly left of a hero R, against teams that have an L and an R hero
//              placed otherwise (so it reads as "does the order matter")
//   spot:f@s   teams with an f hero at that spot, against teams with an f hero only elsewhere
//   vs:XxY     my team has X and theirs has Y, against my team has X and theirs has no Y
const { isFinished, scoreOf, pairKeyOf, unitTally, rateOf } = require('./tally');
const { FACT_WORDS } = require('./facts');
const { checkItems, makeContext } = require('./checklist');

const MAX_ROWS = 40;
const EXAMPLES = 3;
const FAMILIES = ['with', 'next', 'spot', 'vs'];
const SPOT_INDEX = { left: 0, middle: 1, right: 2 };
const SPOT_WORDS = { left: 'at the left end', middle: 'in the middle', right: 'at the right end' };
const TEAM_LEVELS = { teamHealthLow: 'low', teamHealthMid: 'middling', teamHealthHigh: 'high' };

const isLevelFact = k => /(Low|Mid|High)$/.test(k);
// Words for a fact key FACT_WORDS lacks (a new fact): split the camelCase so no key leaks onto the page
const wordsOf = k => FACT_WORDS[k] || k.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

// heroPhrase('defenseLow') -> 'a hero with low Defense'; 'healsSelf' -> 'a hero that heals itself'
function heroPhrase(k) {
  const words = wordsOf(k);
  if (isLevelFact(k) || k === 'area' || k === 'noBasic') return `a hero with ${words}`;
  if (k.startsWith('role')) return `a hero with the ${words}`;
  if (words.startsWith('its ')) return `a hero whose ${words.slice(4)}`;
  if (words.startsWith('special ')) return `a hero whose ${words}`;
  return `a hero that ${words}`;
}
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const isTeamLevel = k => Object.prototype.hasOwnProperty.call(TEAM_LEVELS, k);
const sideWords = k => (isTeamLevel(k) ? `a team with ${TEAM_LEVELS[k]} total Health` : null);

// parseTerm('with:area+healthLow') -> { family, a, b } | null for keys that are not combos or counters
function parseTerm(key) {
  const at = key.indexOf(':');
  if (at < 0) return null;
  const family = key.slice(0, at);
  const body = key.slice(at + 1);
  if (family === 'with') { const [a, b] = body.split('+'); return a && b ? { family, a, b } : null; }
  if (family === 'next') { const [a, b] = body.split('>'); return a && b ? { family, a, b } : null; }
  if (family === 'spot') {
    const [a, b] = body.split('@');
    return a && SPOT_INDEX[b] !== undefined ? { family, a, b } : null;
  }
  if (family === 'vs') {
    // fact keys hold no 'x' today; still take the split whose two halves are both known facts when there is one
    const cuts = [];
    for (let i = body.indexOf('x'); i > 0; i = body.indexOf('x', i + 1)) cuts.push(i);
    const known = k => FACT_WORDS[k] !== undefined || isTeamLevel(k);
    const i = cuts.find(c => known(body.slice(0, c)) && known(body.slice(c + 1))) || cuts[0];
    return i ? { family, a: body.slice(0, i), b: body.slice(i + 1) } : null;
  }
  return null;
}

// sentenceOf(term) -> plain words, e.g. 'A hero that lends or needs a neighbour, with a hero with low Defense on its right'
function sentenceOf({ family, a, b }) {
  if (family === 'with') {
    return a === b ? `${cap(heroPhrase(a))}, and another like it, on the same team`
      : `${cap(heroPhrase(a))} and ${heroPhrase(b)} on the same team`;
  }
  if (family === 'next') return `${cap(heroPhrase(a))}, with ${heroPhrase(b)} on its right`;
  if (family === 'spot') return `${cap(heroPhrase(a))} ${SPOT_WORDS[b]}`;
  const mine = sideWords(a) || heroPhrase(a);
  const theirs = sideWords(b) || `a team with ${heroPhrase(b)}`;
  return `${cap(mine)} against ${theirs}`;
}

// The test for one term on one team-side: null when the side is not compared, else { yes, examples }
function judge(term, team, other, ctx) {
  const F = n => (ctx.facts && ctx.facts[n]) || [];
  const hasF = (n, k) => F(n).includes(k);
  const { family, a, b } = term;
  if (family === 'with') {
    const ex = [];
    for (let i = 0; i < team.length; i++) {
      for (let j = i + 1; j < team.length; j++) {
        const [x, y] = [team[i], team[j]];
        if ((hasF(x, a) && hasF(y, b)) || (hasF(x, b) && hasF(y, a))) ex.push([x, y].sort().join(' + '));
      }
    }
    return { yes: ex.length > 0, examples: ex };
  }
  if (family === 'next') {
    const ls = team.filter(n => hasF(n, a));
    if (!ls.some(l => team.some(r => r !== l && hasF(r, b)))) return null;
    const ex = [];
    for (let i = 0; i + 1 < team.length; i++) if (hasF(team[i], a) && hasF(team[i + 1], b)) ex.push(`${team[i]} then ${team[i + 1]}`);
    return { yes: ex.length > 0, examples: ex };
  }
  if (family === 'spot') {
    if (team.length !== 3 || !team.some(n => hasF(n, a))) return null;
    const at = team[SPOT_INDEX[b]];
    return hasF(at, a) ? { yes: true, examples: [at] } : { yes: false, examples: [] };
  }
  // vs
  const level = list => {
    if (list.length !== 3) return null;
    return ctx.teamLevelOf(list);
  };
  const sideHas = (list, k) => (isTeamLevel(k) ? level(list) === k : list.some(n => hasF(n, k)));
  if (!sideHas(team, a)) return null;
  if (!sideHas(other, b)) return { yes: false, examples: [] };
  const mine = isTeamLevel(a) ? [] : team.filter(n => hasF(n, a));
  const theirs = isTeamLevel(b) ? [] : other.filter(n => hasF(n, b));
  let ex = [];
  if (mine.length && theirs.length) for (const m of mine) for (const t of theirs) ex.push(`${m} v ${t}`);
  else if (mine.length) ex = mine;
  else ex = theirs.map(t => `v ${t}`);
  return { yes: true, examples: ex };
}

// Team health level as 'teamHealthLow|Mid|High' (the same thirds as teamScore.js), for vs: terms
function withLevels(ctx) {
  const healthOf = n => (ctx.cards && ctx.cards[n] ? Number(ctx.cards[n].health) || 0 : 0);
  const hp = Object.keys(ctx.cards || {}).map(healthOf);
  const totals = [];
  for (let i = 0; i < hp.length; i++) for (let j = i + 1; j < hp.length; j++) for (let k = j + 1; k < hp.length; k++) totals.push(hp[i] + hp[j] + hp[k]);
  totals.sort((x, y) => x - y);
  const third = Math.ceil(totals.length / 3);
  const [low, high] = totals.length ? [totals[third - 1], totals[totals.length - third]] : [0, 0];
  return {
    ...ctx,
    teamLevelOf: list => {
      const t = list.reduce((s, n) => s + healthOf(n), 0);
      return t <= low ? 'teamHealthLow' : t > high ? 'teamHealthHigh' : 'teamHealthMid';
    }
  };
}

const learnedSomething = learnOut => !!(learnOut && learnOut.holdout && learnOut.holdout.full < learnOut.holdout.heroOnly);

// combosPage(learnOut, records, scorer, { maxRows }) -> { rows, checklist, holdout, picked, learned, games,
// resamples, candidates }. rows: [{ key, sentence, withRate, withoutRate, games, withoutGames, examples, good }];
// empty when the learner found nothing beyond single heroes. candidates: how many lines had a range that leaves out
// zero; looked: how many combo and counter lines were checked (a vs: mirror pair counted once).
function combosPage(learnOut, records, scorer, { maxRows = MAX_ROWS } = {}) {
  const ctx = withLevels(makeContext(scorer));
  const learned = learnedSomething(learnOut);
  const terms = (learnOut && learnOut.terms) || {};
  // vs:XxY and vs:YxX are the same counter seen from the two sides: in every game one is exactly minus the other
  // (teamScore.js), so the fit splits it between them and a game feels their difference. They become one line, in
  // the direction that helps, at the strength of the difference.
  const effective = key => {
    const term = parseTerm(key);
    const w = terms[key].weight;
    if (!term || term.family !== 'vs') return w;
    const mirror = terms[`vs:${term.b}x${term.a}`];
    return mirror && term.a !== term.b ? w - mirror.weight : w;
  };
  const picked = Object.keys(terms)
    .map(key => ({ key, term: parseTerm(key), t: terms[key], weight: effective(key) }))
    .filter(({ term, t }) => term && FAMILIES.includes(term.family) && (t.low > 0 || t.high < 0))
    .filter(({ key, term, weight }) => {
      if (term.family !== 'vs' || !terms[`vs:${term.b}x${term.a}`]) return true;
      const mirrorKey = `vs:${term.b}x${term.a}`;
      return weight > 0 || (weight === 0 && key < mirrorKey);
    });
  const strength = ({ t, weight }) => Math.abs(weight) * (Number.isFinite(t.size) && t.size > 0 ? t.size : 1);
  picked.sort((x, y) => strength(y) - strength(x) || (x.key < y.key ? -1 : 1));
  const shown = learned ? picked.slice(0, maxRows) : [];

  const cells = shown.map(() => ({ tally: unitTally(), games: { with: 0, without: 0 }, seen: new Map() }));
  if (shown.length) {
    for (const r of records) {
      if (!isFinished(r) || !r.teams) continue;
      const pairKey = pairKeyOf(r);
      [0, 1].forEach(side => {
        const team = r.teams[side] || [];
        const other = r.teams[1 - side] || [];
        const score = scoreOf(r, side);
        shown.forEach(({ term }, i) => {
          const j = judge(term, team, other, ctx);
          if (!j) return;
          const cell = cells[i];
          const key = j.yes ? 'with' : 'without';
          cell.tally.add(key, pairKey, score);
          cell.games[key]++;
          for (const e of new Set(j.examples)) cell.seen.set(e, (cell.seen.get(e) || 0) + 1);
        });
      });
    }
  }
  const rows = shown.map(({ key, term, weight }, i) => {
    const cell = cells[i];
    const w = rateOf(cell.tally.units('with'));
    const wo = rateOf(cell.tally.units('without'));
    return {
      key, sentence: sentenceOf(term), good: weight > 0,
      withRate: w.winRate, withoutRate: wo.winRate, games: cell.games.with, withoutGames: cell.games.without,
      examples: [...cell.seen.entries()].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).slice(0, EXAMPLES).map(e => e[0])
    };
  });
  return {
    rows,
    checklist: checkItems(records, scorer),
    holdout: (learnOut && learnOut.holdout) || null,
    picked: (learnOut && learnOut.picked) || null,
    learned,
    games: (learnOut && learnOut.games) || 0,
    resamples: (learnOut && learnOut.resamples) || 0,
    candidates: picked.length,
    looked: Object.keys(terms).filter(key => {
      const term = parseTerm(key);
      if (!term || !FAMILIES.includes(term.family)) return false;
      return term.family !== 'vs' || !terms[`vs:${term.b}x${term.a}`] || key < `vs:${term.b}x${term.a}`;
    }).length
  };
}

module.exports = { MAX_ROWS, combosPage, sentenceOf, parseTerm, heroPhrase };
