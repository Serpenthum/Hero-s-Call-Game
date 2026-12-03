// Balance report (Node allowed), spec "Balance report". Run from backend/:
//   node bot/report.js [dir]      regenerates dir/report.json and dir/report.html from dir/results.jsonl as it
//                                 stands (default dir bot/out/report). bot/tables.json is rewritten too, but only
//                                 from a report run's games in the default folder bot/out/report.
//
// Maths (spec "Margins"): only `status: 'done'` games count towards a rate. Games 2k and 2k+1 (one pairNo) share
// their teams, so a pair is one unit: the mean of its finished games' scores (win 1, tie 0.5, loss 0) from the
// view being measured; a pair with no finished game is dropped. Unfinished (200-turn) and error games are left
// out of every rate but counted and shown.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const heroData = require('../heros.json');
const { herosHash } = require('./learn');

const CAVEAT = "This shows how THIS BOT plays. A strong human may find different answers. The bot's quick play undervalues heroes that need careful play (heals, Taunt timing, specials).";
const FULL_RUN_GAMES = 10000; // fewer games than this is a short run
// A hero pair needs this many finished games to be listed strongest / weakest (was 150, which 10,000 random-team
// games can never reach: the most any pair had in 8,568 games was 98; spec 2026-12-01 item 5)
const PAIR_LIST_MIN_GAMES = 80;
const PAIR_LIST_LENGTH = 10;
const OUT_DIR = path.join(__dirname, 'out');
const TABLES_FILE = path.join(__dirname, 'tables.json');

const { margin, average, isFinished, scoreOf, pairKeyOf, unitTally } = require('./tally');
const {
  NO_ROLE, loadRoles, roleOf, roleSummary, shapeSummary, teammateRoles, fitStrengths, withFairRatings
} = require('./shapes');
const { replayAgreement, skillEdges, luckSummary } = require('./luck');
const { placementSummary, defenderView } = require('./placement');
const { combosPage } = require('./combos');
const { createTeamScorer } = require('./teamScore');

// A hero's base Defense from heros.json (0 when unknown)
const defenseOf = name => {
  const data = heroData.find(h => h.name === name);
  return data && Number.isFinite(Number(data.Defense)) ? Number(data.Defense) : 0;
};

// readResults(file) -> Record[]; blank lines and lines that don't parse (a half-written last line) are skipped
function readResults(file) {
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (record && typeof record === 'object') out.push(record);
    } catch (err) { /* half-written line */ }
  }
  return out;
}

const nameKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

function specialNameOf(hero) {
  const data = heroData.find(h => h.name === hero);
  const list = !data ? [] : Array.isArray(data.Special) ? data.Special : data.Special ? [data.Special] : [];
  return list.length ? list[0].name : null;
}

function abilityNamesOf(hero) {
  const data = heroData.find(h => h.name === hero);
  return data && Array.isArray(data.Ability) ? data.Ability.map(a => a.name) : [];
}

