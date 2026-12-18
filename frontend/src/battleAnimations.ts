// Shared plumbing for combat animations: event bus, user settings, and synthesized SFX.
import { getAudioContext } from './sound/context';
import { getSfxEnabled, getSfxVolume } from './sound/settings';

export type CastType = 'damage' | 'heal' | 'buff' | 'debuff' | 'summon' | 'generic';

export interface BattleEventTarget {
  key: string;
  playerId: string;
  heroIndex: number;
  name: string;
  delta: number;
  hpAfter: number;
  died: boolean;
  revived: boolean;
  poisoned?: boolean;
  statusesAdded: string[];
}

export interface BattleEvent {
  id: string;
  kind: 'attack' | 'ability' | 'tick';
  cast: CastType | null;
  variant?: 'beast_attack' | null;
  actor: { playerId: string; heroIndex: number; key: string; name?: string } | null;
  hit: boolean;
  crit: boolean;
  targetName: string | null;
  targetKey?: string | null;
  targets: BattleEventTarget[];
  // Sound notes from the server (all optional: older servers send none of them).
  abilityName?: string | null;
  commands?: BattleEventCommand[];
  triggers?: BattleEventTrigger[];
  turretKeys?: string[];
  // Hack (Hacker), in the order it happened: a steal, a missed Hack, or the stolen hero going back. Absent when
  // nothing of the kind happened (and on older servers). Played by battle/hackMotion.ts.
  control?: BattleEventControl[];
  // System Failure: heroes that lost their special in this event. Played by battle/hackMotion.ts.
  specialLost?: BattleEventSpecialLost[];
  // Taunts that landed in this event (Compel Duel, Charged Fist, Shield of Faith at the turn's end): who was
  // taunted and by whom, as card keys. Absent when none landed (and on older servers). Played by BattleFX.
  taunts?: BattleEventTaunt[];
  // Heroes whose last taunt ended in this event (it ran out, the taunter fell, a cleanse): their card keys. The
  // Taunted badge cracks off the card. Absent when none ended (and on older servers). Played by BattleFX.
  tauntsEnded?: string[];
  // Poison that landed in this event: each hero whose stacks rose, how many were added and its total now. Absent
  // when none landed (and on older servers). Played by BattleFX.
  poisons?: BattleEventPoison[];
  // Heroes that were given Poison in this event and are immune to it (Mech): their card keys. Played by BattleFX.
  poisonImmune?: string[];
  // Summons that arrived in this event: a Turret (Engineer), a Totem (Shaman) or the Beast (Beast Tamer). key: the
  // summoner's card; count: how many it has now; added: how many of them are new. Played by battle/summonFx.ts.
  summons?: BattleEventSummon[];
  // A hero fell and its summons went with it: its card key, what it had and how many. The badge breaks off.
  summonsLost?: BattleEventSummon[];
  // Engineer's Protective Gear gave a Turret up to block a hit: the Engineer's card key, once per Turret.
  turretSacrifices?: string[];
  // Shaman's Elemental Strike: the die each Totem rolled, bottom Totem first. Absent on a miss.
  totemDice?: number[];
  // Sudden death's loss at a turn's end, as its own step (the server's suddenDeathEvent): the HP every hero lost.
  // It plays SUDDEN_DEATH_AFTER_MS after it arrives, so the action or end-of-turn event before it lands first.
  suddenDeath?: number;
  // Client only (never from the server): 'rushed' when the dice gate rushed the drain this event played in.
  // BattleFX then plays its numbers at the Fast factor and skips its input shield.
  pace?: 'rushed';
  // Client only: the cards whose heal in this event was a critical (every heal die at its highest face), read from
  // the battle log the reply came with (battle/healFx.ts healCritKeys). BattleFX plays those heals as critical.
  healCrits?: string[];
  // Client only: this is an ally's ability ordered by Chrono Shift, as the ally's own event (battle/chronoFx.ts).
  ordered?: true;
}

