import React, { useEffect, useRef, useState } from 'react';
import BattlePhase from '../BattlePhase';
import { battleEventBus, type BattleEvent, type BattleEventTarget } from '../../battleAnimations';
import type { GameState, Hero, Player } from '../../types';

// Dev only: a battle board that plays Declare War, Peace Treaty and Self Destruct with made-up events, no server.
//   /#screens/decree    my Ranger, Diplomat and Mech (bottom row) against Wizard, Warden and Cleric
// The buttons:
//   War            Diplomat's Declare War on Warden: Ranger, then Mech
//   War crit       the same, Mech's attack a critical
//   War miss       Ranger misses, Mech hits
//   War kill       Warden has little left: Ranger's attack defeats it and Mech's is not played
//   War twice      only one adjacent ally: Ranger attacks twice
//   War old        an event without each attack's own number (an older server): one number with the first attack
//   Hurt           everyone loses some HP (so Peace Treaty has something to heal)
//   Peace          Diplomat's Peace Treaty
//   Blast          Mech's Self Destruct: Warden is missed
//   Reset
// The same actions are on window.__decree for scripts.
type Action = 'war' | 'warCrit' | 'warMiss' | 'warKill' | 'warTwice' | 'warOld' | 'hurt' | 'peace' | 'blast' | 'reset';
type DecreeApi = Record<Action, () => void>;

const MINE = ['Ranger', 'Diplomat', 'Mech'];
const FOES = ['Wizard', 'Warden', 'Cleric'];
const KEYS = ['me:0', 'me:1', 'me:2', 'them:0', 'them:1', 'them:2'];

interface Board {
  hp: Record<string, number>;
  acting: string;
}

