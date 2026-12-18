import React, { useEffect, useRef, useState } from 'react';
import BattlePhase from '../BattlePhase';
import { battleEventBus, type BattleEvent, type BattleEventTarget } from '../../battleAnimations';
import type { GameState, Hero, Player } from '../../types';

// Dev only: a battle board that plays the heal animation (battle/healFx.ts) with made-up events, no server.
//   /#screens/heal
// The buttons fire one event each, as the server would (every hero starts hurt):
//   Heal / Crit heal     Healing Word on the next ally along
//   All allies           Last Rites: every ally at once, the middle one a critical
//   Lifesteal / crit     a basic attack that heals the attacker by the damage it did
//   Turn change          a heal inside a turn change (a tick)
//   Enemy heal           the same on the other side's card (top row)
//   Peace Treaty         Diplomat's own picture: must play as it always did, with none of the motes
// The same actions are on window.__heal (heal, crit, all, steal, stealCrit, tick, enemy, peace, reset) for scripts.
type HealApi = Record<'heal' | 'crit' | 'all' | 'steal' | 'stealCrit' | 'tick' | 'enemy' | 'peace' | 'reset', () => void>;

const MINE = ['Medic', 'Druid', 'Diplomat'];
const OTHERS = ['Warlock', 'Paladin', 'Champion'];
const MAX_HP = 20;
const START_HP = 6;

const DevHeal: React.FC = () => {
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

  const nameOf = (key: string) => (key.startsWith('me:') ? MINE : OTHERS)[Number(key.split(':')[1])];
  // One event: `changes` is the HP each card gains (or loses). The same order as App: the event, then the new state
  const send = (changes: Record<string, number>, crits: string[], extra: Partial<BattleEvent>) => {
    eventId.current += 1;
    const next = { ...hpRef.current };
    const targets: BattleEventTarget[] = [];
    Object.entries(changes).forEach(([key, change]) => {
      const before = next[key];
      const after = Math.max(1, Math.min(MAX_HP, before + change));
      if (after === before) return;
      next[key] = after;
      const [playerId, slot] = key.split(':');
      targets.push({ key, playerId, heroIndex: Number(slot), name: nameOf(key), delta: after - before, hpAfter: after, died: false, revived: false, statusesAdded: [] });
    });
    battleEventBus.emit({
      id: `dev-heal-${eventId.current}`, kind: 'ability', cast: 'heal', abilityName: 'Healing Word',
      actor: { playerId: 'me', heroIndex: 1, key: 'me:1', name: 'Druid' },
      hit: true, crit: false, targetName: null, targetKey: null, targets, healCrits: crits, ...extra,
    } as BattleEvent);
    setHp(next);
  };
  const nextAlly = () => `me:${turn.current++ % 3}`;

  const api: HealApi = {
    heal: () => { const k = nextAlly(); send({ [k]: 3 }, [], {}); },
    crit: () => { const k = nextAlly(); send({ [k]: 6 }, [k], {}); },
    all: () => send({ 'me:0': 2, 'me:1': 6, 'me:2': 4 }, ['me:1'], { abilityName: 'Last Rites', actor: { playerId: 'me', heroIndex: 0, key: 'me:0', name: 'Medic' } }),
    steal: () => send({ 'them:1': -3, 'me:1': 3 }, [], { kind: 'attack', cast: null, abilityName: null, targetName: 'Paladin', targetKey: 'them:1' }),
    stealCrit: () => send({ 'them:1': -6, 'me:1': 6 }, ['me:1'], { kind: 'attack', cast: null, abilityName: null, targetName: 'Paladin', targetKey: 'them:1' }),
    tick: () => send({ 'me:2': 2 }, [], { kind: 'tick', cast: null, abilityName: null, actor: null }),
    enemy: () => send({ 'them:2': 4 }, ['them:2'], { abilityName: 'Second Wind', actor: { playerId: 'them', heroIndex: 2, key: 'them:2', name: 'Champion' } }),
    peace: () => send(
      { 'me:0': 7, 'me:1': 12, 'me:2': 8, 'them:0': 3, 'them:1': 6, 'them:2': 4 }, ['me:1', 'them:1'],
      { cast: null, abilityName: 'Peace Treaty', actor: { playerId: 'me', heroIndex: 2, key: 'me:2', name: 'Diplomat' } }
    ),
    reset: () => { turn.current = 0; setHp(fresh()); },
  };
  (window as unknown as { __heal?: HealApi }).__heal = api;

  if (!list) return null;
  const pick = (name: string, k: string): Hero => {
    const found = list.find(h => h.name === name) ?? list[0];
    const special = found.Special as unknown;
    return {
      ...found,
      HP: MAX_HP,
      currentHP: hp[k],
      maxHP: MAX_HP,
      Special: (Array.isArray(special) ? special : special ? [special] : []) as Hero['Special'],
    };
  };
  const ids = ['me', 'them'];
  const player = (side: number): Player => {
    const names = side === 0 ? MINE : OTHERS;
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
    id: 'dev-heal', phase: 'battle', players: [me, them], currentTurn: 0,
    activeHero: { name: 'Druid', playerIndex: 0, heroIndex: 1 },
    control: null, currentDraftPhase: 0, draftTurn: 0, winner: null, log: [],
  } as unknown as GameState;

  const labels: [keyof HealApi, string][] = [
    ['heal', 'Heal'], ['crit', 'Crit heal'], ['all', 'All allies'], ['steal', 'Lifesteal'], ['stealCrit', 'Lifesteal crit'],
    ['tick', 'Turn change'], ['enemy', 'Enemy heal'], ['peace', 'Peace Treaty'], ['reset', 'Reset'],
  ];
  return (
    <>
      <BattlePhase gameState={gameState} currentPlayer={me} opponent={them} playerId="me" />
      <div data-dev-heal-buttons style={{ position: 'fixed', top: 4, right: 4, zIndex: 5000, display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '60vw', opacity: 0.85 }}>
        {labels.map(([k, label]) => (
          <button key={k} type="button" style={{ font: '12px var(--font-ui)', padding: '2px 6px' }} onClick={() => api[k]()}>{label}</button>
        ))}
      </div>
    </>
  );
};

export default DevHeal;
