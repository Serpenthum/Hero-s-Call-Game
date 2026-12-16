import React, { useEffect, useRef, useState } from 'react';
import BattlePhase from '../BattlePhase';
import { battleEventBus, getAnimSpeed, getQuickDice, onQuickDiceChange, setAnimSpeed, setQuickDice, type AnimSpeed, type BattleEvent, type CastType } from '../../battleAnimations';
import { createDiceGate } from '../../battle/dice/gate';
import { bindDiceGate, boundDiceGate, rememberPress } from '../../battle/dice/press';
import { whenAllLanded } from '../../battle/hpImpact';
import type { LogEntry, LogHero, LogOutcome, LogRoll, LogRow } from '../../battle/log';
import type { GameState, Hero, Player } from '../../types';

// Dev only: the battle numbers on a real board with made-up replies, no server or sign-in needed.
//   /#screens/numbers?case=hit&speed=normal&vp=pc
// case:  hit | crit | miss | heal | poison | two | final | revive | resurrect | rush (default hit). resurrect: Angel
//        sits in the first seat, Ranger is defeated and Angel's Resurrect brings it back (the pillar of light).
//        shield: Wizard sits in the middle seat inside its Arcane Shield bubble; a big hit is blocked and it breaks.
//        With holo=1 Wizard's card is holographic (the bubble then leaves the moving light to the foil). Played once, 600 ms after the
//        board is drawn. rush: the hit, then 800 ms later a press on the acting hero's first ability (rememberPress),
//        which rushes the dice; the reply's number then flies at the Fast factor.
// rush:  <ms>. Any case: the same press, that long after the reply is sent (rush=800 on case=crit is a rushed crit).
// adv:   <1-20>. The hit check rolls two D20s with advantage: the case's own die and this one (keep it lower).
// quick: 1 | 0. The Quick dice switch (setQuickDice) while the screen is open, put back when it closes; the board's own
//        switch works too. On, every roll is rushed from its first frame, as in a match.
// speed: normal | fast | off. Written with setAnimSpeed while the screen is open, put back when it closes.
// vp:    pc (1280x720) | ph (640x360), the frame the other dev screens use (DevScreens.tsx DevFrame).
// t:     ms after the case's first battle event: every animation on the page pauses, a still copy of the flying
//        numbers stays on screen, and <body data-numbers-frozen="<t>"> is set (for screenshots).
// buttons=0 hides the case buttons (top right).
// The reply goes through a real dice gate (createDiceGate, bound with bindDiceGate as App does): its log entry rolls
// the real dice, then the gate emits the battle event (BattleFX: the numbers) and then applies the state, so the
// cards' health waits for the landing exactly as in a match.
// <body data-numbers-phase>: loading, ready (board drawn, case about to start), dice (the reply waits for its dice),
// event (the battle event was emitted: the numbers are slamming), landed (every number has landed), settled (the gate
// is idle and 1400 ms more have passed: the health count and its colour are done). <body data-numbers-event-at>: the
// performance.now() of that emit. window.__numbers = { play(case), rush() } for scripts.
type CaseName = 'hit' | 'crit' | 'miss' | 'heal' | 'poison' | 'two' | 'final' | 'revive' | 'resurrect' | 'shield' | 'rush';
const CASES: CaseName[] = ['hit', 'crit', 'miss', 'heal', 'poison', 'two', 'final', 'revive', 'resurrect', 'shield', 'rush'];
interface NumbersApi { play: (name: string) => void; rush: () => void }

const MINE = ['Cleric', 'Ranger', 'Barbarian'];
// The resurrect case's team: Angel in the first seat. `mine` is the team of the case being played.
const MINE_RESURRECT = ['Angel', 'Ranger', 'Barbarian'];
const MINE_SHIELD = ['Cleric', 'Wizard', 'Barbarian'];
let mine = MINE;
const THEIRS = ['Paladin', 'Mech', 'Warlock'];
const IDS = ['me', 'them'];
const GAME_ID = 'dev-numbers';
const START_DELAY_MS = 600;
const RUSH_AFTER_MS = 800;
const SETTLE_MS = 1400; // the health count (at most about 0.6 s) and its colour (800 ms after)
const SPEEDS: AnimSpeed[] = ['normal', 'fast', 'off'];

