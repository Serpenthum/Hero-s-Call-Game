// Balance report (spec "Balance report" and "Margins"): pair units, ties, the turn cap, errors, margins,
// the pair list rule, the self-contained page and the draft tables.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CAVEAT, margin, readResults, summarize, tablesFrom, renderHtml, writeReport, replayHint } = require('../bot/report');

const RED = ['Mech', 'Cleric', 'Druid'];
const BLUE = ['Bomber', 'Medic', 'Ninja'];

// One arena record; games 2k and 2k+1 are pair k
function rec(gameNo, winner, over = {}) {
  const teams = over.teams || [RED, BLUE];
  return {
    run: 'report', match: 'brain v brain', gameNo, pairNo: Math.floor(gameNo / 2), seed: 1000 + gameNo, kind: 'battle',
    sides: [], teams, bans: [null, null], picks: [[], []], firstSide: gameNo % 2,
    status: 'done', winner, turns: 20, error: null,
    moves: teams.map(team => Object.fromEntries(team.map(h => [h, { attack: 1, special: 0, chronoPick: 0, abilities: {} }]))),
    brain: { decisions: 0, tries: 0, tryErrors: 0, realRefusals: 0, ms: 0 }, log: null,
    ...over
  };
}

const hero = (report, name) => report.heroes.find(h => h.name === name);

test('margin([0,1,0,1]) is 1.96 * sample sd / sqrt(4)', () => {
  const sd = Math.sqrt((4 * 0.25) / 3);
  assert.ok(Math.abs(margin([0, 1, 0, 1]) - (1.96 * sd) / 2) < 1e-12);
  assert.equal(margin([1]), 0);
});

test('a hero winning 3 of 4 finished pairs has winRate 0.75; a mirrored pair is one unit', () => {
  const records = [];
  for (let pair = 0; pair < 4; pair++) {
    const winner = pair < 3 ? 0 : 1;
    records.push(rec(2 * pair, winner), rec(2 * pair + 1, winner));
  }
  const report = summarize(records, {});
  const mech = hero(report, 'Mech');
  assert.equal(mech.winRate, 0.75);
  assert.equal(mech.units, 4);
  assert.equal(mech.games, 8);
  assert.equal(mech.distance, 0.25);
  assert.equal(mech.margin, margin([1, 1, 1, 0]));
  assert.equal(hero(report, 'Bomber').winRate, 0.25);
  assert.deepEqual(report.heroes.map(h => h.winRate), [...report.heroes.map(h => h.winRate)].sort((a, b) => b - a));
});

test('a tie scores 0.5 for both teams', () => {
  const report = summarize([rec(0, 'tie'), rec(1, 'tie'), rec(2, 0), rec(3, 'tie')], {});
  // pair 0: both ties -> 0.5 each; pair 1: a win and a tie -> 0.75 and 0.25
  assert.equal(hero(report, 'Mech').winRate, (0.5 + 0.75) / 2);
  assert.equal(hero(report, 'Bomber').winRate, (0.5 + 0.25) / 2);
  const tiedOnly = summarize([rec(0, 'tie'), rec(1, 'tie')], {});
  assert.equal(hero(tiedOnly, 'Mech').winRate, 0.5);
  assert.equal(hero(tiedOnly, 'Bomber').winRate, 0.5);
  assert.equal(tiedOnly.pairs.all.find(p => p.a === 'Cleric' && p.b === 'Mech').wins, 1);
});

