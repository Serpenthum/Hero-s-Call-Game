// The owner's notes (Node allowed; self-taught bot Task 9). A REPORT for the owner, never an input to learning: no
// self-play, trainer or brain file requires this file (a test checks it). It plays no games: it reads the saved games
// of a run folder and prints how the bot behaves on the things the owner noticed, each figure with the count of
// games and events behind it, so a small sample shows.
//   node bot/notes.js [--dir bot/out/habits-judge]   -> prints the lines and writes <dir>/notes.json
// Hero names are allowed here, as in checklist.js: the notes are a test of the bot, not a play rule.
//
// Which games: the four new figures need the turn traces (play.js job.trace), which a habits run saves for every
// game (--bot judge: bot/out/habits-judge). A game counts when it did not break (status not 'error') and has a trace.
// The battle-log counts (record.log, one game in LOG_EVERY) hold no targets or health, so they are not used.
//
// Terms. A turn: one entry of record.trace ({ side, hero, health, steps, enemies }); `enemies` and their health are
// as they stood when the turn began. An enemy stands when its health then was above 0. Full health: health then at
// least the hero's HP in heros.json. An attack: an 'attack' step (a basic attack; abilities and specials are not
// attacks). Its target: the enemy named by the last 'focus:<name>' step before it in the same turn (the engine clears
// the focus at every new turn). An attack with no focus before it in its turn has no known target and is left out
// (the count is printed). Known limits: health is the turn's start health (an earlier hit in the same turn is not
// seen); a focus the engine turned onto a Taunting enemy counts as the bot's own choice; under Hack control the
// attack is counted like any other.
//
// The four figures:
// 1. archerFullHealth: the events are the attacks with a known target made in turns that began with an enemy
//    Arcane Archer standing at full health and at least one other enemy standing. The share is the part of them aimed
//    at Arcane Archer.
// 2. championWithOthers: the events are the attacks with a known target made in turns that began with an enemy
//    Champion standing and at least one other enemy standing. The share is the part aimed at Champion.
// 3. goSecond: the events are the go-first choices saved in the records (record.goFirst = { side, value }, value
//    false = go second; play.js writes it for the initiative winner of a Draft game). The share is the part that
//    chose to go second. Battle-only runs (habits, report, sanity) make no go-first choice (the job or the
//    initiative sets the first player), so it shows 0 there: run notes.js on a draftcheck folder for it.
// 4. angelFirstAttacked: the events are the team-sides whose enemy team (record.teams of the other side) has Angel
//    and that made at least one attack with a known target. The share is the part whose first such attack in the
//    game was aimed at Angel.
// `games` is the number of saved games that gave at least one event to the figure.
// Then the seven habits.js figures (habitsSummary) and the ten checklist.js lines (checkItems: team-sides of finished
// games with and without each combo), as those files count them.
const fs = require('fs');
const path = require('path');
const { habitCards, habitsSummary, habitsLines } = require('./habits');
const { checkItems } = require('./checklist');
const { createTeamScorer } = require('./teamScore');
const { loadRoles } = require('./shapes');

const DEFAULT_DIR = path.join(__dirname, 'out', 'habits-judge');
const ARCHER = 'Arcane Archer';
const CHAMPION = 'Champion';
const ANGEL = 'Angel';

const tracedRecords = records => records.filter(r => r && r.status !== 'error' && Array.isArray(r.trace));
const shareOf = (hits, events, games) => ({ share: events > 0 ? hits / events : null, events, games });

// attacksOf(turn) -> { targets: the known targets of the turn's attacks in order, unknown: attacks with no focus }
function attacksOf(turn) {
  let focus = null;
  const targets = [];
  let unknown = 0;
  for (const step of turn.steps || []) {
    if (typeof step !== 'string') continue;
    if (step.startsWith('focus:')) focus = step.slice('focus:'.length);
    else if (step === 'attack') {
      if (focus === null) unknown++;
      else targets.push(focus);
    }
  }
  return { targets, unknown };
}

const standing = e => e && e.health > 0;

// The share of known-target attacks aimed at `name`, over the turns where `when(enemy named name, turn)` holds and
// another enemy stands
function aimedAt(records, name, when) {
  let hits = 0;
  let events = 0;
  let games = 0;
  for (const r of tracedRecords(records)) {
    let counted = false;
    for (const turn of r.trace) {
      const enemies = turn.enemies || [];
      const hero = enemies.find(e => e.name === name);
      if (!standing(hero) || !when(hero) || !enemies.some(e => e.name !== name && standing(e))) continue;
      for (const target of attacksOf(turn).targets) {
        events++;
        counted = true;
        if (target === name) hits++;
      }
    }
    if (counted) games++;
  }
  return shareOf(hits, events, games);
}

