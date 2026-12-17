import React, { useEffect, useRef, useState } from 'react';
import BattlePhase from '../BattlePhase';
import { battleEventBus, type BattleEvent, type BattleEventTarget } from '../../battleAnimations';
import type { GameState, Hero, Player } from '../../types';

// Dev only: a battle board that plays the Taunt animations with made-up events and states, no server.
//   /#screens/taunt               my Ranger, Monk and Cleric (bottom row) against Wizard, Warden and Mech
//   /#screens/taunt?view=opp      the same from the other chair: I hold the taunters, the opponent is taunted
// The buttons, in the order a battle would go:
//   Warden taunts     Compel Duel hits Ranger: the "taunt lands" animation (BattleFX playTaunts)
//   Mech taunts two   Charged Fist hits Monk and Ranger (the enemy on its left): two lines at once
//   Ranger's turn     the taunted turn before its focus: the line and the lock (one taunter, or both if both taunted)
//   Focus Warden / Focus Mech   the focus is chosen: the lock goes, the Focus ring shows
//   Taunt Barbarian  Compel Duel hits Barbarian, who ignores Taunt: the taunt lands, then breaks in a rage
//   Taunt ends       Ranger's turn ends and its taunts run out: the Taunted badge cracks off its card
//   Reset
// The same actions are on window.__taunt (warden, mech, turn, focusWarden, focusMech, barbarian, ends, reset) for scripts.
type TauntApi = Record<'warden' | 'mech' | 'turn' | 'focusWarden' | 'focusMech' | 'barbarian' | 'ends' | 'reset', () => void>;

const TAUNTED = ['Ranger', 'Monk', 'Barbarian'];
const TAUNTERS = ['Wizard', 'Warden', 'Mech'];

interface Board {
  hp: Record<string, number>;
  taunts: Record<string, string[]>; // card key -> the names taunting it, oldest first
  acting: 'Ranger' | 'Warden' | 'Mech';
  focus: string | null;
}