test('an unfinished (200-turn) game is left out of every rate but counted', () => {
  const capped = over => rec(1, null, { status: 'unfinished', turns: 200, ...over });
  const report = summarize([rec(0, 0), capped({})], {});
  assert.equal(hero(report, 'Mech').winRate, 1);
  assert.equal(hero(report, 'Mech').games, 1);
  assert.equal(report.firstPlayer.units, 1);
  assert.equal(report.firstPlayer.winRate, 1); // game 0: side 0 went first and won
  assert.equal(report.length.unfinished, 1);
  assert.equal(report.length.unfinishedRate, 0.5);
  assert.equal(report.length.avgTurns, 20);
  assert.equal(report.meta.games, 2);
  assert.equal(report.meta.finished, 1);
  assert.equal(report.meta.unfinished, 1);

  // A pair with no finished game is dropped altogether
  const other = ['Hacker', 'Knight', 'Pixie'];
  const dropped = summarize([
    rec(0, 0),
    rec(2, null, { status: 'unfinished', turns: 200, teams: [other, BLUE] }),
    rec(3, null, { status: 'unfinished', turns: 200, teams: [other, BLUE] })
  ], {});
  assert.equal(hero(dropped, 'Hacker'), undefined);
  assert.equal(hero(dropped, 'Bomber').units, 1);
  assert.equal(dropped.length.unfinished, 2);
});

test('an error record is listed with its seed and left out of the rates', () => {
  const broken = rec(1, null, { status: 'error', turns: 7, error: { message: 'boom', stack: 'at x' } });
  const report = summarize([rec(0, 1), broken], {});
  assert.deepEqual(report.errors, [{ gameNo: 1, seed: 1001, message: 'boom' }]);
  assert.equal(report.meta.errors, 1);
  assert.equal(report.meta.finished, 1);
  assert.equal(hero(report, 'Mech').winRate, 0);
  assert.equal(hero(report, 'Mech').games, 1);
  assert.match(renderHtml(report), /1001/);
});

test('a hero whose margin crosses 50% is even, within the margin; clear ones are too strong / too weak', () => {
  const results = [0, 1, 0, 1, 0, 0]; // pair winners: RED wins 4 of 6 pairs
  const records = results.flatMap((winner, pair) => [rec(2 * pair, winner), rec(2 * pair + 1, winner)]);
  const report = summarize(records, {});
  const mech = hero(report, 'Mech');
  assert.ok(Math.abs(mech.winRate - 4 / 6) < 1e-12);
  assert.ok(mech.margin > Math.abs(mech.distance));
  assert.equal(mech.withinMargin, true);
  assert.equal(mech.verdict, 'even, within the margin');

  const sweep = summarize([0, 1, 2, 3].flatMap(pair => [rec(2 * pair, 0), rec(2 * pair + 1, 0)]), {});
  assert.equal(hero(sweep, 'Mech').withinMargin, false);
  assert.equal(hero(sweep, 'Mech').verdict, 'too strong');
  assert.equal(hero(sweep, 'Bomber').verdict, 'too weak');
});

test('pairs under 80 games are in all but not listed; strongest is above 50%, weakest below, none in both', () => {
  const records = [];
  for (let g = 0; g < 152; g++) records.push(rec(g, Math.floor(g / 2) % 3 === 0 ? 1 : 0)); // 76 pairs
  records.push(rec(152, 0, { teams: [['Mech', 'Hacker', 'Knight'], BLUE] }), rec(153, 0, { teams: [['Mech', 'Hacker', 'Knight'], BLUE] }));
  // Pairs with 100 games: listed at the 80-game rule, would not be at the old 150 (60 of 100 won by seat 0)
  const GOLD = ['Ace', 'Ranger', 'Monk'];
  const GREY = ['Piercer', 'Wizard', 'Sorcerer'];
  for (let g = 154; g < 254; g++) records.push(rec(g, g < 214 ? 0 : 1, { teams: [GOLD, GREY] }));
  const report = summarize(records, {});
  const name = p => `${p.a}|${p.b}`;
  const strongest = report.pairs.strongest.map(name);
  const weakest = report.pairs.weakest.map(name);
  assert.equal(report.pairs.all.find(p => name(p) === 'Ace|Ranger').games, 100);
  assert.deepEqual(strongest.sort(), ['Ace|Monk', 'Ace|Ranger', 'Cleric|Druid', 'Cleric|Mech', 'Druid|Mech', 'Monk|Ranger']);
  assert.deepEqual(weakest.sort(), ['Bomber|Medic', 'Bomber|Ninja', 'Medic|Ninja', 'Piercer|Sorcerer', 'Piercer|Wizard', 'Sorcerer|Wizard']);
  assert.ok(report.pairs.strongest.every(p => p.winRate > 0.5));
  assert.ok(report.pairs.weakest.every(p => p.winRate < 0.5));
  assert.ok(!strongest.includes('Hacker|Mech') && !weakest.includes('Hacker|Mech'));
  const small = report.pairs.all.find(p => name(p) === 'Hacker|Mech');
  assert.equal(small.games, 2);
  assert.equal(small.winRate, 1);
  assert.ok(report.pairs.strongest.every(p => p.games >= 80));
  assert.equal(report.pairs.all.find(p => name(p) === 'Cleric|Mech').games, 152);
  assert.equal(report.pairs.all.find(p => name(p) === 'Bomber|Medic').games, 154);
});

