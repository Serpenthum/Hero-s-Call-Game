import React, { useEffect, useRef, useState } from 'react';
import BattlePhase from '../BattlePhase';
import { battleEventBus, type BattleEvent, type BattleEventCommand, type BattleEventTarget } from '../../battleAnimations';
import type { GameState, Hero, Player } from '../../types';

// Dev only: a battle board that plays Timekeeper's Chrono Shift with made-up events, no server.
//   /#screens/chrono    my Wizard, Timekeeper and Shaman (bottom row) against Barbarian, Warden and Cleric
// The buttons:
//   Fireball   Timekeeper orders Wizard's Fireball: Warden is missed
//   Strike     Timekeeper orders Shaman's Elemental Strike on Warden (a Totem is added each time, up to three)
//   Plain      an ordered ability with no picture of its own: the ally's cast glow, then the number on Warden
//   Miss       the same, missed
//   Old        an event from an older server (no cast style for the ally's ability)
//   Reset
// The same actions are on window.__chrono for scripts.
type Action = 'fireball' | 'strike' | 'plain' | 'miss' | 'old' | 'reset';
type ChronoApi = Record<Action, () => void>;

const MINE = ['Wizard', 'Timekeeper', 'Shaman'];
const FOES = ['Barbarian', 'Warden', 'Cleric'];

interface Board {
  hp: Record<string, number>;
  totems: number;
}

const DevChrono: React.FC = () => {
  const [list, setList] = useState<Hero[] | null>(null);
  const fresh = (): Board => ({ hp: {}, totems: 0 });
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
  const die = (sides: number) => 1 + Math.floor(Math.random() * sides);
  // Timekeeper's event: the ally's ability is in `commands`, and the rest is what that ability did
  const shift = (command: Partial<BattleEventCommand> & { key: string; abilityName: string }, rows: BattleEventTarget[], extra: Partial<BattleEvent> = {}, totems?: number) => {
    const before = boardRef.current;
    eventId.current += 1;
    const order = { name: nameAt(command.key), kind: 'ability', hit: true, crit: false, ...command } as BattleEventCommand;
    battleEventBus.emit({
      id: `dev-chrono-${eventId.current}`, kind: 'ability', cast: 'generic', abilityName: 'Chrono Shift',
      actor: { playerId: 'me', heroIndex: 1, key: 'me:1', name: 'Timekeeper' },
      hit: order.hit, crit: order.crit, targetName: 'Warden', targetKey: 'them:1',
      targets: rows.filter(t => t.delta !== 0), commands: [order], ...extra,
    } as BattleEvent);
    const hp = { ...before.hp };
    rows.forEach(t => { hp[t.key] = t.hpAfter; });
    setBoard({ hp, totems: totems ?? before.totems });
  };

  const api: ChronoApi = {
    fireball: () => {
      const before = boardRef.current;
      shift({ key: 'me:0', abilityName: 'Fireball', cast: 'damage', targetKey: 'them:1' },
        ['them:0', 'them:2'].filter(key => hpOf(before, key) > 0).map(key => row(before, key, -die(4) - 1)));
    },
    strike: () => {
      const before = boardRef.current;
      const totems = Math.min(3, before.totems + 1);
      const dice = Array.from({ length: totems }, () => die(4));
      shift({ key: 'me:2', abilityName: 'Elemental Strike', cast: 'summon', targetKey: 'them:1' },
        [row(before, 'them:1', -dice.reduce((a, b) => a + b, 0))],
        { totemDice: dice, ...(totems > before.totems ? { summons: [{ key: 'me:2', kind: 'totem', count: totems, added: 1 }] } : {}) }, totems);
    },
    plain: () => {
      const before = boardRef.current;
      shift({ key: 'me:0', abilityName: 'Piercing Shot', cast: 'damage', targetKey: 'them:1' }, [row(before, 'them:1', -die(6) - 2)]);
    },
    miss: () => shift({ key: 'me:0', abilityName: 'Piercing Shot', cast: 'damage', targetKey: 'them:1', hit: false }, []),
    old: () => {
      const before = boardRef.current;
      shift({ key: 'me:0', abilityName: 'Fireball' }, ['them:0', 'them:1', 'them:2'].filter(key => hpOf(before, key) > 0).map(key => row(before, key, -die(4))));
    },
    reset: () => setBoard(fresh()),
  };
  (window as unknown as { __chrono?: ChronoApi }).__chrono = api;

  if (!list) return null;
  const pick = (name: string, key: string): Hero => {
    const found = list.find(h => h.name === name) ?? list[0];
    const special = found.Special as unknown;
    return {
      ...found, currentHP: hpOf(board, key), maxHP: found.HP,
      Special: (Array.isArray(special) ? special : special ? [special] : []) as Hero['Special'],
      statusEffects: name === 'Shaman' && key.startsWith('me') && board.totems ? { totem_count: board.totems } : {},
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
    id: 'dev-chrono', phase: 'battle', players: [me, them], currentTurn: 0,
    activeHero: { name: 'Timekeeper', playerIndex: 0, heroIndex: 1 },
    control: null, currentDraftPhase: 0, draftTurn: 0, winner: null, log: [],
  } as unknown as GameState;

  const labels: [Action, string][] = [['fireball', 'Fireball'], ['strike', 'Strike'], ['plain', 'Plain'], ['miss', 'Miss'], ['old', 'Old'], ['reset', 'Reset']];
  return (
    <>
      <BattlePhase gameState={gameState} currentPlayer={me} opponent={them} playerId="me" />
      <div data-dev-chrono-buttons style={{ position: 'fixed', bottom: 4, left: 4, zIndex: 5000, display: 'flex', gap: 4, flexWrap: 'wrap', maxWidth: '70vw', opacity: 0.85 }}>
        {labels.map(([k, label]) => (
          <button key={k} type="button" style={{ font: '12px var(--font-ui)', padding: '2px 6px' }} onClick={() => api[k]()}>{label}</button>
        ))}
      </div>
    </>
  );
};

export default DevChrono;