// summarize(records, { sanity, codeVersion, date, runMeta, roles, draftcheck, luck }) -> Report (shape: task 7
// brief, plus roles / shapes / teammates / fit / missingRoles (team shapes) and luck). roles: { hero: role } from
// bot/roles.json (a hero not in it has the role 'none'; null or {} when the file is missing). draftcheck:
// bot/out/draftcheck.json or null. luck: { records, meta } of the luck run, or null when it has not been run.
// `sanity` is the stamp
// bot/out/sanity-stamp.json or null. `runMeta` is the run's meta.json ({ run, seed, games }) or null: it gives
// meta.seed (else worked out from the first record) and meta.runGames, the games the run plays (null if unknown),
// which the replay hint needs.
// Each hero also gets `unfinished` and `errors`: the unfinished (200-turn) and error games with that hero on
// either team (an error before the teams were set names no hero, so it is in no hero's count).
function summarize(records, {
  sanity = null, codeVersion = null, date = new Date().toISOString(), runMeta = null, roles = null, draftcheck = null, luck = null
} = {}) {
  const finished = records.filter(isFinished);
  const unfinished = records.filter(r => r.status === 'unfinished');
  const errored = records.filter(r => r.status === 'error');
  const logged = finished.filter(r => r.log);

  const heroUnits = unitTally();
  const pairUnits = unitTally();
  const firstUnits = unitTally();
  const heroGames = {}; // finished team-sides per hero
  const heroLogged = {}; // finished logged team-sides per hero
  const pairCounts = {}; // 'A|B' (sorted) -> { games, wins }
  const vs = {}; // 'A|B' (A's team against B's) -> { games, wins }
  const abilityUses = {}; // hero -> { ability -> uses }
  const specialUses = {}; // hero -> activations
  const abilityRows = {}; // 'Hero|Ability' -> { hit, miss }
  const fires = {}; // hero -> reaction-special fires in logged games (log key 'Hero|Special', any special name)

  for (const r of finished) {
    const pairKey = pairKeyOf(r);
    [0, 1].forEach(side => {
      const team = (r.teams && r.teams[side]) || [];
      const enemies = (r.teams && r.teams[1 - side]) || [];
      const score = scoreOf(r, side);
      team.forEach((hero, i) => {
        heroUnits.add(hero, pairKey, score);
        heroGames[hero] = (heroGames[hero] || 0) + 1;
        if (r.log) heroLogged[hero] = (heroLogged[hero] || 0) + 1;
        team.slice(i + 1).forEach(other => {
          const key = nameKey(hero, other);
          pairUnits.add(key, pairKey, score);
          const cell = pairCounts[key] || (pairCounts[key] = { games: 0, wins: 0 });
          cell.games++;
          cell.wins += score;
        });
        enemies.forEach(enemy => {
          const key = `${hero}|${enemy}`;
          const cell = vs[key] || (vs[key] = { games: 0, wins: 0 });
          cell.games++;
          cell.wins += score;
        });
      });
      // Moves are counted under the hero that made them, which may be an enemy hero stolen by Hacker
      for (const [hero, row] of Object.entries((r.moves && r.moves[side]) || {})) {
        const uses = abilityUses[hero] || (abilityUses[hero] = {});
        for (const [ability, n] of Object.entries((row && row.abilities) || {})) uses[ability] = (uses[ability] || 0) + n;
        specialUses[hero] = (specialUses[hero] || 0) + ((row && row.special) || 0);
      }
    });
    if (r.firstSide === 0 || r.firstSide === 1) firstUnits.add('first', pairKey, scoreOf(r, r.firstSide));
    if (r.log) {
      for (const [key, cell] of Object.entries(r.log.abilityRows || {})) {
        const sum = abilityRows[key] || (abilityRows[key] = { hit: 0, miss: 0 });
        sum.hit += (cell && cell.hit) || 0;
        sum.miss += (cell && cell.miss) || 0;
      }
      for (const [key, n] of Object.entries(r.log.reactions || {})) {
        const hero = key.split('|')[0];
        fires[hero] = (fires[hero] || 0) + n;
      }
    }
  }

  // Unfinished and error games per hero (either team), once per game
  const leftOutCounts = (list) => {
    const out = {};
    for (const r of list) {
      for (const hero of new Set((r.teams || []).flat().filter(Boolean))) out[hero] = (out[hero] || 0) + 1;
    }
    return out;
  };
  const heroUnfinished = leftOutCounts(unfinished);
  const heroErrors = leftOutCounts(errored);

  const rawHeroes = heroUnits.things().map(name => {
    const units = heroUnits.units(name);
    const winRate = average(units);
    const m = margin(units);
    const distance = winRate - 0.5;
    // Under 2 units there is no margin to speak of, so nothing firm is said about the hero
    const withinMargin = units.length < 2 || Math.abs(distance) <= m;
    return {
      name, winRate, margin: m, games: heroGames[name], units: units.length, distance, withinMargin,
      verdict: withinMargin ? 'even, within the margin' : distance > 0 ? 'too strong' : 'too weak',
      unfinished: heroUnfinished[name] || 0, errors: heroErrors[name] || 0
    };
  }).sort((x, y) => y.winRate - x.winRate || x.name.localeCompare(y.name));

  // Team shapes (spec 2026-12-01): the fair rating allows for teammates and opponents; roles from bot/roles.json
  const roleMap = roles || {};
  const fit = fitStrengths(records);
  const heroes = withFairRatings(rawHeroes, fit);
  const missingRoles = heroes.map(h => h.name).filter(name => roleOf(roleMap, name) === NO_ROLE).sort();
  // A luck folder that exists gives a run even with no usable game (summary null): the page then says so
  const luckRun = luck && Array.isArray(luck.records)
    ? { meta: luck.meta || null, saved: luck.records.length, summary: luckSummary(luck.records, fit) }
    : null;

  const allPairs = pairUnits.things().map(key => {
    const [a, b] = key.split('|');
    const units = pairUnits.units(key);
    return { a, b, winRate: average(units), margin: margin(units), games: pairCounts[key].games, wins: pairCounts[key].wins };
  }).sort((x, y) => y.winRate - x.winRate || x.a.localeCompare(y.a) || x.b.localeCompare(y.b));
  const listed = allPairs.filter(p => p.games >= PAIR_LIST_MIN_GAMES);

  const firstList = firstUnits.units('first');

  // One ability row per ability the hero has (heros.json) or used; one special row per hero
  const abilities = [];
  const specials = [];
  for (const hero of heroes.map(h => h.name).sort()) {
    const uses = abilityUses[hero] || {};
    for (const ability of [...new Set([...abilityNamesOf(hero), ...Object.keys(uses)])]) {
      const rows = abilityRows[`${hero}|${ability}`];
      const tried = rows ? rows.hit + rows.miss : 0;
      abilities.push({
        hero, ability, usesPerGame: (uses[ability] || 0) / heroGames[hero],
        hitRate: tried > 0 ? rows.hit / tried : null
      });
    }
    const special = specialNameOf(hero);
    specials.push({
      hero, special, activatedPerGame: (specialUses[hero] || 0) / heroGames[hero],
      firedPerGame: heroLogged[hero] ? (fires[hero] || 0) / heroLogged[hero] : null
    });
  }

  const first = records[0];
  const runSeed = runMeta && Number.isFinite(runMeta.seed) ? runMeta.seed : null;
  const meta = {
    date, codeVersion,
    run: first ? first.run : runMeta && runMeta.run ? runMeta.run : null,
    seed: runSeed !== null ? runSeed
      : first && Number.isFinite(first.seed) && Number.isFinite(first.gameNo) ? (first.seed - first.gameNo) >>> 0 : null,
    runGames: runMeta && Number.isInteger(runMeta.games) ? runMeta.games : null,
    // a judge run's dial (arena.js --bot judge writes it into meta.json), for the replay hint; absent otherwise
    ...(runMeta && runMeta.dial ? { dial: runMeta.dial } : {}),
    games: records.length, finished: finished.length, unfinished: unfinished.length, errors: errored.length,
    loggedGames: logged.length,
    sanity: sanity ? { codeVersion: sanity.codeVersion, date: sanity.date, results: sanity.results || [] } : null,
    caveat: CAVEAT,
    shortRun: records.length < FULL_RUN_GAMES
      ? { games: records.length, heroMargin: average(heroes.map(h => h.margin)) }
      : null
  };

  return {
    meta,
    firstPlayer: { winRate: average(firstList), margin: margin(firstList), units: firstList.length },
    length: {
      avgTurns: average(finished.map(r => r.turns || 0)),
      unfinished: unfinished.length,
      unfinishedRate: records.length ? unfinished.length / records.length : 0
    },
    errors: errored.map(r => ({ gameNo: r.gameNo, seed: r.seed, message: r.error ? r.error.message : 'unknown error' })),
    heroes,
    pairs: {
      // Above and below 50% only, so no pair is in both lists
      strongest: listed.filter(p => p.winRate > 0.5).slice(0, PAIR_LIST_LENGTH),
      weakest: listed.filter(p => p.winRate < 0.5).reverse().slice(0, PAIR_LIST_LENGTH),
      all: allPairs
    },
    vs,
    abilities,
    specials,
    roles: roleSummary(records, roleMap),
    shapes: shapeSummary(records, roleMap),
    teammates: teammateRoles(records, roleMap),
    placement: { ...placementSummary(records), defender: defenderView(records, defenseOf) },
    fit,
    missingRoles,
    luck: { replay: replayAgreement(records), skillEdges: skillEdges(sanity, draftcheck), run: luckRun }
  };
}

// tablesFrom(report) -> Tables for the brain's draft, keys in name order; `games` = finished games behind the rates
function tablesFrom(report) {
  const heroes = {};
  report.heroes.slice().sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
    .forEach(h => { heroes[h.name] = { winRate: h.winRate, games: h.games }; });
  const pairs = {};
  report.pairs.all.map(p => ({ key: nameKey(p.a, p.b), p }))
    .sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0))
    .forEach(({ key, p }) => { pairs[key] = { winRate: p.winRate, games: p.games }; });
  return { codeVersion: report.meta.codeVersion, date: report.meta.date, games: report.meta.finished, heroes, pairs };
}

// ---- HTML ----

const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); // attributes are always double-quoted
const pct = x => `${(x * 100).toFixed(1)}%`;
const pts = x => `±${(x * 100).toFixed(1)}`;
const signed = x => {
  const v = Math.abs(x * 100).toFixed(1);
  if (v === '0.0') return '0.0';
  return x > 0 ? `+${v}` : `−${v}`;
};
const count = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const perGame = x => x.toFixed(2);
function niceDate(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return esc(iso || 'unknown date');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
}

