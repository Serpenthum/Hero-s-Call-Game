// Battle badges, pure: which round tokens a hero card shows and their helper texts.
// Spec: docs/superpowers/specs/2026-11-22-badges-wording-design.md, "Every badge". Texts are the spec's, verbatim.
import type { ControlState, Hero, PendingTaunt } from '../types';
import { isHeroAlive } from '../heroHealth';
import { andList, ignoresTaunt, orList, tauntersOf } from './focus';

export type BadgeRim = 'buff' | 'debuff' | 'poison';
export type BadgeKey = 'turrets' | 'totems' | 'beast' | 'bloodbath' | 'frenzy' | 'desperateBlows'
  | 'hidden' | 'arcaneShield' | 'windWall' | 'poison' | 'taunted' | 'tauntComing' | 'silenced' | 'disarmed' | 'stunned'
  | 'bribed' | 'guidingBolt' | 'rideDown' | 'healthLink' | 'defenseDown' | 'arcaneMark' | 'hacked' | 'specialLost';
export interface Badge {
  key: BadgeKey;
  symbol: string;        // sprite id: 'i-golem', 'i-totem1'..'i-totem3', 'i-bot', ... (spec "Every badge")
  rim: BadgeRim;
  count?: string;        // corner number: '2', '+1', '-1'; absent for Totems, Beast, Hidden, ...
  dashed?: boolean;      // 'Taunt coming' only
  struck?: boolean;      // 'Taunted' on a hero that ignores Taunt: the picture is struck through
  short: string;         // phone text
  full: string;          // full sentence
}
export interface BadgeContext {
  allies?: Hero[];       // the hero's own team
  enemies?: Hero[];      // the other team
  pendingTaunts?: PendingTaunt[];
  control?: ControlState | null; // Hack: who is controlled (gameState.control)
  seat?: { side: number; slot: number }; // the hero's own seat, matched against control.hero
}

const clamp = (n: number, max: number) => Math.max(1, Math.min(max, Math.floor(n)));
const turns = (n: number) => `${n} more turn${n === 1 ? '' : 's'}`;

// silenced / disableAttack / stun come as `true` or `{ active, duration }`; returns the turns left (undefined = no count)
function timed(v: boolean | { active: boolean; duration?: number } | undefined): { on: boolean; left?: number } {
  if (v === true) return { on: true };
  if (v && typeof v === 'object' && v.active) {
    return { on: true, left: typeof v.duration === 'number' && v.duration > 0 ? v.duration : undefined };
  }
  return { on: false };
}