// One row of the reply: what happened to one card
interface Hit {
  key: string; // "<playerId>:<slot>"
  amount: number; // negative = damage
  dice?: number[];
  sides?: number[];
  d20?: number; // the hit check (none for a heal or a tick)
  outcome?: LogOutcome;
  poisoned?: boolean;
}
interface CaseDef {
  kind: 'attack' | 'ability' | 'tick';
  cast: CastType | null;
  actor: string | null; // the acting hero's key
  action: string; // the log's action word
  crit?: boolean;
  start?: Record<string, number>; // health before the case, where not full
  hits: Hit[];
  // Angel's Resurrect answers a defeat in this reply: `key` comes back at `to` health, brought back by `by`
  resurrect?: { by: string; key: string; to: number };
  // This hero starts inside its Arcane Shield; a hit on it with outcome 'blocked' uses the shield up
  shield?: string;
}

const HIT = { key: 'them:0', amount: -6, dice: [4, 2], sides: [6, 6], d20: 14 };
const DEFS: Record<CaseName, CaseDef> = {
  hit: { kind: 'attack', cast: null, actor: 'me:1', action: 'Attack', hits: [HIT] },
  crit: {
    kind: 'attack', cast: null, actor: 'me:1', action: 'Attack', crit: true,
    hits: [{ key: 'them:0', amount: -11, dice: [6, 5], sides: [6, 6], d20: 20, outcome: 'crit' }],
  },
  miss: { kind: 'attack', cast: null, actor: 'me:1', action: 'Attack', hits: [{ key: 'them:0', amount: 0, d20: 4, outcome: 'miss' }] },
  heal: {
    kind: 'ability', cast: 'heal', actor: 'me:0', action: 'Heal', start: { 'me:2': 18 },
    hits: [{ key: 'me:2', amount: 7, dice: [4, 3], sides: [4, 4], outcome: 'heal' }],
  },
  poison: { kind: 'tick', cast: null, actor: null, action: 'Poison', hits: [{ key: 'them:1', amount: -2, poisoned: true }] },
  two: {
    kind: 'ability', cast: 'damage', actor: 'me:2', action: 'Cleave',
    hits: [
      { key: 'them:0', amount: -7, dice: [4, 3], sides: [6, 6], d20: 15 },
      { key: 'them:1', amount: -5, dice: [3, 2], sides: [6, 6], d20: 12 },
    ],
  },
  final: {
    kind: 'attack', cast: null, actor: 'me:1', action: 'Attack', start: { 'them:0': 0, 'them:1': 0, 'them:2': 5 },
    hits: [{ key: 'them:2', amount: -5, dice: [2, 3], sides: [6, 6], d20: 16 }],
  },
  revive: {
    kind: 'ability', cast: 'heal', actor: 'me:0', action: 'Revive', start: { 'me:1': 0 },
    hits: [{ key: 'me:1', amount: 8, dice: [5, 3], sides: [6, 6], outcome: 'heal' }],
  },
  resurrect: {
    kind: 'attack', cast: null, actor: 'them:1', action: 'Attack', start: { 'me:1': 5 },
    hits: [{ key: 'me:1', amount: -7, dice: [4, 3], sides: [6, 6], d20: 16 }],
    resurrect: { by: 'me:0', key: 'me:1', to: 8 },
  },
  shield: {
    kind: 'attack', cast: null, actor: 'them:1', action: 'Attack', shield: 'me:1',
    hits: [{ key: 'me:1', amount: 0, dice: [5, 4], sides: [6, 6], d20: 17, outcome: 'blocked' }],
  },
  rush: { kind: 'attack', cast: null, actor: 'me:1', action: 'Attack', hits: [HIT] },
};