const CSS = `
:root { color-scheme: light dark; --bg: #fbfaf7; --text: #1d1d1f; --muted: #66676b; --line: #e2e0da; --card: #ffffff;
  --strong: #c2410c; --strong-bg: #fde7d9; --weak: #1d4ed8; --weak-bg: #dde7fb; --even: #4b5563; --even-bg: #ececea;
  --track: #efede8; --warn-bg: #fff4d6; --warn-line: #e9c46a; --ok: #15803d; --bad: #b91c1c; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #17181b; --text: #ececee; --muted: #a0a2a8; --line: #33353a; --card: #1f2125;
    --strong: #fb923c; --strong-bg: #3b2416; --weak: #7aa2ff; --weak-bg: #1b2540; --even: #b8bcc4; --even-bg: #2b2d31;
    --track: #2a2c30; --warn-bg: #352c12; --warn-line: #8a6d1c; --ok: #4ade80; --bad: #f87171; }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 980px; margin: 0 auto; padding: 20px 16px 48px; }
h1 { font-size: 1.6rem; margin: 0 0 4px; line-height: 1.2; }
h2 { font-size: 1.05rem; text-transform: uppercase; letter-spacing: .04em; margin: 32px 0 8px; }
h3 { font-size: .95rem; margin: 0 0 6px; }
p { margin: 6px 0; }
code { font-size: .9em; overflow-wrap: anywhere; }
.meta { color: var(--muted); }
.caveat { background: var(--warn-bg); border-left: 4px solid var(--warn-line); padding: 10px 12px; border-radius: 6px; margin: 12px 0; }
.note { color: var(--muted); font-size: .9rem; }
.ok { color: var(--ok); }
.bad { color: var(--bad); }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; margin: 16px 0; }
.stat { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
.stat b { display: block; font-size: 1.35rem; font-variant-numeric: tabular-nums; }
.stat small { font-size: .8rem; font-weight: 400; color: var(--muted); }
.stat span { color: var(--muted); font-size: .85rem; }
.scroll { max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; border: 1px solid var(--line); border-radius: 8px; background: var(--card); }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
th, td { padding: 6px 10px; text-align: left; border-bottom: 1px solid var(--line); white-space: nowrap; vertical-align: middle; }
th { font-size: .8rem; color: var(--muted); font-weight: 600; }
tbody tr:last-child td { border-bottom: 0; }
.num { text-align: right; }
td.msg { white-space: normal; min-width: 240px; }
.bar { position: relative; width: 160px; height: 14px; background: var(--track); border-radius: 3px; }
.bar::after { content: ""; position: absolute; left: 50%; top: -2px; bottom: -2px; width: 1px; background: var(--muted); }
.fill { position: absolute; top: 0; bottom: 0; }
.fill.up { left: 50%; background: var(--strong); border-radius: 0 3px 3px 0; }
.fill.down { right: 50%; background: var(--weak); border-radius: 3px 0 0 3px; }
.fill.even { opacity: .4; }
.flag { display: inline-block; margin-left: 4px; padding: 0 6px; border-radius: 8px; font-size: .75rem; background: var(--warn-bg); border: 1px solid var(--warn-line); }
.verdict { display: inline-block; padding: 1px 8px; border-radius: 10px; font-size: .85rem; }
.v-strong { background: var(--strong-bg); color: var(--strong); }
.v-weak { background: var(--weak-bg); color: var(--weak); }
.v-even { background: var(--even-bg); color: var(--even); }
.split { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 16px; }
.split > div { min-width: 0; }
`;

function sanityLine(meta) {
  const s = meta.sanity;
  if (!s) return '<p>No sanity run was found, so nothing yet shows that this bot plays better than random moves.</p>';
  const results = s.results || [];
  const passed = results.length > 0 && results.every(r => r.passed);
  // self (the bot against itself) passes when 50% lies within seat 0's margin, not when it reaches 50%
  // 'full' (the judge bot v FULL, sanity --bot judge only) passes when win rate less its margin is above the mark
  const need = r => (r.match === 'self' ? '50% must lie within the margin'
    : r.match === 'full' ? `win rate less its margin must be above ${pct(r.passMark)}` : `needs ${pct(r.passMark)}`);
  const parts = results.map(r => `${esc(r.match)} ${pct(r.winRate)} ${pts(r.margin)} (${need(r)}, ${count(r.games)} games)`);
  const head = passed ? '<b class="ok">Sanity run passed</b>' : '<b class="bad">Sanity run did not pass</b>';
  let line = `<p>${head} (${niceDate(s.date)}, code ${esc(s.codeVersion)})${parts.length ? ': ' + parts.join('; ') : ''}.</p>`;
  if (meta.codeVersion && s.codeVersion && s.codeVersion !== meta.codeVersion) {
    line += `<p class="note">The sanity run was on different code (${esc(s.codeVersion)}) from this report (${esc(meta.codeVersion)}).</p>`;
  }
  return line;
}

// The best-spot cells of one hero: "Middle 33.0% (1,234)", flagged when position matters, and how often the bot
// put the hero there. No place with enough games: "few games" and a dash.
function spotCells(place) {
  const row = place && place.best ? place.spots.find(s => s.spot === place.best) : null;
  if (!row) return place ? '<td>few games</td><td class="num">—</td>' : '<td>—</td><td class="num">—</td>';
  const name = row.spot[0].toUpperCase() + row.spot.slice(1);
  return `<td>${name} ${pct(row.winRate)} (${count(row.games)})${place.matters ? ' <span class="flag">position matters</span>' : ''}</td>`
    + `<td class="num">${pct(place.bestShare)}</td>`;
}

function heroesTable(heroes, placement = null) {
  if (!heroes.length) return '<p>No finished games yet.</p>';
  const places = (placement && placement.heroes) || {};
  const scale = Math.max(0.1, ...heroes.map(h => Math.abs(h.distance))); // half the bar stands for this distance
  const rows = heroes.map(h => {
    const width = Math.min(50, (Math.abs(h.distance) / scale) * 50).toFixed(1);
    const dir = h.distance >= 0 ? 'up' : 'down';
    const cls = h.verdict === 'too strong' ? 'v-strong' : h.verdict === 'too weak' ? 'v-weak' : 'v-even';
    const fair = h.fair === null || h.fair === undefined ? '—'
      : `${pct(h.fair)}${h.fairFlag ? ' <span class="flag">differs</span>' : ''}`;
    return `<tr><td>${esc(h.name)}</td><td class="num">${pct(h.winRate)}</td><td class="num">${pts(h.margin)}</td>`
      + `<td class="num">${fair}</td><td class="num">${signed(h.distance)}</td>`
      + `<td><div class="bar"><div class="fill ${dir}${h.withinMargin ? ' even' : ''}" style="width:${width}%"></div></div></td>`
      + `<td><span class="verdict ${cls}">${esc(h.verdict)}</span></td><td class="num">${count(h.games)}</td>`
      + spotCells(places[h.name])
      + `<td class="num">${h.unfinished ? count(h.unfinished) : '—'}</td><td class="num">${h.errors ? count(h.errors) : '—'}</td></tr>`;
  }).join('\n');
  return `<div class="scroll"><table>
<thead><tr><th>Hero</th><th class="num">Win rate</th><th class="num">Margin</th><th class="num">Fair rating</th><th class="num">From 50%</th><th>Weaker ← → stronger</th><th>Verdict</th><th class="num">Games</th><th>Best spot</th><th class="num">Bot put it there</th><th class="num">Unfinished</th><th class="num">Errors</th></tr></thead>
<tbody>
${rows}
</tbody></table></div>
<p class="note">Fair rating is the hero’s chance to win with average teammates against an average team. It allows for the teammates and opponents the hero happened to get. Its margin is about the same as the win rate’s. “Differs” marks a hero whose fair rating would get a different verdict from its win rate; the verdict shown is the win rate’s.</p>
<p class="note">Unfinished and Errors count the games with this hero that hit 200 turns or broke. Those games are left out of the win rate, so a hero with many of them may look stronger or weaker than it is.</p>`;
}