export function getBadges(hero: Hero, ctx: BadgeContext = {}): Badge[] {
  if (!isHeroAlive(hero)) return []; // A fallen hero shows no badges (owner decision 5)
  const se = hero.statusEffects;
  // Hack's badges come from the game state and hero.specialLost, not statusEffects (a revive clears those)
  if (!se) return hackBadges(hero, ctx);
  const badges: Badge[] = [];
  const enemies = ctx.enemies;

  // Buffs
  if (se.turret_count && se.turret_count > 0) {
    const n = clamp(se.turret_count, 3);
    // An Engineer that lost Protective Gear to System Failure gives no Turret up to block damage
    const blocks = hero.specialLost ? '' : ' One is given up to block damage.';
    badges.push({
      key: 'turrets', symbol: 'i-golem', rim: 'buff', count: `${n}`, short: `Turrets ${n}/3`,
      full: `${n} of 3 Turrets. At the end of Engineer's turn each deals 1D4 damage to a random enemy.${blocks}`,
    });
  }
  if (se.totem_count && se.totem_count > 0) {
    const n = clamp(se.totem_count, 3);
    badges.push({
      key: 'totems', symbol: `i-totem${n}`, rim: 'buff', short: `Totems ${n}/3`,
      full: `${n} of 3 Totems. Elemental Strike adds a Totem, even on a miss. It deals 1D4 damage per Totem.`,
    });
  }
  if (se.beast_active) {
    badges.push({
      key: 'beast', symbol: 'i-paw', rim: 'buff', short: 'Beast out',
      full: "The Beast is out. Beast Tamer's attacks have advantage.",
    });
  }
  if (se.damageStacks && se.damageStacks > 0) {
    const n = se.damageStacks;
    badges.push({
      key: 'bloodbath', symbol: 'i-blood', rim: 'buff', count: `+${n}`, short: `Bloodbath +${n}`,
      full: `+${n} damage to attacks (max 3).`,
    });
  }
  if (hero.conditionalEffects?.Frenzy === true) {
    badges.push({
      key: 'frenzy', symbol: 'i-flame', rim: 'buff', short: 'Frenzy',
      full: 'Below 10 HP: Berserker can attack twice per turn.',
    });
  }
  if (hero.conditionalEffects?.['Desperate Blows'] === true) {
    badges.push({
      key: 'desperateBlows', symbol: 'i-blows', rim: 'buff', short: 'Desperate Blows',
      full: "Below 10 HP: Fighter's attacks have advantage.",
    });
  }
  if (se.untargetable) {
    badges.push({
      key: 'hidden', symbol: 'i-hidden', rim: 'buff', short: 'Hidden',
      full: "Can't be Focused until Ninja's next turn.",
    });
  }
  // Only a shield the server marks as up is shown (a freshly picked Wizard has no shield state yet)
  const shieldUp = se.arcaneShieldAvailable === true;
  if (shieldUp) {
    badges.push({
      key: 'arcaneShield', symbol: 'i-ashield', rim: 'buff', short: 'Arcane Shield',
      full: 'The first hit of more than 7 damage is reduced to 0.',
    });
  }
  const wind = se.windWallAC?.bonus;
  if (wind && wind > 0) {
    badges.push({
      key: 'windWall', symbol: 'i-wind', rim: 'buff', count: `+${wind}`, short: `Wind Wall +${wind}`,
      full: `+${wind} Defense until Elementalist's next turn.`,
    });
  }

  // Poison
  if (se.poison > 0) {
    badges.push({
      key: 'poison', symbol: 'i-poison', rim: 'poison', count: `${se.poison}`, short: `Poison ${se.poison}`,
      full: `Takes ${se.poison} damage at the end of its turn.`,
    });
  }

  // Debuffs
  // The taunters are on the other team; without the team (no context) they can't be checked, so the badge shows.
  // Several living taunters: the hero may Focus any one of them.
  const taunters = tauntersOf(hero).filter(name => !enemies || enemies.some(e => e.name === name && isHeroAlive(e)));
  if (taunters.length > 0 && ignoresTaunt(hero)) {
    // Barbarian's Break the Line: the taunt is on it and binds nothing
    badges.push({
      key: 'taunted', symbol: 'i-taunt', rim: 'debuff', struck: true, short: 'Taunt ignored',
      full: `Taunted by ${andList(taunters)}, but ignores Taunt: it can Focus any enemy.`,
    });
  } else if (taunters.length > 0) {
    badges.push({
      key: 'taunted', symbol: 'i-taunt', rim: 'debuff', short: `Taunted: ${orList(taunters)}`,
      full: taunters.length > 1
        ? `Must Focus ${orList(taunters)} (its choice) with attacks and abilities on its next turn.`
        : `Must Focus ${taunters[0]} with attacks and abilities on its next turn.`,
    });
  }
  const coming = hero.id ? ctx.pendingTaunts?.find(p => p.targetId === hero.id) : undefined;
  if (coming) {
    badges.push({
      key: 'tauntComing', symbol: 'i-taunt', rim: 'debuff', dashed: true, short: 'Taunt coming',
      full: `Will be taunted by ${coming.tauntTarget} at the end of this turn.`,
    });
  }
  const silence = timed(se.silenced);
  if (silence.on) {
    const n = silence.left;
    badges.push({
      key: 'silenced', symbol: 'i-silence', rim: 'debuff', ...(n ? { count: `${n}` } : {}),
      short: n ? `Silenced ${n}` : 'Silenced',
      full: n ? `Can't use abilities for ${turns(n)}.` : "Can't use abilities.",
    });
  }
  const disarm = timed(se.disableAttack);
  if (disarm.on) {
    const n = disarm.left;
    badges.push({
      key: 'disarmed', symbol: 'i-stun', rim: 'debuff', ...(n ? { count: `${n}` } : {}),
      short: n ? `Disarmed ${n}` : 'Disarmed',
      full: n ? `Can't make basic attacks for ${turns(n)}.` : "Can't make basic attacks.",
    });
  }
  // Stunned = Silenced and Disarmed. No hero gives it yet; it borrows the Disarmed icon for now.
  const stun = timed(se.stun ?? undefined);
  if (stun.on) {
    const n = stun.left;
    badges.push({
      key: 'stunned', symbol: 'i-stun', rim: 'debuff', ...(n ? { count: `${n}` } : {}),
      short: n ? `Stunned ${n}` : 'Stunned',
      full: n ? `Can't attack or use abilities for ${turns(n)}.` : "Can't attack or use abilities.",
    });
  }
  if (se.cannotTargetWithAbility) {
    badges.push({
      key: 'bribed', symbol: 'i-bribe', rim: 'debuff', short: 'Bribed',
      full: "Can't use its ability on Hoarder until Hoarder's next turn.",
    });
  }
  if (se.grantAdvantage) {
    badges.push({
      key: 'guidingBolt', symbol: 'i-exposed', rim: 'debuff', short: 'Guiding Bolt',
      full: 'The next attack or ability roll against this hero has advantage.',
    });
  }
  if (se.rideDownDebuff) {
    badges.push({
      key: 'rideDown', symbol: 'i-shoe', rim: 'debuff', short: 'Ride Down',
      full: 'Attacks against this hero have advantage.',
    });
  }
  if (se.health_link) {
    badges.push({
      key: 'healthLink', symbol: 'i-link', rim: 'debuff', short: 'Health Link',
      full: 'The next time Angel takes damage, this hero takes it too.',
    });
  }
  // Piercing Shot is the only Defense debuff; a Defense bonus (Shaman, Wish) is not shown here
  const defense = se.statModifiers?.Defense;
  const piercing = Object.values(se.statModifierAbilities ?? {}).includes('Piercing Shot');
  if (defense !== undefined && defense < 0 && piercing) {
    badges.push({
      key: 'defenseDown', symbol: 'i-defdown', rim: 'debuff', count: `${defense}`, short: `Defense ${defense}`,
      full: `Piercing Shot: ${defense} Defense until Ranger's next turn.`,
    });
  }
  // Hidden while the Archer is dead (owner decision 6). The mark stays when the Archer loses Arcane Arrows to
  // System Failure (David): marks already made keep working.
  // A stolen Archer marks its own teammates until it goes back (by id only: those marks always have one)
  const marks = (e: Hero) => e.name === 'Arcane Archer' && isHeroAlive(e) && hasArcaneMark(e, hero);
  if (enemies?.some(marks) || (ctx.control && ctx.allies?.some(e => Array.isArray(e.damagedEnemyIds) && marks(e)))) {
    badges.push({
      key: 'arcaneMark', symbol: 'i-mark', rim: 'debuff', short: 'Arcane mark',
      full: 'Arcane Archer deals +1D4 to this hero.',
    });
  }

  badges.push(...hackBadges(hero, ctx));
  return badges;
}

