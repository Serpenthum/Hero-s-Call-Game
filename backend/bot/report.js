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

const CAVEAT = "This shows how THIS BOT plays. A strong human may find different answers. The bot's quick play undervalues heroes that need careful play (heals, Taunt timing, specials).";
const FULL_RUN_GAMES = 10000; // fewer games than this is a short run
const PAIR_LIST_MIN_GAMES = 150; // a hero pair needs this many finished games to be listed strongest / weakest
const PAIR_LIST_LENGTH = 10;
const OUT_DIR = path.join(__dirname, 'out');
const TABLES_FILE = path.join(__dirname, 'tables.json');

// margin(units) -> the 95% margin of the mean of `units` (e.g. pair scores): 1.96 * sample sd / sqrt(n); 0 for n < 2
function margin(units) {
  const n = units.length;
  if (n < 2) return 0;
  const mean = units.reduce((sum, u) => sum + u, 0) / n;
  const variance = units.reduce((sum, u) => sum + (u - mean) ** 2, 0) / (n - 1);
  return 1.96 * Math.sqrt(variance) / Math.sqrt(n);
}

const average = list => (list.length ? list.reduce((sum, x) => sum + x, 0) / list.length : 0);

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

const isFinished = r => r.status === 'done' && (r.winner === 0 || r.winner === 1 || r.winner === 'tie');
// Score of `side` in a finished game: win 1, tie 0.5, loss 0
const scoreOf = (r, side) => (r.winner === 'tie' ? 0.5 : r.winner === side ? 1 : 0);
const pairKeyOf = r => `${r.run}|${r.match}|${r.pairNo != null ? r.pairNo : Math.floor(r.gameNo / 2)}`;
const nameKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// Collects scores per thing measured, grouped by pair; units(thing) gives one mean per pair
function unitTally() {
  const things = new Map(); // thing -> Map(pairKey -> { sum, n })
  return {
    add(thing, pairKey, score) {
      if (!things.has(thing)) things.set(thing, new Map());
      const pairs = things.get(thing);
      const cell = pairs.get(pairKey) || { sum: 0, n: 0 };
      cell.sum += score;
      cell.n++;
      pairs.set(pairKey, cell);
    },
    things: () => [...things.keys()],
    units: thing => [...(things.get(thing) || new Map()).values()].map(c => c.sum / c.n)
  };
}

function specialNameOf(hero) {
  const data = heroData.find(h => h.name === hero);
  const list = !data ? [] : Array.isArray(data.Special) ? data.Special : data.Special ? [data.Special] : [];
  return list.length ? list[0].name : null;
}

function abilityNamesOf(hero) {
  const data = heroData.find(h => h.name === hero);
  return data && Array.isArray(data.Ability) ? data.Ability.map(a => a.name) : [];
}