const DevDecree: React.FC = () => {
  const [list, setList] = useState<Hero[] | null>(null);
  const fresh = (): Board => ({ hp: {}, acting: 'Diplomat' });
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
  const row = (b: Board, key: string, delta: number): BattleEventTarget => {
    const [playerId, slot] = key.split(':');
    const hpAfter = Math.min(maxHp(nameAt(key)), Math.max(0, hpOf(b, key) + delta));
    return { key, playerId, heroIndex: Number(slot), name: nameAt(key), delta: hpAfter - hpOf(b, key), hpAfter, died: hpAfter <= 0 && hpOf(b, key) > 0, revived: false, statusesAdded: [] };
  };
  const emit = (event: Partial<BattleEvent>) => {
    eventId.current += 1;
    battleEventBus.emit({ id: `dev-decree-${eventId.current}`, kind: 'ability', cast: null, actor: null, hit: true, crit: false, targetName: null, targetKey: null, targets: [], ...event } as BattleEvent);
  };
  const actor = (slot: number) => ({ playerId: 'me', heroIndex: slot, key: `me:${slot}`, name: MINE[slot] });
  const apply = (before: Board, acting: string, rows: BattleEventTarget[]) => {
    const hp = { ...before.hp };
    rows.forEach(t => { hp[t.key] = t.hpAfter; });
    setBoard({ acting, hp });
  };

  // attacks: [ally key, the damage it rolled (0 = a miss), critical]
  const war = (attacks: [string, number, boolean][], old = false) => {
    const before = boardRef.current;
    if (hpOf(before, 'them:1') <= 0) return;
    let hp = hpOf(before, 'them:1');
    const commands = attacks.map(([key, rolled, crit]) => {
      const lost = Math.min(hp, rolled);
      hp -= lost;
      return { key, name: nameAt(key), kind: 'attack' as const, hit: lost > 0, crit: crit && lost > 0, ...(old ? {} : { lost }) };
    });
    const target = row(before, 'them:1', hp - hpOf(before, 'them:1'));
    emit({
      actor: actor(1), abilityName: 'Declare War', targetName: 'Warden', targetKey: 'them:1', commands,
      crit: commands.some(c => c.crit), targets: target.delta ? [target] : [],
    });
    apply(before, 'Diplomat', [target]);
  };

  const api: DecreeApi = {
    war: () => war([['me:0', 6, false], ['me:2', 3, false]]),
    warCrit: () => war([['me:0', 5, false], ['me:2', 9, true]]),
    warMiss: () => war([['me:0', 0, false], ['me:2', 4, false]]),
    warKill: () => {
      boardRef.current = { ...boardRef.current, hp: { ...boardRef.current.hp, 'them:1': 4 } };
      war([['me:0', 6, false], ['me:2', 0, false]]);
    },
    warTwice: () => war([['me:0', 4, false], ['me:0', 5, false]]),
    warOld: () => war([['me:0', 6, false], ['me:2', 3, false]], true),
    hurt: () => {
      const before = boardRef.current;
      const hp = { ...before.hp };
      KEYS.forEach((key, i) => { if (hpOf(before, key) > 0) hp[key] = Math.max(1, Math.round(maxHp(nameAt(key)) * (0.3 + (i % 3) * 0.12))); });
      setBoard({ ...before, hp });
    },
    peace: () => {
      const before = boardRef.current;
      const die = () => 1 + Math.floor(Math.random() * 6);
      const rows = KEYS.filter(key => hpOf(before, key) > 0)
        .map(key => row(before, key, key.startsWith('me') ? die() + die() : die()))
        .filter(t => t.delta !== 0);
      emit({ actor: actor(1), abilityName: 'Peace Treaty', targets: rows });
      apply(before, 'Diplomat', rows);
    },
    blast: () => {
      const before = boardRef.current;
      if (hpOf(before, 'me:2') <= 0) return;
      const die = () => 1 + Math.floor(Math.random() * 6);
      // Warden (them:1) is missed
      const rows = KEYS.filter(key => key !== 'me:2' && key !== 'them:1' && hpOf(before, key) > 0).map(key => row(before, key, -(die() + die())));
      rows.push(row(before, 'me:2', -hpOf(before, 'me:2')));
      emit({ actor: actor(2), abilityName: 'Self Destruct', targets: rows });
      apply(before, 'Mech', rows);
    },
    reset: () => setBoard(fresh()),
  };
  (window as unknown as { __decree?: DecreeApi }).__decree = api;

  if (!list) return null;
  const pick = (name: string, key: string): Hero => {
    const found = list.find(h => h.name === name) ?? list[0];
    const special = found.Special as unknown;
    return {
      ...found, currentHP: hpOf(board, key), maxHP: found.HP,
      Special: (Array.isArray(special) ? special : special ? [special] : []) as Hero['Special'],
      statusEffects: {},
    } as unknown as Hero;
  };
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
    id: 'dev-decree', phase: 'battle', players: [me, them], currentTurn: 0,
    activeHero: { name: board.acting, playerIndex: 0, heroIndex: Math.max(0, MINE.indexOf(board.acting)) },
    control: null, currentDraftPhase: 0, draftTurn: 0, winner: null, log: [],
  } as unknown as GameState;

  const labels: [Action, string][] = [
    ['war', 'War'], ['warCrit', 'War crit'], ['warMiss', 'War miss'], ['warKill', 'War kill'], ['warTwice', 'War twice'], ['warOld', 'War old'],
    ['hurt', 'Hurt'], ['peace', 'Peace'], ['blast', 'Blast'], ['reset', 'Reset'],
  ];
  return (
    <>
      <BattlePhase gameState={gameState} currentPlayer={me} opponent={them} playerId="me" />
      <div data-dev-decree-buttons style={{ position: 'fixed', bottom: 4, left: 4, zIndex: 5000, display: 'flex', gap: 4, flexWrap: 'wrap', maxWidth: '70vw', opacity: 0.85 }}>
        {labels.map(([k, label]) => (
          <button key={k} type="button" style={{ font: '12px var(--font-ui)', padding: '2px 6px' }} onClick={() => api[k]()}>{label}</button>
        ))}
      </div>
    </>
  );
};

export default DevDecree;
