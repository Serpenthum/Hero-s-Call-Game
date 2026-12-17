// Builds compact animation events by diffing team HP/status before and after an action.
// Purely additive: never mutates the game, so it cannot change gameplay.

const { tauntNames } = require('./taunts');
const { specialsOf, isSpecialOn } = require('./utils');

// A hero whose special lets it ignore Taunt (Barbarian), while that special is on
const ignoresTaunt = hero => isSpecialOn(hero) && specialsOf(hero).some(special =>
  (special.effects || []).some(e => e.type === 'passive_modifier' && e.effect === 'ignore_taunt'));

const heroKey = (playerId, teamIndex) => `${playerId}:${teamIndex}`;

function snapshotBattle(game) {
  if (!game || !Array.isArray(game.players)) return null;
  const heroes = {};
  game.players.forEach(player => {
    (player.team || []).forEach((hero, index) => {
      const effects = hero.statusEffects || {};
      heroes[heroKey(player.id, index)] = {
        playerId: player.id,
        heroIndex: index,
        name: hero.name,
        hp: hero.currentHP,
        taunters: tauntNames(hero),
        ignoresTaunt: ignoresTaunt(hero),
        poison: effects.poison || 0,
        poisonBlocked: hero.poisonBlocked || 0,
        statuses: Object.keys(effects).filter(k => effects[k])
      };
    });
  });
  return heroes;
}

function collectEffectTypes(ability) {
  const effects = [...(ability?.primary_effects || []), ...(ability?.secondary_effects || [])];
  return effects.map(e => e.type).filter(Boolean);
}

// Priority decides which single cast style the client plays.
function castStyle(ability) {
  const types = collectEffectTypes(ability);
  if (types.some(t => t.includes('summon'))) return 'summon';
  if (types.some(t => t.includes('damage'))) return 'damage';
  if (types.some(t => t.includes('heal'))) return 'heal';
  if (types.includes('apply_buff')) return 'buff';
  if (types.includes('apply_debuff')) return 'debuff';
  return 'generic';
}

// Must be called before the action resolves: Beast Tamer's first use summons the beast, later uses command an attack.
function classifyCast(ability, hero) {
  if (hero && hero.name === 'Beast Tamer' && ability?.name === 'Call Beast / Command Attack') {
    return hero.statusEffects?.beast_active
      ? { cast: 'damage', variant: 'beast_attack' }
      : { cast: 'summon', variant: null };
  }
  return { cast: castStyle(ability), variant: null };
}

// Records something the client should hear (a commanded ally, a turret shot, a triggered special).
// Only collects while withBattleEvent has set game.soundNotes, so other callers cost nothing.
// note: { type: 'command', hero, playerId, kind, abilityName?, hit, crit }
//     | { type: 'trigger', hero, playerId, special, target?, hits?: [{ hero, playerId, lost }] }
//     | { type: 'turret', targetHero, targetPlayerId }
//     | { type: 'special_lost', hero, playerId, special }  (System Failure took hero's special: loseSpecial)
//     | { type: 'control', kind: 'steal' | 'return' | 'miss', hero, playerId, hacker, hackerPlayerId, reason? }
//       (Hack took the enemy hero, it went back, or Hack missed: startControl, endControl, processHackAbility)
function noteSound(game, note) {
  if (game && Array.isArray(game.soundNotes) && note) game.soundNotes.push(note);
}

function noteKey(game, playerId, hero) {
  const player = game.players.find(p => p.id === playerId);
  const index = player ? (player.team || []).indexOf(hero) : -1;
  return index === -1 ? null : heroKey(playerId, index);
}

