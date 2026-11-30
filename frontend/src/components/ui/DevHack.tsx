import React, { useEffect, useRef, useState } from 'react';
import BattlePhase from '../BattlePhase';
import { battleEventBus, type BattleEvent } from '../../battleAnimations';
import type { GameState, Hero, Player } from '../../types';

// Dev only: a battle board that plays Hacker's animations with made-up events, no server needed.
//   /#screens/hack                       my Hacker (bottom row) hacks their hero (top row)
//   /#screens/hack?side=them             their Hacker (top row) hacks my hero (bottom row)
//   &hacker=0..2  &target=0..2           the Hacker's slot and the target's slot (default 1 and 0)
//   &start=stolen                        opens with the hero already controlled (what a reconnect draws)
// The buttons fire one event each, as the server would: Hack hits, Hack misses, Return control, the stolen hero's
// last attack (it goes home), hacked-but-can't-act (steal and return in one event), System Failure, Reset.
// The same actions are on window.__hack (steal, miss, giveBack, lastAttack, bounce, fail, reset) for scripts.
type HackApi = Record<'steal' | 'miss' | 'giveBack' | 'lastAttack' | 'bounce' | 'fail' | 'reset', () => void>;

const MINE = ['Cleric', 'Ranger', 'Barbarian'];
const THEIRS = ['Paladin', 'Mech', 'Warlock'];

interface Board {
  stolen: boolean;
  hackerDown: boolean;
  lost: boolean;
}

