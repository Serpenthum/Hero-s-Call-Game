// Which sound each hero action makes. Pure mapping from a battle event to timed cues; playback lives elsewhere.
import { speedFactor, SUDDEN_DEATH_AFTER_MS, type AnimSpeed, type BattleEvent } from '../battleAnimations';
import type { SoundId } from './manifest';
import { numberLandMs } from '../battle/hpImpact';
import { areaDeathSlamMs, impactShiftMs, turretShotTimes } from '../battle/areaFx';
import { summonImpactMs } from '../battle/summonFx';
import { decreeImpactMs, ownPicture, warDeathSlamMs, warPlan } from '../battle/decreeFx';
import { chronoLeadMs, chronoPlan } from '../battle/chronoFx';

export type Family =
  | 'weapon' | 'bow' | 'fists'
  | 'fire' | 'earth' | 'ice' | 'lightning' | 'plant' | 'water' | 'wind' | 'explosion'
  | 'laserPistol' | 'laserRifle' | 'emp' | 'holy' | 'dark' | 'arcane';

// 'synth.tick' is today's synthesized end-of-turn hit (poison, auras), kept as is.
// 'synth.death' is today's synthesized death sound (played here, not in BattleFX, so it sounds with animations off).
export type Cue = { sound: SoundId | 'synth.tick' | 'synth.death'; delayMs: number };

type AbilitySound = Family | 'heal' | 'summon' | 'buff.self' | 'buff.other' | 'command';

export type HeroSound = {
  attack: Family;
  ability?: AbilitySound;
  abilities?: Record<string, Family | 'heal' | 'summon'>;
  triggers?: Record<string, SoundId>;
};

const FAMILIES: readonly Family[] = [
  'weapon', 'bow', 'fists', 'fire', 'earth', 'ice', 'lightning', 'plant', 'water', 'wind', 'explosion',
  'laserPistol', 'laserRifle', 'emp', 'holy', 'dark', 'arcane'
];
const PHYSICAL: readonly Family[] = ['weapon', 'bow', 'fists'];

const DEFAULT: HeroSound = { attack: 'weapon', ability: 'weapon' };

// From the step 6 spec's hero table. Heroes not listed (weapon-only and disabled ones) use DEFAULT.
export const HERO_SOUNDS: Record<string, HeroSound> = {
  'Arcane Archer': { attack: 'bow', ability: 'bow' },
  Ranger: { attack: 'bow', ability: 'bow' },
  Monk: { attack: 'fists', ability: 'fists' },
  Brawler: { attack: 'fists', ability: 'fists' },
  Mech: { attack: 'weapon', ability: 'fists' },
  Engineer: { attack: 'weapon', ability: 'summon' },
  Wizard: { attack: 'weapon', ability: 'fire' },
  Pyromancer: { attack: 'weapon', ability: 'fire' },
  'Dragon Rider': { attack: 'weapon', ability: 'fire' },
  Elementalist: { attack: 'weapon', ability: 'lightning' },
  Shaman: { attack: 'weapon', ability: 'earth' },
  Shroomguard: { attack: 'weapon', ability: 'plant' },
  'Plague Spreader': { attack: 'weapon', ability: 'plant' },
  // No Twin Spell trigger sound: the recast is its own ability event, which already plays ice.
  Sorcerer: { attack: 'weapon', ability: 'ice' },
  Silencer: { attack: 'weapon', ability: 'emp' },
  Planar: { attack: 'weapon', ability: 'arcane' },
  Bomber: { attack: 'explosion', ability: 'explosion', triggers: { Explosion: 'explosion.hit' } },
  Cleric: { attack: 'weapon', ability: 'holy' },
  Warlock: { attack: 'weapon', ability: 'dark' },
  Reaper: { attack: 'weapon', ability: 'dark' },
  Angel: { attack: 'weapon', ability: 'arcane', triggers: { Resurrect: 'buff.self' } },
  Druid: { attack: 'weapon', ability: 'heal' },
  Medic: { attack: 'weapon', ability: 'heal', triggers: { 'Last Rites': 'heal' } },
  Diplomat: { attack: 'weapon', ability: 'command' },
  Timekeeper: { attack: 'weapon', ability: 'command' },
  'Beast Tamer': { attack: 'weapon', ability: 'summon' },
  Berserker: { attack: 'weapon', ability: 'buff.self' },
  'Blood Hunter': { attack: 'weapon', abilities: { 'Crimson Rite': 'weapon', 'Sanguine Renewal': 'weapon' } },
  // Hack and System Failure come from the event's control / specialLost fields, not ev.triggers (hackCues below).
  // PLACEHOLDERS: existing cues until Hack gets its own sounds.
  Hacker: {
    attack: 'weapon',
    ability: 'emp',
    triggers: { Hack: 'emp.hit', 'Hack missed': 'spell.miss', 'Return control': 'buff.other', 'System Failure': 'emp.crit' }
  }
};