// Turns the notes into the optional event fields; empty lists are left out.
function soundFields(game) {
  const fields = {};
  if (!Array.isArray(game.soundNotes)) return fields;
  const commands = [];
  const triggers = [];
  const turretKeys = [];
  const control = [];
  const specialLost = [];
  game.soundNotes.forEach(note => {
    if (note.type === 'command') {
      const key = noteKey(game, note.playerId, note.hero);
      if (!key) return;
      const command = { key, name: note.hero.name, kind: note.kind };
      if (note.abilityName) command.abilityName = note.abilityName;
      command.hit = !!note.hit;
      command.crit = !!note.crit;
      commands.push(command);
    } else if (note.type === 'trigger') {
      const key = noteKey(game, note.playerId, note.hero);
      if (!key) return;
      const trigger = { key, name: note.hero.name, special: note.special };
      // targetKey: the hero the special acted on (Resurrect: the revived ally, always on the same side)
      const targetKey = note.target ? noteKey(game, note.playerId, note.target) : null;
      if (targetKey) trigger.targetKey = targetKey;
      // hits: the heroes an area special reached and the HP each lost to it (Aura of Death, Endless Burn), so the
      // client can play it apart from whatever else changed the same hero's HP in this event
      if (Array.isArray(note.hits)) {
        const hits = note.hits
          .map(hit => ({ key: noteKey(game, hit.playerId, hit.hero), lost: hit.lost }))
          .filter(hit => hit.key);
        if (hits.length) trigger.hits = hits;
      }
      triggers.push(trigger);
    } else if (note.type === 'turret') {
      const key = noteKey(game, note.targetPlayerId, note.targetHero);
      if (key && !turretKeys.includes(key)) turretKeys.push(key);
    } else if (note.type === 'control') {
      // heroKey: the hero Hack took (or missed); hackerKey: the Hacker. Both are real seats (side and slot).
      const heroKey = noteKey(game, note.playerId, note.hero);
      if (!heroKey) return;
      const item = { kind: note.kind, heroKey, hackerKey: noteKey(game, note.hackerPlayerId, note.hacker) };
      if (note.reason) item.reason = note.reason;
      control.push(item);
    } else if (note.type === 'special_lost') {
      const key = noteKey(game, note.playerId, note.hero);
      if (key) specialLost.push({ key, special: note.special });
    }
  });
  if (commands.length) fields.commands = commands;
  if (triggers.length) fields.triggers = triggers;
  if (turretKeys.length) fields.turretKeys = turretKeys;
  if (control.length) fields.control = control;
  if (specialLost.length) fields.specialLost = specialLost;
  return fields;
}

// Taunts that landed during the action: { key: the taunted hero's card, byKey: the taunter's card }. The taunter is
// the living hero of that name on the other team (a hero is only ever taunted by an enemy). A taunt renewed by the
// taunter it already had is not new. ignored: the taunted hero ignores Taunt (Barbarian), so the taunt lands and
// then breaks. Left out of the event when there are none.
function newTaunts(before, after) {
  const out = [];
  Object.keys(after).forEach(key => {
    const prev = before[key];
    const now = after[key];
    if (!prev || now.hp <= 0) return;
    (now.taunters || []).forEach(name => {
      if ((prev.taunters || []).includes(name)) return;
      const byKey = Object.keys(after).find(k =>
        after[k].playerId !== now.playerId && after[k].name === name && after[k].hp > 0);
      if (byKey) out.push(now.ignoresTaunt ? { key, byKey, ignored: true } : { key, byKey });
    });
  });
  return out;
}

// Poison that landed during the action: { key, added, total } for each living hero whose stacks rose, and the
// card keys of the heroes that were given Poison and are immune to it (Mech).
function newPoison(before, after) {
  const poisons = [];
  const immune = [];
  Object.keys(after).forEach(key => {
    const prev = before[key];
    const now = after[key];
    if (!prev || now.hp <= 0) return;
    if (now.poison > prev.poison) poisons.push({ key, added: now.poison - prev.poison, total: now.poison });
    if (now.poisonBlocked > prev.poisonBlocked) immune.push(key);
  });
  return { poisons, immune };
}

// Living heroes that were taunted before the action and are taunted by no one after it (the taunt ran out at the
// end of their turn, their last taunter fell, or it was cleansed): their card keys.
function endedTaunts(before, after) {
  return Object.keys(after).filter(key => {
    const prev = before[key];
    const now = after[key];
    return !!prev && now.hp > 0 && (prev.taunters || []).length > 0 && (now.taunters || []).length === 0;
  });
}

/**
 * @param {object} before  result of snapshotBattle() taken before the action
 * @param {object} game    live game after the action
 * @param {object} meta    { kind: 'attack'|'ability'|'tick', actorPlayerId, actorHeroIndex, actorName, abilityName, cast, hit, crit, targetName }
 */