// A plain warning when the fair-rating fit did not settle (shapes.js fitStrengths: converged false)
function fitWarning(fit) {
  if (!fit || fit.converged !== false) return '';
  return `<p class="caveat">The fair ratings below did not settle: they were still changing after ${count(fit.steps)} round${fit.steps === 1 ? '' : 's'} of working out. Read the fair rating column as rough.</p>\n`;
}

// Best placement (no new games): how to read the best spot, the heroes where position matters with their three
// rates, and Dual Defender with the ally on its right
function placementSection(placement) {
  if (!placement || !placement.heroes || !Object.keys(placement.heroes).length) return '';
  const min = count(placement.minGames);
  const parts = [];
  parts.push(`<p class="note">Best spot is the place in the team (left, middle or right) where the hero won most often, among the places with ${min} or more games; “Bot put it there” is how often the bot chose that place; “few games” means no place has ${min} games yet. Picking the best of three spots flatters every hero a little, so read it as “where it belongs”, not as a new overall win rate. “Position matters” means the best and worst places are clearly apart: their win rates differ by more than their two margins added together, with ${min} or more games in each.</p>`);
  const matters = Object.keys(placement.heroes).sort().filter(hero => placement.heroes[hero].matters);
  if (matters.length) {
    const cell = s => `<td class="num">${s.games ? `${pct(s.winRate)} ${pts(s.margin)}` : '—'}</td><td class="num">${count(s.games)}</td>`;
    parts.push(`<h3>Heroes where position matters</h3><div class="scroll"><table>
<thead><tr><th>Hero</th><th class="num">Left</th><th class="num">Games</th><th class="num">Middle</th><th class="num">Games</th><th class="num">Right</th><th class="num">Games</th></tr></thead>
<tbody>
${matters.map(hero => `<tr><td>${esc(hero)}</td>${placement.heroes[hero].spots.map(cell).join('')}</tr>`).join('\n')}
</tbody></table></div>`);
  } else {
    parts.push('<p class="note">No hero’s best and worst places are clearly apart yet.</p>');
  }
  parts.push('<p class="note">Every hero’s win rate in each place is in report.json (“placement”).</p>');
  const d = placement.defender;
  if (d) {
    // Same rule as "position matters": the difference must beat the two margins added together
    const points = Math.abs(d.gap * 100).toFixed(1);
    const which = d.gap >= 0 ? 'better' : 'worse';
    const verdict = Math.abs(d.gap) > d.gapMargin
      ? `That is a difference of ${points} points (${which} with the lower-Defense ally on its right), more than the two margins added together (${pts(d.gapMargin)}), so it is clear.`
      : `That is a difference of ${points} points (${which} with the lower-Defense ally on its right), within the two margins added together (${pts(d.gapMargin)}), so it may be chance.`;
    const end = d.rightEnd.games
      ? ` (of those, at the right end with no one to lend to: ${pct(d.rightEnd.winRate)} of ${count(d.rightEnd.games)})`
      : '';
    parts.push(`<h3>${esc(d.hero)} and the ally on its right</h3><p class="note">${esc(d.hero)} lends its Defense to the ally on its right. With its lower-Defense ally on its right, its team won ${pct(d.on.winRate)} ${pts(d.on.margin)} of ${count(d.on.games)} games${d.tiedGames ? ` (in ${count(d.tiedGames)} of them both allies had the same Defense, so either one counts)` : ''}; otherwise ${pct(d.off.winRate)} ${pts(d.off.margin)} of ${count(d.off.games)} games${end}. The bot put the lower-Defense ally on its right in ${pct(d.onShare)} of games. ${verdict}</p>`);
  }
  return parts.join('\n');
}

function pairsTable(title, list, empty) {
  const body = list.length
    ? '<div class="scroll"><table><thead><tr><th>Pair</th><th class="num">Win rate</th><th class="num">Margin</th><th class="num">Games</th></tr></thead><tbody>\n'
      + list.map(p => `<tr><td>${esc(p.a)} + ${esc(p.b)}</td><td class="num">${pct(p.winRate)}</td><td class="num">${pts(p.margin)}</td><td class="num">${count(p.games)}</td></tr>`).join('\n')
      + '\n</tbody></table></div>'
    : `<p class="note">${empty}</p>`;
  return `<div><h3>${title}</h3>${body}</div>`;
}

function movesTable(report) {
  const heroes = [...new Set([...report.abilities.map(a => a.hero), ...report.specials.map(s => s.hero)])].sort();
  if (!heroes.length) return '<p>No finished games yet.</p>';
  const abilityCells = a => (a
    ? `<td>${esc(a.ability)}</td><td class="num">${perGame(a.usesPerGame)}</td><td class="num">${a.hitRate == null ? '—' : pct(a.hitRate)}</td>`
    : '<td>—</td><td class="num">—</td><td class="num">—</td>');
  const rows = heroes.map(hero => {
    const abilities = report.abilities.filter(a => a.hero === hero);
    const special = report.specials.find(s => s.hero === hero) || { special: null, activatedPerGame: 0, firedPerGame: null };
    const n = Math.max(1, abilities.length);
    const specialCells = `<td rowspan="${n}">${esc(special.special || '—')}</td>`
      + `<td class="num" rowspan="${n}">${special.activatedPerGame > 0 ? perGame(special.activatedPerGame) : '—'}</td>`
      + `<td class="num" rowspan="${n}">${special.firedPerGame > 0 ? perGame(special.firedPerGame) : '—'}</td>`;
    return Array.from({ length: n }, (_, i) => (i === 0
      ? `<tr><td rowspan="${n}">${esc(hero)}</td>${abilityCells(abilities[0])}${specialCells}</tr>`
      : `<tr>${abilityCells(abilities[i])}</tr>`)).join('\n');
  }).join('\n');
  return `<div class="scroll"><table>
<thead><tr><th>Hero</th><th>Ability</th><th class="num">Uses per game</th><th class="num">Hit rate</th><th>Special</th><th class="num">Used per game</th><th class="num">Fires per game</th></tr></thead>
<tbody>
${rows}
</tbody></table></div>`;
}

