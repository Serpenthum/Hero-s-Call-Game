// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LogEntry } from '../log';
import { createDiceGate, type GatedState } from './gate';
import { playDice } from './playDice';
import { getAnimSpeed } from '../../battleAnimations';

vi.mock('./playDice', () => ({ playDice: vi.fn() }));
vi.mock('../../battleAnimations', () => ({ getAnimSpeed: vi.fn(() => 'normal') }));

const play = vi.mocked(playDice);
const speed = vi.mocked(getAnimSpeed);

const PLAYERS = [{ id: 'me', team: [{}, {}] }, { id: 'them', team: [{}, {}] }];

// A log entry: an attack on them:0 that rolled, or (rolls = false) one that changed nothing that rolls
const entry = (id: number, rolls = true): LogEntry => ({
  id, turn: { n: 1, side: 0, hero: 'A' }, actor: { name: 'A', side: 0, slot: 0 }, action: 'Attack', kind: 'attack',
  when: null, note: null, reactions: [], falls: [], revives: [],
  rows: rolls ? [{
    target: { name: 'B', side: 1, slot: 0 },
    roll: { d20: 12, mod: 2, total: 14, vs: 10, adv: null, rolls: null, why: null, auto: null },
    outcome: 'hit', amount: -3, dice: [3], sides: [4], parts: null, chips: [], killed: false,
  }] : [],
});

const state = (log: LogEntry[], id = 'g1'): GatedState => ({ id, log, players: PLAYERS });

// A playDice call the test finishes by hand
function deferPlays() {
  const finish: Array<() => void> = [];
  play.mockImplementation(() => new Promise<void>(resolve => { finish.push(resolve); }));
  return finish;
}

const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

let current: string | null;
let gate: ReturnType<typeof createDiceGate>;
beforeEach(() => {
  play.mockReset();
  play.mockResolvedValue(undefined);
  speed.mockReturnValue('normal');
  current = 'g1';
  gate = createDiceGate({ currentGameId: () => current });
  // What this client has already seen: entry 1 (taken in with the dice Off)
  speed.mockReturnValueOnce('off');
  gate.run(state([entry(1)]), () => {});
});
afterEach(() => {
  gate.clear();
  vi.useRealTimers();
});