// One Hack moment. heroKey: the hero Hack took (or missed); hackerKey: the Hacker. Both are real seats
// ("<playerId>:<slot>"), the same keys the hero cards carry in data-anim-key.
// reason (return only): 'done' | 'button' | 'hero_fell' | 'hacker_fell' | 'turn_end' | 'game_over'
export interface BattleEventControl {
  kind: 'steal' | 'return' | 'miss';
  heroKey: string;
  hackerKey: string | null;
  reason?: string;
}

// One taunt landing. key: the taunted hero's card; byKey: the taunter's ("<playerId>:<slot>", as data-anim-key)
// ignored: the taunted hero ignores Taunt (Barbarian): the taunt lands, then breaks
export interface BattleEventTaunt {
  key: string;
  byKey: string;
  ignored?: boolean;
}

export interface BattleEventSummon {
  key: string;
  kind: 'turret' | 'totem' | 'beast';
  count: number;
  added?: number;
}

// A special that takes effect when the battle starts (Totemic Bond, Bless, Dark Pact, Aura of Dread, ...), sent with
// 'battle-start'. key: the hero that has it; targets: the cards it changes; gem: the stat it changes on them, by
// `delta` (null when it is not a plain number on a gem). Played one after another by battle/summonFx.ts.
export interface BattleOpener {
  key: string;
  name: string;
  special: string;
  tone: 'buff' | 'debuff';
  gem: 'defense' | 'accuracy' | 'attack' | null;
  delta: number | null;
  targets: string[];
}

type OpenersListener = (openers: BattleOpener[]) => void;
const openersListeners = new Set<OpenersListener>();
export const battleOpenersBus = {
  emit(openers: BattleOpener[] | undefined | null) {
    if (!Array.isArray(openers) || openers.length === 0) return;
    openersListeners.forEach(l => {
      try { l(openers); } catch (err) { console.error('battleOpenersBus listener failed', err); }
    });
  },
  subscribe(listener: OpenersListener) {
    openersListeners.add(listener);
    return () => { openersListeners.delete(listener); };
  }
};

/** Start-of-battle specials in playing order: `myId`'s team first, then the other, each from its left card. */
export function orderOpeners(openers: BattleOpener[], myId: string | null | undefined): BattleOpener[] {
  const side = (o: BattleOpener) => (myId && o.key.startsWith(`${myId}:`) ? 0 : 1);
  const slot = (o: BattleOpener) => Number(o.key.split(':').pop()) || 0;
  return [...openers].sort((a, b) => side(a) - side(b) || a.key.split(':')[0].localeCompare(b.key.split(':')[0]) || slot(a) - slot(b));
}

// Poison landing on one hero: its card key, the stacks added and its stacks now
export interface BattleEventPoison {
  key: string;
  added: number;
  total: number;
}

// A hero that lost its special to System Failure: its card key and the special's name
export interface BattleEventSpecialLost {
  key: string;
  special: string | null;
}

// Only the Hack parts of an event, as a 'tick' with nothing else in it: for a reply whose own event the site
// does not otherwise play (activate-special), so a steal, return or System Failure in it still animates and
// sounds, while the rest of what the screen does for that reply stays as it was. null when there are none.
export function hackOnlyEvent(event: BattleEvent | undefined | null): BattleEvent | null {
  if (!event || (!event.control?.length && !event.specialLost?.length)) return null;
  return {
    id: event.id,
    kind: 'tick',
    cast: null,
    actor: null,
    hit: false,
    crit: false,
    targetName: null,
    targets: [],
    ...(event.control?.length ? { control: event.control } : {}),
    ...(event.specialLost?.length ? { specialLost: event.specialLost } : {}),
  };
}