function pairsSection(report) {
  if (!report.pairs.all.some(p => p.games >= PAIR_LIST_MIN_GAMES)) {
    return `<p>No pair has ${PAIR_LIST_MIN_GAMES} games yet. A longer run is needed for pairs.</p>`;
  }
  return `<div class="split">
${pairsTable(`Strongest pairs (${PAIR_LIST_MIN_GAMES}+ games)`, report.pairs.strongest, 'No pair with enough games won more than 50%.')}
${pairsTable(`Weakest pairs (${PAIR_LIST_MIN_GAMES}+ games)`, report.pairs.weakest, 'No pair with enough games won less than 50%.')}
</div>`;
}

const verdictChip = (verdict) => {
  const cls = verdict === 'too strong' ? 'v-strong' : verdict === 'too weak' ? 'v-weak' : 'v-even';
  return `<span class="verdict ${cls}">${esc(verdict)}</span>`;
};

function rateTable(firstHeader, rows, countHeader) {
  return `<div class="scroll"><table>
<thead><tr><th>${firstHeader}</th><th class="num">Win rate</th><th class="num">Margin</th><th>Verdict</th><th class="num">${countHeader}</th></tr></thead>
<tbody>
${rows.map(r => `<tr><td>${esc(r.label)}</td><td class="num">${pct(r.winRate)}</td><td class="num">${pts(r.margin)}</td><td>${verdictChip(r.verdict)}</td><td class="num">${count(r.games)}</td></tr>`).join('\n')}
</tbody></table></div>`;
}

// A hero's best or worst teammate role: "Tank +4.2 (clear)"; a dash when no role had enough games
const teammateCell = cell => (cell
  ? `${esc(cell.role)} ${signed(cell.gap)}${cell.outside ? ' <span class="flag">clear</span>' : ''}`
  : '—');

// Team shapes section (spec 2026-12-01 items 1-3; the fair rating, item 4, is in the hero table)
function shapesSection(report) {
  if (!report.roles || !report.shapes || !report.teammates) return '<p>No team shapes in this report.</p>';
  const parts = [];
  parts.push('<p class="note">With random teams the win rate in the hero table already averages over every kind of team, so the fair rating and the win rate are close. The tables below are where team effects show.</p>');
  if (report.missingRoles && report.missingRoles.length) {
    parts.push(`<p class="caveat">These heroes have no role in <code>backend/bot/roles.json</code>, so they are counted under role “none”: ${report.missingRoles.map(esc).join(', ')}.</p>`);
  }
  parts.push('<h3>Roles</h3><p class="note">Each role’s win rate counts every game of every hero in that role.</p>');
  parts.push(report.roles.length ? rateTable('Role', report.roles.map(r => ({ ...r, label: r.role })), 'Hero-games') : '<p>No finished games yet.</p>');

  const sh = report.shapes;
  parts.push(`<h3>Team shapes</h3><p class="note">A team’s shape is its three roles, in any order. Only shapes with ${count(sh.minGames)} or more team-games are shown.</p>`);
  parts.push(sh.shown.length ? rateTable('Shape', sh.shown.map(r => ({ ...r, label: r.shape })), 'Team-games')
    : `<p>No shape has ${count(sh.minGames)} team-games yet.</p>`);
  const left = [];
  if (sh.tooFew) left.push(`${count(sh.tooFew)} shape${sh.tooFew === 1 ? '' : 's'} had too few games to show`);
  if (sh.unseen) left.push(`${count(sh.unseen)} of the 56 possible shapes never came up`);
  if (left.length) parts.push(`<p class="note">${left.join('; ')}.</p>`);

  const tm = report.teammates;
  parts.push(`<h3>Heroes and their teammates</h3><p class="note">For each hero: the teammate role it does best with and worst with. The number is the change in its win rate, in points, between games with at least one teammate of that role and games with none. “Clear” means the change is bigger than its margin. A role is only compared when both kinds of game have ${count(tm.minGames)} or more games.</p>`);
  const rows = tm.perHero.map(h => `<tr><td>${esc(h.hero)}</td><td>${teammateCell(h.best)}</td><td>${teammateCell(h.worst)}</td></tr>`).join('\n');
  parts.push(rows ? `<div class="scroll"><table>
<thead><tr><th>Hero</th><th>Best with</th><th>Worst with</th></tr></thead>
<tbody>
${rows}
</tbody></table></div>
<p class="note">The full grid, every hero against every role, is in report.json (“teammates”).</p>` : '<p>No finished games yet.</p>');
  return parts.join('\n');
}

const checkChip = verdict => {
  const cls = verdict === 'found' ? 'v-strong' : verdict === 'not found' ? 'v-weak' : 'v-even';
  return `<span class="verdict ${cls}">${esc(verdict)}</span>`;
};