test('with no pair at 80 games the lists are empty and the page says so in words', () => {
  const report = summarize([rec(0, 0), rec(1, 1)], {});
  assert.deepEqual(report.pairs.strongest, []);
  assert.deepEqual(report.pairs.weakest, []);
  assert.equal(report.pairs.all.length, 6);
  const html = renderHtml(report);
  assert.ok(html.includes('No pair has 80 games yet. A longer run is needed for pairs.'));
  assert.doesNotMatch(html, /Strongest pairs/);
});

test('a hero with fewer than 2 units is even, within the margin', () => {
  const report = summarize([rec(0, 0), rec(1, 0)], {}); // one pair: one unit each
  assert.equal(hero(report, 'Mech').units, 1);
  assert.equal(hero(report, 'Mech').margin, 0);
  assert.equal(hero(report, 'Mech').withinMargin, true);
  assert.equal(hero(report, 'Mech').verdict, 'even, within the margin');
  assert.equal(hero(report, 'Bomber').verdict, 'even, within the margin');
});

test('the specials columns show a dash when the special never did that', () => {
  const used = rec(0, 0, {
    log: { specials: {}, reactions: { 'Medic|Some Reaction': 1 }, abilityRows: {} }
  });
  used.moves[0].Mech.special = 1;
  const report = summarize([used, rec(1, 0)], {});
  assert.equal(report.specials.find(s => s.hero === 'Mech').activatedPerGame, 0.5);
  assert.equal(report.specials.find(s => s.hero === 'Mech').firedPerGame, 0);
  const html = renderHtml(report);
  const row = heroName => html.split('\n').find(line => line.startsWith(`<tr><td rowspan="1">${heroName}</td>`));
  // Mech: used 0.50, never fired; Medic: never used, fired 1.00 in the one logged game
  assert.ok(row('Mech').endsWith('<td class="num" rowspan="1">0.50</td><td class="num" rowspan="1">—</td></tr>'));
  assert.ok(row('Medic').endsWith('<td class="num" rowspan="1">—</td><td class="num" rowspan="1">1.00</td></tr>'));
  assert.match(html, /“Used per game” is for specials the player switches on/);
});

test('a hero stolen by Hacker counts its moves under its own name without changing team results', () => {
  const stolen = rec(0, 0);
  stolen.moves[0].Bomber = { attack: 1, special: 0, chronoPick: 0, abilities: { 'Bomb Toss': 1 } };
  const report = summarize([stolen, rec(1, 0)], {});
  assert.equal(hero(report, 'Bomber').winRate, 0);
  assert.equal(hero(report, 'Bomber').games, 2);
  const toss = report.abilities.find(a => a.hero === 'Bomber' && a.ability === 'Bomb Toss');
  assert.equal(toss.usesPerGame, 0.5);
});