const ATTACK_DELAY = 160;
const BEAST_ATTACK_DELAY = 200;
const ABILITY_DELAY = 300;
const TICK_DELAY = 80;
const COMMAND_GAP = 350;
const MIXED_HEAL_GAP = 150;
const TRIGGER_GAP = 400;
// With no number flying (animations off, hidden tab), the death cue keeps its old place: 250 ms after impact.
const DEATH_GAP = 250;

// Impact time at normal speed, matching BattleFX. drawn: BattleFX animates this event (animations on, tab visible).
function impactDelay(ev: BattleEvent, drawn = true): number {
  if (ev.kind === 'attack') return ATTACK_DELAY;
  if (ev.kind === 'tick') return TICK_DELAY + (ev.suddenDeath ? SUDDEN_DEATH_AFTER_MS : 0);
  // Elemental Strike and the Beast's attack land when their own pictures do (battle/summonFx.ts)
  const own = summonImpactMs(ev, drawn);
  if (own !== null) return own;
  // Declare War, Peace Treaty and Self Destruct land when their own pictures do (battle/decreeFx.ts)
  const decree = decreeImpactMs(ev, drawn);
  if (decree !== null) return decree;
  if (ev.variant === 'beast_attack') return BEAST_ATTACK_DELAY;
  // Wizard's Fireball lands when its orb does (battle/areaFx.ts)
  return ABILITY_DELAY + impactShiftMs(ev, ABILITY_DELAY);
}

// When a defeated hero falls. With numbers flying, BattleFX plays the fall as the dead hero's number lands on its
// health: impact, then the number's hang and flight (battle/hpImpact.ts), at the Fast factor after a rush (the
// event's client-only pace). Otherwise 250 ms after impact, as before.
function fallDelay(ev: BattleEvent, f: number, numbersFly: boolean): number {
  const dead = (ev.targets ?? []).find(t => t.died);
  if (!numbersFly || !dead) return (impactDelay(ev, numbersFly) + DEATH_GAP) * f;
  const numberF = ev.pace === 'rushed' ? speedFactor('fast') : f;
  // areaDeathSlamMs: a hero defeated by Aura of Death or Endless Burn falls when that special's number lands
  // warDeathSlamMs: Declare War's target falls with the attack that defeats it
  return (impactDelay(ev) + areaDeathSlamMs(ev) + warDeathSlamMs(ev)) * f + numberLandMs(ev.crit && !dead.poisoned ? 'crit' : 'hit') * numberF;
}

const isFamily = (s: unknown): s is Family => FAMILIES.includes(s as Family);

function heroSound(name: string | undefined | null): HeroSound {
  return (name && HERO_SOUNDS[name]) || DEFAULT;
}

function abilitySound(name: string | undefined | null, abilityName: string | undefined | null): AbilitySound {
  const hero = heroSound(name);
  if (hero.abilities) {
    const entries = Object.entries(hero.abilities);
    const match = abilityName ? hero.abilities[abilityName] : undefined;
    return match ?? (entries.length ? entries[0][1] : hero.ability ?? 'weapon');
  }
  return hero.ability ?? 'weapon';
}