// Combos and counters (bot v2 plan, Task 10): only when the learner's file (bot/out/learn.json) is beside the run.
// Plain words only: the page is read by someone who does not program.
function combosSection(report) {
  const c = report.combos;
  const parts = [];
  const finished = report.meta.finished;
  if (c.games && c.games !== finished) {
    parts.push(`<p class="caveat">These combos were worked out from ${count(c.games)} games; this report now has ${count(finished)}. Run <code>node bot/learn.js</code> again to bring them up to date.</p>`);
  }
  if (!c.learned) {
    parts.push(`<p>Knowing which heroes play together and against whom did not pick winners any better than knowing each hero’s own strength, so no combos or counters are listed from these ${count(c.games)} games.</p>`);
  } else {
    parts.push(`<p>Which mixes of heroes win more, or less, than their heroes’ own strength explains, worked out from ${count(c.games)} finished games. ${count(c.looked || 0)} possible combos and counters were looked at. With that many, some would look real by luck alone, so only the ones that stand out clearly from chance are listed: ${count(c.candidates)} did${c.candidates > c.rows.length ? `, and the strongest ${count(c.rows.length)} are shown` : ''}, strongest first. (The games were reshuffled and worked through again ${count(c.resamples || 0)} times to tell.)</p>`);
    if (c.picked) {
      parts.push(`<p class="note">One game in five was kept aside while the rest were used to make these guesses, to check that the guesses hold on games they had not seen. On those games, knowing the combos picked the winner ${pct(c.picked.full)} of the time; knowing each hero’s own strength alone, ${pct(c.picked.heroOnly)}; a coin toss would pick 50%.</p>`);
    }
    parts.push('<p class="note">“Wins with it” and “Wins without it” are plain win rates from the games. They do not allow for how strong the heroes were, so now and then they point the other way from “Helps or hurts”, which does. What “without it” means depends on the kind of line: for two kinds of hero on the same team, every other team; for a hero with another on its right, teams that have both kinds of hero but placed some other way; for a hero at the left end, in the middle or at the right end, teams that have that kind of hero somewhere else; for a hero or team against a kind of enemy, the same hero or team against teams without that kind of enemy. “Games” counts the teams with it.</p>');
    const rows = c.rows.map(r => `<tr><td class="msg">${esc(r.sentence)}</td><td>${r.good ? '<span class="verdict v-strong">helps</span>' : '<span class="verdict v-weak">hurts</span>'}</td>`
      + `<td class="num">${pct(r.withRate)}</td><td class="num">${pct(r.withoutRate)}</td><td class="num">${count(r.games)}</td><td class="msg">${r.examples.map(esc).join('; ') || '—'}</td></tr>`).join('\n');
    parts.push(`<div class="scroll"><table>
<thead><tr><th>Combo or counter</th><th>Helps or hurts</th><th class="num">Wins with it</th><th class="num">Wins without it</th><th class="num">Games</th><th>Seen most with</th></tr></thead>
<tbody>
${rows}
</tbody></table></div>`);
  }
  const list = c.checklist || [];
  if (list.length) {
    parts.push(`<h3>David’s checklist</h3><p class="note">For each line: how the teams with that hero did when the line held, and when it did not. “Found” means the teams with it won clearly more: the difference is bigger than the two margins added together, with ${count(150)} or more games on each side. “Not found” means no clear difference: either the bot does not play it well yet, or it is not as strong as it feels. “Too few games” means one side has fewer than ${count(150)} games.</p>`);
    parts.push(`<div class="scroll"><table>
<thead><tr><th>Line</th><th class="num">Wins with it</th><th class="num">Games</th><th class="num">Wins without it</th><th class="num">Games</th><th>Verdict</th></tr></thead>
<tbody>
${list.map(r => `<tr><td class="msg">${esc(r.label)}</td><td class="num">${r.withGames ? `${pct(r.withRate)} ${pts(r.withMargin)}` : '—'}</td><td class="num">${count(r.withGames)}</td><td class="num">${r.withoutGames ? `${pct(r.withoutRate)} ${pts(r.withoutMargin)}` : '—'}</td><td class="num">${count(r.withoutGames)}</td><td>${checkChip(r.verdict)}</td></tr>`).join('\n')}
</tbody></table></div>`);
  }
  return parts.join('\n');
}

const LUCK_RUN_HOURS = 'about 1 hour';

// Luck section (spec 2026-12-01 "Luck section")
function luckSection(report) {
  const luck = report.luck;
  if (!luck) return '<p>No luck numbers in this report.</p>';
  const parts = [];
  parts.push('<p class="note">How much do the dice decide? The aim: the better side should win most of the time, not every time.</p>');
  const rp = luck.replay;
  const stats = [];
  if (rp && rp.pairs) {
    stats.push(`<div class="stat"><b>${pct(rp.agreement)} <small>${pts(rp.margin)}</small></b><span>Same team won both games of a pair</span></div>`);
    stats.push(`<div class="stat"><b>about ${pct(rp.favoured)}</b><span>Favoured side wins a typical matchup (rough)</span></div>`);
  }
  stats.push(`<div class="stat"><b>${pct(report.firstPlayer.winRate)} <small>${pts(report.firstPlayer.margin)}</small></b><span>First player wins</span></div>`);
  parts.push(`<div class="stats">${stats.join('\n')}</div>`);
  if (rp && rp.pairs) {
    parts.push(`<p class="note">Each pair is the same two teams played twice, with fresh dice and the other side going first. In ${count(rp.pairs)} pairs the same team won both games ${pct(rp.agreement)} of the time. 50% would mean the dice decide everything; 100% would mean the teams decide everything. From that, the favoured side of a typical matchup wins about ${pct(rp.favoured)} of the time; this is a rough figure.${rp.ties ? ` ${count(rp.ties)} pairs with a tie are left out.` : ''}</p>`);
  }
  if (luck.skillEdges && luck.skillEdges.length) {
    parts.push('<h3>Skill edges measured so far</h3><p class="note">How often better play or better drafting beat weaker play. If luck decided everything, each would be 50%.</p>');
    parts.push(`<div class="scroll"><table><thead><tr><th>What was measured</th><th class="num">Win rate</th><th class="num">Margin</th><th class="num">Games</th><th>Code</th></tr></thead><tbody>
${luck.skillEdges.map(e => `<tr><td>${esc(e.label)}</td><td class="num">${pct(e.winRate)}</td><td class="num">${pts(e.margin || 0)}</td><td class="num">${count(e.games)}</td><td>${esc(e.codeVersion)}</td></tr>`).join('\n')}
</tbody></table></div>`);
  }

  const run = luck.run;
  if (!run) {
    parts.push(`<h3>Misses</h3><p>Misses are not measured yet. From the backend folder run <code>node bot/arena.js luck</code> (1,000 games, ${LUCK_RUN_HOURS}). It saves every roll and rebuilds this page when it ends.</p>`);
    return parts.join('\n');
  }
  // Complete: meta.json gives the run's game count and that many are saved. Without meta.json it can't be told.
  const runGames = run.meta && Number.isInteger(run.meta.games) ? run.meta.games : null;
  const complete = runGames !== null && run.saved >= runGames;
  if (!run.summary && !complete) {
    const sofar = runGames !== null ? `${count(run.saved)} of ${count(runGames)} games saved` : `${count(run.saved)} game${run.saved === 1 ? '' : 's'} saved so far`;
    parts.push(`<h3>Misses</h3><p>The luck run is not finished: ${sofar}, none of them usable yet. Run <code>node bot/arena.js luck</code> again to go on; this page is rebuilt when it ends.</p>`);
    return parts.join('\n');
  }
  if (!run.summary) {
    parts.push(`<h3>Misses</h3><p>The luck run produced no usable games: ${count(run.saved)} game${run.saved === 1 ? ' was' : 's were'} saved, but no finished game has its rolls saved, so nothing about misses can be said. Look at the luck run’s results in <code>backend\\bot\\out\\luck\\</code>, or run <code>node bot/arena.js luck --fresh</code> to play it again.</p>`);
    return parts.join('\n');
  }
  const L = run.summary;
  const meta = run.meta || {};
  parts.push(`<h3>Misses (${count(L.games)} games with every roll saved)</h3>`);
  if (Number.isInteger(meta.games) && run.saved < meta.games) {
    parts.push(`<p class="note">The luck run is not finished: ${count(run.saved)} of ${count(meta.games)} games saved. Run <code>node bot/arena.js luck</code> again to go on.</p>`);
  }
  if (meta.codeVersion && report.meta.codeVersion && meta.codeVersion !== report.meta.codeVersion) {
    parts.push(`<p class="note">These games were played on code ${esc(meta.codeVersion)}; the rest of this report on ${esc(report.meta.codeVersion)}.</p>`);
  }
  parts.push(`<p class="verdict-line"><b>${esc(L.verdict)}</b></p>`);
  const ls = [];
  ls.push(`<div class="stat"><b>${pct(L.missRate)}</b><span>Of to-hit rolls missed (the odds said ${pct(L.expectedMissRate)})</span></div>`);
  ls.push(`<div class="stat"><b>${pct(L.luckier.winRate)} <small>${pts(L.luckier.margin)}</small></b><span>Luckier side won</span></div>`);
  if (L.upsets) {
    ls.push(`<div class="stat"><b>${pct(L.upsets.underdogRate)} <small>${pts(L.upsets.margin)}</small></b><span>Weaker team won</span></div>`);
  }
  parts.push(`<div class="stats">${ls.join('\n')}</div>`);
  parts.push(`<p class="note">A side’s luck is how many more hits it got than the odds said it would. The luckier side is the one with more of that luck. It won ${pct(L.luckier.winRate)} of ${count(L.luckier.games)} games${L.luckier.even ? ` (${count(L.luckier.even)} games with exactly equal luck are left out)` : ''}.</p>`);
  if (L.bands.length) {
    parts.push('<p class="note">The games split into four equal groups, from the smallest luck gap to the biggest. The gap is how many more extra hits the luckier side got.</p>');
    parts.push(`<div class="scroll"><table><thead><tr><th>Luck gap (hits)</th><th class="num">Games</th><th class="num">Luckier side won</th><th class="num">Margin</th></tr></thead><tbody>
${L.bands.map(b => `<tr><td>${b.from.toFixed(1)} to ${b.to.toFixed(1)}</td><td class="num">${count(b.games)}</td><td class="num">${pct(b.winRate)}</td><td class="num">${pts(b.margin)}</td></tr>`).join('\n')}
</tbody></table></div>`);
  }
  if (L.upsets && L.upsets.games) {
    parts.push(`<p class="note">The weaker team is the one with the lower fair ratings added up. It won ${count(L.upsets.underdogWins)} of ${count(L.upsets.games)} games (${pct(L.upsets.underdogRate)}).${L.upsets.luckierShare !== null ? ` In ${pct(L.upsets.luckierShare)} of those wins it was also the luckier side.` : ''}</p>`);
  }
  const d = L.damage;
  if (d.rolls) {
    parts.push(`<p class="note">Damage dice: ${count(d.rolls)} damage rolls came to ${count(Math.round(d.rolled))} damage, against ${count(Math.round(d.expected))} expected. The side with luckier damage dice won ${pct(d.luckier.winRate)} ${pts(d.luckier.margin)} of games.</p>`);
  }
  const ex = L.excluded || {};
  const other = (ex.unknownSide || 0) + (ex.foreign || 0) + (ex.unpaired || 0) + (ex.mismatch || 0);
  const notes = [];
  if (ex.ownTeam) notes.push(`${count(ex.ownTeam)} to-hit rolls at the roller’s own team (Mech’s Self Destruct)`);
  if (other) notes.push(`${count(other)} to-hit rolls that could not be matched to a target or a side`);
  if (ex.critDamage) notes.push(`${count(ex.critDamage)} critical hits’ damage (always the maximum, so no dice were rolled)`);
  if (ex.otherDamage) notes.push(`${count(ex.otherDamage)} damage rolls that could not be given to a side (rolled with advantage, or with no hero behind them)`);
  parts.push(`<p class="note">Left out of the luck numbers: ${notes.length ? notes.join('; ') : 'nothing'}. Only the damage dice of attacks, abilities and counter-attacks are counted, with Arcane Archer’s extra Arcane Arrows dice given to Arcane Archer; specials’ own damage dice are not counted, and neither are healing, Poison and other dice.</p>`);
  parts.push('<p class="note">A hit that Monk’s Deflect then stops still counts as a hit here: the roll was good enough, the Monk took it away afterwards.</p>');
  return parts.join('\n');
}

