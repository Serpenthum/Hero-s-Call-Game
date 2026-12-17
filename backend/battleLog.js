// The battle log, as data. Every action becomes one or more structured entries that the client draws;
// the server never writes log sentences.
//
// How an entry is built: the state of every hero is copied before the action and compared with the state
// after it. The result object the engine returns supplies what a comparison cannot (dice, who rolled,
// which special reacted); the comparison supplies everything else (HP actually lost or gained, statuses,
// summons, deaths), so a side effect the engine forgot to report still reaches the log.
//
// Entry: { id, turn: { n, side, hero }, actor, action, kind, when, note, rows, reactions, falls, revives }
//   actor / target: { name, side, slot }          side = player index, slot = position in the team
//   kind: 'attack' | 'ability' | 'special' | 'effect'      when: 'start' | 'end' | null
//   row: { target, roll, outcome, amount, dice, sides, parts, chips, killed }
//     outcome: 'hit' | 'crit' | 'miss' | 'blocked' | 'deflected' | 'heal' | 'effect'
//     roll: { d20, mod, total, vs, adv, rolls, why, auto }    adv = 'advantage' | 'disadvantage' | null
//     amount: HP change shown for the row (negative = damage)   parts: [{ label, value }] explains a bonus
//     dice: the damage or healing dice rolled   sides: each die's size, same order (null when not known)
//     drainedFrom: { name, side, slot } on a lifesteal heal: the hero whose damage it was (its dice are that damage's)
//     recoil: true on the damage a hero's own ability rolled against it (Reckless Swing, Crimson Rite)
//     chips: [{ text, tone }]    tone: 'poison' | 'bad' | 'good' | 'buff' | 'defense'
//   reaction: { actor, action, text, rows }   a special that answered the action
//
// Read by the end-of-battle tally and never drawn: entry { actorHpBefore, actorMaxHp, orderedBy: { side, slot } | null,
// totems (Elemental Strike) }, row { hpBefore, maxHpBefore }, roll { reasons: [name], accBonuses: [{ source, value }] },
// Poison chip { gained, by: { side, slot } | null } (Poison Aura's stacks left out), Collect Weapons reaction { sets },
// entry { tauntedBy: hero name } when its actor was taunted as it acted,
// Poison Aura reaction (or entry) { poisonGiven: [{ side, slot, gained }] },
// entry { actionId: number | null (shared by the entries of one attack, ability or special; null on turn changes),
// standing: [side 0, side 1] heroes above 0 HP after the action },
// reaction row (Turret, Retaliation, Healing Word...) { taken: HP it really moved, signed }
// Snapshot hero { specialOn: false once System Failure took its special (or it has none) }
//
// Hacker (Hack and System Failure). Only a match with Hacker in it ever has these:
//   entry or reaction { controlledBy: { name, side, slot } }: made by a hero Hacker controlled; `controlledBy` is
//     the Hacker (his side gets the credit). The entry's actor is the stolen hero at its own side and slot.
//   Hack entry: actor Hacker, action 'Hack', kind 'ability'; the target's row is a 'hit' with a "Hacked" chip, or a
//     'miss'. A control return: actor the stolen hero, action 'Hack', kind 'effect', note 'back with its team'
//     (after "hacked, but can't act" when it had nothing it could use).
//   System Failure: a reaction, actor Hacker, text "<killer> lost <special>", a row on the killer with "Special lost"
//
// Sudden death (from turn 40 on, the end of every turn): entry { actor: null, action: 'Sudden death', kind: 'effect',
//   when: 'end', note: 'every hero loses N health', suddenDeath: { turn, loss }, rows: one 'hit' row per hero that
//   was standing, amount -HP it lost }. A hero an Angel raised from it has its row marked killed and a Resurrect
//   reaction on the entry. When it left nobody standing on either team: suddenDeath.tieBreak { health: [side 0,
//   side 1] standing health just before the loss, winnerSide: 0 | 1 | null (equal: a tie) }.

const { isSpecialOn } = require('./utils');
const { tauntsIn } = require('./taunts');

const SUMMONS = {
  totem_count: { label: 'Totems', max: 3 },
  turret_count: { label: 'Turrets', max: 3 }
};
const LOG_TAIL = 40; // entries sent with every game state; clients keep what they have already received

const key = (side, slot) => `${side}:${slot}`;
const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

function snapshot(game) {
  if (!game || !Array.isArray(game.players)) return null;
  const heroes = {};
  game.players.forEach((player, side) => {
    (player.team || []).forEach((hero, slot) => {
      heroes[key(side, slot)] = {
        name: hero.name, side, slot,
        hp: hero.currentHP,
        maxHp: hero.HP,
        specialOn: isSpecialOn(hero),
        def: hero.modifiedDefense !== undefined ? hero.modifiedDefense : (hero.Defense !== undefined ? hero.Defense : hero.AC),
        se: clone(hero.statusEffects) || {},
        scaling: clone(hero.scalingBuffs) || {},
        permanent: clone(hero.permanentBuffs) || {},
        conditional: clone(hero.conditionalEffects) || {},
        damageBuffs: (hero.passiveBuffs || []).filter(b => b.stat === 'damage').map(b => ({ value: b.value, source: b.sourceName })),
        accBuffs: (hero.passiveBuffs || []).filter(b => b.stat === 'accuracy').map(b => ({ source: b.sourceName, value: b.value }))
      };
    });
  });
  return {
    heroes,
    twinSpell: game.players.map(p => !!p.twinSpellActive),
    length: (game.log || []).length
  };
}

const ref = h => ({ name: h.name, side: h.side, slot: h.slot });

// Tracks how much of each hero's HP change is still unexplained while an action is turned into entries
class Ledger {
  constructor(before, after) {
    this.before = before.heroes;
    this.after = after.heroes;
    this.left = {};
    Object.keys(this.after).forEach(k => {
      if (this.before[k]) this.left[k] = this.after[k].hp - this.before[k].hp;
    });
    this.claimed = new Set();
  }

  // The hero a result names. Both teams can field the same hero, so prefer the side asked for, then the
  // hero whose HP moved the way the result says, then one no earlier row has used.
  find(name, { side = null, sign = 0, fresh = false } = {}) {
    const candidates = Object.keys(this.after).filter(k => this.after[k].name === name);
    if (candidates.length === 0) return null;
    const score = k => {
      let s = 0;
      if (side !== null && this.after[k].side === side) s += 4;
      if (sign && Math.sign(this.left[k]) === sign) s += 2;
      if (fresh && !this.claimed.has(k)) s += 1;
      return s;
    };
    return candidates.sort((a, b) => score(b) - score(a))[0];
  }

  // Takes up to `amount` (signed) out of what is left for a hero and returns what was really there
  take(k, amount) {
    const left = this.left[k] || 0;
    if (!amount || Math.sign(left) !== Math.sign(amount)) return 0;
    const taken = Math.abs(left) < Math.abs(amount) ? left : amount;
    this.left[k] = left - taken;
    return taken;
  }