describe('the dice gate', () => {
  it('Off: applies at once and plays nothing', () => {
    speed.mockReturnValue('off');
    const apply = vi.fn();
    gate.run(state([entry(1), entry(2)]), apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(play).not.toHaveBeenCalled();
    expect(gate.busy()).toBe(false);
  });

  it('nothing new that rolls: applies at once', () => {
    const apply = vi.fn();
    gate.run(state([entry(1)]), apply); // already seen
    gate.run(state([entry(1), entry(2, false)]), apply); // new, but no roll
    gate.run(undefined, apply); // no game state at all
    expect(apply).toHaveBeenCalledTimes(3);
    expect(play).not.toHaveBeenCalled();
  });

  it('new rolls: the dice play first, the state after, the board locked meanwhile', async () => {
    const finish = deferPlays();
    const apply = vi.fn();
    gate.run(state([entry(1), entry(2)]), apply);
    await settle();
    expect(play).toHaveBeenCalledTimes(1);
    expect(play.mock.calls[0][1]).toBe('normal');
    expect(play.mock.calls[0][0]).toEqual([[expect.objectContaining({ key: 'them:0', from: 'me:0' })]]);
    expect(apply).not.toHaveBeenCalled();
    expect(document.body.classList.contains('battle-dice-busy')).toBe(true);
    expect(gate.busy()).toBe(true);
    finish[0]();
    await settle();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(document.body.classList.contains('battle-dice-busy')).toBe(false);
    expect(gate.busy()).toBe(false);
  });

  it('passes the Fast setting on', async () => {
    speed.mockReturnValue('fast');
    gate.run(state([entry(1), entry(2)]), () => {});
    await settle();
    expect(play.mock.calls[0][1]).toBe('fast');
  });

  it('later messages wait their turn, in arrival order', async () => {
    const finish = deferPlays();
    const order: string[] = [];
    gate.run(state([entry(1), entry(2)]), () => order.push('attack'));
    gate.run(state([entry(1), entry(2), entry(3, false)]), () => order.push('turn-ended'));
    gate.run(state([entry(1), entry(2), entry(3, false), entry(4)]), () => order.push('ability'));
    await settle();
    expect(order).toEqual([]);
    finish[0]();
    await settle();
    expect(order).toEqual(['attack', 'turn-ended']);
    expect(play).toHaveBeenCalledTimes(2); // the ability's dice, only after the turn-ended applied
    finish[1]();
    await settle();
    expect(order).toEqual(['attack', 'turn-ended', 'ability']);
  });

  it('each entry is rolled once, even when later states repeat it', async () => {
    gate.run(state([entry(1), entry(2)]), () => {});
    gate.run(state([entry(1), entry(2)]), () => {});
    await settle();
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('opens on its own if the dice never finish', async () => {
    vi.useFakeTimers();
    play.mockImplementation(() => new Promise<void>(() => {}));
    const apply = vi.fn();
    gate.run(state([entry(1), entry(2)]), apply);
    await vi.advanceTimersByTimeAsync(7000);
    expect(apply).not.toHaveBeenCalled(); // check + roll is about 7.5 s, plus the margin
    await vi.advanceTimersByTimeAsync(5000);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(gate.busy()).toBe(false);
  });

  it('applies even when the dice fail', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    play.mockRejectedValue(new Error('no canvas'));
    const apply = vi.fn();
    gate.run(state([entry(1), entry(2)]), apply);
    await settle();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('flush: everything queued applies now, once, and the resync log counts as seen', async () => {
    const finish = deferPlays();
    const order: string[] = [];
    gate.run(state([entry(1), entry(2)]), () => order.push('attack'));
    gate.run(state([entry(1), entry(2), entry(3)]), () => order.push('ability'));
    await settle();
    gate.flush(state([entry(1), entry(2), entry(3), entry(4)]));
    expect(order).toEqual(['attack', 'ability']);
    expect(gate.busy()).toBe(false);
    expect(document.body.classList.contains('battle-dice-busy')).toBe(false);
    finish[0]();
    await settle();
    expect(order).toEqual(['attack', 'ability']);
    // Entry 4 came with the resync: not rolled again
    const apply = vi.fn();
    gate.run(state([entry(1), entry(2), entry(3), entry(4)]), apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('left the battle while the dice played: what waited for that game is dropped', async () => {
    const finish = deferPlays();
    const order: string[] = [];
    gate.run(state([entry(1), entry(2)]), () => order.push('attack'));
    gate.run(state([entry(1), entry(2), entry(3, false)]), () => order.push('turn-ended'));
    await settle();
    current = null;
    finish[0]();
    await settle();
    expect(order).toEqual([]);
    expect(gate.busy()).toBe(false);
  });

  it('a new game or a log that started over: its entries are all new', async () => {
    gate.run(state([entry(1)], 'g2'), () => {});
    await settle();
    expect(play).toHaveBeenCalledTimes(1);
    gate.run(state([entry(5)], 'g2'), () => {});
    await settle();
    gate.run(state([entry(1)], 'g2'), () => {}); // ids went down: a new battle
    await settle();
    expect(play).toHaveBeenCalledTimes(3);
    const apply = vi.fn();
    gate.run(state([], 'g2'), apply); // an empty log: start over, nothing to roll
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('a hidden tab gets no dice', () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    const apply = vi.fn();
    gate.run(state([entry(1), entry(2)]), apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(play).not.toHaveBeenCalled();
    delete (document as { hidden?: boolean }).hidden; // back to the prototype's getter
  });

  it('clear: drops what waits without applying it', async () => {
    const finish = deferPlays();
    const apply = vi.fn();
    gate.run(state([entry(1), entry(2)]), apply);
    await settle();
    gate.clear();
    finish[0]();
    await settle();
    expect(apply).not.toHaveBeenCalled();
    expect(gate.busy()).toBe(false);
  });
});