const DevHack: React.FC<{ query: string }> = ({ query }) => {
  const params = new URLSearchParams(query);
  const hackerMine = params.get('side') !== 'them';
  const hackerSlot = Math.min(2, Math.max(0, Number(params.get('hacker') ?? 1)));
  const targetSlot = Math.min(2, Math.max(0, Number(params.get('target') ?? 0)));
  const [list, setList] = useState<Hero[] | null>(null);
  const [board, setBoard] = useState<Board>({ stolen: params.get('start') === 'stolen', hackerDown: false, lost: false });
  const boardRef = useRef(board);
  boardRef.current = board;
  const eventId = useRef(0);

  useEffect(() => {
    import('../../../../backend/heros.json').then(file => setList(file.default as unknown as Hero[])).catch(() => undefined);
  }, []);

  const hackerSide = hackerMine ? 0 : 1;
  const targetSide = 1 - hackerSide;
  const ids = ['me', 'them'];
  const hackerKey = `${ids[hackerSide]}:${hackerSlot}`;
  const heroKey = `${ids[targetSide]}:${targetSlot}`;
  // The stolen hero's last attack lands on one of its own team mates; System Failure's killer is the target hero
  const mateSlot = (targetSlot + 1) % 3;
  const mateKey = `${ids[targetSide]}:${mateSlot}`;

  const fire = (event: Partial<BattleEvent>, next: Partial<Board>) => {
    eventId.current += 1;
    // The same order as App: the event first (the old board is still drawn), then the new state
    battleEventBus.emit({
      id: `dev-hack-${eventId.current}`, kind: 'ability', cast: 'debuff', actor: null, hit: true, crit: false,
      targetName: null, targets: [], ...event,
    } as BattleEvent);
    setBoard(now => ({ ...now, ...next }));
  };
  const actor = (key: string) => {
    const [playerId, slot] = key.split(':');
    return { playerId, heroIndex: Number(slot), key };
  };
  const hit = (key: string, name: string, delta: number, died = false) => {
    const [playerId, slot] = key.split(':');
    return { key, playerId, heroIndex: Number(slot), name, delta, hpAfter: died ? 0 : 10, died, revived: false, statusesAdded: [] };
  };

  const api: HackApi = {
    steal: () => fire(
      { actor: actor(hackerKey), targetKey: heroKey, control: [{ kind: 'steal', heroKey, hackerKey }] },
      { stolen: true },
    ),
    miss: () => fire(
      { actor: actor(hackerKey), targetKey: heroKey, hit: false, control: [{ kind: 'miss', heroKey, hackerKey }] },
      {},
    ),
    giveBack: () => fire(
      { kind: 'tick', cast: null, control: [{ kind: 'return', heroKey, hackerKey, reason: 'button' }] },
      { stolen: false },
    ),
    lastAttack: () => fire(
      {
        kind: 'attack', cast: null, actor: actor(heroKey), targetKey: mateKey, targets: [hit(mateKey, 'mate', -4)],
        control: [{ kind: 'return', heroKey, hackerKey, reason: 'done' }],
      },
      { stolen: false },
    ),
    bounce: () => fire(
      {
        actor: actor(hackerKey), targetKey: heroKey,
        control: [{ kind: 'steal', heroKey, hackerKey }, { kind: 'return', heroKey, hackerKey, reason: 'done' }],
      },
      {},
    ),
    fail: () => fire(
      {
        kind: 'attack', cast: null, actor: actor(heroKey), targetKey: hackerKey, targets: [hit(hackerKey, 'Hacker', -14, true)],
        ...(boardRef.current.stolen ? { control: [{ kind: 'return' as const, heroKey, hackerKey, reason: 'hacker_fell' }] } : {}),
        specialLost: [{ key: heroKey, special: 'Special' }],
      },
      { stolen: false, hackerDown: true, lost: true },
    ),
    reset: () => setBoard({ stolen: false, hackerDown: false, lost: false }),
  };
  (window as unknown as { __hack?: HackApi }).__hack = api;

  if (!list) return null;
  const pick = (name: string): Hero => {
    const found = list.find(h => h.name === name) ?? list[0];
    const special = found.Special as unknown;
    return {
      ...found,
      currentHP: found.HP,
      maxHP: found.HP,
      Special: (Array.isArray(special) ? special : special ? [special] : []) as Hero['Special'],
    };
  };
  const team = (names: string[], side: number): Hero[] => names.map((name, slot) => {
    if (side === hackerSide && slot === hackerSlot) {
      const hacker = pick('Hacker');
      return board.hackerDown ? { ...hacker, currentHP: 0 } : hacker;
    }
    const hero = pick(name);
    return side === targetSide && slot === targetSlot && board.lost
      ? { ...hero, specialLost: { by: `${hackerSide}-${hackerSlot}`, special: hero.Special[0]?.name ?? '' } }
      : hero;
  });
  const player = (side: number): Player => {
    const heroes = team(side === 0 ? MINE : THEIRS, side);
    return {
      id: ids[side], name: side === 0 ? 'Admin1' : 'Admin2', connected: true, team: heroes,
      attackOrder: heroes.map(h => h.name), currentHeroIndex: 0, hasUsedAttack: false, hasUsedAbility: false,
      selectedTarget: null,
    } as unknown as Player;
  };
  const me = player(0);
  const them = player(1);
  const stolenName = (targetSide === 0 ? me : them).team[targetSlot].name;
  const gameState = {
    id: 'dev-hack', phase: 'battle', players: [me, them], currentTurn: hackerSide,
    activeHero: board.stolen
      ? { name: stolenName, playerIndex: targetSide, heroIndex: targetSlot, controlled: true }
      : { name: 'Hacker', playerIndex: hackerSide, heroIndex: hackerSlot },
    control: board.stolen
      ? { by: { side: hackerSide, slot: hackerSlot, name: 'Hacker' }, hero: { side: targetSide, slot: targetSlot, name: stolenName } }
      : null,
    currentDraftPhase: 0, draftTurn: 0, winner: null, log: [],
  } as unknown as GameState;

  const labels: [keyof HackApi, string][] = [
    ['steal', 'Hack hits'], ['miss', 'Hack misses'], ['giveBack', 'Return control'], ['lastAttack', 'Last attack'],
    ['bounce', "Hacked, can't act"], ['fail', 'System Failure'], ['reset', 'Reset'],
  ];
  return (
    <>
      <BattlePhase gameState={gameState} currentPlayer={me} opponent={them} playerId="me" />
      <div data-dev-hack-buttons style={{ position: 'fixed', top: 4, right: 4, zIndex: 5000, display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '60vw', opacity: 0.85 }}>
        {labels.map(([key, label]) => (
          <button key={key} type="button" style={{ font: '12px var(--font-ui)', padding: '2px 6px' }} onClick={() => api[key]()}>{label}</button>
        ))}
      </div>
    </>
  );
};

export default DevHack;
