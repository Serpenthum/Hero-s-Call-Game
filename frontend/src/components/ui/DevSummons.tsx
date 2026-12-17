import React, { useEffect, useRef, useState } from 'react';
import BattlePhase from '../BattlePhase';
import { battleEventBus, battleOpenersBus, type BattleEvent, type BattleEventTarget, type BattleOpener } from '../../battleAnimations';
import type { GameState, Hero, Player } from '../../types';

// Dev only: a battle board that plays the summon animations with made-up events and states, no server.
//   /#screens/summons    my Engineer, Shaman and Beast Tamer (bottom row) against Monk, Engineer and Cleric
// The buttons:
//   Call Turret        Engineer builds a Turret (up to 3)
//   Turrets fire       Engineer's turn ends: one shot per Turret, two of them on the same hero when there are three
//   Hit Engineer       an enemy hits my Engineer and Protective Gear gives a Turret up
//   Strike / crit / miss   Shaman's Elemental Strike on Monk (a Totem is added each time, up to 3)
//   Call Beast         Beast Tamer's first use
//   Beast / crit / miss    the Beast's attack on Monk
//   Engineer falls     my Engineer is defeated and its Turrets go with it
//   Start 2 / Start 6  the start-of-battle specials, two of them or six (quicker)
//   Reset
// The same actions are on window.__summons for scripts.
type Action = 'turret' | 'fire' | 'gear' | 'strike' | 'strikeCrit' | 'strikeMiss' | 'beast' | 'claw' | 'clawCrit' | 'clawMiss' | 'fall' | 'start2' | 'start6' | 'reset';
type SummonsApi = Record<Action, () => void>;

const MINE = ['Engineer', 'Shaman', 'Beast Tamer'];
const FOES = ['Monk', 'Engineer', 'Cleric'];

interface Board {
  hp: Record<string, number>;
  turrets: Record<string, number>;
  totems: number;
  beast: boolean;
  acting: string;
}