test('hit rates and fires come only from logged games', () => {
  const logged = rec(0, 0, {
    log: { specials: {}, reactions: { 'Medic|Some Reaction': 2 }, abilityRows: { 'Mech|Charged Fist': { hit: 3, miss: 1 } } }
  });
  const report = summarize([logged, rec(1, 0)], {});
  assert.equal(report.meta.loggedGames, 1);
  assert.equal(report.abilities.find(a => a.hero === 'Mech' && a.ability === 'Charged Fist').hitRate, 0.75);
  assert.equal(report.specials.find(s => s.hero === 'Medic').firedPerGame, 2);
  const unlogged = summarize([rec(0, 0)], {});
  assert.equal(unlogged.abilities.find(a => a.hero === 'Mech' && a.ability === 'Charged Fist').hitRate, null);
  assert.equal(unlogged.specials.find(s => s.hero === 'Medic').firedPerGame, null);
});

test('a short run sets shortRun; 10,000 games do not', () => {
  const records = [rec(0, 0), rec(1, 1), rec(2, 0), rec(3, 0)];
  const report = summarize(records, {});
  assert.equal(report.meta.shortRun.games, 4);
  assert.equal(typeof report.meta.shortRun.heroMargin, 'number');
  assert.match(renderHtml(report), /Short run: 4 games, margins about ±\d+\.\d points per hero\./);
  const full = summarize(Array.from({ length: 10000 }, (_, g) => rec(g, g % 3 === 0 ? 1 : 0)), {});
  assert.equal(full.meta.shortRun, null);
  assert.doesNotMatch(renderHtml(full), /Short run/);
});

test('meta carries the caveat, the run, the base seed and the sanity stamp', () => {
  const stamp = {
    codeVersion: 'abc1234', date: '2026-11-30T10:00:00.000Z', passed: true,
    results: [{ match: 'brain v random', games: 400, winRate: 0.93, margin: 0.02, passMark: 0.75, passed: true }]
  };
  const report = summarize([rec(0, 0), rec(1, 1)], { sanity: stamp, codeVersion: 'abc1234', date: '2026-12-01T00:00:00.000Z' });
  assert.equal(report.meta.caveat, CAVEAT);
  assert.equal(CAVEAT, "This shows how THIS BOT plays. A strong human may find different answers. The bot's quick play undervalues heroes that need careful play (heals, Taunt timing, specials).");
  assert.equal(report.meta.run, 'report');
  assert.equal(report.meta.seed, 1000);
  assert.deepEqual(report.meta.sanity, { codeVersion: 'abc1234', date: stamp.date, results: stamp.results });
  assert.match(renderHtml(report), /Sanity run passed/);
  const selfStamp = { ...stamp, results: [{ match: 'self', games: 400, winRate: 0.51, margin: 0.03, passMark: 0.5, passed: true }] };
  const selfHtml = renderHtml(summarize([rec(0, 0), rec(1, 1)], { sanity: selfStamp, codeVersion: 'abc1234' }));
  assert.match(selfHtml, /50% must lie within the margin/);
  assert.doesNotMatch(selfHtml, /needs 50\.0%/);

  const none = summarize([rec(0, 0)], {});
  assert.equal(none.meta.sanity, null);
  assert.match(renderHtml(none), /No sanity run was found/);
});