  takeAll(k) {
    const left = this.left[k] || 0;
    this.left[k] = 0;
    return left;
  }

  open() {
    return Object.keys(this.left).filter(k => this.left[k] !== 0);
  }
}

// roller: the before-snapshot of the hero that rolled, for the accuracy bonuses it rolled with
function rollOf(piece, vs, roller = null) {
  if (!piece || !piece.attackRoll || !piece.attackTotal) return null;
  const info = piece.advantageInfo || null;
  const roll = {
    d20: piece.attackRoll,
    mod: piece.attackTotal - piece.attackRoll,
    total: piece.attackTotal,
    vs: vs === undefined ? null : vs,
    adv: info ? info.type : null,
    rolls: info ? [info.roll1, info.roll2] : null,
    why: info && info.why ? info.why : null,
    auto: null,
    // For the end-of-battle tally, not drawn: every advantage reason, and the accuracy bonuses (Bless) in the roll
    reasons: info && Array.isArray(info.reasons) ? info.reasons.slice() : [],
    accBonuses: roller && Array.isArray(roller.accBuffs) ? roller.accBuffs.map(b => ({ source: b.source, value: b.value })) : []
  };
  return roll;
}

// New statuses on one hero, as chips
function statusChips(b, a) {
  const chips = [];
  const was = b.se || {};
  const now = a.se || {};
  const poisonGain = (now.poison || 0) - (was.poison || 0);
  // `by` (who gave it) is filled in from the entry or reaction the row ends up on
  if (poisonGain > 0) chips.push({ text: `Poison ${now.poison}`, tone: 'poison', gained: poisonGain, by: null });
  if (!was.silenced && now.silenced) chips.push({ text: 'Silenced', tone: 'bad' });
  // One chip per new taunter (a hero can be taunted by several enemies at once: taunts.js)
  const tauntedBefore = tauntsIn(was).map(t => t.target);
  tauntsIn(now).forEach(t => {
    if (!tauntedBefore.includes(t.target)) chips.push({ text: `Taunted by ${t.target}`, tone: 'bad' });
  });
  if ((!was.disableAttack || !was.disableAttack.active) && now.disableAttack && now.disableAttack.active) chips.push({ text: 'Disarmed', tone: 'bad' });
  if ((!was.stun || !was.stun.active) && now.stun && now.stun.active) chips.push({ text: 'Stunned', tone: 'bad' });
  const defWas = (was.statModifiers && was.statModifiers.Defense) || 0;
  const defNow = (now.statModifiers && now.statModifiers.Defense) || 0;
  if (defNow !== defWas && defNow - defWas !== 0) {
    const change = defNow - defWas;
    chips.push({ text: `${change > 0 ? '+' : '−'}${Math.abs(change)} Def`, tone: change > 0 ? 'defense' : 'bad' });
  }
  if (!was.grantAdvantage && now.grantAdvantage) chips.push({ text: 'Marked', tone: 'bad' });
  if (!was.rideDownDebuff && now.rideDownDebuff) chips.push({ text: 'Ridden Down', tone: 'bad' });
  if (!was.health_link && now.health_link) chips.push({ text: 'Linked', tone: 'bad' });
  if (!was.cannotTargetWithAbility && now.cannotTargetWithAbility) chips.push({ text: 'Bribed', tone: 'bad' });
  if ((now.damageStacks || 0) > (was.damageStacks || 0)) chips.push({ text: `Stack ${now.damageStacks}/3`, tone: 'buff' });
  return chips;
}

// What changed on the acting hero that reads as a note on the entry ("Totems 2/3")
function summonNote(b, a) {
  const notes = [];
  Object.keys(SUMMONS).forEach(field => {
    const was = (b.se && b.se[field]) || 0;
    const now = (a.se && a.se[field]) || 0;
    if (now > was) notes.push(`${SUMMONS[field].label} ${now}/${SUMMONS[field].max}`);
  });
  if (!(b.se && b.se.beast_active) && a.se && a.se.beast_active) notes.push('Beast summoned');
  return notes;
}

// The dice a piece rolled and their sizes, or null. The engine hands them over as a list of values with the sizes
// beside it (damageSides / healSides), as a roll object { rolls, sides }, or (Elemental Strike) as a list of roll
// objects, one per Totem.
function diceOf(roll, sides) {
  if (!roll) return null;
  let dice = Array.isArray(roll) ? roll : roll.rolls;
  let size = Array.isArray(roll) ? sides : roll.sides;
  if (!Array.isArray(dice) || dice.length === 0) return null;
  if (dice.every(d => d && typeof d === 'object' && Array.isArray(d.rolls))) {
    size = dice.every(d => Array.isArray(d.sides)) ? dice.flatMap(d => d.sides) : null;
    dice = dice.flatMap(d => d.rolls);
  }
  if (dice.length === 0 || !dice.every(d => typeof d === 'number')) return null;
  const known = Array.isArray(size) && size.length === dice.length && size.every(n => Number.isInteger(n) && n > 0);
  return { dice, sides: known ? size : null };
}

// Why a basic attack or ability did more than its dice show
const BONUS_LABEL = {
  'Piercing Strike': 'high Defense', 'Stacked Deck': 'crit', 'Iron Will': 'last one standing',
  'Surprise Attack': 'surprise', 'Revenge': 'revenge'
};

function bonusParts(actorBefore, dice, damage, action) {
  if (!Array.isArray(dice) || dice.length === 0 || !damage) return null;
  const rolled = dice.reduce((sum, d) => sum + d, 0);
  let extra = damage - rolled;
  if (extra <= 0) return null;
  const parts = [];
  const stacks = (actorBefore.se && actorBefore.se.damageStacks) || 0;
  if (stacks > 0 && extra > 0) { const v = Math.min(stacks, extra); parts.push({ label: 'Bloodbath', value: v }); extra -= v; }
  (actorBefore.damageBuffs || []).forEach(buff => {
    if (extra <= 0 || buff.value <= 0) return;
    const v = Math.min(buff.value, extra);
    parts.push({ label: buff.source, value: v });
    extra -= v;
  });
  if (extra > 0) parts.push({ label: BONUS_LABEL[action] || (actorBefore.name === 'Arcane Archer' ? 'Arcane Arrows' : 'bonus'), value: extra });
  return parts;
}