// The board between replies: health by key, who was revived, whether the battle is over, who acts
interface Board {
  hp: Record<string, number>;
  revived: string | null;
  shield: string | null; // the hero inside an Arcane Shield
  shieldUsed: boolean;
  over: boolean;
  active: string;
}

const seat = (key: string) => {
  const [playerId, slot] = key.split(':');
  return { playerId, side: IDS.indexOf(playerId), slot: Number(slot) };
};
const nameAt = (key: string) => {
  const { side, slot } = seat(key);
  return (side === 0 ? mine : THEIRS)[slot];
};
const logHero = (key: string): LogHero => ({ name: nameAt(key), side: seat(key).side, slot: seat(key).slot });
const roll = (d20: number, other: number | null): LogRoll => ({
  d20, mod: 3, total: d20 + 3, vs: 13, adv: other === null ? null : 'advantage', rolls: other === null ? null : [other, d20],
  why: null, auto: null,
});

// The same as App's: a rushed drain's events carry pace 'rushed' (BattleFX: Fast numbers, no input shield)
const paced = (ev: BattleEvent, pace: { rushed: boolean }): BattleEvent => (pace.rushed ? { ...ev, pace: 'rushed' } : ev);

const setBody = (name: string, value: string | null) => {
  if (value === null) delete document.body.dataset[name];
  else document.body.dataset[name] = value;
};

// Pauses every animation on the page and keeps a still copy of the flying numbers and their effects (the wash, the
// ring, the spark: everything in the number layer; their timers remove the
// real ones even while paused)
const freeze = (t: number) => {
  document.getAnimations().forEach(a => a.pause());
  const layer = document.querySelector<HTMLElement>('.battle-fx-numbers');
  if (layer?.parentElement) {
    const copy = document.createElement('div');
    copy.className = 'battle-fx-numbers';
    copy.dataset.numbersFrozenCopy = '';
    copy.setAttribute('aria-hidden', 'true');
    Array.from(layer.children as HTMLCollectionOf<HTMLElement>).forEach(num => {
      const still = num.cloneNode(true) as HTMLElement;
      const look = getComputedStyle(num);
      still.style.transform = look.transform;
      still.style.opacity = look.opacity;
      copy.appendChild(still);
    });
    layer.parentElement.appendChild(copy);
  }
  setBody('numbersFrozen', String(t));
};