const DevTaunt: React.FC<{ query: string }> = ({ query }) => {
  const mine = new URLSearchParams(query).get('view') !== 'opp';
  const [list, setList] = useState<Hero[] | null>(null);
  const tauntedId = mine ? 'me' : 'them';
  const taunterId = mine ? 'them' : 'me';
  const ranger = `${tauntedId}:0`;
  const monk = `${tauntedId}:1`;
  const barbarian = `${tauntedId}:2`;
  const warden = `${taunterId}:1`;
  const mech = `${taunterId}:2`;
  const fresh = (): Board => ({ hp: {}, taunts: {}, acting: 'Warden', focus: null });
  const [board, setBoard] = useState<Board>(fresh);
  const boardRef = useRef(board);
  boardRef.current = board;
  const eventId = useRef(0);

  useEffect(() => {
    import('../../../../backend/heros.json').then(file => setList(file.default as unknown as Hero[])).catch(() => undefined);
  }, []);

  const maxHp = (name: string) => Number(list?.find(h => h.name === name)?.HP ?? 16);
  const nameAt = (key: string) => (key.startsWith(tauntedId) ? TAUNTED : TAUNTERS)[Number(key.split(':')[1])];
  const hpOf = (b: Board, key: string) => b.hp[key] ?? maxHp(nameAt(key));

  // One ability of a taunter: it hits `losses` (card key -> HP lost) and taunts each of them
  const strike = (by: string, byName: 'Warden' | 'Mech', abilityName: string, losses: Record<string, number>) => {
    eventId.current += 1;
    const before = boardRef.current;
    const hp = { ...before.hp };
    const taunts = { ...before.taunts };
    const targets: BattleEventTarget[] = [];
    const landed: NonNullable<BattleEvent['taunts']> = [];
    Object.entries(losses).forEach(([key, lost]) => {
      const was = hpOf(before, key);
      const after = Math.max(1, was - lost);
      const [playerId, slot] = key.split(':');
      const already = (taunts[key] ?? []).includes(byName);
      targets.push({
        key, playerId, heroIndex: Number(slot), name: nameAt(key), delta: after - was, hpAfter: after,
        died: false, revived: false, statusesAdded: (taunts[key] ?? []).length ? [] : ['taunt'],
      });
      hp[key] = after;
      if (!already) {
        taunts[key] = [...(taunts[key] ?? []), byName];
        landed.push(key === barbarian ? { key, byKey: by, ignored: true } : { key, byKey: by });
      }
    });
    const [playerId, slot] = by.split(':');
    // The same order as App: the event first (the old board is still drawn), then the new state
    battleEventBus.emit({
      id: `dev-taunt-${eventId.current}`, kind: 'ability', cast: 'damage', abilityName,
      actor: { playerId, heroIndex: Number(slot), key: by, name: byName },
      hit: true, crit: false, targetName: nameAt(Object.keys(losses)[0]), targetKey: Object.keys(losses)[0],
      targets, ...(landed.length ? { taunts: landed } : {}),
    } as BattleEvent);
    setBoard({ hp, taunts, acting: byName, focus: Object.keys(losses)[0] });
  };

  const api: TauntApi = {
    warden: () => strike(warden, 'Warden', 'Compel Duel', { [ranger]: 3 }),
    mech: () => strike(mech, 'Mech', 'Charged Fist', { [monk]: 2, [ranger]: 2 }),
    turn: () => setBoard(b => ({ ...b, acting: 'Ranger', focus: null })),
    focusWarden: () => setBoard(b => ({ ...b, acting: 'Ranger', focus: 'Warden' })),
    focusMech: () => setBoard(b => ({ ...b, acting: 'Ranger', focus: 'Mech' })),
    barbarian: () => strike(warden, 'Warden', 'Compel Duel', { [barbarian]: 3 }),
    // The end of Ranger's turn: every taunt on it runs out
    ends: () => {
      eventId.current += 1;
      const had = (boardRef.current.taunts[ranger] ?? []).length > 0;
      battleEventBus.emit({
        id: `dev-taunt-${eventId.current}`, kind: 'tick', cast: null, actor: null, hit: true, crit: false,
        targetName: null, targetKey: null, targets: [], ...(had ? { tauntsEnded: [ranger] } : {}),
      } as BattleEvent);
      setBoard(b => ({ ...b, taunts: { ...b.taunts, [ranger]: [] }, acting: 'Warden', focus: null }));
    },
    reset: () => setBoard(fresh()),
  };
  (window as unknown as { __taunt?: TauntApi }).__taunt = api;

  if (!list) return null;
  const pick = (name: string, key: string): Hero => {
    const found = list.find(h => h.name === name) ?? list[0];
    const special = found.Special as unknown;
    const [first, ...others] = board.taunts[key] ?? [];
    return {
      ...found,
      currentHP: hpOf(board, key),
      maxHP: found.HP,
      Special: (Array.isArray(special) ? special : special ? [special] : []) as Hero['Special'],
      statusEffects: first
        ? { taunt: { target: first, duration: 1, ...(others.length ? { also: others.map(target => ({ target, duration: 1 })) } : {}) } }
        : {},
    } as Hero;
  };
  const rangerActs = board.acting === 'Ranger';
  const actingId = rangerActs ? tauntedId : taunterId;
  const player = (id: string): Player => {
    const names = id === tauntedId ? TAUNTED : TAUNTERS;
    const heroes = names.map((name, slot) => pick(name, `${id}:${slot}`));
    const acts = id === actingId;
    return {
      id, name: id === 'me' ? 'Admin1' : 'Admin2', connected: true, team: heroes,
      attackOrder: heroes.map(h => h.name), currentHeroIndex: 0, hasUsedAttack: false, hasUsedAbility: false,
      selectedTarget: acts ? board.focus : null, focusLocked: acts && !!board.focus,
    } as unknown as Player;
  };
  const me = player('me');
  const them = player('them');
  const gameState = {
    id: 'dev-taunt', phase: 'battle', players: [me, them], currentTurn: actingId === 'me' ? 0 : 1,
    activeHero: {
      name: board.acting, playerIndex: actingId === 'me' ? 0 : 1,
      heroIndex: rangerActs ? 0 : TAUNTERS.indexOf(board.acting),
    },
    control: null, currentDraftPhase: 0, draftTurn: 0, winner: null, log: [],
  } as unknown as GameState;

  const labels: [keyof TauntApi, string][] = [
    ['warden', 'Warden taunts'], ['mech', 'Mech taunts two'], ['turn', "Ranger's turn"],
    ['focusWarden', 'Focus Warden'], ['focusMech', 'Focus Mech'], ['barbarian', 'Taunt Barbarian'], ['ends', 'Taunt ends'], ['reset', 'Reset'],
  ];
  return (
    <>
      <BattlePhase gameState={gameState} currentPlayer={me} opponent={them} playerId="me" />
      <div data-dev-taunt-buttons style={{ position: 'fixed', top: 4, right: 4, zIndex: 5000, display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '60vw', opacity: 0.85 }}>
        {labels.map(([k, label]) => (
          <button key={k} type="button" style={{ font: '12px var(--font-ui)', padding: '2px 6px' }} onClick={() => api[k]()}>{label}</button>
        ))}
      </div>
    </>
  );
};

export default DevTaunt;
