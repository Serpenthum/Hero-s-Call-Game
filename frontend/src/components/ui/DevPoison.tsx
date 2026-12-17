import React, { useEffect, useRef, useState } from 'react';
import BattlePhase from '../BattlePhase';
import { battleEventBus, type BattleEvent, type BattleEventTarget } from '../../battleAnimations';
import type { GameState, Hero, Player } from '../../types';

// Dev only: a battle board that plays the Poison animations with made-up events and states, no server.
//   /#screens/poison     my Ranger, Monk and Mech (bottom row) against Assassin, Plague Spreader and Shroomguard
// The buttons:
//   Poison Ranger +3   Poison Touch hits Ranger for 3: the cloud and the counting mark (BattleFX playPoisons)
//   Poison Ranger +1   Poison Strike adds one more stack to it
//   Poison Mech        Poison Strike hits Mech, who is immune: the mark breaks (playPoisonImmune)
//   Poison all         Poison Aura: one stack on every hero at once, Mech shrugs it off
//   Turn ends          Ranger's turn ends: its Poison bites (poisonBite)
//   Reset
// The same actions are on window.__poison (three, one, mech, all, tick, reset) for scripts.
type PoisonApi = Record<'three' | 'one' | 'mech' | 'all' | 'tick' | 'reset', () => void>;

const MINE = ['Ranger', 'Monk', 'Mech'];
const FOES = ['Assassin', 'Plague Spreader', 'Shroomguard'];
const KEYS = [0, 1, 2].flatMap(i => [`me:${i}`, `them:${i}`]);

interface Board { hp: Record<string, number>; poison: Record<string, number>; acting: string }

