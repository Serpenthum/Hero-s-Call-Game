// Hero fact sheets read from the cards (brain module: no Node-only features). Bot v2 plan, Task 1.
// cardOf(hero) reads the static numbers and yes/no facts of one heros.json entry; buildFacts(heroes, roles) turns
// the enabled heroes into short fact keys ('defenseLow', 'area', 'roleTank', ...) that target choice and the team
// model use. Every fact comes from the structured effect data (type, effect, target, condition, trigger, cost),
// never from a hero's name or a card's description, so a new hero gets its facts for free. An effect type this
// file has never seen is refused by name: a new mechanic must be mapped here before the bot plays it.
//
// Effect vocabulary of the enabled heroes (2026-12-02) and the fact each type feeds:
//   type                          | where                         | fact
//   ------------------------------+-------------------------------+---------------------------------------------
//   damage                        | ability, special              | abilityMean (ability; all_enemies counted
//                                 |                               |   once; `conditional_damage` field at half);
//                                 |                               |   abilityArea when it hits all_enemies or an
//                                 |                               |   adjacent enemy; hurtsSelf when aimed at self
//                                 |                               |   or all_heroes; activatedSpecial
//   lifesteal_damage              | ability                       | abilityMean, healsSelf
//   conditional_damage            | ability                       | abilityMean at half (only when its condition
//                                 |                               |   holds)
//   conditional_action            | ability                       | its nested action: summon -> summons,
//                                 |                               |   damage -> abilityMean
//   extra_action                  | ability                       | abilityMean + one basic attack when it is a
//                                 |                               |   basic attack
//   on_kill_splash                | ability                       | none (only on a kill)
//   recoil_damage                 | ability                       | hurtsSelf
//   heal, heal_to_full,           | ability, special              | healsSelf (target self), healsAllies (an ally
//   conditional_heal              |                               |   or all heroes); activatedSpecial (heal)
//   revive                        | special                       | healsAllies
//   summon                        | ability                       | summons
//   take_turn_as_enemy            | ability                       | controls
//   apply_debuff                  | ability, special              | controls when effect is taunt, silence,
//                                 |                               |   disable_attack or cannot_target_owner_with_
//                                 |                               |   ability; hurtsSelf when poison hits all_heroes
//   command_ally                  | ability                       | borrowsAbility when its action is use_ability
//   command_adjacent_allies       | ability                       | neighbour
//   apply_buff                    | ability, special              | neighbour when aimed at adjacent_allies or
//                                 |                               |   ally_right
//   grant_advantage               | special                       | neighbour when aimed at adjacent_allies
//   disable_basic_attack          | special                       | noBasic; part of a drawback
//   disable_ability               | special                       | part of a drawback
//   permanent_stat_modifier,      | special                       | part of a drawback when the value is below 0
//   stat_modifier                 |                               |   and it is aimed at the hero itself
//   disable_special               | special                       | removesKillerSpecial when aimed at the killer
//   inherit_attack_dice_from_     | special                       | gainsFromDeaths
//   fallen                        |                               |
//   modify_ability_usage          | special                       | abilityMean x2 when use_twice_per_turn
//   modify_attack_frequency       | special                       | basicMean x2 when attack_twice
//   gain_accuracy, remove_debuff, apply_vulnerability_debuff, conditional_repeat_cast, convert_to_critical_hit, force_hit,
//   damage_modifier, extra_attack_per_turn, grant_disadvantage, modify_crit_range, negate_damage,
//   passive_modifier                                              | known, no yes/no fact
// Damage or poison aimed at all_heroes or all_others -> hurtsAllies (the hero's own team is in the target).
// Other fields: condition `target_defense_gt_*` -> defenseBonus; trigger `ally_attacked_adjacent` -> neighbour;
// trigger `on_any_death` or a special's scale_with `fallen_*` -> gainsFromDeaths; special category `activated_*`
// -> activatedSpecial, with cost.type `self_destruct` -> selfDestruct.
// basicMean and abilityMean are harm per turn: a special that repeats the attack or the ability doubles them
// (a repeat that needs a condition, like extra_attack_per_turn at low health, does not).

const KNOWN_EFFECT_TYPES = new Set([
  // abilities
  'apply_buff', 'apply_debuff', 'command_adjacent_allies', 'command_ally', 'conditional_action', 'conditional_damage',
  'conditional_heal', 'damage', 'extra_action', 'heal', 'heal_to_full', 'lifesteal_damage', 'on_kill_splash',
  'recoil_damage', 'remove_debuff', 'summon', 'take_turn_as_enemy',
  // specials
  'apply_vulnerability_debuff', 'conditional_repeat_cast', 'convert_to_critical_hit', 'damage_modifier',
  'disable_ability', 'disable_basic_attack', 'disable_special', 'extra_attack_per_turn', 'force_hit', 'gain_accuracy',
  'grant_advantage', 'grant_disadvantage', 'inherit_attack_dice_from_fallen', 'modify_ability_usage',
  'modify_attack_frequency', 'modify_crit_range', 'negate_damage', 'passive_modifier', 'permanent_stat_modifier',
  'revive', 'stat_modifier'
]);