// summarize(records, { sanity, codeVersion, date, runMeta }) -> Report (shape: task 7 brief). `sanity` is the stamp
// bot/out/sanity-stamp.json or null. `runMeta` is the run's meta.json ({ run, seed, games }) or null: it gives
// meta.seed (else worked out from the first record) and meta.runGames, the games the run plays (null if unknown),
// which the replay hint needs.
// Each hero also gets `unfinished` and `errors`: the unfinished (200-turn) and error games with that hero on
// either team (an error before the teams were set names no hero, so it is in no hero's count).
function summarize(records, { sanity = null, codeVersion = null, date = new Date().toISOString(), runMeta = null } = {}) {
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

  const heroes = heroUnits.things().map(name => {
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
    specials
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
  const parts = results.map(r => `${esc(r.match)} ${pct(r.winRate)} ${pts(r.margin)} (needs ${pct(r.passMark)}, ${count(r.games)} games)`);
  const head = passed ? '<b class="ok">Sanity run passed</b>' : '<b class="bad">Sanity run did not pass</b>';
  let line = `<p>${head} (${niceDate(s.date)}, code ${esc(s.codeVersion)})${parts.length ? ': ' + parts.join('; ') : ''}.</p>`;
  if (meta.codeVersion && s.codeVersion && s.codeVersion !== meta.codeVersion) {
    line += `<p class="note">The sanity run was on different code (${esc(s.codeVersion)}) from this report (${esc(meta.codeVersion)}).</p>`;
  }
  return line;
}

function heroesTable(heroes) {
  if (!heroes.length) return '<p>No finished games yet.</p>';
  const scale = Math.max(0.1, ...heroes.map(h => Math.abs(h.distance))); // half the bar stands for this distance
  const rows = heroes.map(h => {
    const width = Math.min(50, (Math.abs(h.distance) / scale) * 50).toFixed(1);
    const dir = h.distance >= 0 ? 'up' : 'down';
    const cls = h.verdict === 'too strong' ? 'v-strong' : h.verdict === 'too weak' ? 'v-weak' : 'v-even';
    return `<tr><td>${esc(h.name)}</td><td class="num">${pct(h.winRate)}</td><td class="num">${pts(h.margin)}</td>`
      + `<td class="num">${signed(h.distance)}</td>`
      + `<td><div class="bar"><div class="fill ${dir}${h.withinMargin ? ' even' : ''}" style="width:${width}%"></div></div></td>`
      + `<td><span class="verdict ${cls}">${esc(h.verdict)}</span></td><td class="num">${count(h.games)}</td>`
      + `<td class="num">${h.unfinished ? count(h.unfinished) : '—'}</td><td class="num">${h.errors ? count(h.errors) : '—'}</td></tr>`;
  }).join('\n');
  return `<div class="scroll"><table>
<thead><tr><th>Hero</th><th class="num">Win rate</th><th class="num">Margin</th><th class="num">From 50%</th><th>Weaker ← → stronger</th><th>Verdict</th><th class="num">Games</th><th class="num">Unfinished</th><th class="num">Errors</th></tr></thead>
<tbody>
${rows}
</tbody></table></div>
<p class="note">Unfinished and Errors count the games with this hero that hit 200 turns or broke. Those games are left out of the win rate, so a hero with many of them may look stronger or weaker than it is.</p>`;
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
    return `<p>No pair has ${PAIR_LIST_MIN_GAMES} games yet. A longer run (about 40,000 games) is needed for pairs.</p>`;
  }
  return `<div class="split">
${pairsTable(`Strongest pairs (${PAIR_LIST_MIN_GAMES}+ games)`, report.pairs.strongest, 'No pair with enough games won more than 50%.')}
${pairsTable(`Weakest pairs (${PAIR_LIST_MIN_GAMES}+ games)`, report.pairs.weakest, 'No pair with enough games won less than 50%.')}
</div>`;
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
// (the run's own game count), --only. The same command as arena.js replayCommand.
function replayHint(meta) {
  const run = meta.run || 'RUN';
  const parts = ['node bot/arena.js', run, '--seed', meta.seed === null || meta.seed === undefined ? 'SEED' : meta.seed];
  if (run === 'report') parts.push('--games', meta.runGames === null || meta.runGames === undefined ? 'GAMES' : meta.runGames);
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
${heroesTable(report.heroes)}

<h2>Hero pairs on the same team</h2>
${pairsSection(report)}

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

function readStamp() {
  try {
    return JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'sanity-stamp.json'), 'utf8'));
  } catch (err) {
    return null;
  }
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

// writeReport(dir, { codeVersion, date, tablesFile }) -> { report, tablesFile }. Reads dir/results.jsonl,
// dir/meta.json and bot/out/sanity-stamp.json (the last two may be absent), writes dir/report.json and
// dir/report.html. codeVersion defaults to the current code. The draft tables are written to:
// - opts.tablesFile when it is a path (the report run passes its tables file); nowhere when it is null;
// - when it is left out: bot/tables.json, but only if dir is the default report folder (bot/out/report) and the
//   games are from a report run; otherwise nowhere.
// The returned tablesFile is the file written, or null.
function writeReport(dir, opts = {}) {
  const file = path.join(dir, 'results.jsonl');
  if (!fs.existsSync(file)) throw new Error(`No results yet: ${file} does not exist`);
  let runMeta = null;
  try { runMeta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch (err) { /* absent */ }
  const report = summarize(readResults(file), {
    sanity: readStamp(),
    codeVersion: opts.codeVersion || currentCodeVersion(),
    date: opts.date || new Date().toISOString(),
    runMeta
  });
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'report.html'), renderHtml(report));
  let tablesFile = null;
  if (opts.tablesFile !== undefined) tablesFile = opts.tablesFile;
  else if (samePath(dir, path.join(OUT_DIR, 'report')) && report.meta.run === 'report') tablesFile = TABLES_FILE;
  if (tablesFile) fs.writeFileSync(tablesFile, JSON.stringify(tablesFrom(report), null, 2) + '\n');
  return { report, tablesFile };
}

module.exports = { CAVEAT, margin, readResults, summarize, tablesFrom, renderHtml, writeReport, replayHint };

if (require.main === module) {
  try {
    const dir = path.resolve(process.argv[2] || path.join(OUT_DIR, 'report'));
    const { report, tablesFile } = writeReport(dir);
    console.log(`Report: ${path.join(dir, 'report.html')} (${report.meta.finished} of ${report.meta.games} games finished)`);
    console.log(tablesFile ? `${tablesFile} rewritten.`
      : 'bot/tables.json was not touched (only the games of a report run in bot/out/report make the draft tables).');
  } catch (err) {
    console.error(err && err.message ? err.message : err);
    process.exitCode = 1;
  }
}