test('renderHtml holds the caveat, escapes names and links to nothing outside', () => {
  const odd = ['Bad<Hero>', 'Cleric', 'Druid'];
  const report = summarize([rec(0, 0, { teams: [odd, BLUE] }), rec(1, 0, { teams: [odd, BLUE] })], {});
  const html = renderHtml(report);
  assert.ok(html.includes(CAVEAT));
  assert.ok(html.includes('Bad&lt;Hero&gt;'));
  assert.ok(!html.includes('<Hero>'));
  assert.ok(!html.includes('http://'));
  assert.ok(!html.includes('https://'));
  assert.doesNotMatch(html, /(src|href)\s*=\s*["']?[a-z]*:?\/\//i);
  assert.doesNotMatch(html, /<script|<link/i);
  assert.match(html, /prefers-color-scheme: dark/);
});

test('tablesFrom keys pairs with sorted names and sorts its keys', () => {
  const team = ['Zed', 'Amy', 'Mo'];
  const report = summarize([rec(0, 0, { teams: [team, BLUE] }), rec(1, 1, { teams: [team, BLUE] })], {
    codeVersion: 'abc1234', date: '2026-12-01T00:00:00.000Z'
  });
  const tables = tablesFrom(report);
  assert.equal(tables.codeVersion, 'abc1234');
  assert.equal(tables.date, '2026-12-01T00:00:00.000Z');
  assert.equal(tables.games, 2);
  assert.deepEqual(Object.keys(tables.pairs), ['Amy|Mo', 'Amy|Zed', 'Bomber|Medic', 'Bomber|Ninja', 'Medic|Ninja', 'Mo|Zed']);
  assert.deepEqual(Object.keys(tables.heroes), ['Amy', 'Bomber', 'Medic', 'Mo', 'Ninja', 'Zed']);
  assert.deepEqual(tables.heroes.Zed, { winRate: 0.5, games: 2 });
  assert.deepEqual(tables.pairs['Amy|Zed'], { winRate: 0.5, games: 2 });
});

test('readResults skips a half-written last line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-report-'));
  const file = path.join(dir, 'results.jsonl');
  try {
    fs.writeFileSync(file, `${JSON.stringify(rec(0, 0))}\n${JSON.stringify(rec(1, 1))}\n{"run":"report","gameNo":2,"sta`);
    const records = readResults(file);
    assert.deepEqual(records.map(r => r.gameNo), [0, 1]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('each hero counts its unfinished and error games (either team); the table shows them, a dash for none', () => {
  const other = ['Hacker', 'Knight', 'Pixie'];
  const report = summarize([
    rec(0, 0), rec(1, 1),
    rec(2, null, { status: 'unfinished', turns: 200 }),
    rec(3, null, { status: 'unfinished', turns: 200, teams: [BLUE, other] }),
    rec(4, null, { status: 'error', error: { message: 'boom' } }),
    rec(5, null, { status: 'error', teams: [[], []], error: { message: 'before the teams' } })
  ], {});
  assert.equal(hero(report, 'Mech').unfinished, 1);
  assert.equal(hero(report, 'Mech').errors, 1);
  assert.equal(hero(report, 'Bomber').unfinished, 2);
  assert.equal(hero(report, 'Bomber').errors, 1);
  assert.equal(hero(report, 'Hacker'), undefined); // no finished game, so no row (and no win rate)
  const quiet = summarize([rec(0, 0), rec(1, 1)], {});
  assert.equal(hero(quiet, 'Mech').unfinished, 0);
  assert.equal(hero(quiet, 'Mech').errors, 0);

  const html = renderHtml(report);
  assert.match(html, /<th class="num">Unfinished<\/th><th class="num">Errors<\/th>/);
  assert.match(html, /<td>Bomber<\/td>.*<td class="num">2<\/td><td class="num">1<\/td><\/tr>/);
  assert.match(renderHtml(quiet), /<td>Mech<\/td>.*<td class="num">—<\/td><td class="num">—<\/td><\/tr>/);
  assert.match(html, /left out of the win rate/);
});

test('the replay hint names the run, its base seed, --games for a report run, and --only', () => {
  assert.equal(replayHint({ run: 'report', seed: 7, runGames: 4000 }), 'node bot/arena.js report --seed 7 --games 4000 --only GAME');
  assert.equal(replayHint({ run: 'sanity', seed: 1, runGames: 1600 }), 'node bot/arena.js sanity --seed 1 --only GAME');
  assert.equal(replayHint({ run: 'report', seed: 3, runGames: null }), 'node bot/arena.js report --seed 3 --games GAMES --only GAME');
  // From the run's meta.json: the base seed and the run's own game count (not the games saved so far)
  const report = summarize([rec(0, 0), rec(1, null, { status: 'error', error: { message: 'boom' } })],
    { runMeta: { run: 'report', seed: 1000, games: 4000 } });
  assert.equal(report.meta.seed, 1000);
  assert.equal(report.meta.runGames, 4000);
  assert.equal(report.meta.games, 2);
  assert.ok(renderHtml(report).includes('node bot/arena.js report --seed 1000 --games 4000 --only GAME'));
});

test('writeReport outside bot/out/report leaves bot/tables.json alone; an explicit tables file is written', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-report-'));
  const realTables = path.join(__dirname, '..', 'bot', 'tables.json');
  const before = fs.readFileSync(realTables, 'utf8');
  try {
    fs.writeFileSync(path.join(dir, 'results.jsonl'), [rec(0, 0), rec(1, 1)].map(r => JSON.stringify(r) + '\n').join(''));
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ run: 'report', seed: 1000, games: 2 }));
    const auto = writeReport(dir, { codeVersion: 'abc1234' });
    assert.equal(auto.tablesFile, null);
    assert.equal(fs.readFileSync(realTables, 'utf8'), before);
    assert.ok(fs.existsSync(path.join(dir, 'report.json')));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8')).meta.runGames, 2);

    const mine = path.join(dir, 'my-tables.json');
    const explicit = writeReport(dir, { codeVersion: 'abc1234', tablesFile: mine });
    assert.equal(explicit.tablesFile, mine);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(mine, 'utf8'))), ['codeVersion', 'date', 'games', 'heroes', 'pairs']);
    assert.equal(fs.readFileSync(realTables, 'utf8'), before);
  } finally {
    if (fs.readFileSync(realTables, 'utf8') !== before) fs.writeFileSync(realTables, before);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Combos and counters (bot v2 plan, Task 10)
const BANNED = /weight|regression|feature|log loss|coefficient|model|ridge/i;
const combosOf = html => {
  const at = html.indexOf('<h2>Combos and counters</h2>');
  return at === -1 ? '' : html.slice(at, html.indexOf('<h2>', at + 5));
};

test('renderHtml shows Combos and counters only when learn data is given, in plain words', () => {
  const report = summarize([rec(0, 0), rec(1, 1)], {});
  assert.ok(!renderHtml(report).includes('Combos and counters'));
  report.combos = {
    learned: true, games: 2, candidates: 1, holdout: { full: 0.6, heroOnly: 0.62, base: Math.log(2) },
    picked: { full: 0.66, heroOnly: 0.65 },
    rows: [{ key: 'with:area+healsAllies', sentence: 'A hero with area damage and a hero that heals allies on the same team', good: true,
      withRate: 0.55, withoutRate: 0.49, games: 300, withoutGames: 900, examples: ['Medic + Wizard'] }],
    checklist: [{ label: 'Diplomat in the middle', hero: 'Diplomat', withRate: 0.6, withoutRate: 0.5, withMargin: 0.05,
      withoutMargin: 0.04, withGames: 200, withoutGames: 400, verdict: 'found' }]
  };
  const html = renderHtml(report);
  const section = combosOf(html);
  assert.ok(section.includes('Combos and counters'));
  assert.ok(section.includes('A hero with area damage and a hero that heals allies on the same team'));
  assert.ok(section.includes('David’s checklist'));
  assert.ok(section.includes('Diplomat in the middle'));
  assert.ok(!BANNED.test(section), section.match(BANNED));
  assert.ok(html.indexOf('<h2>Team shapes</h2>') < html.indexOf('<h2>Combos and counters</h2>'));

  report.combos = { ...report.combos, learned: false, rows: [] };
  const flat = combosOf(renderHtml(report));
  assert.ok(flat.includes('did not pick winners any better'));
  assert.ok(!BANNED.test(flat));
});

test('writeReport on an unchanged run leaves the tables file byte-identical', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-report-'));
  try {
    fs.writeFileSync(path.join(dir, 'results.jsonl'), [rec(0, 0), rec(1, 1)].map(r => JSON.stringify(r) + '\n').join(''));
    const tables = path.join(dir, 'tables.json');
    const first = writeReport(dir, { codeVersion: 'abc1234', tablesFile: tables, outRoot: dir, date: '2026-12-01T00:00:00.000Z' });
    assert.equal(first.tablesChanged, true);
    const before = fs.readFileSync(tables);
    const again = writeReport(dir, { codeVersion: 'abc1234', tablesFile: tables, outRoot: dir, date: '2026-12-02T00:00:00.000Z' });
    assert.equal(again.tablesChanged, false);
    assert.ok(fs.readFileSync(tables).equals(before));
    fs.appendFileSync(path.join(dir, 'results.jsonl'), JSON.stringify(rec(2, 0)) + '\n');
    assert.equal(writeReport(dir, { codeVersion: 'abc1234', tablesFile: tables, outRoot: dir }).tablesChanged, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeReport adds combos only when learn.json beside the run was learned from this folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-report-'));
  try {
    fs.writeFileSync(path.join(dir, 'results.jsonl'), [rec(0, 0), rec(1, 1)].map(r => JSON.stringify(r) + '\n').join(''));
    const opts = { codeVersion: 'abc1234', tablesFile: null, outRoot: dir };
    const none = writeReport(dir, opts);
    assert.equal(none.report.combos, undefined);
    assert.ok(!fs.readFileSync(path.join(dir, 'report.html'), 'utf8').includes('Combos and counters'));
    const learnOut = { dir: path.join(os.tmpdir(), 'somewhere-else'), games: 2, holdout: { full: 0.6, heroOnly: 0.62, base: 0.69 }, terms: {} };
    fs.writeFileSync(path.join(dir, 'learn.json'), JSON.stringify(learnOut));
    assert.equal(writeReport(dir, opts).report.combos, undefined);
    fs.writeFileSync(path.join(dir, 'learn.json'), JSON.stringify({ ...learnOut, dir }));
    const withLearn = writeReport(dir, opts);
    assert.ok(withLearn.report.combos);
    assert.equal(withLearn.report.combos.checklist.length, 10);
    assert.ok(fs.readFileSync(path.join(dir, 'report.html'), 'utf8').includes('Combos and counters'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a judge run (Task 9): the replay hint carries --bot judge with its model and depth; the full match line says its rule', () => {
  const dial = { judge: 'gen-3', tries: 768, depth: 'turn', slip: 0, earlyStop: true };
  assert.equal(replayHint({ run: 'report-judge', seed: 1, runGames: 4000, dial }),
    'node bot/arena.js report --seed 1 --games 4000 --bot judge --judge gen-3 --depth turn --only GAME');
  assert.equal(replayHint({ run: 'sanity-judge', seed: 1, runGames: 2000 }),
    'node bot/arena.js sanity --seed 1 --bot judge --judge MODEL --depth DEPTH --only GAME');
  // meta.dial comes from the run's meta.json, and only a judge run has one
  const judged = summarize([rec(0, 0)], { runMeta: { run: 'report-judge', seed: 1, games: 2, dial } });
  assert.deepEqual(judged.meta.dial, dial);
  const plain = summarize([rec(0, 0)], { runMeta: { run: 'report', seed: 1, games: 2 } });
  assert.equal('dial' in plain.meta, false);
  // the 'full' match of a judge sanity stamp
  const sanity = { codeVersion: 'v', date: new Date().toISOString(), passed: true,
    results: [{ match: 'full', winRate: 0.6, margin: 0.03, passMark: 0.5, games: 800, passed: true }] };
  const html = renderHtml(summarize([rec(0, 0)], { sanity }));
  assert.match(html, /full 60\.0% ±3\.0 \(win rate less its margin must be above 50\.0%, 800 games\)/);
});