const LEVEL_KEYS = ['health', 'defense', 'accuracy', 'basic', 'ability'];
const YES_NO_KEYS = [
  'area', 'healsSelf', 'healsAllies', 'hurtsSelf', 'hurtsAllies', 'controls', 'summons', 'defenseBonus', 'neighbour',
  'borrowsAbility', 'noBasic', 'gainsFromDeaths', 'specialIsDrawback', 'removesKillerSpecial'
];
const ROLE_NAMES = ['Tank', 'Support', 'Burst', 'AOE', 'Specialist', 'DPS']; // the six of bot/roles.json

// marked_enemies: Arcane Archer's Volley also hits every enemy it has marked
const AREA_TARGETS = new Set(['all_enemies', 'adjacent_enemy_left', 'adjacent_enemy_right', 'adjacent_enemies', 'marked_enemies']);
// selected_ally: the ally the player picks (Medic's Triage)
const ALLY_HEAL_TARGETS = new Set(['lowest_health_ally', 'all_allies', 'all_heroes', 'dying_ally', 'selected_ally']);
const NEIGHBOUR_TARGETS = new Set(['adjacent_allies', 'ally_right']);
const OWN_TEAM_TARGETS = new Set(['all_heroes', 'all_others']); // targets that take in the hero's own allies
const CONTROL_DEBUFFS = new Set(['taunt', 'silence', 'disable_attack', 'cannot_target_owner_with_ability']);
const DAMAGE_TYPES = new Set(['damage', 'lifesteal_damage']);
const HEAL_TYPES = new Set(['heal', 'heal_to_full', 'conditional_heal']);
const CONDITIONAL_SHARE = 0.5; // a bonus that needs a condition counts at half (my call: holds about half the time)