function strike(family: Family, hit: boolean, crit: boolean): SoundId {
  if (!hit) return PHYSICAL.includes(family) ? 'weapon.miss' : 'spell.miss';
  return `${family}.${crit ? 'crit' : 'hit'}` as SoundId;
}

// A commanded ally's own sound (attack or ability), one cue.
function commandSound(name: string, kind: 'attack' | 'ability', abilityName: string | undefined, hit: boolean, crit: boolean): SoundId {
  if (kind === 'attack') return strike(heroSound(name).attack, hit, crit);
  const s = abilitySound(name, abilityName);
  if (isFamily(s)) return strike(s, hit, crit);
  if (s === 'command') return 'buff.other';
  return s;
}

function mainCues(ev: BattleEvent, f: number, drawn: boolean): Cue[] {
  const name = ev.actor?.name;

  if (ev.kind === 'tick') {
    const cues: Cue[] = [];
    const at = impactDelay(ev) * f; // sudden death's own step plays later than the turn's end before it
    const turrets = ev.turretKeys ?? [];
    // One shot sound per Turret, each when its Turret fires; an older server lists no shots: one sound for them all
    const shots = turretShotTimes(ev, drawn);
    if (shots.length) shots.forEach(ms => cues.push({ sound: 'laserPistol.hit', delayMs: at + ms * f }));
    else if (turrets.length) cues.push({ sound: 'laserPistol.hit', delayMs: at });
    if ((ev.targets ?? []).some(t => t.delta < 0 && !turrets.includes(t.key))) {
      cues.push({ sound: 'synth.tick', delayMs: at });
    }
    // End-of-turn heals (Druid's Healing Word).
    if ((ev.targets ?? []).some(t => t.delta > 0)) cues.push({ sound: 'heal', delayMs: at });
    return cues;
  }

  if (ev.kind === 'attack') {
    return [{ sound: strike(heroSound(name).attack, ev.hit, ev.crit), delayMs: ATTACK_DELAY * f }];
  }

  // Ability.
  const at = impactDelay(ev, drawn) * f;
  // The two activated specials: the blast, and the treaty's healing light
  const own = ownPicture(ev);
  if (own === 'blast') return [{ sound: soundForSpecial('Mech'), delayMs: at }];
  if (own === 'peace') return [{ sound: soundForSpecial('Diplomat'), delayMs: at }];
  // Declare War as drawn: each ally sounds as its charge lands (one on a target already down is not played)
  if (own === 'war' && decreeImpactMs(ev, drawn) !== null) {
    const hits = warPlan(ev)?.hits ?? [];
    return hits.map(hit => {
      const c = ev.commands?.find(command => command.key === hit.key);
      return { sound: commandSound(c?.name ?? '', 'attack', undefined, hit.hit, hit.crit), delayMs: hit.atMs * f };
    });
  }
  // An ally's ability ordered by Chrono Shift, played as the ally's own: its one sound, at its own impact
  if (ev.ordered && ev.variant !== 'beast_attack') return [{ sound: commandSound(name ?? '', 'ability', ev.abilityName ?? undefined, ev.hit, ev.crit), delayMs: at }];
  if (ev.commands && ev.commands.length) {
    return ev.commands.map((c, i) => ({
      sound: commandSound(c.name, c.kind, c.abilityName, c.hit, c.crit),
      delayMs: at + i * COMMAND_GAP
    }));
  }

  // Beast Tamer's command attack is the beast's weapon strike.
  if (ev.variant === 'beast_attack') return [{ sound: strike('weapon', ev.hit, ev.crit), delayMs: at }];

  const s = abilitySound(name, ev.abilityName);
  const family: Family = isFamily(s) ? s : 'weapon';
  const cast = ev.cast ?? 'damage';

  if (cast === 'heal') return [{ sound: family === 'water' ? 'heal.water' : 'heal', delayMs: at }];
  // A summon that also strikes (Shaman's totem) keeps the hero's spell family.
  if (cast === 'summon' && !isFamily(s)) return [{ sound: 'summon', delayMs: at }];
  if (cast === 'buff' || cast === 'debuff' || cast === 'generic') {
    return [{ sound: s === 'buff.self' || s === 'buff.other' || s === 'heal' || s === 'summon' ? s : 'buff.other', delayMs: at }];
  }

  const cues: Cue[] = [{ sound: strike(family, ev.hit, ev.crit), delayMs: at }];
  if ((ev.targets ?? []).some(t => t.delta > 0)) {
    cues.push({ sound: family === 'water' ? 'heal.water' : 'heal', delayMs: at + MIXED_HEAL_GAP });
  }
  return cues;
}