// notesSummary(records, { maxHealth }) -> { archerFullHealth, championWithOthers, goSecond, angelFirstAttacked,
// unknownTargets: { attacks, games } }; each figure { share (null with no events), events, games }.
// maxHealth: { [name]: HP }, default from heros.json.
function notesSummary(records, { maxHealth = defaultMaxHealth() } = {}) {
  const full = Number(maxHealth[ARCHER]);
  const archerFullHealth = aimedAt(records, ARCHER, e => Number.isFinite(full) && e.health >= full);
  const championWithOthers = aimedAt(records, CHAMPION, () => true);

  let second = 0;
  let choices = 0;
  for (const r of records) {
    if (!r || !r.goFirst || typeof r.goFirst.value !== 'boolean') continue;
    choices++;
    if (r.goFirst.value === false) second++;
  }
  const goSecond = shareOf(second, choices, choices);

  let angelHits = 0;
  let angelSides = 0;
  let angelGames = 0;
  let unknownAttacks = 0;
  let unknownGames = 0;
  for (const r of tracedRecords(records)) {
    let counted = false;
    let unknownHere = 0;
    for (const turn of r.trace) unknownHere += attacksOf(turn).unknown;
    unknownAttacks += unknownHere;
    if (unknownHere > 0) unknownGames++;
    for (const side of [0, 1]) {
      const theirs = (r.teams && r.teams[1 - side]) || [];
      if (!theirs.includes(ANGEL)) continue;
      let first = null;
      for (const turn of r.trace) {
        if (turn.side !== side) continue;
        const { targets } = attacksOf(turn);
        if (targets.length > 0) { first = targets[0]; break; }
      }
      if (first === null) continue;
      angelSides++;
      counted = true;
      if (first === ANGEL) angelHits++;
    }
    if (counted) angelGames++;
  }
  return {
    archerFullHealth, championWithOthers, goSecond,
    angelFirstAttacked: shareOf(angelHits, angelSides, angelGames),
    unknownTargets: { attacks: unknownAttacks, games: unknownGames }
  };
}

function defaultMaxHealth() {
  const out = {};
  for (const h of require('../heros.json')) out[h.name] = h.HP;
  return out;
}

const pctOf = x => (x === null || x === undefined ? '-' : `${(x * 100).toFixed(1)}%`);
const figureLine = (label, f, unit) => `${label} ${pctOf(f.share)} of ${f.events} ${unit} (${f.games} games)`;

// notesLines(summary) -> the printed lines of the four figures
function notesLines(s) {
  return [
    figureLine('Attacks on Arcane Archer at full health (other enemies standing):', s.archerFullHealth, 'attacks'),
    figureLine('Attacks on Champion while another enemy stands:                  ', s.championWithOthers, 'attacks'),
    figureLine('Go-first choices that went second:                               ', s.goSecond, 'choices'),
    figureLine('Teams facing Angel whose first attack was on Angel:              ', s.angelFirstAttacked, 'teams'),
    `(attacks left out, no focus before them in their turn: ${s.unknownTargets.attacks} in ${s.unknownTargets.games} games)`
  ];
}

// checklistLines(rows) -> one line per checklist.js item, with its game counts
function checklistLines(rows) {
  const pm = x => `±${(x * 100).toFixed(1)}`;
  return rows.map(r => `${r.label}: with ${pctOf(r.withRate)} ${pm(r.withMargin)} (${r.withGames} team-sides), ` +
    `without ${pctOf(r.withoutRate)} ${pm(r.withoutMargin)} (${r.withoutGames} team-sides): ${r.verdict}`);
}

// readRecords(dir) -> the records of dir/results.jsonl (a cut-off last line is skipped)
function readRecords(dir) {
  const file = path.join(dir, 'results.jsonl');
  return fs.readFileSync(file, 'utf8').split('\n').filter(line => line.trim())
    .map(line => { try { return JSON.parse(line); } catch (err) { return null; } })
    .filter(Boolean);
}

// summarizeNotes(dir) -> { records, notes, habits, checklist, out }: reads dir's saved games, writes dir/notes.json
function summarizeNotes(dir) {
  const records = readRecords(dir);
  const heroes = require('../heros.json');
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch (err) { /* no meta */ }
  const notes = notesSummary(records);
  const habits = habitsSummary(records, habitCards(heroes));
  const checklist = checkItems(records, createTeamScorer({ heroes, roles: loadRoles(), model: null }));
  const out = path.join(dir, 'notes.json');
  fs.writeFileSync(out, JSON.stringify({
    dir, codeVersion: meta.codeVersion || null, dial: meta.dial || null, date: new Date().toISOString(),
    games: records.length, traced: tracedRecords(records).length, notes, habits, checklist
  }, null, 2) + '\n');
  return { records, notes, habits, checklist, out };
}

if (require.main === module) {
  try {
    const argv = process.argv.slice(2);
    const at = argv.indexOf('--dir');
    const dir = path.resolve(at !== -1 && argv[at + 1] ? argv[at + 1] : DEFAULT_DIR);
    const { records, notes, habits, checklist, out } = summarizeNotes(dir);
    console.log(`The owner's notes (${records.length} saved games in ${dir}, ${tracedRecords(records).length} traced):`);
    for (const line of notesLines(notes)) console.log(`  ${line}`);
    console.log('Does it play like a human:');
    for (const line of habitsLines(habits)) console.log(`  ${line}`);
    console.log("David's checklist (win rates of the teams with and without each combo):");
    for (const line of checklistLines(checklist)) console.log(`  ${line}`);
    console.log(`Wrote ${out}`);
  } catch (err) {
    console.error(err && err.message ? err.message : err);
    process.exitCode = 1;
  }
}

module.exports = { notesSummary, notesLines, checklistLines, attacksOf, summarizeNotes };