const DevSummons: React.FC = () => {
  const [list, setList] = useState<Hero[] | null>(null);
  const fresh = (): Board => ({ hp: {}, turrets: { 'them:1': 2 }, totems: 0, beast: false, acting: 'Engineer' });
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
  const row = (b: Board, key: string, delta: number, floor = 1): BattleEventTarget => {
    const [playerId, slot] = key.split(':');
    const hpAfter = Math.max(floor, hpOf(b, key) + delta);
    return { key, playerId, heroIndex: Number(slot), name: nameAt(key), delta: hpAfter - hpOf(b, key), hpAfter, died: hpAfter <= 0, revived: false, statusesAdded: [] };
  };
  const emit = (event: Partial<BattleEvent>) => {
    eventId.current += 1;
    battleEventBus.emit({ id: `dev-summons-${eventId.current}`, kind: 'ability', cast: 'damage', actor: null, hit: true, crit: false, targetName: null, targetKey: null, targets: [], ...event } as BattleEvent);
  };
  const actor = (slot: number) => ({ playerId: 'me', heroIndex: slot, key: `me:${slot}`, name: MINE[slot] });

  const strike = (hit: boolean, crit: boolean) => {
    const before = boardRef.current;
    const totems = Math.min(3, before.totems + 1);
    const dice = Array.from({ length: totems }, () => 1 + Math.floor(Math.random() * 4));
    const target = row(before, 'them:0', hit ? -dice.reduce((a, b) => a + b, 0) * (crit ? 2 : 1) : 0);
    emit({
      actor: actor(1), abilityName: 'Elemental Strike', cast: 'summon', hit, crit, targetName: 'Monk', targetKey: 'them:0',
      targets: hit ? [target] : [],
      ...(totems > before.totems ? { summons: [{ key: 'me:1', kind: 'totem', count: totems, added: 1 }] } : {}),
      ...(hit ? { totemDice: dice } : {}),
    });
    setBoard({ ...before, acting: 'Shaman', totems, hp: { ...before.hp, 'them:0': target.hpAfter } });
  };
  const claw = (hit: boolean, crit: boolean) => {
    const before = boardRef.current;
    const target = row(before, 'them:0', hit ? (crit ? -13 : -7) : 0);
    emit({ actor: actor(2), abilityName: 'Call Beast / Command Attack', variant: 'beast_attack', hit, crit, targetName: 'Monk', targetKey: 'them:0', targets: hit ? [target] : [] });
    setBoard({ ...before, acting: 'Beast Tamer', beast: true, hp: { ...before.hp, 'them:0': target.hpAfter } });
  };
  const opener = (key: string, special: string, tone: BattleOpener['tone'], gem: BattleOpener['gem'], delta: number, targets: string[]): BattleOpener =>
    ({ key, name: nameAt(key), special, tone, gem, delta, targets });
  const mine = ['me:0', 'me:1', 'me:2'];
  const theirs = ['them:0', 'them:1', 'them:2'];

  const api: SummonsApi = {
    turret: () => {
      const before = boardRef.current;
      const count = Math.min(3, (before.turrets['me:0'] ?? 0) + 1);
      emit({ actor: actor(0), abilityName: 'Call Turret', cast: 'summon', summons: [{ key: 'me:0', kind: 'turret', count, added: 1 }] });
      setBoard({ ...before, acting: 'Engineer', turrets: { ...before.turrets, 'me:0': count } });
    },
    fire: () => {
      const before = boardRef.current;
      const n = before.turrets['me:0'] ?? 0;
      if (n === 0) return;
      // Three Turrets: Monk, Cleric, Monk again. The enemy Engineer is never shot here (its Protective Gear).
      const aims = ['them:0', 'them:2', 'them:0'].slice(0, n);
      const hits = aims.map(key => ({ key, lost: 1 + Math.floor(Math.random() * 4) }));
      const lostBy = new Map<string, number>();
      hits.forEach(h => lostBy.set(h.key, (lostBy.get(h.key) ?? 0) + h.lost));
      const targets = Array.from(lostBy.entries()).map(([key, lost]) => row(before, key, -lost, hits.length));
      // Keep the made-up numbers honest when a hero is nearly down
      hits.forEach(h => { const t = targets.find(x => x.key === h.key); if (t && -t.delta < (lostBy.get(h.key) ?? 0)) h.lost = 0; });
      targets.forEach(t => { const sum = hits.filter(h => h.key === t.key).reduce((a, h) => a + h.lost, 0); t.delta = -sum; t.hpAfter = hpOf(before, t.key) - sum; });
      emit({ kind: 'tick', cast: null, targets: targets.filter(t => t.delta !== 0), turretKeys: aims, triggers: [{ key: 'me:0', name: 'Engineer', special: 'Turrets', hits }] });
      const hp = { ...before.hp };
      targets.forEach(t => { hp[t.key] = t.hpAfter; });
      setBoard({ ...before, acting: 'Monk', hp });
    },
    gear: () => {
      const before = boardRef.current;
      const n = before.turrets['me:0'] ?? 0;
      if (n === 0) return;
      emit({ kind: 'attack', cast: null, actor: { playerId: 'them', heroIndex: 0, key: 'them:0', name: 'Monk' }, targetName: 'Engineer', targetKey: 'me:0', targets: [], turretSacrifices: ['me:0'] });
      setBoard({ ...before, acting: 'Monk', turrets: { ...before.turrets, 'me:0': n - 1 } });
    },
    strike: () => strike(true, false),
    strikeCrit: () => strike(true, true),
    strikeMiss: () => strike(false, false),
    beast: () => {
      const before = boardRef.current;
      emit({ actor: actor(2), abilityName: 'Call Beast / Command Attack', cast: 'summon', summons: [{ key: 'me:2', kind: 'beast', count: 1, added: 1 }] });
      setBoard({ ...before, acting: 'Beast Tamer', beast: true });
    },
    claw: () => claw(true, false),
    clawCrit: () => claw(true, true),
    clawMiss: () => claw(false, false),
    fall: () => {
      const before = boardRef.current;
      const n = before.turrets['me:0'] ?? 0;
      const target = row(before, 'me:0', -hpOf(before, 'me:0'), 0);
      emit({
        kind: 'attack', cast: null, actor: { playerId: 'them', heroIndex: 0, key: 'them:0', name: 'Monk' }, targetName: 'Engineer', targetKey: 'me:0', targets: [target],
        ...(n > 0 ? { summonsLost: [{ key: 'me:0', kind: 'turret', count: n }] } : {}),
      });
      setBoard({ ...before, acting: 'Monk', hp: { ...before.hp, 'me:0': 0 }, turrets: { ...before.turrets, 'me:0': 0 } });
    },
    start2: () => battleOpenersBus.emit([
      opener('me:1', 'Totemic Bond', 'buff', 'defense', 1, mine),
      opener('them:2', 'Bless', 'buff', 'accuracy', 1, theirs),
    ]),
    start6: () => battleOpenersBus.emit([
      opener('me:0', 'Dark Pact', 'buff', 'attack', 1, ['me:1']),
      opener('me:1', 'Totemic Bond', 'buff', 'defense', 1, mine),
      opener('me:2', 'Aura of Dread', 'debuff', 'defense', -1, theirs),
      opener('them:0', 'Haste', 'buff', null, 0, ['them:1']),
      opener('them:1', 'Totemic Bond', 'buff', 'defense', 1, theirs),
      opener('them:2', 'Bless', 'buff', 'accuracy', 1, theirs),
    ]),
    reset: () => setBoard(fresh()),
  };
  (window as unknown as { __summons?: SummonsApi }).__summons = api;

  if (!list) return null;
  const pick = (name: string, key: string): Hero => {
    const found = list.find(h => h.name === name) ?? list[0];
    const special = found.Special as unknown;
    const mineShaman = key === 'me:1';
    return {
      ...found, currentHP: hpOf(board, key), maxHP: found.HP,
      Special: (Array.isArray(special) ? special : special ? [special] : []) as Hero['Special'],
      statusEffects: {
        turret_count: board.turrets[key] ?? 0,
        totem_count: mineShaman ? board.totems : 0,
        beast_active: key === 'me:2' && board.beast,
      },
    } as unknown as Hero;
  };
  const mineActs = MINE.includes(board.acting) && board.acting !== 'Monk';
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
    id: 'dev-summons', phase: 'battle', players: [me, them], currentTurn: mineActs ? 0 : 1,
    activeHero: { name: board.acting, playerIndex: mineActs ? 0 : 1, heroIndex: Math.max(0, (mineActs ? MINE : FOES).indexOf(board.acting)) },
    control: null, currentDraftPhase: 0, draftTurn: 0, winner: null, log: [],
  } as unknown as GameState;

  const labels: [Action, string][] = [
    ['turret', 'Call Turret'], ['fire', 'Turrets fire'], ['gear', 'Hit Engineer'],
    ['strike', 'Strike'], ['strikeCrit', 'Strike crit'], ['strikeMiss', 'Strike miss'],
    ['beast', 'Call Beast'], ['claw', 'Beast'], ['clawCrit', 'Beast crit'], ['clawMiss', 'Beast miss'],
    ['fall', 'Engineer falls'], ['start2', 'Start 2'], ['start6', 'Start 6'], ['reset', 'Reset'],
  ];
  return (
    <>
      <BattlePhase gameState={gameState} currentPlayer={me} opponent={them} playerId="me" />
      <div data-dev-summons-buttons style={{ position: 'fixed', bottom: 4, left: 4, zIndex: 5000, display: 'flex', gap: 4, flexWrap: 'wrap', maxWidth: '70vw', opacity: 0.85 }}>
        {labels.map(([k, label]) => (
          <button key={k} type="button" style={{ font: '12px var(--font-ui)', padding: '2px 6px' }} onClick={() => api[k]()}>{label}</button>
        ))}
      </div>
    </>
  );
};

export default DevSummons;
