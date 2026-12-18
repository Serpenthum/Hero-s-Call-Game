import React, { useEffect, useRef, useState } from 'react';
import BattlePhase from '../BattlePhase';
import { battleEventBus, type BattleEvent, type BattleEventTarget } from '../../battleAnimations';
import type { GameState, Hero, Player } from '../../types';

// Dev only: a battle board that plays Swordsman's Colossal Strike (battle/slashFx.ts) with made-up events, no server.
//   /#screens/slash                my Swordsman (bottom row, middle) against three enemies
//   /#screens/slash?side=them      theirs (top row) against mine
// The buttons fire one event each, as the server would: a hit, a critical, a miss, a critical that defeats the
// target, Reset. The target is the next enemy along each time, so the cut is seen from both sides.
// The same actions are on window.__slash (hit, crit, miss, kill, reset) for scripts.
type SlashApi = Record<'hit' | 'crit' | 'miss' | 'kill' | 'reset', () => void>;

const MINE = ['Paladin', 'Swordsman', 'Cleric'];
const OTHERS = ['Barbarian', 'Ranger', 'Wizard'];
const START_HP = 16;

const DevSlash: React.FC<{ query: string }> = ({ query }) => {
  const mine = new URLSearchParams(query).get('side') !== 'them';
  const [list, setList] = useState<Hero[] | null>(null);
  // HP by card key
  const fresh = () => Object.fromEntries(['me', 'them'].flatMap(id => [0, 1, 2].map(slot => [`${id}:${slot}`, START_HP])));
  const [hp, setHp] = useState<Record<string, number>>(fresh);
  const hpRef = useRef(hp);
  hpRef.current = hp;
  const eventId = useRef(0);
  const turn = useRef(0);

  useEffect(() => {
    import('../../../../backend/heros.json').then(file => setList(file.default as unknown as Hero[])).catch(() => undefined);
  }, []);

  const ids = ['me', 'them'];
  const casterId = mine ? 'me' : 'them';
  const otherId = mine ? 'them' : 'me';
  const swordsman = `${casterId}:1`;
  const enemies = [0, 1, 2].map(slot => `${otherId}:${slot}`);

  // One Colossal Strike on the next enemy standing. lost: the HP it takes (0 on a miss).
  const strike = (hit: boolean, crit: boolean, lost: (left: number) => number) => {
    const standing = enemies.filter(k => hpRef.current[k] > 0);
    if (standing.length === 0) return;
    const target = standing[turn.current % standing.length];
    turn.current += 1;
    eventId.current += 1;
    const before = hpRef.current[target];
    const after = Math.max(0, before - (hit ? lost(before) : 0));
    const [playerId, slot] = target.split(':');
    const targets: BattleEventTarget[] = after === before ? [] : [{
      key: target, playerId, heroIndex: Number(slot), name: OTHERS[Number(slot)], delta: after - before, hpAfter: after,
      died: after <= 0, revived: false, statusesAdded: [],
    }];
    // The same order as App: the event first (the old board is still drawn), then the new state
    battleEventBus.emit({
      id: `dev-slash-${eventId.current}`, kind: 'ability', cast: 'damage', abilityName: 'Colossal Strike',
      actor: { playerId: casterId, heroIndex: 1, key: swordsman, name: 'Swordsman' },
      hit, crit, targetName: OTHERS[Number(slot)], targetKey: target, targets,
    } as BattleEvent);
    setHp({ ...hpRef.current, [target]: after });
  };
  const d8 = () => 1 + Math.floor(Math.random() * 8);

  const api: SlashApi = {
    hit: () => strike(true, false, left => Math.min(d8(), left - 1) || 1),
    crit: () => strike(true, true, left => Math.min(d8() + d8(), left - 1) || 1),
    miss: () => strike(false, false, () => 0),
    kill: () => strike(true, true, left => left),
    reset: () => { turn.current = 0; setHp(fresh()); },
  };
  (window as unknown as { __slash?: SlashApi }).__slash = api;

  if (!list) return null;
  const pick = (name: string, k: string): Hero => {
    const found = list.find(h => h.name === name) ?? list[0];
    const special = found.Special as unknown;
    return {
      ...found,
      currentHP: hp[k],
      maxHP: START_HP,
      Special: (Array.isArray(special) ? special : special ? [special] : []) as Hero['Special'],
    };
  };
  const player = (side: number): Player => {
    const names = ids[side] === casterId ? MINE : OTHERS;
    const heroes = names.map((name, slot) => pick(name, `${ids[side]}:${slot}`));
    return {
      id: ids[side], name: side === 0 ? 'Admin1' : 'Admin2', connected: true, team: heroes,
      attackOrder: heroes.map(h => h.name), currentHeroIndex: 1, hasUsedAttack: false, hasUsedAbility: false,
      selectedTarget: null,
    } as unknown as Player;
  };
  const me = player(0);
  const them = player(1);
  const gameState = {
    id: 'dev-slash', phase: 'battle', players: [me, them], currentTurn: mine ? 0 : 1,
    activeHero: { name: 'Swordsman', playerIndex: mine ? 0 : 1, heroIndex: 1 },
    control: null, currentDraftPhase: 0, draftTurn: 0, winner: null, log: [],
  } as unknown as GameState;

  const labels: [keyof SlashApi, string][] = [
    ['hit', 'Hit'], ['crit', 'Crit'], ['miss', 'Miss'], ['kill', 'Crit, defeated'], ['reset', 'Reset'],
  ];
  return (
    <>
      <BattlePhase gameState={gameState} currentPlayer={me} opponent={them} playerId="me" />
      <div data-dev-slash-buttons style={{ position: 'fixed', top: 4, right: 4, zIndex: 5000, display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '60vw', opacity: 0.85 }}>
        {labels.map(([k, label]) => (
          <button key={k} type="button" style={{ font: '12px var(--font-ui)', padding: '2px 6px' }} onClick={() => api[k]()}>{label}</button>
        ))}
      </div>
    </>
  );
};

export default DevSlash;