function build(game, kind, before, result, meta) {
  const after = meta.after || snapshot(game);
  if (!before || !after) return [];
  const ledger = new Ledger(before, after);
  const B = ledger.before;
  const A = ledger.after;
  const actorKey = meta.actorKey;
  const actor = actorKey && A[actorKey] ? ref(A[actorKey]) : null;
  // The side the actor fights for: a hero Hacker controls fights for Hacker's side (its foes are its own team)
  const controlledBy = actor && meta.controlledBy ? meta.controlledBy : null;
  const actorSide = actor ? (controlledBy ? controlledBy.side : actor.side) : null;
  const foeSide = actor ? 1 - actorSide : null;
  const entries = [];
  const used = new Set(); // heroes whose status chips are already on a row

  // tauntedBy: the hero (by name, on the actor's enemy side) the actor was taunted to Focus when it acted; only on
  // entries of a taunted actor (the Tank legacy counts the damage such an actor deals to its taunter). Taunted by
  // several at once: tauntedBy is the oldest taunter and tauntedByAlso names the others.
  const tauntOf = who => {
    const was = who && B[key(who.side, who.slot)];
    const [first, ...others] = tauntsIn(was && was.se).map(t => t.target);
    if (!first) return {};
    return others.length ? { tauntedBy: first, tauntedByAlso: others } : { tauntedBy: first };
  };
  const makeEntry = (who, action, entryKind, extra = {}) => ({
    actor: who, action, kind: entryKind, when: null, note: null, rows: [], reactions: [], falls: [], revives: [], orderedBy: null,
    ...tauntOf(who), ...extra
  });
  const makeRow = (k, fields = {}) => {
    ledger.claimed.add(k);
    return {
      target: ref(A[k]), roll: null, outcome: 'effect', amount: null, dice: null, sides: null, parts: null, chips: [], killed: false,
      hpBefore: B[k] ? B[k].hp : null, maxHpBefore: B[k] ? B[k].maxHp : null, ...fields
    };
  };
  const attachChips = (row, k) => {
    if (used.has(k)) return;
    used.add(k);
    row.chips.push(...statusChips(B[k], A[k]));
  };
  // A damaging or healing row built from one piece of an engine result
  // roller: the hero that rolled, when it is not actorBefore (an activated special explains no bonus)
  const rowFromPiece = (piece, k, actorBefore, action = null, roller = actorBefore) => {
    const row = makeRow(k, { roll: rollOf(piece, B[k].def, roller) });
    const reported = piece.damage || 0;
    const healed = piece.healing || 0;
    if (row.roll && actorBefore && actorBefore.name === 'Ace' && actorBefore.specialOn !== false && row.roll.d20 === 1 && piece.isCritical) {
      row.roll.auto = 'Ace Up The Sleeve';
      row.roll.total = null;
    }
    if (piece.hit === false) {
      row.outcome = 'miss';
    } else if (reported > 0) {
      const taken = ledger.take(k, -reported);
      row.outcome = piece.isCritical ? 'crit' : 'hit';
      row.amount = -reported;
      if (taken === 0 && B[k].hp > 0 && A[k].hp === B[k].hp) { row.outcome = 'blocked'; row.amount = 0; }
      const rolled = diceOf(piece.damageRoll, piece.damageSides);
      if (rolled) {
        row.dice = rolled.dice;
        row.sides = rolled.sides;
        if (actorBefore) row.parts = bonusParts(actorBefore, rolled.dice, reported, action);
      }
      if (row.roll && piece.isCritical && row.roll.d20 < 20 && row.roll.d20 !== 1 && !row.roll.why) row.roll.why = 'Critical Strikes';
    } else if (healed > 0) {
      ledger.take(k, healed);
      row.outcome = 'heal';
      row.amount = healed;
      const rolled = diceOf(piece.healRoll, piece.healSides);
      if (rolled) { row.dice = rolled.dice; row.sides = rolled.sides; }
    } else if (row.roll && piece.hit !== false && piece.damage === 0) {
      row.outcome = 'blocked';
      row.amount = 0;
      // The damage it rolled before it was stopped (Arcane Shield): the board rolls it, then the shield breaks
      const rolled = diceOf(piece.damageRoll, piece.damageSides);
      if (rolled) { row.dice = rolled.dice; row.sides = rolled.sides; }
      if (piece.isCritical) row.crit = true;
    }
    attachChips(row, k);
    return row;
  };

  // ---- the action itself ----
  let main = null;
  const pieces = []; // named things the engine says also happened: { caster, special, target, damage, healing, raw }
  let treatyRolls = null; // Peace Treaty: the heal roll of each hero, by place
  // The dice one hero rolled in an effect that hits many, each with its own roll (Aura of Death, Endless Burn,
  // Peace Treaty). The engine lists them by place: areaRolls [{ side, slot, rolls, sides }]
  const areaDice = (list, k) => {
    const own = (list || []).find(r => r && key(r.side, r.slot) === k);
    return own ? diceOf(own.rolls, own.sides) : null;
  };
  const healDice = {}; // hero name -> { rolls, sides }: the dice an ability healed it with
  const drains = []; // { casterKey, row }: lifesteal hits; their caster heals for that damage
  const recoils = []; // { casterKey, dice, sides }: what an ability's recoil rolled against its own caster
  const addPieces = (list, when) => (list || []).forEach(p => { if (p && typeof p === 'object') pieces.push({ raw: p, when }); });

  if (kind === 'attack') {
    main = makeEntry(actor, 'Attack', 'attack');
    const k = ledger.find(result.target, { side: foeSide });
    if (k) {
      const piece = {
        attackRoll: result.attackRoll, attackTotal: result.attackTotal, advantageInfo: result.advantageInfo,
        hit: result.hit, isCritical: result.isCritical, damage: result.monkDeflected ? 0 : result.damage,
        damageRoll: result.damageRoll, damageSides: result.damageSides
      };
      const row = rowFromPiece(piece, k, B[actorKey]);
      if (result.monkDeflected) { row.outcome = 'deflected'; row.amount = 0; }
      main.rows.push(row);
    }
    entries.push(main);
    addPieces(result.statusEffects, null);
    addPieces(result.deathTriggerEffects, null);
  } else if (kind === 'ability') {
    const results = result.results || [];
    main = makeEntry(actor, meta.abilityName || result.ability || 'Ability', 'ability');
    entries.push(main);
    const damageDice = {};
    results.forEach(r => { if (r.type === 'damage' && r.target && r.damageRoll) damageDice[r.target] = { roll: r.damageRoll, sides: r.damageSides }; });
    // The healing dice each hero was healed with (two heals on one hero: all their dice)
    results.forEach(r => {
      if (r.type !== 'heal' || !r.target || !(r.healing > 0)) return;
      const rolled = diceOf(r.healRoll, r.healSides);
      if (!rolled) return;
      const was = healDice[r.target] || { rolls: [], sides: [] };
      healDice[r.target] = {
        rolls: [...was.rolls, ...rolled.dice],
        sides: was.sides && rolled.sides ? [...was.sides, ...rolled.sides] : null
      };
    });
    let commanded = null;
    results.forEach(r => {
      if (r.type === 'ability_comprehensive') {
        const own = !r.caster || !actor || r.caster === actor.name;
        const isHeal = !r.damage && r.healing > 0;
        const casterKey = own ? actorKey : ledger.find(r.caster, { side: actorSide });
        const casterSide = own ? actorSide : (casterKey ? A[casterKey].side : actorSide);
        // An attack (it rolled, hit or missed) lands on the other team; a heal or a self-buff on the caster's own
        const offensive = r.damage > 0 || !!r.attackRoll || r.hit === false;
        const casterName = own ? actor && actor.name : r.caster;
        const onOwnSide = !offensive && (isHeal || r.target === casterName);
        // Its own heal or buff lands on the actor itself: a stolen hero sits on the other side from the side it
        // fights for, where the same hero may stand too
        const k = own && onOwnSide && actorKey && r.target === casterName ? actorKey : typeof r.target === 'string'
          ? ledger.find(r.target, { side: onOwnSide ? casterSide : 1 - casterSide, sign: isHeal ? 1 : (r.damage ? -1 : 0), fresh: true })
          : null;
        let entry = main;
        if (!own && casterKey) {
          // An ally acting on this hero's order (Timekeeper's Chrono Shift)
          if (!commanded || commanded.actor.slot !== A[casterKey].slot) {
            commanded = makeEntry(ref(A[casterKey]), r.abilityName || 'Ability', 'ability', { note: `ordered by ${actor.name}`, orderedBy: { side: actor.side, slot: actor.slot } });
            entries.push(commanded);
            if (main.rows.length === 0) main.rows.push(makeRow(casterKey));
          }
          entry = commanded;
        }
        if (!k) return;
        const dealt = damageDice[r.target];
        const healed = healDice[r.target];
        // (no damage result: the entry's own dice, Vitality Drain's; the heal it gives back is that damage, not a roll)
        const piece = {
          ...r, damageRoll: dealt ? dealt.roll : r.damageRoll, damageSides: dealt ? dealt.sides : r.damageSides,
          healRoll: healed && healed.rolls, healSides: healed && healed.sides
        };
        const row = rowFromPiece(piece, k, casterKey ? B[casterKey] : null, entry.action);
        if (r.lifesteal && casterKey && row.dice && row.amount < 0) drains.push({ casterKey, row });
        const recoil = r.recoil && diceOf(r.recoil.rolls, r.recoil.sides);
        if (recoil && casterKey && !recoils.some(x => x.casterKey === casterKey)) recoils.push({ casterKey, ...recoil });
        entry.rows.push(row);
      } else if (r.type === 'attack' && r.attacker) {
        // An ally's basic attack on this hero's order (Diplomat's Declare War)
        const casterKey = ledger.find(r.attacker, { side: actorSide });
        const k = ledger.find(r.target, { side: foeSide, sign: -1 });
        if (!casterKey || !k) return;
        const entry = makeEntry(ref(A[casterKey]), 'Attack', 'attack', { note: `ordered by ${actor.name}`, orderedBy: { side: actor.side, slot: actor.slot } });
        entry.rows.push(rowFromPiece(r, k, B[casterKey]));
        entries.push(entry);
      } else if (r.type === 'special_comprehensive' && actor && r.caster === actor.name && r.attackRoll && r.target) {
        // The hero's own second mode (Beast Tamer's Command Attack)
        const k = ledger.find(r.target, { side: foeSide, sign: -1 });
        if (k) { main.action = r.specialName === 'Command Beast' ? 'Command Attack' : r.specialName; main.rows.push(rowFromPiece(r, k, B[actorKey])); }
      } else if (r.type === 'one_two_punch_activated') {
        main.note = 'attacks again';
      } else if (r.type === 'special_comprehensive' || r.type === 'counter_attack' || r.type === 'protective_gear') {
        pieces.push({ raw: r, when: null });
      }
    });
    addPieces(result.deathTriggerEffects, null);
    // Hack: the target's row is a hit (it took control) or a miss, not an empty effect. On Chrono Shift's order
    // the row is on Hacker's own entry ("ordered by Timekeeper"), not on Timekeeper's
    const hack = results.find(r => r.type === 'hack');
    if (hack) {
      const row = [].concat(...entries.map(e => e.rows)).find(x => x.target.name === hack.target && x.target.side === foeSide);
      if (row) {
        row.outcome = hack.hit ? 'hit' : 'miss';
        row.amount = null;
        if (hack.controlled) row.chips.push({ text: 'Hacked', tone: 'bad' });
      }
    }
    // Medic's Triage cleansed its ally: a chip on that ally's heal row
    results.filter(r => r.type === 'cleanse' && r.target && (r.removed || []).length > 0).forEach(r => {
      const row = [].concat(...entries.map(e => e.rows)).find(x => x.target.name === r.target && x.outcome === 'heal');
      if (row) row.chips.push({ text: 'Cleansed', tone: 'good' });
    });
    // The Totems Elemental Strike struck with, after its own summon (the note shows them only when the count rose)
    entries.forEach(entry => {
      if (entry.action !== 'Elemental Strike' || !entry.actor) return;
      const struck = results.find(r => r.type === 'damage' && r.caster === entry.actor.name && typeof r.totemCount === 'number');
      const shaman = A[key(entry.actor.side, entry.actor.slot)];
      entry.totems = struck ? struck.totemCount : ((shaman && shaman.se.totem_count) || 0);
    });
    // "Call Beast / Command Attack" is one ability with two modes
    if (main.action.includes(' / ')) main.action = main.action.split(' / ')[main.rows.length ? 1 : 0];
  } else if (kind === 'special') {
    main = makeEntry(actor, meta.specialName || 'Special', 'special');
    entries.push(main);
    (result.results || []).forEach(r => {
      if ((r.type === 'damage' || r.type === 'miss') && r.target) {
        const k = ledger.find(r.target, { sign: r.type === 'damage' ? -1 : 0, fresh: true });
        if (k) main.rows.push(rowFromPiece({ ...r, hit: r.type === 'damage' && r.hit !== false }, k, null, null, actorKey ? B[actorKey] : null));
      }
    });
    const treaty = (result.results || []).find(r => r.type === 'special_comprehensive' && Array.isArray(r.areaRolls));
    if (treaty) treatyRolls = treaty.areaRolls;
    addPieces(result.deathTriggerEffects, null);
  } else if (kind === 'turn') {
    addPieces(result.endTurnEffects, 'end');
    addPieces(result.turnStartEffects, 'start');
    // A fall in the turn change (a Turret, Aura of Death) can set off Explosion or System Failure
    addPieces(result.deathTriggerEffects, null);
  }

  // ---- what answered it: specials the engine named ----
  const HIDDEN = new Set(['attack_roll', 'death', 'silence_expired', 'attack_disable_expired', 'stun_expired', 'taunt_expired', 'stat_modifier_expired', 'damage', 'heal', 'status_applied']);
  const AREA = new Set(['Aura of Death', 'Endless Burn', 'Poison Aura', 'Peace Treaty']);
  const auras = []; // each Poison Aura that fired: the log object that shows it (its actor is the Shroomguard)
  const auraSeen = new Set();
  // The hero a Paladin's Shield of Faith taunted in this action (the Paladin is on the other side)
  const hasSof = snap => tauntsIn(snap.se).some(t => t.source === 'Shield of Faith');
  const sofTaunted = Object.keys(A).find(k => B[k] && hasSof(A[k]) && !hasSof(B[k]));
  // Both teams can field the named hero: the side whose copy of it reacted (null: no preference)
  const TURN_EFFECTS = new Set(['Turret', 'Healing Word', 'Aura of Death', 'Endless Burn']);
  // 'Shield Bash' is Warden's Retaliation under its old name (a game started before 2026-11-29)
  const DEFENDS = new Set(['Deflect', 'Retaliation', 'Shield Bash', 'Shield of Faith', 'Protective Gear', 'Arcane Shield', 'Vanish', 'Poison Aura', 'Anti-Magic Field']);
  const OWN = new Set(['Twin Spell', 'Ace Up The Sleeve']);
  const sideOf = t => (t && typeof t.side === 'number' ? t.side : null);
  const casterSideFor = (name, action, when) => {
    const named = Object.keys(A).filter(k => A[k].name === name && B[k]);
    if (TURN_EFFECTS.has(action)) {
      // The side whose turn ends, or starts
      if (when) return sideOf(when === 'start' ? meta.turnAfter : meta.turn);
      return actor ? actor.side : null;
    }
    if (action === 'Explosion') {
      const fell = named.filter(k => B[k].hp > 0 && A[k].hp <= 0);
      if (fell.length === 1) return A[fell[0]].side;
      return actor ? 1 - actorSide : null;
    }
    if (DEFENDS.has(action)) {
      if (action === 'Shield of Faith' && sofTaunted) return 1 - A[sofTaunted].side;
      if (action === 'Poison Aura') {
        // The Shroomguard that was hurt
        const hurt = named.filter(k => A[k].hp < B[k].hp);
        if (hurt.length === 1) return A[hurt[0]].side;
      }
      if (actor) return 1 - actorSide;
      // A turn change: the side the ending turn struck
      const ending = sideOf(meta.turn);
      return ending === null ? null : 1 - ending;
    }
    if (OWN.has(action)) return actor ? actor.side : null;
    return null;
  };
  // A hero the engine names as an object (System Failure), or as a place, to its key
  const keyOfHero = h => {
    if (!h || typeof h !== 'object') return null;
    if (h.currentHP === undefined && typeof h.side === 'number' && typeof h.slot === 'number') return A[key(h.side, h.slot)] ? key(h.side, h.slot) : null;
    let found = null;
    (game.players || []).forEach((player, side) => { const slot = (player.team || []).indexOf(h); if (slot !== -1) found = key(side, slot); });
    return found && A[found] ? found : null;
  };
  pieces.forEach(({ raw: p, when }) => {
    if (HIDDEN.has(p.type)) return;
    if (p.type === 'system_failure') {
      // Hacker fell and its killer lost its special: a reaction on the killing action, by Hacker
      const hackerKey = keyOfHero(p.hacker);
      const killerKey = keyOfHero(p.killer);
      if (!killerKey) return;
      const text = `${A[killerKey].name} lost ${p.special}`;
      const reaction = {
        actor: hackerKey ? ref(A[hackerKey]) : null, action: 'System Failure', text,
        rows: [makeRow(killerKey, { chips: [{ text: 'Special lost', tone: 'bad' }] })]
      };
      if (main) main.reactions.push(reaction);
      else entries.push(makeEntry(reaction.actor, 'System Failure', 'special', { note: text, rows: reaction.rows }));
      return;
    }
    if (p.type === 'last_rites') {
      // Medic's Last Rites: an ally fell, Medic and each other living ally healed with its own 1D6
      const medicKey = keyOfHero(p.medic);
      const reaction = { actor: medicKey ? ref(A[medicKey]) : null, action: p.specialName || 'Last Rites', text: null, rows: [] };
      (p.heals || []).forEach(h => {
        const k = keyOfHero(h.hero);
        if (!k) return;
        const taken = ledger.take(k, h.healing) || 0;
        const row = makeRow(k, { outcome: 'heal', amount: taken || h.healing, taken });
        const rolled = diceOf(h.healRoll, h.healSides);
        if (rolled) { row.dice = rolled.dice; row.sides = rolled.sides; }
        attachChips(row, k);
        reaction.rows.push(row);
      });
      if (main) main.reactions.push(reaction);
      else entries.push(makeEntry(reaction.actor, reaction.action, 'special', { rows: reaction.rows }));
      return;
    }
    let casterName = p.caster || p.source || p.defender || null;
    let action = p.specialName || null;
    if (p.type === 'poison_damage') { casterName = null; action = 'Poison'; }
    if (p.type === 'turret_attack') action = 'Turret';
    if (p.type === 'healing_word' || p.type === 'druid_healing') action = 'Healing Word';
    if (p.type === 'counter_attack') action = 'Retaliation';
    if (p.type === 'protective_gear') action = 'Protective Gear';
    if (p.type === 'monk_deflect' || p.type === 'monk_deflect_counter') action = 'Deflect';
    if (!action) return;
    // These are read off the state below, so they show once, when they actually take effect
    if (action === 'Vanish' || action === 'Arcane Shield') return;
    const casterKey = casterName ? ledger.find(casterName, { side: casterSideFor(casterName, action, when) }) : null;
    const reaction = { actor: casterKey ? ref(A[casterKey]) : null, action, text: null, rows: [] };

    const amount = p.damage ? -p.damage : (p.healing || p.healAmount || 0);
    const targetName = typeof p.target === 'string' ? p.target : (p.attacker && p.type === 'counter_attack' ? p.attacker : null);
    // Poison Aura changes no HP: what the acting hero's own action did to it (Vitality Drain's heal) stays for its
    // own row on the action, below
    const actorsOwn = k => action === 'Poison Aura' && k === actorKey && (ledger.left[k] || 0) !== 0;
    if (AREA.has(action)) {
      ledger.open().filter(k => !actorsOwn(k)).forEach(k => {
        const taken = ledger.takeAll(k);
        const row = makeRow(k, { outcome: taken > 0 ? 'heal' : 'hit', amount: taken });
        // Its own roll (Aura of Death, Endless Burn)
        const rolled = areaDice(p.areaRolls, k);
        if (rolled) { row.dice = rolled.dice; row.sides = rolled.sides; }
        attachChips(row, k);
        reaction.rows.push(row);
      });
      if (action === 'Poison Aura') {
        Object.keys(A).forEach(k => {
          if (used.has(k) || actorsOwn(k)) return;
          const chips = statusChips(B[k], A[k]).filter(c => c.tone === 'poison');
          if (chips.length) { used.add(k); reaction.rows.push(makeRow(k, { chips })); }
        });
        reaction.text = 'everyone gains 1 Poison';
        reaction.rows = reaction.rows.filter(r => r.amount);
      }
    } else if (targetName && amount) {
      // Damage lands on the reacting hero's enemies, a heal on its own side (both teams can field the target)
      const targetSide = reaction.actor ? (amount < 0 ? 1 - reaction.actor.side : reaction.actor.side) : null;
      // A hero Hacker controls stands on its own side: its old team's answer (Retaliation, Deflect) hits it there
      const onControlled = controlledBy && amount < 0 && targetName === actor.name && reaction.actor && reaction.actor.side === actor.side;
      const k = onControlled ? actorKey : ledger.find(targetName, { side: targetSide, sign: Math.sign(amount), fresh: true });
      if (k) {
        const taken = ledger.take(k, amount) || 0;
        // `taken` is the HP it really moved; a shot that moved none reads as blocked
        const row = makeRow(k, { outcome: amount > 0 ? 'heal' : 'hit', amount: taken || amount, taken });
        // Damage that moved no HP on a standing hero was stopped (Protective Gear): it reads as blocked, like a main row
        if (amount < 0 && taken === 0 && B[k].hp > 0 && A[k].hp === B[k].hp) { row.outcome = 'blocked'; row.amount = 0; }
        // The dice it rolled (a Turret's shot, Healing Word, Explosion)
        const rolled = amount < 0 ? diceOf(p.damageRoll, p.damageSides) : diceOf(p.healRoll, p.healSides);
        if (rolled) { row.dice = rolled.dice; row.sides = rolled.sides; }
        attachChips(row, k);
        reaction.rows.push(row);
      }
    }
    if (action === 'Protective Gear') reaction.text = 'turret sacrificed, damage blocked';
    if (action === 'Arcane Shield') reaction.text = 'damage blocked';
    if (action === 'Vanish') reaction.text = "can't be Focused until its next turn";
    if (action === 'Twin Spell') reaction.text = 'may cast again';
    if (action === 'Shield of Faith') {
      const taunted = sofTaunted;
      if (taunted) { const row = makeRow(taunted); attachChips(row, taunted); reaction.rows.push(row); }
    }
    let holder = reaction;
    if (when) {
      // Start- and end-of-turn effects stand on their own
      const entry = makeEntry(reaction.actor, action, action === 'Poison' ? 'effect' : 'special', { when, note: reaction.text, rows: reaction.rows });
      if (action === 'Poison' && reaction.rows[0]) { entry.actor = reaction.rows[0].target; }
      entries.push(entry);
      holder = entry;
    } else if (main) {
      main.reactions.push(reaction);
    } else {
      holder = makeEntry(reaction.actor, action, 'special', { note: reaction.text, rows: reaction.rows });
      entries.push(holder);
    }
    if (action === 'Poison Aura' && !auraSeen.has(p)) { auraSeen.add(p); auras.push({ holder }); }
  });

  // ---- sudden death: every standing hero lost HP at the turn's end (endTurn, or a Mech's Self Destruct) ----
  const raisedAfterSuddenDeath = new Set(); // Angels whose Resurrect the sudden-death entry already shows
  const suddenFell = new Set(); // heroes sudden death took to 0: its row is the blow that defeated them
  let suddenEntry = null;
  const sudden = result.suddenDeath || (result.results || []).find(r => r && r.type === 'sudden_death');
  if (sudden && Array.isArray(sudden.hits)) {
    const entry = makeEntry(null, 'Sudden death', 'effect', {
      when: 'end', note: `every hero loses ${sudden.loss} health`, suddenDeath: { turn: sudden.turn, loss: sudden.loss }
    });
    // Both teams fell to it: who had more health just before (winnerSide null: equal, a tie)
    if (sudden.tieBreak) entry.suddenDeath.tieBreak = { health: sudden.tieBreak.health.slice(), winnerSide: sudden.tieBreak.winnerSide };
    suddenEntry = entry;
    sudden.hits.forEach(hit => {
      const k = key(hit.side, hit.slot);
      if (!A[k] || !B[k]) return;
      if (hit.lost > 0 && hit.hp <= 0) suddenFell.add(k);
      const raised = hit.hp <= 0 && A[k].hp > 0; // fell to it, and an Angel raised it
      if (raised) ledger.takeAll(k);
      else ledger.take(k, -hit.lost);
      const row = makeRow(k, { outcome: 'hit', amount: -hit.lost, killed: raised });
      attachChips(row, k);
      entry.rows.push(row);
      if (raised) {
        const angel = Object.keys(A).find(x => A[x].side === A[k].side && B[x] && !B[x].se.resurrectUsed && A[x].se.resurrectUsed);
        if (angel) raisedAfterSuddenDeath.add(angel);
        entry.reactions.push({
          actor: angel ? ref(A[angel]) : null, action: 'Resurrect', text: null,
          rows: [makeRow(k, { outcome: 'heal', amount: A[k].hp, chips: [{ text: `back at ${A[k].hp} HP`, tone: 'good' }] })]
        });
      }
    });
    // After the turn's end effects, before the next turn's start effects
    const firstStart = entries.findIndex(e => e.when === 'start');
    entries.splice(firstStart === -1 ? entries.length : firstStart, 0, entry);
  }

  const host = main || entries[entries.length - 1] || null;
  const react = (heroKey, action, text, rows = []) => {
    const reaction = { actor: heroKey ? ref(A[heroKey]) : null, action, text, rows };
    const named = (host ? host.reactions : []).find(r => r.action === action && r.actor && heroKey && r.actor.slot === A[heroKey].slot && r.actor.side === A[heroKey].side);
    if (named) { if (!named.text) named.text = text; return named; }
    if (host) host.reactions.push(reaction);
    else entries.push(makeEntry(reaction.actor, action, 'special', { note: text, rows }));
    return reaction;
  };

  // ---- what the engine did not name: read it off the state ----
  Object.keys(A).forEach(k => {
    const b = B[k];
    const a = A[k];
    if (!b) return;
    // Health Link passes the Angel's damage on
    if (b.se.health_link && ledger.left[k] < 0 && !a.se.health_link) {
      const taken = ledger.takeAll(k);
      const angel = ledger.find(b.se.health_link.source, { side: 1 - a.side });
      react(angel, 'Health Link', null, [makeRow(k, { outcome: 'hit', amount: taken })]);
    }
    if (!b.se.arcaneShieldUsed && a.se.arcaneShieldUsed) react(k, 'Arcane Shield', 'damage blocked');
    if (!b.se.untargetable && a.se.untargetable) react(k, 'Vanish', "can't be Focused until its next turn");
    if (!(b.permanent && b.permanent.Dismount) && a.permanent && a.permanent.Dismount) react(k, 'Dismount', '−3 Defense, ability lost');
    const wallWas = (b.se.windWallAC && b.se.windWallAC.bonus) || 0;
    const wallNow = (a.se.windWallAC && a.se.windWallAC.bonus) || 0;
    if (wallNow > wallWas) react(k, 'Wind Wall', `+${wallNow - wallWas} Defense until its next turn`);
    if ((a.scaling.defense || 0) > (b.scaling.defense || 0) || (a.scaling.damage || 0) > (b.scaling.damage || 0)) {
      react(k, 'Last Stand', `+${(a.scaling.defense || 0) - (b.scaling.defense || 0)} Defense, +${(a.scaling.damage || 0) - (b.scaling.damage || 0)}D6 damage`);
    }
    const accuracyGained = (a.scaling.accuracy || 0) - (b.scaling.accuracy || 0);
    if (accuracyGained > 0) react(k, 'Plane Walker', `+${accuracyGained} Accuracy`);
    const diceWas = (b.scaling.collectedDice || []).length;
    const diceNow = a.scaling.collectedDice || [];
    if (diceNow.length > diceWas) {
      const collected = react(k, 'Collect Weapons', diceNow.slice(diceWas).map(d => `+${d.dice} from ${d.from}`).join(', '));
      collected.sets = diceNow.length - diceWas;
    }
    Object.keys(a.conditional || {}).forEach(name => {
      if (a.conditional[name] && !(b.conditional && b.conditional[name]) && (name === 'Frenzy' || name === 'Desperate Blows')) {
        react(k, name, name === 'Frenzy' ? 'two attacks per turn' : 'attacks have advantage');
      }
    });
    const turretsLost = ((b.se.turret_count || 0) - (a.se.turret_count || 0));
    if (turretsLost > 0 && kind !== 'turn') react(k, 'Protective Gear', 'turret sacrificed, damage blocked');
    // Killed and raised by the same action: HP never reads 0 in between
    if (!b.se.resurrectUsed && a.se.resurrectUsed && main && !raisedAfterSuddenDeath.has(k)) {
      const raised = main.rows.find(row => row.target.side === a.side && row.amount < 0 && -row.amount >= B[key(row.target.side, row.target.slot)].hp);
      if (raised) {
        const rk = key(raised.target.side, raised.target.slot);
        ledger.takeAll(rk);
        raised.killed = true;
        react(k, 'Resurrect', null, [makeRow(rk, { outcome: 'heal', amount: A[rk].hp, chips: [{ text: `back at ${A[rk].hp} HP`, tone: 'good' }] })]);
      }
    }
    if (b.hp <= 0 && a.hp > 0) {
      const taken = ledger.takeAll(k);
      const angel = Object.keys(A).find(x => A[x].side === a.side && !B[x].se.resurrectUsed && A[x].se.resurrectUsed);
      const row = makeRow(k, { outcome: 'heal', amount: taken, chips: [{ text: `back at ${a.hp} HP`, tone: 'good' }] });
      react(angel || k, angel ? 'Resurrect' : 'Rebirth', null, [row]);
    }
  });
  before.twinSpell.forEach((was, side) => {
    if (!was && after.twinSpell[side] && actor && actorSide === side) react(actorKey, 'Twin Spell', 'may cast again');
  });

  // ---- anything still unexplained ----
  if (main) {
    const summons = actorKey && B[actorKey] ? summonNote(B[actorKey], A[actorKey]) : [];
    if (summons.length) main.note = [main.note, ...summons].filter(Boolean).join(' · ');
    // A hit that a shield or a deflect stopped reads as stopped, not as a miss or an empty row
    main.reactions = main.reactions.filter(r => r.rows.length || r.text);
    main.reactions.forEach(r => {
      if (!r.actor) return;
      if (r.action === 'Arcane Shield' || r.action === 'Protective Gear') {
        main.rows.forEach(row => { if (row.target.side === r.actor.side && row.target.slot === r.actor.slot && !row.amount && row.outcome !== 'miss') { row.outcome = 'blocked'; row.amount = 0; } });
      }
      if (r.action === 'Deflect') {
        main.rows.forEach(row => { if (row.outcome === 'miss' && row.roll && row.roll.vs !== null && row.roll.total >= row.roll.vs) row.outcome = 'deflected'; });
      }
    });
    // A heal the ability rolled on this hero (Divine Smite's ally, a self heal), or its own Peace Treaty roll
    const healRolledOn = (k, taken) => {
      if (taken <= 0) return null;
      const own = healDice[A[k].name];
      if (!own) return areaDice(treatyRolls, k);
      delete healDice[A[k].name];
      return { dice: own.rolls, sides: own.sides };
    };
    // A lifesteal heal shows the dice of the damage it drained (copies), and where the life came from
    const drainedHeal = (k, taken) => {
      const drain = taken > 0 ? drains.find(d => d.casterKey === k) : null;
      if (!drain) return null;
      return { dice: drain.row.dice.slice(), sides: drain.row.sides && drain.row.sides.slice(), from: { ...drain.row.target } };
    };
    // The recoil an ability rolled against its own caster
    const recoilOn = (k, taken) => {
      const recoil = taken < 0 ? recoils.find(x => x.casterKey === k) : null;
      return recoil ? { dice: recoil.dice.slice(), sides: recoil.sides && recoil.sides.slice(), recoil: true } : null;
    };
    const withDice = (row, rolled) => {
      if (rolled) { row.dice = rolled.dice; row.sides = rolled.sides; }
      if (rolled && rolled.from) row.drainedFrom = rolled.from;
      if (rolled && rolled.recoil) row.recoil = true;
      return row;
    };
    ledger.open().forEach(k => {
      const taken = ledger.takeAll(k);
      const already = main.rows.some(row => row.target.side === A[k].side && row.target.slot === A[k].slot && row.amount);
      if (k === actorKey && already) return; // Self Destruct: the hero's own row already says it
      if (k === actorKey && kind !== 'special') {
        // The action cost or fed the hero that used it (recoil, lifesteal, Soul Harvest)
        const full = taken > 0 && A[k].hp >= A[k].maxHp && main.rows.some(r => A[key(r.target.side, r.target.slot)].hp <= 0);
        const row = makeRow(k, { outcome: taken > 0 ? 'heal' : 'hit', amount: taken, chips: [{ text: taken > 0 ? (full ? 'healed to full' : 'self heal') : 'recoil', tone: taken > 0 ? 'good' : 'bad' }] });
        withDice(row, drainedHeal(k, taken) || recoilOn(k, taken) || healRolledOn(k, taken));
        attachChips(row, k);
        main.rows.push(row);
      } else {
        const row = withDice(makeRow(k, { outcome: taken > 0 ? 'heal' : 'hit', amount: taken }), drainedHeal(k, taken) || recoilOn(k, taken) || healRolledOn(k, taken));
        attachChips(row, k);
        main.rows.push(row);
      }
    });
    // Statuses on heroes no row mentions (a self-buff, a cleanse, a mark)
    Object.keys(A).forEach(k => {
      if (!B[k]) return;
      const cleansed = (B[k].se.poison || 0) > 0 && (A[k].se.poison || 0) === 0 && A[k].hp > 0;
      if (used.has(k)) {
        // A cleansed ally that already has a row (it was also healed): the mark goes on that row
        if (!cleansed || B[k].hp <= 0) return;
        // (a hero defeated and raised by this action lost its Poison by dying, not by a cleanse)
        const rows = entries.flatMap(e => [...e.rows, ...e.reactions.flatMap(r => r.rows)])
          .filter(row => row.target.side === A[k].side && row.target.slot === A[k].slot);
        if (rows.length === 0 || rows.some(row => row.killed)) return;
        // (Triage's "Cleansed" already says it)
        if (!rows[0].chips.some(c => c.text === 'Poison cleansed' || c.text === 'Cleansed')) rows[0].chips.push({ text: 'Poison cleansed', tone: 'good' });
        return;
      }
      const chips = statusChips(B[k], A[k]);
      if (cleansed) chips.push({ text: 'Poison cleansed', tone: 'good' });
      if (chips.length === 0) return;
      used.add(k);
      main.rows.push(makeRow(k, { chips }));
    });
  } else {
    ledger.open().forEach(k => {
      const taken = ledger.takeAll(k);
      const row = makeRow(k, { outcome: taken > 0 ? 'heal' : 'hit', amount: taken });
      entries.push(makeEntry(ref(A[k]), taken > 0 ? 'Healed' : 'Damage', 'effect', { when: 'end', rows: [row] }));
    });
  }

  // ---- deaths ----
  const fallen = Object.keys(A).filter(k => B[k] && B[k].hp > 0 && A[k].hp <= 0);
  const stillDown = fallen.filter(k => A[k].hp <= 0);
  const lastEntry = entries[entries.length - 1];
  entries.forEach(entry => {
    const mark = rows => rows.forEach(row => {
      const k = key(row.target.side, row.target.slot);
      if (!fallen.includes(k) || !(row.amount < 0)) return;
      // A hero sudden death took to 0 was defeated by that loss alone (not by a Poison tick before it)
      if (suddenFell.has(k) && entry !== suddenEntry) return;
      row.killed = true;
    });
    mark(entry.rows);
    entry.reactions.forEach(r => mark(r.rows));
  });
  // Who sudden death defeated falls under its own entry; any other fall under the last entry, as always
  const suddenDown = stillDown.filter(k => suddenFell.has(k));
  const rest = suddenEntry ? stillDown.filter(k => !suddenFell.has(k)) : stillDown;
  if (suddenEntry) suddenEntry.falls = suddenDown.map(k => ref(A[k]));
  if (lastEntry === suddenEntry && suddenEntry) suddenEntry.falls.push(...rest.map(k => ref(A[k])));
  else if (lastEntry) lastEntry.falls = rest.map(k => ref(A[k]));
  else if (rest.length) entries.push(makeEntry(null, 'Defeated', 'effect', { falls: rest.map(k => ref(A[k])) }));

  // ---- Hacker's control ----
  if (controlledBy) {
    const isActor = who => !!who && who.side === actor.side && who.slot === actor.slot;
    const by = { name: controlledBy.name, side: controlledBy.side, slot: controlledBy.slot };
    entries.forEach(entry => {
      // What the stolen hero did, and what allies did on its order (Chrono Shift, Declare War)
      if (isActor(entry.actor) || isActor(entry.orderedBy)) entry.controlledBy = { ...by };
      entry.reactions.forEach(r => { if (isActor(r.actor)) r.controlledBy = { ...by }; });
    });
    if (main) main.note = [`hacked by ${controlledBy.name}`, main.note].filter(Boolean).join(' · ');
  }
  // Control came back: one line on the stolen hero, none when it fell (its fall already shows) or the battle ended
  (result.controlEffects || []).forEach(c => {
    if (!c || c.type !== 'control_return' || !c.hero || c.reason === 'hero_fell' || c.reason === 'game_over') return;
    const k = key(c.hero.side, c.hero.slot);
    if (!A[k]) return;
    if (c.reason === 'done' && !c.acted) entries.push(makeEntry(ref(A[k]), 'Hack', 'effect', { note: "hacked, but can't act" }));
    entries.push(makeEntry(ref(A[k]), 'Hack', 'effect', { note: 'back with its team' }));
  });

  // ---- for the end-of-battle tally, not drawn ----
  const pos = h => (h ? { side: h.side, slot: h.slot } : null);
  // Poison Aura gives every hero 1 stack each time it fires, inside the same action. Those stacks are the
  // Shroomguard's (`poisonGiven` on its reaction), not the action's: take them out of each Poison chip's `gained`.
  if (auras.length) {
    const fromAura = {};
    Object.keys(A).forEach(k => {
      if (!B[k]) return;
      const gain = (A[k].se.poison || 0) - (B[k].se.poison || 0);
      fromAura[k] = Math.max(0, Math.min(auras.length, gain));
    });
    auras.forEach(aura => { aura.holder.poisonGiven = []; });
    // One stack per hero from each aura, in the order they fired
    Object.keys(fromAura).forEach(k => {
      for (let i = 0; i < fromAura[k]; i++) auras[i].holder.poisonGiven.push({ side: A[k].side, slot: A[k].slot, gained: 1 });
    });
    const allRows = entries.flatMap(e => [...e.rows, ...e.reactions.flatMap(r => r.rows)]);
    allRows.forEach(row => row.chips.forEach(c => {
      const k = key(row.target.side, row.target.slot);
      if (c.tone === 'poison' && c.gained && fromAura[k]) c.gained -= fromAura[k];
    }));
  }
  const giveBy = (rows, giver) => rows.forEach(row => row.chips.forEach(c => { if (c.tone === 'poison' && c.gained) c.by = giver; }));
  // Heroes still standing on each side after the action
  const standing = [0, 0];
  Object.keys(A).forEach(k => { if (A[k].hp > 0 && (A[k].side === 0 || A[k].side === 1)) standing[A[k].side] += 1; });
  entries.forEach(entry => {
    entry.standing = standing.slice();
    const b = entry.actor ? B[key(entry.actor.side, entry.actor.slot)] : null;
    entry.actorHpBefore = b ? b.hp : null;
    entry.actorMaxHp = b ? b.maxHp : null;
    // Poison was given by the hero whose action or reaction the row is on; a Poison tick's actor is the poisoned hero
    // (a hero Hacker controlled gives Poison for no hero's legacy or career)
    giveBy(entry.rows, entry.kind === 'effect' || entry.controlledBy ? null : pos(entry.actor));
    entry.reactions.forEach(r => giveBy(r.rows, pos(r.actor)));
  });

  // An action with nothing to show (an expired status, an empty turn change) is not an entry
  return entries.filter(e => e === main || e.rows.length || e.reactions.length || e.falls.length || e.note);
}

// Appends the entries for one action to the game's log
function record(game, kind, before, result, meta) {
  if (!game) return [];
  if (!game.log) game.log = [];
  if (!game.logSeq) game.logSeq = 0;
  let entries = [];
  try {
    entries = build(game, kind, before, result, meta);
  } catch (err) {
    console.error('battle log failed:', err.message);
    return [];
  }
  // One id for every entry of an attack, ability or special; a turn change is no action
  const actionId = kind !== 'turn' && entries.length ? (game.actionSeq = (game.actionSeq || 0) + 1) : null;
  entries.forEach(entry => {
    entry.id = ++game.logSeq;
    entry.actionId = actionId;
    entry.turn = entry.when === 'start' ? meta.turnAfter : meta.turn;
  });
  // Entries of an action that ran inside this one (a turn that ended itself) were added first; put ours ahead
  game.log.splice(before.length, 0, ...entries);
  return entries;
}

const tail = game => (game && game.log ? game.log.slice(-LOG_TAIL) : []);

module.exports = { snapshot, record, build, tail, LOG_TAIL };