function errorsTable(report) {
  if (!report.errors.length) return '<p>None. Every game ran without an engine error.</p>';
  const rows = report.errors.map(e => `<tr><td class="num">${esc(e.gameNo)}</td><td class="num">${esc(e.seed)}</td><td class="msg">${esc(e.message)}</td></tr>`).join('\n');
  return `<p class="note">To replay one, from the backend folder (GAME is the game number): <code>${esc(replayHint(report.meta))}</code></p>
<div class="scroll"><table><thead><tr><th class="num">Game</th><th class="num">Seed</th><th>What went wrong</th></tr></thead><tbody>
${rows}
</tbody></table></div>`;
}

// replayHint(meta) -> the command that replays game GAME of the run: run name, base seed, --games for a report run
// (the run's own game count), --only. The same command as arena.js replayCommand. A judge run ('<run>-judge') replays
// as '<run> ... --bot judge --judge <model> --depth <depth>', from meta.dial (the run's meta.json) when it is there.
function replayHint(meta) {
  const named = meta.run || 'RUN';
  const judge = /-judge$/.test(named);
  const run = judge ? named.slice(0, -'-judge'.length) : named;
  const parts = ['node bot/arena.js', run, '--seed', meta.seed === null || meta.seed === undefined ? 'SEED' : meta.seed];
  if (run === 'report' || run === 'luck' || (judge && run === 'habits')) {
    parts.push('--games', meta.runGames === null || meta.runGames === undefined ? 'GAMES' : meta.runGames);
  }
  if (judge) {
    const dial = meta.dial || {};
    parts.push('--bot', 'judge', '--judge', dial.judge || 'MODEL', '--depth', dial.depth || 'DEPTH');
  }
  parts.push('--only', 'GAME');
  return parts.join(' ');
}