// A hero made to act by another hero's ability (Declare War, Chrono Shift), in order.
export interface BattleEventCommand {
  key: string;
  name: string;
  kind: 'attack' | 'ability';
  abilityName?: string;
  hit: boolean;
  crit: boolean;
  /** HP its target lost to this one attack (Declare War). Absent from an older server. */
  lost?: number;
  /**
   * An ordered ability (Chrono Shift): its cast style, its variant and the card it was aimed at, so it can be played
   * as the ally's own (battle/chronoFx.ts). Absent from an older server.
   */
  cast?: CastType;
  variant?: 'beast_attack' | null;
  targetKey?: string;
}

// A special that fired as a side effect of the event (Bomber's Explosion, Angel's Resurrect, Twin Spell).
export interface BattleEventTrigger {
  key: string;
  name: string;
  special: string;
  // The hero the special acted on, when it has one (Resurrect: the ally brought back). Absent on older servers.
  targetKey?: string;
  // An area special (Aura of Death, Endless Burn): the heroes it reached and the HP each lost to it, so it can be
  // played apart from whatever else changed the same hero's HP in this event (battle/areaFx.ts). Absent on older
  // servers.
  hits?: { key: string; lost: number }[];
}

// How long a sudden-death event waits before its numbers fly (the action it follows plays first)
export const SUDDEN_DEATH_AFTER_MS = 900;

type Listener = (event: BattleEvent) => void;
const listeners = new Set<Listener>();
const seenIds = new Set<string>();

export const battleEventBus = {
  emit(event: BattleEvent | undefined | null) {
    if (!event || seenIds.has(event.id)) return;
    seenIds.add(event.id);
    if (seenIds.size > 50) seenIds.delete(seenIds.values().next().value as string);
    // Each listener is isolated: a throw in one (sound, FX) must not skip the others or the caller's setState.
    listeners.forEach(l => {
      try { l(event); } catch (err) { console.error('battleEventBus listener failed', err); }
    });
  },
  subscribe(listener: Listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
};

// ---- Pressing through ----
// A press on Attack, an ability or End turn while a battle animation still plays: what is left of it finishes in a
// fraction of its time (BattleFX), the way the same press hurries the dice (battle/dice/press.ts).
const hurryListeners = new Set<() => void>();
export function hurryFx(): void {
  hurryListeners.forEach(l => {
    try { l(); } catch (err) { console.error('hurryFx listener failed', err); }
  });
}
export function onFxHurry(listener: () => void): () => void {
  hurryListeners.add(listener);
  return () => { hurryListeners.delete(listener); };
}

// ---- Settings ----
export type AnimSpeed = 'off' | 'fast' | 'normal';
const SPEED_KEY = 'heroscall.animSpeed';

export function getAnimSpeed(): AnimSpeed {
  const stored = localStorage.getItem(SPEED_KEY);
  if (stored === 'off' || stored === 'fast' || stored === 'normal') return stored;
  const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return reduced ? 'off' : 'normal';
}
export function setAnimSpeed(speed: AnimSpeed) { localStorage.setItem(SPEED_KEY, speed); }
export function speedFactor(speed: AnimSpeed): number { return speed === 'fast' ? 0.6 : 1; }

// Quick dice: this device's own switch on the battle screen. On, every dice roll plays rushed from its first frame,
// as if the player had pressed during it. Off by default; the tutorial ignores it (App and BattlePhase see to that).
const QUICK_DICE_KEY = 'heroscall.quickDice';
const quickDiceListeners = new Set<(on: boolean) => void>();
// Set when storage could not be written: the switch still works for this session
let quickDiceMemory: boolean | null = null;
export function getQuickDice(): boolean {
  if (quickDiceMemory !== null) return quickDiceMemory;
  try { return localStorage.getItem(QUICK_DICE_KEY) === 'on'; } catch { return false; }
}
const notifyQuickDice = (on: boolean) => {
  quickDiceListeners.forEach(listener => {
    try { listener(on); } catch (err) { console.error('quick dice listener failed', err); }
  });
};
export function setQuickDice(on: boolean) {
  try {
    localStorage.setItem(QUICK_DICE_KEY, on ? 'on' : 'off');
    quickDiceMemory = null;
  } catch {
    quickDiceMemory = on;
  }
  notifyQuickDice(on);
}
// Another tab changed it: this tab's switch and dice follow (registered once, when this module loads)
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', event => {
    if (event.key !== QUICK_DICE_KEY && event.key !== null) return; // null: that tab cleared all storage
    quickDiceMemory = null;
    notifyQuickDice(getQuickDice());
  });
}
// Called with the new value after every setQuickDice; returns the unsubscribe
export function onQuickDiceChange(listener: (on: boolean) => void): () => void {
  quickDiceListeners.add(listener);
  return () => { quickDiceListeners.delete(listener); };
}

