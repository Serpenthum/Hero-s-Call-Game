import React, { useEffect, useRef, useState } from 'react';
import BattlePhase from '../BattlePhase';
import { battleEventBus, type BattleEvent, type BattleEventTarget } from '../../battleAnimations';
import type { GameState, Hero, Player } from '../../types';

// Dev only: a battle board that plays the three area animations (battle/areaFx.ts) with made-up events, no server.
//   /#screens/area                 my Plague Spreader, Pyromancer and Wizard (bottom row) against three enemies
//   /#screens/area?side=them       theirs (top row) against mine
// The buttons fire one event each, as the server would: Aura of Death, Endless Burn, both in one turn change (with
// a Poison tick on the Pyromancer first), Fireball (one enemy missed), Fireball missing everyone, Reset.
// The same actions are on window.__area (aura, burn, both, fireball, whiff, reset) for scripts.
type AreaApi = Record<'aura' | 'burn' | 'both' | 'fireball' | 'whiff' | 'reset', () => void>;

const CASTERS = ['Plague Spreader', 'Pyromancer', 'Wizard'];
const OTHERS = ['Paladin', 'Ranger', 'Cleric'];
const START_HP = 14;

const DevArea: React.FC<{ query: string }> = ({ query }) => {
  const mine = new URLSearchParams(query).get('side') !== 'them';
  const [list, setList] = useState<Hero[] | null>(null);
  // HP by card key
  const fresh = () => Object.fromEntries(['me', 'them'].flatMap(id => [0, 1, 2].map(slot => [`${id}:${slot}`, START_HP])));
  const [hp, setHp] = useState<Record<string, number>>(fresh);
  const hpRef = useRef(hp);
  hpRef.current = hp;
  const eventId = useRef(0);

  useEffect(() => {
    import('../../../../backend/heros.json').then(file => setList(file.default as unknown as Hero[])).catch(() => undefined);
  }, []);

  const ids = ['me', 'them'];
  const casterId = mine ? 'me' : 'them';
  const otherId = mine ? 'them' : 'me';
  const key = (id: string, slot: number) => `${id}:${slot}`;
  const plague = key(casterId, 0);
  const pyro = key(casterId, 1);
  const wizard = key(casterId, 2);
  const enemies = [0, 1, 2].map(slot => key(otherId, slot));

  // losses: card key -> HP lost in this event. Builds the rows as the server's diff would and applies the new HP.
  const fire = (event: Partial<BattleEvent>, losses: Record<string, number>, poisoned: string[] = []) => {
    eventId.current += 1;
    const now = { ...hpRef.current };
    const targets: BattleEventTarget[] = [];
    Object.entries(losses).forEach(([k, lost]) => {
      if (lost === 0 || now[k] <= 0) return;
      const after = Math.max(0, now[k] - lost);
      const [playerId, slot] = k.split(':');
      targets.push({
        key: k, playerId, heroIndex: Number(slot), name: 'X', delta: after - now[k], hpAfter: after,
        died: after <= 0, revived: false, poisoned: poisoned.includes(k), statusesAdded: [],
      });
      now[k] = after;
    });
    // The same order as App: the event first (the old board is still drawn), then the new state
    battleEventBus.emit({
      id: `dev-area-${eventId.current}`, kind: 'tick', cast: null, actor: null, hit: true, crit: false,
      targetName: null, targets, ...event,
    } as BattleEvent);
    setHp(now);
  };
  const alive = (keys: string[]) => keys.filter(k => hpRef.current[k] > 0);
  const roll = () => 1 + Math.floor(Math.random() * 4);
  const sum = (...parts: Record<string, number>[]) => {
    const total: Record<string, number> = {};
    parts.forEach(part => Object.entries(part).forEach(([k, v]) => { total[k] = (total[k] ?? 0) + v; }));
    return total;
  };
  const hits = (losses: Record<string, number>) => Object.entries(losses).map(([k, lost]) => ({ key: k, lost }));
  const auraLosses = () => Object.fromEntries(alive([pyro, wizard, ...enemies]).map(k => [k, roll()]));
  const burnLosses = () => Object.fromEntries(alive([...enemies, pyro]).map(k => [k, roll()]));
  const actor = (k: string, name: string) => ({ playerId: k.split(':')[0], heroIndex: Number(k.split(':')[1]), key: k, name });

  const api: AreaApi = {
    aura: () => {
      const aura = auraLosses();
      fire({ triggers: [{ key: plague, name: 'Plague Spreader', special: 'Aura of Death', hits: hits(aura) }] }, aura);
    },
    burn: () => {
      const burn = burnLosses();
      fire({ triggers: [{ key: pyro, name: 'Pyromancer', special: 'Endless Burn', hits: hits(burn) }] }, burn);
    },
    both: () => {
      // The Pyromancer's turn ends (Poison, then its burn), and the Plague Spreader's turn starts
      const burn = burnLosses();
      const poison = { [pyro]: 1 };
      const aura = Object.fromEntries(alive([pyro, wizard, ...enemies]).map(k => [k, roll()]));
      // Nobody is taken below 1 by the earlier parts, so the aura still reaches everyone
      Object.keys(aura).forEach(k => {
        const left = hpRef.current[k] - (burn[k] ?? 0) - (poison[k] ?? 0);
        if (left <= 0) delete aura[k];
      });
      fire({
        triggers: [
          { key: pyro, name: 'Pyromancer', special: 'Endless Burn', hits: hits(burn) },
          { key: plague, name: 'Plague Spreader', special: 'Aura of Death', hits: hits(aura) },
        ],
      }, sum(poison, burn, aura), [pyro]);
    },
    fireball: () => {
      const standing = alive(enemies);
      // The last enemy standing in the row is missed
      const struck = standing.length > 1 ? standing.slice(0, -1) : standing;
      fire({
        kind: 'ability', cast: 'damage', abilityName: 'Fireball', actor: actor(wizard, 'Wizard'), targetKey: struck[0] ?? null,
      }, Object.fromEntries(struck.map(k => [k, roll()])));
    },
    whiff: () => fire({
      kind: 'ability', cast: 'damage', abilityName: 'Fireball', actor: actor(wizard, 'Wizard'), hit: false, targetKey: alive(enemies)[0] ?? null,
    }, {}),
    reset: () => setHp(fresh()),
  };
  (window as unknown as { __area?: AreaApi }).__area = api;

  if (!list) return null;
  const pick = (name: string, k: string): Hero => {
    const found = list.find(h => h.name === name) ?? list[0];
    const special = found.Special as unknown;
    return {
      ...found,
      currentHP: hp[k],
      maxHP: found.HP,
      Special: (Array.isArray(special) ? special : special ? [special] : []) as Hero['Special'],
    };
  };
  const player = (side: number): Player => {
    const names = ids[side] === casterId ? CASTERS : OTHERS;
    const heroes = names.map((name, slot) => pick(name, key(ids[side], slot)));
    return {
      id: ids[side], name: side === 0 ? 'Admin1' : 'Admin2', connected: true, team: heroes,
      attackOrder: heroes.map(h => h.name), currentHeroIndex: 0, hasUsedAttack: false, hasUsedAbility: false,
      selectedTarget: null,
    } as unknown as Player;
  };
  const me = player(0);
  const them = player(1);
  const gameState = {
    id: 'dev-area', phase: 'battle', players: [me, them], currentTurn: mine ? 0 : 1,
    activeHero: { name: 'Wizard', playerIndex: mine ? 0 : 1, heroIndex: 2 },
    control: null, currentDraftPhase: 0, draftTurn: 0, winner: null, log: [],
  } as unknown as GameState;

  const labels: [keyof AreaApi, string][] = [
    ['aura', 'Aura of Death'], ['burn', 'Endless Burn'], ['both', 'Burn, then Aura'], ['fireball', 'Fireball'],
    ['whiff', 'Fireball misses all'], ['reset', 'Reset'],
  ];
  return (
    <>
      <BattlePhase gameState={gameState} currentPlayer={me} opponent={them} playerId="me" />
      <div data-dev-area-buttons style={{ position: 'fixed', top: 4, right: 4, zIndex: 5000, display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '60vw', opacity: 0.85 }}>
        {labels.map(([k, label]) => (
          <button key={k} type="button" style={{ font: '12px var(--font-ui)', padding: '2px 6px' }} onClick={() => api[k]()}>{label}</button>
        ))}
      </div>
    </>
  );
};

export default DevArea;