const DevPoison: React.FC = () => {
  const [list, setList] = useState<Hero[] | null>(null);
  const fresh = (): Board => ({ hp: {}, poison: {}, acting: 'Assassin' });
  const [board, setBoard] = useState<Board>(fresh);
  const boardRef = useRef(board);
  boardRef.current = board;
  const eventId = useRef(0);

  useEffect(() => {
    import('../../../../backend/heros.json').then(file => setList(file.default as unknown as Hero[])).catch(() => undefined);
  }, []);

  const nameAt = (key: string) => (key.startsWith('me') ? MINE : FOES)[Number(key.split(':')[1])];
  const maxHp = (name: string) => Number(list?.find(h => h.name === name)?.HP ?? 16);
  const hpOf = (b: Board, key: string) => b.hp[key] ?? maxHp(nameAt(key));
  const row = (b: Board, key: string, delta: number, extra: Partial<BattleEventTarget> = {}): BattleEventTarget => {
    const [playerId, slot] = key.split(':');
    return { key, playerId, heroIndex: Number(slot), name: nameAt(key), delta, hpAfter: Math.max(1, hpOf(b, key) + delta), died: false, revived: false, statusesAdded: [], ...extra };
  };
  const emit = (event: Partial<BattleEvent>) => {
    eventId.current += 1;
    battleEventBus.emit({ id: `dev-poison-${eventId.current}`, kind: 'ability', cast: 'damage', actor: null, hit: true, crit: false, targetName: null, targetKey: null, targets: [], ...event } as BattleEvent);
  };

  // An enemy's ability hits `key` for `lost` and gives it `stacks` Poison (none lands on Mech)
  const strike = (by: number, key: string, lost: number, stacks: number) => {
    const before = boardRef.current;
    const immune = nameAt(key) === 'Mech';
    const target = row(before, key, -lost);
    const total = (before.poison[key] ?? 0) + stacks;
    emit({
      actor: { playerId: 'them', heroIndex: by, key: `them:${by}`, name: FOES[by] }, targetName: nameAt(key), targetKey: key, targets: [target],
      ...(immune ? { poisonImmune: [key] } : { poisons: [{ key, added: stacks, total }] }),
    });
    setBoard({ ...before, acting: FOES[by], hp: { ...before.hp, [key]: target.hpAfter }, poison: immune ? before.poison : { ...before.poison, [key]: total } });
  };

  const api: PoisonApi = {
    three: () => strike(1, 'me:0', 3, 3),
    one: () => strike(0, 'me:0', 2, 1),
    mech: () => strike(0, 'me:2', 2, 1),
    all: () => {
      const before = boardRef.current;
      const poison = { ...before.poison };
      const poisons: NonNullable<BattleEvent['poisons']> = [];
      KEYS.filter(k => nameAt(k) !== 'Mech').forEach(k => { poison[k] = (poison[k] ?? 0) + 1; poisons.push({ key: k, added: 1, total: poison[k] }); });
      const target = row(before, 'them:2', -2);
      emit({ kind: 'attack', cast: null, actor: { playerId: 'me', heroIndex: 0, key: 'me:0', name: 'Ranger' }, targetName: 'Shroomguard', targetKey: 'them:2', targets: [target], poisons, poisonImmune: ['me:2'] });
      setBoard({ ...before, acting: 'Ranger', hp: { ...before.hp, 'them:2': target.hpAfter }, poison });
    },
    tick: () => {
      const before = boardRef.current;
      const stacks = before.poison['me:0'] ?? 0;
      const target = row(before, 'me:0', -stacks, { poisoned: true });
      emit({ kind: 'tick', cast: null, targets: stacks > 0 ? [target] : [] });
      setBoard({ ...before, acting: 'Assassin', hp: { ...before.hp, 'me:0': target.hpAfter } });
    },
    reset: () => setBoard(fresh()),
  };
  (window as unknown as { __poison?: PoisonApi }).__poison = api;

  if (!list) return null;
  const pick = (name: string, key: string): Hero => {
    const found = list.find(h => h.name === name) ?? list[0];
    const special = found.Special as unknown;
    return {
      ...found, currentHP: hpOf(board, key), maxHP: found.HP,
      Special: (Array.isArray(special) ? special : special ? [special] : []) as Hero['Special'],
      statusEffects: { poison: board.poison[key] ?? 0 },
    } as Hero;
  };
  const mineActs = MINE.includes(board.acting);
  const player = (id: string): Player => {
    const names = id === 'me' ? MINE : FOES;
    const heroes = names.map((name, slot) => pick(name, `${id}:${slot}`));
    return {
      id, name: id === 'me' ? 'Admin1' : 'Admin2', connected: true, team: heroes, attackOrder: names, currentHeroIndex: 0,
      hasUsedAttack: false, hasUsedAbility: false, selectedTarget: null, focusLocked: false,
    } as unknown as Player;
  };
  const me = player('me');
  const them = player('them');
  const gameState = {
    id: 'dev-poison', phase: 'battle', players: [me, them], currentTurn: mineActs ? 0 : 1,
    activeHero: { name: board.acting, playerIndex: mineActs ? 0 : 1, heroIndex: (mineActs ? MINE : FOES).indexOf(board.acting) },
    control: null, currentDraftPhase: 0, draftTurn: 0, winner: null, log: [],
  } as unknown as GameState;

  const labels: [keyof PoisonApi, string][] = [
    ['three', 'Poison Ranger +3'], ['one', 'Poison Ranger +1'], ['mech', 'Poison Mech'], ['all', 'Poison all'], ['tick', 'Turn ends'], ['reset', 'Reset'],
  ];
  return (
    <>
      <BattlePhase gameState={gameState} currentPlayer={me} opponent={them} playerId="me" />
      <div data-dev-poison-buttons style={{ position: 'fixed', bottom: 4, left: 4, zIndex: 5000, display: 'flex', gap: 4, flexWrap: 'wrap', maxWidth: '60vw', opacity: 0.85 }}>
        {labels.map(([k, label]) => (
          <button key={k} type="button" style={{ font: '12px var(--font-ui)', padding: '2px 6px' }} onClick={() => api[k]()}>{label}</button>
        ))}
      </div>
    </>
  );
};

export default DevPoison;