// renderHtml(report) -> one self-contained page: inline CSS, no script, no external URL
function renderHtml(report) {
  const { meta, firstPlayer, length } = report;
  const short = meta.shortRun
    ? `<p><b>Short run: ${count(meta.shortRun.games)} games, margins about ${pts(meta.shortRun.heroMargin)} points per hero.</b></p>`
    : '';
  const loggedNote = meta.loggedGames
    ? `Hit rates and fires per game come from the ${count(meta.loggedGames)} finished games played with the full battle log on.`
    : 'No finished game had the full battle log on, so hit rates and fires per game are blank (—).';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hero's Call balance report</title>
<style>${CSS}</style>
</head>
<body>
<main>
<h1>Hero's Call balance report</h1>
<p class="meta">${niceDate(meta.date)} · code ${esc(meta.codeVersion || 'unknown')} · ${count(meta.games)} games (${count(meta.finished)} finished)${meta.run ? ` · run ${esc(meta.run)}` : ''}</p>
<div class="caveat"><p>${esc(meta.caveat)}</p>${short}</div>
${sanityLine(meta)}

<div class="stats">
<div class="stat"><b>${pct(firstPlayer.winRate)} <small>${pts(firstPlayer.margin)}</small></b><span>First player wins</span></div>
<div class="stat"><b>${Math.round(length.avgTurns)} turns</b><span>Average finished game</span></div>
<div class="stat"><b>${pct(length.unfinishedRate)}</b><span>Unfinished (${count(length.unfinished)} hit 200 turns)</span></div>
<div class="stat"><b>${count(report.errors.length)}</b><span>Engine errors</span></div>
</div>
<p class="note">Every hero is meant to be equally strong, so each number is shown as its distance from even (50%). The margin is how far the true number could be from the one shown (95% sure); a hero is “even, within the margin” when 50% lies inside it. Unfinished games and engine errors are left out of every win rate.</p>

<h2>Heroes</h2>
${fitWarning(report.fit)}${heroesTable(report.heroes, report.placement)}
${placementSection(report.placement)}

<h2>Team shapes</h2>
${shapesSection(report)}

${report.combos ? `<h2>Combos and counters</h2>
${combosSection(report)}

` : ''}<h2>Hero pairs on the same team</h2>
${pairsSection(report)}

<h2>Luck</h2>
${luckSection(report)}

<h2>Abilities and specials</h2>
<p class="note">Per game means per game the hero was in. ${loggedNote}</p>
<p class="note">Specials work one of two ways. “Used per game” is for specials the player switches on (Mech’s Self Destruct). “Fires per game” is for specials that go off by themselves (Deflect, Retaliation and the like). A dash means the special never did that in this run.</p>
${movesTable(report)}

<h2>Engine errors</h2>
${errorsTable(report)}
</main>
</body>
</html>
`;
}

// Same stamp as arena.js codeVersion(): short HEAD, plus '-dirty' if git lists a change outside backend/bot/out/.
// Repeated here so that making a report does not load the engine (arena.js also requires this file).
function currentCodeVersion() {
  try {
    const git = cmd => execSync(cmd, { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const head = git('git rev-parse --short HEAD').trim();
    const changed = git('git status --porcelain').split('\n').filter(line => line.trim())
      .flatMap(line => line.slice(3).split(' -> '))
      .map(p => p.trim().replace(/^"|"$/g, ''))
      .filter(p => !p.startsWith('backend/bot/out/'));
    return changed.length > 0 ? `${head}-dirty` : head;
  } catch (err) {
    return 'unknown';
  }
}

const samePath = (a, b) => {
  const [x, y] = [path.resolve(a), path.resolve(b)];
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};

// readJsonOr(file) -> the parsed file, or null when it is missing or unreadable
function readJsonOr(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { return null; }
}

// readLuck(dir) -> { records, meta } of the luck run in dir (records [] when the folder exists but holds no saved
// game yet), or null when there is no such folder
function readLuck(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  const file = path.join(dir, 'results.jsonl');
  const records = fs.existsSync(file) ? readResults(file) : [];
  return { records, meta: readJsonOr(path.join(dir, 'meta.json')) };
}

// writeReport(dir, { codeVersion, date, tablesFile, outRoot, rolesFile, luckDir }) -> { report, tablesFile }. Reads
// dir/results.jsonl, dir/meta.json, and from outRoot (default bot/out) sanity-stamp.json, draftcheck.json and the luck
// run (luckDir, default outRoot/luck), and the roles (rolesFile, default bot/roles.json); all but the results may
// be absent. Writes dir/report.json and dir/report.html. codeVersion defaults to the one in dir/meta.json (the code
// the games were played on), else the current code. The draft tables are written to:
// - opts.tablesFile when it is a path (the report run passes its tables file); nowhere when it is null;
// - when it is left out: bot/tables.json, but only if dir is the default report folder (bot/out/report) and the
//   games are from a report run; otherwise nowhere.
// The tables file is left untouched when only its date would change (so an unchanged run does not show up as a
// change to commit). The returned tablesFile is that file (written or already up to date), or null; tablesChanged
// says whether it was written.
// Combos and counters: when the learner's file (opts.learnFile, default outRoot/learn.json, from bot/learn.js) is
// there and was learned from this same folder, report.combos is added and the page gets that section; otherwise
// the report is exactly as before.
function writeReport(dir, opts = {}) {
  const file = path.join(dir, 'results.jsonl');
  if (!fs.existsSync(file)) throw new Error(`No results yet: ${file} does not exist`);
  const runMeta = readJsonOr(path.join(dir, 'meta.json'));
  const outRoot = opts.outRoot || OUT_DIR;
  const records = readResults(file);
  const report = summarize(records, {
    sanity: readJsonOr(path.join(outRoot, 'sanity-stamp.json')),
    codeVersion: opts.codeVersion || (runMeta && runMeta.codeVersion) || currentCodeVersion(),
    date: opts.date || new Date().toISOString(),
    runMeta,
    roles: loadRoles(opts.rolesFile),
    draftcheck: readJsonOr(path.join(outRoot, 'draftcheck.json')),
    luck: readLuck(opts.luckDir !== undefined ? opts.luckDir : path.join(outRoot, 'luck'))
  });
  // The hero numbers the report was written with (the report's own stamp only; tables.json does not carry it, so
  // its text, and with it the draft runs' hash, stays as it was)
  report.meta.herosHash = herosHash();
  const learnOut = readJsonOr(opts.learnFile || path.join(outRoot, 'learn.json'));
  if (learnOut && typeof learnOut.dir === 'string' && samePath(learnOut.dir, dir)) {
    const scorer = createTeamScorer({ heroes: heroData, roles: loadRoles(opts.rolesFile), model: null });
    report.combos = combosPage(learnOut, records, scorer);
  }
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'report.html'), renderHtml(report));
  let tablesFile = null;
  if (opts.tablesFile !== undefined) tablesFile = opts.tablesFile;
  else if (samePath(dir, path.join(OUT_DIR, 'report')) && report.meta.run === 'report') tablesFile = TABLES_FILE;
  let tablesChanged = false;
  if (tablesFile) {
    const tables = tablesFrom(report);
    const old = readJsonOr(tablesFile);
    // Only the date differs: leave the file as it is
    const sameButDate = !!old && JSON.stringify({ ...old, date: null }) === JSON.stringify({ ...tables, date: null });
    if (!sameButDate) {
      fs.writeFileSync(tablesFile, JSON.stringify(tables, null, 2) + '\n');
      tablesChanged = true;
    }
  }
  return { report, tablesFile, tablesChanged };
}

module.exports = { CAVEAT, margin, readResults, summarize, tablesFrom, renderHtml, writeReport, replayHint, currentCodeVersion };

if (require.main === module) {
  try {
    const dir = path.resolve(process.argv[2] || path.join(OUT_DIR, 'report'));
    const { report, tablesFile, tablesChanged } = writeReport(dir);
    console.log(`Report: ${path.join(dir, 'report.html')} (${report.meta.finished} of ${report.meta.games} games finished)`);
    console.log(tablesFile
      ? (tablesChanged ? `${tablesFile} rewritten.` : `${tablesFile} left as it was (only its date would change).`)
      : 'bot/tables.json was not touched (only the games of a report run in bot/out/report make the draft tables).');
  } catch (err) {
    console.error(err && err.message ? err.message : err);
    process.exitCode = 1;
  }
}