// Sound settings moved to sound/settings; re-exported so existing importers keep working.
export { getSfxEnabled, setSfxEnabled, getSfxVolume, setSfxVolume } from './sound/settings';

const AUTO_END_KEY = 'heroscall.autoEndTurn';
export function getAutoEndTurnEnabled(): boolean { return localStorage.getItem(AUTO_END_KEY) !== 'off'; }
export function setAutoEndTurnEnabled(on: boolean) { localStorage.setItem(AUTO_END_KEY, on ? 'on' : 'off'); }

// ---- Synthesized SFX (no asset files) ----
function tone(freq: number, duration: number, type: OscillatorType, volume: number, slideTo?: number, delay = 0) {
  const level = volume * getSfxVolume() * 2;
  if (!getSfxEnabled() || level <= 0) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const start = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, start + duration);
    gain.gain.setValueAtTime(level, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + duration);
  } catch {
    // Audio is optional; ignore autoplay/unsupported errors
  }
}

// Clock ticking down for the turn timer: one tick-tock per second; returns a stop function.
export function startClockSound(durationSec: number): () => void {
  const level = 0.16 * getSfxVolume() * 2;
  if (!getSfxEnabled() || level <= 0) return () => {};
  try {
    const ctx = getAudioContext();
    if (!ctx) return () => {};
    if (ctx.state === 'suspended') ctx.resume();

    const master = ctx.createGain();
    master.connect(ctx.destination);
    const now = ctx.currentTime;
    const sources: OscillatorNode[] = [];

    for (let i = 0; i < Math.floor(durationSec); i++) {
      const start = now + i;
      const isTick = i % 2 === 0;
      // Short wooden click: a quickly decaying tone, higher for "tick" and lower for "tock"
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(isTick ? 1900 : 1350, start);
      osc.frequency.exponentialRampToValueAtTime(isTick ? 900 : 650, start + 0.05);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(level, start + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.07);
      osc.connect(gain).connect(master);
      osc.start(start);
      osc.stop(start + 0.08);
      sources.push(osc);
    }

    return () => {
      try {
        master.gain.cancelScheduledValues(ctx.currentTime);
        master.gain.setValueAtTime(0, ctx.currentTime);
        sources.forEach(o => { try { o.stop(); } catch { /* already stopped */ } });
        master.disconnect();
      } catch {
        // already stopped
      }
    };
  } catch {
    return () => {};
  }
}
export const sfx = {
  chatter: () => tone(140 + Math.random() * 90, 0.045, 'square', 0.035),
  hit: (crit: boolean) => tone(crit ? 140 : 110, crit ? 0.28 : 0.18, 'square', crit ? 0.12 : 0.08, 40, 0.1),
  miss: () => tone(500, 0.16, 'sine', 0.04, 250, 0.1),
  cast: () => tone(300, 0.3, 'triangle', 0.06, 700),
  heal: () => { tone(520, 0.18, 'sine', 0.06); tone(780, 0.25, 'sine', 0.06, undefined, 0.12); },
  death: () => tone(200, 0.5, 'sawtooth', 0.08, 50, 0.15),
  win: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.3, 'triangle', 0.07, undefined, i * 0.12)); },
  lose: () => { [392, 330, 262].forEach((f, i) => tone(f, 0.4, 'sine', 0.07, undefined, i * 0.18)); }
};