// diceMean('2D4') -> 5; '1D6' -> 3.5; '+1D4' -> 2.5; '1D4_per_totem' -> 2.5 (one unit's worth); '—' or missing -> 0;
// a plain number -> that number
function diceMean(text) {
  if (text === undefined || text === null) return 0;
  if (typeof text === 'number') return text;
  const s = String(text).trim();
  const dice = /^\+?(\d+)[dD](\d+)/.exec(s);
  if (dice) return Number(dice[1]) * (Number(dice[2]) + 1) / 2;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

const asList = x => (Array.isArray(x) ? x : x ? [x] : []);
const abilitiesOf = hero => asList(hero.Ability);
const specialsOf = hero => asList(hero.Special);
const abilityEffects = ability => [...asList(ability.primary_effects), ...asList(ability.secondary_effects)];
const specialEffects = special => asList(special.effects);

// Every effect on the card, nested conditional actions and crit bonuses included, as { effect, from } where from is
// 'ability' or 'special'
function allEffects(hero) {
  const out = [];
  const add = (e, from) => {
    if (!e || typeof e !== 'object') return;
    out.push({ effect: e, from });
    if (e.type === 'conditional_action' && e.action) add(e.action, from);
  };
  for (const a of abilitiesOf(hero)) {
    for (const e of abilityEffects(a)) add(e, 'ability');
    if (a.crit_bonus) add(a.crit_bonus, 'ability');
  }
  for (const s of specialsOf(hero)) for (const e of specialEffects(s)) add(e, 'special');
  return out;
}

function checkTypes(hero) {
  for (const { effect } of allEffects(hero)) {
    if (!KNOWN_EFFECT_TYPES.has(effect.type)) {
      throw new Error(`${hero.name}: unknown effect type "${effect.type}" (map it in bot/facts.js first)`);
    }
  }
}

// One ability's average damage to enemies: area damage counted once, conditional bonuses at half, an extra basic
// attack at the basic attack's mean
function abilityDamage(ability, oneBasic) {
  let total = 0;
  let area = false;
  const onEnemy = e => e.target !== 'self';
  const visit = e => {
    if (DAMAGE_TYPES.has(e.type) && onEnemy(e)) {
      total += diceMean(e.value);
      if (e.conditional_damage) total += CONDITIONAL_SHARE * diceMean(e.conditional_damage);
      if (AREA_TARGETS.has(e.target)) area = true;
    } else if (e.type === 'conditional_damage' && onEnemy(e)) {
      total += CONDITIONAL_SHARE * diceMean(e.value);
    } else if (e.type === 'conditional_action' && e.action) {
      visit(e.action); // the hero's main mode once its condition is met (a summoned beast attacking)
    } else if (e.type === 'extra_action' && e.action === 'basic_attack') {
      total += oneBasic;
    }
  };
  for (const e of abilityEffects(ability)) visit(e);
  return { mean: total, area };
}

// The special's effects only weaken the hero itself: each lowers its own stat, or switches off its own ability or
// basic attack
function isSelfWeakening(e) {
  const onSelf = e.target === undefined || e.target === 'self';
  if (!onSelf) return false;
  if (e.type === 'disable_ability' || e.type === 'disable_basic_attack') return true;
  if (e.type === 'permanent_stat_modifier' || e.type === 'stat_modifier') return Number(e.value) < 0;
  return false;
}

function activatedSpecialOf(hero) {
  const s = specialsOf(hero).find(sp => typeof sp.category === 'string' && sp.category.startsWith('activated'));
  if (!s) return null;
  const effects = specialEffects(s);
  const heals = effects.filter(e => HEAL_TYPES.has(e.type));
  const hits = effects.filter(e => DAMAGE_TYPES.has(e.type));
  const kind = heals.length ? 'heal' : hits.length ? 'damage' : 'other';
  const counted = kind === 'heal' ? heals : hits;
  return {
    kind,
    all: effects.some(e => e.target === 'all_heroes' || e.target === 'all_enemies' || e.target === 'all_allies'),
    selfDestruct: effects.some(e => e.cost && e.cost.type === 'self_destruct'),
    mean: counted.reduce((sum, e) => sum + diceMean(e.value), 0),
    // What it gives each enemy when it reaches them too: enemy_value when the card has one (Peace Treaty: 2D6 for
    // allies, 1D6 for enemies), else the same as an ally
    enemyMean: counted.reduce((sum, e) => sum + diceMean(e.enemy_value !== undefined ? e.enemy_value : e.value), 0)
  };
}

// cardOf(hero) -> Card: static numbers and yes/no facts of one heros.json entry. Throws on an unknown effect type.
function cardOf(hero) {
  checkTypes(hero);
  const effects = allEffects(hero);
  const specials = specialsOf(hero);
  const specialEffs = effects.filter(x => x.from === 'special').map(x => x.effect);
  const every = effects.map(x => x.effect);

  const noBasic = diceMean(hero.BasicAttack) === 0 || specialEffs.some(e => e.type === 'disable_basic_attack');
  const oneBasic = noBasic ? 0 : diceMean(hero.BasicAttack); // one basic attack
  const attacksPerTurn = specialEffs.some(e => e.type === 'modify_attack_frequency' && e.effect === 'attack_twice') ? 2 : 1;
  const abilityUsesPerTurn =
    specialEffs.some(e => e.type === 'modify_ability_usage' && e.effect === 'use_twice_per_turn') ? 2 : 1;

  let bestAbility = 0;
  let abilityArea = false;
  for (const a of abilitiesOf(hero)) {
    const { mean, area } = abilityDamage(a, oneBasic); // an extra basic attack inside an ability is one attack
    if (mean > bestAbility) bestAbility = mean;
    if (area) abilityArea = true;
  }

  const conditions = [
    ...every.map(e => e.condition),
    ...specials.map(s => s.condition)
  ].filter(c => typeof c === 'string');
  const triggers = specials.map(s => s.trigger).filter(t => typeof t === 'string');

  return {
    name: hero.name,
    health: Number(hero.HP) || 0,
    defense: Number(hero.Defense) || 0,
    accuracy: parseInt(hero.Accuracy, 10) || 0,
    basicMean: oneBasic * attacksPerTurn, // per turn
    abilityMean: bestAbility * abilityUsesPerTurn, // per turn
    abilityArea,
    healsSelf: every.some(e => (HEAL_TYPES.has(e.type) && e.target === 'self') || e.type === 'lifesteal_damage'),
    healsAllies: every.some(e => (HEAL_TYPES.has(e.type) || e.type === 'revive') && ALLY_HEAL_TARGETS.has(e.target)),
    hurtsSelf: every.some(e =>
      e.type === 'recoil_damage' ||
      (e.type === 'damage' && (e.target === 'self' || e.target === 'all_heroes')) ||
      (e.type === 'apply_debuff' && e.effect === 'poison' && e.target === 'all_heroes') ||
      (e.cost && e.cost.type === 'self_destruct')),
    hurtsAllies: every.some(e => OWN_TEAM_TARGETS.has(e.target) &&
      (DAMAGE_TYPES.has(e.type) || (e.type === 'apply_debuff' && e.effect === 'poison'))),
    controls: every.some(e =>
      e.type === 'take_turn_as_enemy' || (e.type === 'apply_debuff' && CONTROL_DEBUFFS.has(e.effect))),
    summons: every.some(e => e.type === 'summon'),
    defenseBonus: conditions.some(c => c.startsWith('target_defense_gt_')),
    neighbour: every.some(e => NEIGHBOUR_TARGETS.has(e.target) || e.type === 'command_adjacent_allies') ||
      triggers.includes('ally_attacked_adjacent'),
    borrowsAbility: every.some(e => e.type === 'command_ally' && e.action === 'use_ability'),
    noBasic,
    gainsFromDeaths: triggers.includes('on_any_death') || every.some(e => e.type === 'inherit_attack_dice_from_fallen') ||
      specials.some(s => typeof s.scale_with === 'string' && s.scale_with.startsWith('fallen_')),
    specialIsDrawback: specialEffs.length > 0 && specialEffs.every(isSelfWeakening),
    removesKillerSpecial: specialEffs.some(e => e.type === 'disable_special' && e.target === 'killer'),
    activatedSpecial: activatedSpecialOf(hero)
  };
}

const LEVEL_VALUE = {
  health: c => c.health,
  defense: c => c.defense,
  accuracy: c => c.accuracy,
  basic: c => c.basicMean,
  ability: c => c.abilityMean
};
const YES_NO_VALUE = { area: c => c.abilityArea };

// The two cut values of a list: the values at the one-third and two-thirds marks of the sorted list
function thirds(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const third = Math.ceil(sorted.length / 3);
  return [sorted[third - 1], sorted[sorted.length - third]];
}

// Group index of a value (0 Low, 1 Mid, 2 High): Low at or below the first cut, High above the second, Mid
// between. Values tie a lot (Accuracy is only +1..+3), and when both cuts come out the same value the usual rule
// would leave Mid empty (Accuracy after balance pass 2: cuts 2 and 2 gave 32 / 0 / 9). So when the cuts are equal
// the groups are below / equal to / above that value instead (Accuracy: 10 / 22 / 9). Distinct cuts group as before.
function levelIndex(v, [low, high]) {
  if (low === high) return v < low ? 0 : v > high ? 2 : 1;
  return v <= low ? 0 : v > high ? 2 : 1;
}
const LEVEL_NAMES = ['Low', 'Mid', 'High'];
const levelOf = (v, cuts) => LEVEL_NAMES[levelIndex(v, cuts)];

// buildFacts(heroes, roles) -> { cards, facts, cuts } for the enabled heroes (disabled !== true)
function buildFacts(heroes, roles) {
  const cards = {};
  for (const h of heroes) if (h.disabled !== true) cards[h.name] = cardOf(h);
  const list = Object.values(cards);
  const cuts = {};
  for (const k of LEVEL_KEYS) cuts[k] = thirds(list.map(LEVEL_VALUE[k]));
  const facts = {};
  for (const c of list) {
    const keys = LEVEL_KEYS.map(k => k + levelOf(LEVEL_VALUE[k](c), cuts[k]));
    for (const k of YES_NO_KEYS) if ((YES_NO_VALUE[k] || (x => x[k]))(c) === true) keys.push(k);
    const role = roles && roles[c.name];
    if (ROLE_NAMES.includes(role)) keys.push('role' + role);
    facts[c.name] = keys.sort();
  }
  return { cards, facts, cuts };
}

const LEVEL_WORDS = {
  health: 'Health', defense: 'Defense', accuracy: 'Accuracy', basic: 'basic attack damage', ability: 'ability damage'
};
const FACT_WORDS = {};
for (const k of LEVEL_KEYS) {
  FACT_WORDS[k + 'Low'] = 'low ' + LEVEL_WORDS[k];
  FACT_WORDS[k + 'Mid'] = 'middling ' + LEVEL_WORDS[k];
  FACT_WORDS[k + 'High'] = 'high ' + LEVEL_WORDS[k];
}
Object.assign(FACT_WORDS, {
  area: 'area damage',
  healsSelf: 'heals itself',
  healsAllies: 'heals allies',
  hurtsSelf: 'hurts itself',
  hurtsAllies: 'hurts its own team too',
  controls: 'controls enemies',
  summons: 'summons helpers',
  defenseBonus: 'hits high-Defense targets harder',
  neighbour: 'lends or needs a neighbour',
  borrowsAbility: "uses an ally's ability",
  noBasic: 'no basic attack',
  gainsFromDeaths: 'grows when heroes fall',
  specialIsDrawback: 'special only weakens itself',
  removesKillerSpecial: "its killer loses its special"
});
for (const r of ROLE_NAMES) FACT_WORDS['role' + r] = r + ' role';

module.exports = { diceMean, cardOf, abilityDamage, buildFacts, thirds, levelIndex, FACT_WORDS, KNOWN_EFFECT_TYPES };