const DevNumbers: React.FC<{ query: string }> = ({ query }) => {
  const params = new URLSearchParams(query);
  const first = (CASES as string[]).includes(params.get('case') ?? '') ? (params.get('case') as CaseName) : 'hit';
  const speedParam = params.get('speed') as AnimSpeed | null;
  const quickParam = params.get('quick');
  const holoParam = params.get('holo') === '1'; // shield case: the shielded hero's card is holographic
  const tParam = params.get('t');
  const freezeAt = tParam !== null && tParam !== '' && Number.isFinite(Number(tParam)) ? Math.max(0, Number(tParam)) : null;
  const showButtons = params.get('buttons') !== '0';
  const num = (name: string) => {
    const raw = params.get(name);
    return raw !== null && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
  };
  const rushParam = num('rush');
  const advParam = num('adv');

  const [list, setList] = useState<Hero[] | null>(null);
  const [gameState, setGameState] = useState<GameState | null>(null);
  const stateRef = useRef<GameState | null>(null);
  stateRef.current = gameState;
  // A real gate, as App's (the default dice, rush and landing wait); the game on screen is always this one
  const [gate] = useState(() => createDiceGate({ currentGameId: () => GAME_ID, quick: getQuickDice }));
  useEffect(() => onQuickDiceChange(() => gate.quickChanged()), [gate]);
  const run = useRef({ gen: 0, timers: [] as number[], logId: 0, eventId: 0 });

  useEffect(() => {
    import('../../../../backend/heros.json').then(file => setList(file.default as unknown as Hero[])).catch(() => undefined);
  }, []);

  // The setting this screen asks for, put back on leaving
  useEffect(() => {
    if (!speedParam || !SPEEDS.includes(speedParam)) return undefined;
    const before = getAnimSpeed();
    setAnimSpeed(speedParam);
    return () => setAnimSpeed(before);
  }, [speedParam]);
  useEffect(() => {
    if (quickParam !== '1' && quickParam !== '0') return undefined;
    const before = getQuickDice();
    setQuickDice(quickParam === '1');
    return () => setQuickDice(before);
  }, [quickParam]);

  // As App: the gate is bound for presses; leaving clears it (numbers in the air snap) and binds back the gate
  // that was bound before (App's), so the app's presses keep working without a reload
  useEffect(() => {
    const before = boundDiceGate();
    bindDiceGate(gate);
    setBody('numbersPhase', 'loading');
    return () => {
      run.current.gen++;
      run.current.timers.forEach(id => window.clearTimeout(id));
      gate.clear();
      bindDiceGate(before === gate ? null : before);
      delete (window as unknown as { __numbers?: NumbersApi }).__numbers;
      ['numbersPhase', 'numbersEventAt', 'numbersFrozen', 'numbersRushAt'].forEach(name => setBody(name, null));
    };
  }, [gate]);

  const pick = (name: string): Hero => {
    const found = (list ?? []).find(h => h.name === name) ?? (list ?? [])[0];
    const special = found.Special as unknown;
    return {
      ...found,
      currentHP: found.HP,
      maxHP: found.HP,
      Special: (Array.isArray(special) ? special : special ? [special] : []) as Hero['Special'],
    };
  };
  const fullHp = (key: string) => pick(nameAt(key)).HP;

  const buildState = (board: Board, log: LogEntry[]): GameState => {
    const player = (side: number): Player => {
      const team = (side === 0 ? mine : THEIRS).map((name, slot) => {
        const key = `${IDS[side]}:${slot}`;
        const hero = pick(name);
        const shield = board.shield === key
          ? { statusEffects: board.shieldUsed ? { arcaneShieldUsed: true } : { arcaneShieldAvailable: true }, ...(holoParam ? { holo: true } : {}) }
          : {};
        return { ...hero, currentHP: board.hp[key] ?? hero.HP, ...(board.revived === key ? { resurrected: true } : {}), ...shield };
      });
      return {
        id: IDS[side], name: side === 0 ? 'Admin1' : 'Admin2', connected: true, team,
        attackOrder: team.map(h => h.name), currentHeroIndex: 0, hasUsedAttack: false, hasUsedAbility: false,
        selectedTarget: null,
      } as unknown as Player;
    };
    const active = seat(board.active);
    return {
      id: GAME_ID, phase: board.over ? 'ended' : 'battle', players: [player(0), player(1)], currentTurn: 0,
      activeHero: { name: nameAt(board.active), playerIndex: active.side, heroIndex: active.slot },
      control: null, currentDraftPhase: 0, draftTurn: 0, winner: board.over ? 'me' : null, log,
    } as unknown as GameState;
  };

  const startBoard = (def: CaseDef): Board => {
    const hp: Record<string, number> = {};
    IDS.forEach(id => [0, 1, 2].forEach(slot => { hp[`${id}:${slot}`] = fullHp(`${id}:${slot}`); }));
    return { hp: { ...hp, ...(def.start ?? {}) }, revived: null, shield: def.shield ?? null, shieldUsed: false, over: false, active: def.actor ?? 'me:1' };
  };

  const later = (ms: number, what: () => void) => {
    const gen = run.current.gen;
    run.current.timers.push(window.setTimeout(() => { if (gen === run.current.gen) what(); }, ms));
  };

  // A press on the acting hero's first ability, as BattlePhase keeps one during dice: it rushes them
  const rush = () => {
    const state = stateRef.current;
    const active = state?.activeHero;
    if (!state || !active) return;
    const hero = state.players[active.playerIndex]?.team[active.heroIndex];
    rememberPress(
      { action: 'ability', index: 0, name: hero?.Ability?.[0]?.name ?? '' },
      { playerIndex: active.playerIndex, heroIndex: active.heroIndex, name: active.name },
    );
    setBody('numbersRushAt', String(performance.now()));
  };

  // The reply: its log entry (the dice), its battle event (the numbers) and the state after it, through the gate
  const go = (name: CaseName, before: Board) => {
    const def = DEFS[name];
    const gen = run.current.gen;
    const hp = { ...before.hp };
    const targets: BattleEvent['targets'] = [];
    const rows: LogRow[] = [];
    let revived: string | null = null;
    let shieldUsed = before.shieldUsed;
    def.hits.forEach(hit => {
      const old = before.hp[hit.key];
      const fell = Math.max(0, Math.min(fullHp(hit.key), old + hit.amount));
      // As the server: a hero Angel brings back is never seen at 0, its row goes straight to the new health
      const back = def.resurrect && def.resurrect.key === hit.key && fell <= 0 ? def.resurrect : null;
      const now = back ? back.to : fell;
      hp[hit.key] = now;
      const died = old > 0 && now <= 0;
      if (back) revived = hit.key;
      if (old <= 0 && now > 0) revived = hit.key;
      const outcome: LogOutcome = hit.outcome ?? (hit.amount > 0 ? 'heal' : 'hit');
      rows.push({
        target: logHero(hit.key), roll: hit.d20 !== undefined ? roll(hit.d20, advParam) : null, outcome,
        amount: outcome === 'miss' ? null : now - old, dice: hit.dice ?? null, sides: hit.sides ?? null,
        parts: null, chips: [], killed: died,
      });
      if (def.shield === hit.key && outcome === 'blocked') {
        // As the server: the blocked hero's row has no health change, only the used-shield status
        const { playerId, slot } = seat(hit.key);
        shieldUsed = true;
        targets.push({ key: hit.key, playerId, heroIndex: slot, name: nameAt(hit.key), delta: 0, hpAfter: now, died: false, revived: false, statusesAdded: ['arcaneShieldUsed'] });
        return;
      }
      if (now === old) return;
      const { playerId, slot } = seat(hit.key);
      targets.push({
        key: hit.key, playerId, heroIndex: slot, name: nameAt(hit.key), delta: now - old, hpAfter: now, died,
        revived: old <= 0 && now > 0, ...(hit.poisoned ? { poisoned: true } : {}), statusesAdded: [],
      });
    });
    const over = IDS.slice(1).every(id => [0, 1, 2].every(slot => hp[`${id}:${slot}`] <= 0));
    const after: Board = { hp, revived, shield: before.shield, shieldUsed, over, active: before.active };
    run.current.logId += 1;
    run.current.eventId += 1;
    const actorKey = def.actor;
    const entry: LogEntry = {
      id: run.current.logId,
      turn: { n: 1, side: 0, hero: nameAt(before.active) },
      actor: actorKey ? logHero(actorKey) : null,
      action: def.action,
      kind: def.kind === 'tick' ? 'effect' : def.kind,
      when: def.kind === 'tick' ? 'start' : null,
      note: null,
      rows,
      reactions: shieldUsed && !before.shieldUsed && def.shield
        ? [{ actor: logHero(def.shield), action: 'Arcane Shield', text: 'damage blocked', rows: [] }] : [],
      falls: targets.filter(t => t.died).map(t => logHero(t.key)),
      revives: targets.filter(t => t.revived).map(t => logHero(t.key)),
    };
    const event: BattleEvent = {
      id: `dev-numbers-${run.current.eventId}`,
      kind: def.kind,
      cast: def.cast,
      actor: actorKey ? { playerId: seat(actorKey).playerId, heroIndex: seat(actorKey).slot, key: actorKey, name: nameAt(actorKey) } : null,
      hit: !def.hits.some(h => h.outcome === 'miss'),
      crit: !!def.crit,
      targetName: def.hits[0] ? nameAt(def.hits[0].key) : null,
      targetKey: def.hits[0]?.key ?? null,
      targets,
      ...((revived as string | null) && def.resurrect
        ? { triggers: [{ key: def.resurrect.by, name: nameAt(def.resurrect.by), special: 'Resurrect', targetKey: def.resurrect.key }] }
        : {}),
    };
    let emitted = false;
    gate.run(buildState(after, [entry]), {
      // As App: the event first (the old board still drawn, the flights announced), then the state
      event: pace => {
        battleEventBus.emit(paced(event, pace));
        if (gen !== run.current.gen || emitted) return;
        emitted = true;
        setBody('numbersEventAt', String(performance.now()));
        setBody('numbersPhase', 'event');
        if (freezeAt !== null) later(freezeAt, () => freeze(freezeAt));
        void whenAllLanded(4000).then(() => {
          if (gen !== run.current.gen) return;
          setBody('numbersPhase', 'landed');
          void gate.idle().then(() => later(SETTLE_MS, () => setBody('numbersPhase', 'settled')));
        });
      },
      state: next => setGameState(next),
      action: def.kind !== 'tick',
    });
    if (gate.busy() && !emitted) setBody('numbersPhase', 'dice');
    if (rushParam !== null) later(Math.max(0, rushParam), rush);
    else if (name === 'rush') later(RUSH_AFTER_MS, rush);
  };

  // A fresh board for the case, then the case a moment later (so the fresh board is drawn first)
  const play = (raw: string) => {
    if (!list) return;
    const name = (CASES as string[]).includes(raw) ? (raw as CaseName) : 'hit';
    run.current.gen++;
    run.current.timers.forEach(id => window.clearTimeout(id));
    run.current.timers = [];
    gate.clear();
    document.querySelectorAll('[data-numbers-frozen-copy]').forEach(node => node.remove());
    ['numbersEventAt', 'numbersFrozen', 'numbersRushAt'].forEach(key => setBody(key, null));
    mine = name === 'resurrect' ? MINE_RESURRECT : name === 'shield' ? MINE_SHIELD : MINE;
    const board = startBoard(DEFS[name]);
    gate.run(buildState(board, []), { state: next => setGameState(next) });
    setBody('numbersPhase', 'ready');
    later(START_DELAY_MS, () => go(name, board));
  };

  const api: NumbersApi = { play, rush };
  (window as unknown as { __numbers?: NumbersApi }).__numbers = api;

  // Plays the case from the address once the heroes are in (the timer is cleared if StrictMode runs this twice)
  useEffect(() => {
    if (!list) return undefined;
    play(first);
    return () => {
      run.current.gen++;
      run.current.timers.forEach(id => window.clearTimeout(id));
      run.current.timers = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list]);

  if (!list || !gameState) return null;
  const me = gameState.players[0];
  const them = gameState.players[1];
  return (
    <>
      <BattlePhase gameState={gameState} currentPlayer={me} opponent={them} playerId="me" />
      {showButtons && (
        <div data-dev-numbers-buttons style={{ position: 'fixed', top: 4, right: 4, zIndex: 5000, display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '60vw', opacity: 0.85 }}>
          {CASES.map(name => (
            <button key={name} type="button" style={{ font: '12px var(--font-ui)', padding: '2px 6px' }} onClick={() => play(name)}>{name}</button>
          ))}
          <button type="button" style={{ font: '12px var(--font-ui)', padding: '2px 6px' }} onClick={rush}>Press (rush)</button>
        </div>
      )}
    </>
  );
};

export default DevNumbers;