function buildBattleEvent(before, game, meta) {
  const after = snapshotBattle(game);
  if (!before || !after) return null;

  const targets = [];
  Object.keys(after).forEach(key => {
    const prev = before[key];
    const now = after[key];
    if (!prev) return;
    const delta = now.hp - prev.hp;
    const statusesAdded = now.statuses.filter(s => !prev.statuses.includes(s));
    if (delta === 0 && statusesAdded.length === 0) return;
    targets.push({
      key,
      playerId: now.playerId,
      heroIndex: now.heroIndex,
      name: now.name,
      delta,
      hpAfter: now.hp,
      died: prev.hp > 0 && now.hp <= 0,
      revived: prev.hp <= 0 && now.hp > 0,
      // A Poison tick hits only the hero whose turn ends; a loss on another poisoned hero (a Turret, sudden death)
      // is not Poison
      poisoned: meta.kind === 'tick' && delta < 0 && prev.statuses.includes('poison') && (!meta.tickHeroKey || key === meta.tickHeroKey),
      statusesAdded
    });
  });

  const actor = meta.actorPlayerId != null
    ? { playerId: meta.actorPlayerId, heroIndex: meta.actorHeroIndex, key: heroKey(meta.actorPlayerId, meta.actorHeroIndex) }
    : null;
  if (actor && meta.actorName) actor.name = meta.actorName;

  const event = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    kind: meta.kind,
    cast: meta.cast || null,
    variant: meta.variant || null,
    actor,
    hit: meta.hit !== false,
    crit: !!meta.crit,
    targetName: meta.targetName || null,
    targetKey: meta.targetKey || null,
    targets
  };
  if (meta.abilityName) event.abilityName = meta.abilityName;
  const taunts = newTaunts(before, after);
  if (taunts.length) event.taunts = taunts;
  const tauntsEnded = endedTaunts(before, after);
  if (tauntsEnded.length) event.tauntsEnded = tauntsEnded;
  const { poisons, immune } = newPoison(before, after);
  if (poisons.length) event.poisons = poisons;
  if (immune.length) event.poisonImmune = immune;
  return Object.assign(event, soundFields(game));
}

// Sudden death at the end of a turn is its own animation step, after the action (or the turn's own end effects)
// that came before it: its losses are taken out of `event` and put in a second 'tick' event marked suddenDeath.
// notes: the sudden-death items the engine made during the action ({ loss, hits: [{ side, slot, lost, hp }] },
// hp right after the loss). Returns { event, suddenDeathEvent } (suddenDeathEvent null when there was none).
function splitSuddenDeath(event, game, notes) {
  if (!event || !game || !Array.isArray(notes) || notes.length === 0) return { event, suddenDeathEvent: null };
  const hits = new Map(); // card key -> hit
  let loss = 0;
  notes.forEach(note => {
    loss = note.loss;
    (note.hits || []).forEach(hit => {
      const player = game.players[hit.side];
      if (player && hit.lost > 0) hits.set(heroKey(player.id, hit.slot), hit);
    });
  });
  const kept = [];
  const sudden = [];
  const byKey = new Map(event.targets.map(t => [t.key, t]));
  event.targets.forEach(t => {
    const hit = hits.get(t.key);
    if (!hit) { kept.push(t); return; }
    // What the action itself did: up to the HP the hero had when sudden death struck
    const prev = t.hpAfter - t.delta;
    const hpThen = hit.hp + hit.lost;
    const delta = hpThen - prev;
    if (delta !== 0 || t.statusesAdded.length > 0) {
      kept.push({ ...t, delta, hpAfter: hpThen, died: prev > 0 && hpThen <= 0, revived: prev <= 0 && hpThen > 0, poisoned: !!t.poisoned && delta < 0 });
    }
  });
  hits.forEach((hit, key) => {
    const t = byKey.get(key);
    const player = game.players[hit.side];
    const hpAfter = t ? t.hpAfter : hit.hp; // an Angel's raise shows as the card's final HP
    sudden.push({
      key, playerId: player.id, heroIndex: hit.slot, name: hit.name || (t && t.name) || null,
      delta: -hit.lost, hpAfter, died: hit.hp <= 0, revived: hit.hp <= 0 && hpAfter > 0, poisoned: false, statusesAdded: []
    });
  });
  const suddenDeathEvent = {
    id: `${event.id}-sd`, kind: 'tick', cast: null, variant: null, actor: null, hit: true, crit: false,
    targetName: null, targetKey: null, targets: sudden, suddenDeath: loss
  };
  return { event: { ...event, targets: kept }, suddenDeathEvent };
}

module.exports = { snapshotBattle, buildBattleEvent, classifyCast, heroKey, noteSound, splitSuddenDeath };