// Hack's own cue, from Hacker's triggers (steal / miss / return / System Failure)
const hackSound = (key: string): SoundId | undefined => HERO_SOUNDS.Hacker.triggers?.[key];

// Hack and System Failure (the event's control and specialLost fields). A steal or a miss is the Hack's own sound,
// at the impact, in place of the ability's generic cast; a return follows the action that ended control; System
// Failure follows the death that set it off. One cue of each kind per event.
function hackCues(ev: BattleEvent, f: number, after: number, fall: number): { replaceMain: boolean; cues: Cue[] } {
  const control = ev.control ?? [];
  const cues: Cue[] = [];
  const took = control.find(c => c.kind === 'steal' || c.kind === 'miss');
  const sound = took ? hackSound(took.kind === 'steal' ? 'Hack' : 'Hack missed') : undefined;
  if (sound) cues.push({ sound, delayMs: ABILITY_DELAY * f });
  const back = control.some(c => c.kind === 'return') ? hackSound('Return control') : undefined;
  if (back) cues.push({ sound: back, delayMs: (took ? ABILITY_DELAY * f : after) + TRIGGER_GAP });
  const failure = ev.specialLost?.length ? hackSound('System Failure') : undefined;
  if (failure) cues.push({ sound: failure, delayMs: fall + TRIGGER_GAP });
  return { replaceMain: !!sound && ev.kind === 'ability', cues };
}

// numbersFly: BattleFX flies numbers for this event (animations on and the tab visible); the death cue then waits
// for the landing.
export function soundsForEvent(ev: BattleEvent, speed: AnimSpeed, numbersFly = speed !== 'off'): Cue[] {
  const f = speedFactor(speed === 'off' ? 'fast' : speed);
  const drawn = numbersFly && speed !== 'off';
  // Chrono Shift as drawn: the clock goes to the ally first, then the ally's ability plays and sounds as its own
  const lead = chronoLeadMs(ev, drawn) * f;
  const ordered = lead > 0 ? chronoPlan(ev) : null;
  if (ordered) return soundsForEvent(ordered.act, speed, numbersFly).map(cue => ({ ...cue, delayMs: cue.delayMs + lead }));
  const fall = fallDelay(ev, f, numbersFly && speed !== 'off');
  const main = mainCues(ev, f, drawn);
  const hack = ev.control?.length || ev.specialLost?.length
    ? hackCues(ev, f, main.length ? main[main.length - 1].delayMs : impactDelay(ev) * f, fall)
    : null;
  const cues = hack?.replaceMain ? [] : main;
  const triggers = ev.triggers ?? [];

  // Triggers follow the last main cue (after commanded allies), or the impact if nothing else played.
  if (triggers.length) {
    const base = cues.length ? cues[cues.length - 1].delayMs : impactDelay(ev) * f;
    for (const t of triggers) {
      const sound = heroSound(t.name).triggers?.[t.special];
      if (sound) cues.push({ sound, delayMs: base + TRIGGER_GAP });
    }
  }

  // One death sound per event when any target died (several identical tones at once would only be louder).
  if ((ev.targets ?? []).some(t => t.died)) cues.push({ sound: 'synth.death', delayMs: fall });
  if (hack) cues.push(...hack.cues);
  return cues;
}

// Manually activated specials (activate-special): Self Destruct booms, Peace Treaty heals, the rest are buffs.
export function soundForSpecial(heroName: string): SoundId {
  if (heroName === 'Mech') return 'explosion.hit';
  if (heroName === 'Diplomat') return 'heal';
  return 'buff.other';
}