// The Archer's mark, as the server reads it (hasArcaneMark): by hero id when the server keeps ids, so in a mirror
// match the mark never shows on the other team's hero of the same name; by name for marks made before ids were kept
function hasArcaneMark(archer: Hero, target: Hero): boolean {
  if (Array.isArray(archer.damagedEnemyIds) && target.id) return archer.damagedEnemyIds.includes(target.id);
  return !!archer.damagedEnemies?.includes(target.name);
}

// Hacker's badges, last among the debuffs: Hacked while Hacker controls the hero (from ctx.control, matched by
// seat), No special once System Failure took its special (hero.specialLost: it stays after a revive)
function hackBadges(hero: Hero, ctx: BadgeContext): Badge[] {
  const badges: Badge[] = [];
  const control = ctx.control;
  if (control && ctx.seat && control.hero.side === ctx.seat.side && control.hero.slot === ctx.seat.slot) {
    badges.push({
      key: 'hacked', symbol: 'i-hack', rim: 'debuff', short: 'Hacked',
      full: 'Controlled by Hacker until it has used its actions.',
    });
  }
  if (hero.specialLost) {
    badges.push({
      key: 'specialLost', symbol: 'i-nospecial', rim: 'debuff', short: 'No special',
      full: 'System Failure: this hero lost its special for the rest of the battle.',
    });
  }
  return badges;
}
