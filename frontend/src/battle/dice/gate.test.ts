// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LogEntry } from '../log';
import { createDiceGate, type GatedState } from './gate';
import { playDice, setDiceRush } from './playDice';
import { getAnimSpeed } from '../../battleAnimations';
import { resetFlights } from '../hpImpact';

vi.mock('./playDice', () => ({ playDice: vi.fn(), setDiceRush: vi.fn() }));
vi.mock('../hpImpact', () => ({ resetFlights: vi.fn(), whenAllLanded: vi.fn(() => Promise.resolve()) }));
vi.mock('../../battleAnimations', () => ({
  getAnimSpeed: vi.fn(() => 'normal'),
  speedFactor: (s: string) => (s === 'fast' ? 0.6 : 1),
}));

const play = vi.mocked(playDice);
const speed = vi.mocked(getAnimSpeed);
const hurry = vi.mocked(setDiceRush);
const reset = vi.mocked(resetFlights);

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

const state = (log: LogEntry[], id = 'g1', extra: Partial<GatedState> = {}): GatedState => ({ id, log, players: PLAYERS, phase: 'battle', ...extra });

// A playDice call the test finishes by hand
function deferPlays() {
  const finish: Array<() => void> = [];
  play.mockImplementation(() => new Promise<void>(resolve => { finish.push(resolve); }));
  return finish;
}

const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

let current: string | null;
let gate: ReturnType<typeof createDiceGate>;
// Most tests only care when a reply lands: one callback for its event and state
const run = (gameState: GatedState | null | undefined, apply: () => unknown) => gate.run(gameState, { state: () => { apply(); } });
// A gate that has already seen entry 1 (taken in with the dice Off)
const makeGate = (extra: Partial<Parameters<typeof createDiceGate>[0]> = {}) => {
  gate = createDiceGate({ currentGameId: () => current, landed: () => Promise.resolve(), ...extra });
  speed.mockReturnValueOnce('off');
  run(state([entry(1)]), () => {});
  return gate;
};
beforeEach(() => {
  play.mockReset();
  play.mockResolvedValue(undefined);
  hurry.mockReset();
  reset.mockReset();
  speed.mockReturnValue('normal');
  current = 'g1';
  makeGate();
});
afterEach(() => {
  gate.clear();
  vi.useRealTimers();
});

describe('the dice gate', () => {
  it('Off: applies at once and plays nothing', () => {
    speed.mockReturnValue('off');
    const apply = vi.fn();
    run(state([entry(1), entry(2)]), apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(play).not.toHaveBeenCalled();
    expect(gate.busy()).toBe(false);
  });

  it('nothing new that rolls: applies at once', () => {
    const apply = vi.fn();
    run(state([entry(1)]), apply); // already seen
    run(state([entry(1), entry(2, false)]), apply); // new, but no roll
    run(undefined, apply); // no game state at all
    expect(apply).toHaveBeenCalledTimes(3);
    expect(play).not.toHaveBeenCalled();
  });

  it('new rolls: the dice play first, the state after, the board locked meanwhile', async () => {
    const finish = deferPlays();
    const apply = vi.fn();
    run(state([entry(1), entry(2)]), apply);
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
    run(state([entry(1), entry(2)]), () => {});
    await settle();
    expect(play.mock.calls[0][1]).toBe('fast');
  });

  it('later messages wait their turn, in arrival order', async () => {
    const finish = deferPlays();
    const order: string[] = [];
    run(state([entry(1), entry(2)]), () => order.push('attack'));
    run(state([entry(1), entry(2), entry(3, false)]), () => order.push('turn-ended'));
    run(state([entry(1), entry(2), entry(3, false), entry(4)]), () => order.push('ability'));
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
    run(state([entry(1), entry(2)]), () => {});
    run(state([entry(1), entry(2)]), () => {});
    await settle();
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('opens on its own if the dice never finish', async () => {
    vi.useFakeTimers();
    play.mockImplementation(() => new Promise<void>(() => {}));
    const apply = vi.fn();
    run(state([entry(1), entry(2)]), apply);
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
    run(state([entry(1), entry(2)]), apply);
    await settle();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('flush: everything queued applies now, once, and the resync log counts as seen', async () => {
    const finish = deferPlays();
    const order: string[] = [];
    run(state([entry(1), entry(2)]), () => order.push('attack'));
    run(state([entry(1), entry(2), entry(3)]), () => order.push('ability'));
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
    run(state([entry(1), entry(2), entry(3), entry(4)]), apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('left the battle while the dice played: what waited for that game is dropped', async () => {
    const finish = deferPlays();
    const order: string[] = [];
    run(state([entry(1), entry(2)]), () => order.push('attack'));
    run(state([entry(1), entry(2), entry(3, false)]), () => order.push('turn-ended'));
    await settle();
    current = null;
    finish[0]();
    await settle();
    expect(order).toEqual([]);
    expect(gate.busy()).toBe(false);
  });

  it('a new game or a log that started over: its entries are all new', async () => {
    run(state([entry(1)], 'g2'), () => {});
    await settle();
    expect(play).toHaveBeenCalledTimes(1);
    run(state([entry(5)], 'g2'), () => {});
    await settle();
    run(state([entry(1)], 'g2'), () => {}); // ids went down: a new battle
    await settle();
    expect(play).toHaveBeenCalledTimes(3);
    const apply = vi.fn();
    run(state([], 'g2'), apply); // an empty log: start over, nothing to roll
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('a hidden tab gets no dice', () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    const apply = vi.fn();
    run(state([entry(1), entry(2)]), apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(play).not.toHaveBeenCalled();
    delete (document as { hidden?: boolean }).hidden; // back to the prototype's getter
  });

  it('clear: drops what waits without applying it', async () => {
    const finish = deferPlays();
    const apply = vi.fn();
    run(state([entry(1), entry(2)]), apply);
    await settle();
    gate.clear();
    finish[0]();
    await settle();
    expect(apply).not.toHaveBeenCalled();
    expect(gate.busy()).toBe(false);
  });
});

describe('the end of the battle', () => {
  // The reply with the final blow: its game state has a winner
  const won = (log: LogEntry[]) => state(log, 'g1', { phase: 'ended', winner: 'me' });

  it('the final blow plays on a board that has not ended, then the finished game follows', async () => {
    vi.useFakeTimers();
    speed.mockReturnValue('off');
    const shown: Array<GatedState | null> = [];
    const event = vi.fn();
    gate.run(won([entry(1), entry(2, false)]), { event, state: s => shown.push(s) });
    expect(event).toHaveBeenCalledTimes(1);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ phase: 'battle', winner: null });
    expect(document.body.classList.contains('battle-dice-busy')).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(shown).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200); // Off: about 0.6 s at 0 HP
    expect(shown).toHaveLength(2);
    expect(shown[1]).toMatchObject({ phase: 'ended', winner: 'me' });
    expect(event).toHaveBeenCalledTimes(1);
    expect(gate.busy()).toBe(false);
    expect(document.body.classList.contains('battle-dice-busy')).toBe(false);
  });

  it('after the dice and the landing, held about 1 s at normal speed and 0.6 s on Fast', async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    gate.run(won([entry(1), entry(2)]), { event: () => order.push('event'), state: s => order.push(s.phase as string) });
    await vi.advanceTimersByTimeAsync(0);
    expect(play).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['event', 'battle']);
    await vi.advanceTimersByTimeAsync(900);
    expect(order).toEqual(['event', 'battle']);
    await vi.advanceTimersByTimeAsync(200);
    expect(order).toEqual(['event', 'battle', 'ended']);

    speed.mockReturnValue('fast');
    gate.clear();
    speed.mockReturnValueOnce('off'); // entry 1 seen again, without dice
    run(state([entry(1)]), () => {});
    const shown: string[] = [];
    gate.run(won([entry(1), entry(2, false)]), { state: s => shown.push(s.phase as string) });
    await vi.advanceTimersByTimeAsync(550);
    expect(shown).toEqual(['battle']);
    await vi.advanceTimersByTimeAsync(100);
    expect(shown).toEqual(['battle', 'ended']);
  });

  it("the final blow's hold starts after landed()", async () => {
    vi.useFakeTimers();
    let land: () => void = () => {};
    const landed = vi.fn(() => new Promise<void>(resolve => { land = resolve; }));
    makeGate({ landed });
    const shown: string[] = [];
    gate.run(won([entry(1), entry(2, false)]), { state: s => shown.push(s.phase as string) });
    await vi.advanceTimersByTimeAsync(0);
    expect(landed).toHaveBeenCalledWith(3000);
    expect(shown).toEqual(['battle']);
    await vi.advanceTimersByTimeAsync(2000); // the number is still flying
    expect(shown).toEqual(['battle']);
    land();
    await vi.advanceTimersByTimeAsync(900);
    expect(shown).toEqual(['battle']);
    await vi.advanceTimersByTimeAsync(200);
    expect(shown).toEqual(['battle', 'ended']);
  });

  it('a number that never lands holds the final blow at most 3 s before the hold', async () => {
    vi.useFakeTimers();
    makeGate({ landed: () => new Promise<void>(() => {}) });
    const shown: string[] = [];
    gate.run(won([entry(1), entry(2, false)]), { state: s => shown.push(s.phase as string) });
    await vi.advanceTimersByTimeAsync(3900);
    expect(shown).toEqual(['battle']);
    await vi.advanceTimersByTimeAsync(200);
    expect(shown).toEqual(['battle', 'ended']);
    expect(gate.busy()).toBe(false);
  });

  it('later messages wait behind the hold', async () => {
    vi.useFakeTimers();
    speed.mockReturnValue('off');
    const order: string[] = [];
    gate.run(won([entry(1), entry(2, false)]), { state: s => order.push(`end:${s.phase}`) });
    run(won([entry(1), entry(2, false)]), () => order.push('after'));
    expect(order).toEqual(['end:battle']);
    await vi.advanceTimersByTimeAsync(700);
    expect(order).toEqual(['end:battle', 'end:ended', 'after']);
  });

  it('a surrender during the hold shows the finished game at once, without replaying the event', () => {
    speed.mockReturnValue('off');
    const shown: string[] = [];
    const event = vi.fn();
    gate.run(won([entry(1), entry(2, false)]), { event, state: s => shown.push(s.phase as string) });
    gate.flush(won([entry(1), entry(2, false)]));
    expect(shown).toEqual(['battle', 'ended']);
    expect(event).toHaveBeenCalledTimes(1);
    expect(gate.busy()).toBe(false);
  });

  it('a game seen finished, or first seen finished, just shows', () => {
    speed.mockReturnValue('off');
    const shown: string[] = [];
    gate.flush(won([entry(1)])); // the surrender's own state
    gate.run(won([entry(1)]), { state: s => shown.push(s.phase as string) }); // a resend afterwards
    gate.run(state([], 'g9', { phase: 'ended', winner: 'them' }), { state: s => shown.push(s.phase as string) });
    expect(shown).toEqual(['ended', 'ended']);
  });

  it('left the battle during the hold: the finished state is not put back', async () => {
    vi.useFakeTimers();
    speed.mockReturnValue('off');
    const shown: string[] = [];
    gate.run(won([entry(1), entry(2, false)]), { state: s => shown.push(s.phase as string) });
    current = null;
    await vi.advanceTimersByTimeAsync(1000);
    expect(shown).toEqual(['battle']);
    expect(gate.busy()).toBe(false);
  });
});

describe('rush and keep-up', () => {
  // A reply whose newest entry is n: it rolls (or not)
  const action = (n: number, rolls = true) => state([...Array.from({ length: n - 1 }, (_, i) => entry(i + 1)), entry(n, rolls)]);

  it('an action reply with rolls behind playing dice rushes them', async () => {
    const finish = deferPlays();
    const order: string[] = [];
    run(state([entry(1), entry(2)]), () => order.push('attack'));
    await settle();
    gate.run(action(3), { action: true, state: () => { order.push('opponent attack'); } });
    expect(hurry).toHaveBeenCalledTimes(1);
    expect(hurry).toHaveBeenLastCalledWith(true);
    finish[0]();
    await settle();
    expect(order).toEqual(['attack']);
    finish[1]();
    await settle();
    expect(order).toEqual(['attack', 'opponent attack']);
    expect(hurry).toHaveBeenCalledTimes(2);
    expect(hurry).toHaveBeenLastCalledWith(false);
  });

  it('a turn-ended behind playing dice does not rush', async () => {
    const finish = deferPlays();
    run(state([entry(1), entry(2)]), () => {});
    await settle();
    run(action(3, false), () => {}); // turn-ended: no action flag, nothing rolls
    gate.run(action(4, false), { action: true, state: () => {} }); // an action that rolled nothing
    expect(hurry).not.toHaveBeenCalled();
    finish[0]();
    await settle();
    expect(hurry).not.toHaveBeenCalled();
    expect(gate.busy()).toBe(false);
  });

  it('keepUp false: nothing rushes on its own', async () => {
    makeGate({ keepUp: () => false });
    deferPlays();
    run(state([entry(1), entry(2)]), () => {});
    await settle();
    gate.run(action(3), { action: true, state: () => {} });
    expect(hurry).not.toHaveBeenCalled();
    gate.rush(); // the player's own press still does
    expect(hurry).toHaveBeenCalledWith(true);
  });

  it("rush(): the rushed items' events get { rushed: true }", async () => {
    gate.rush(); // nothing is draining: nothing happens
    expect(hurry).not.toHaveBeenCalled();
    const finish = deferPlays();
    const event = vi.fn();
    gate.run(state([entry(1), entry(2)]), { event, state: () => {} });
    await settle();
    gate.rush();
    gate.rush(); // once is enough
    expect(hurry).toHaveBeenCalledTimes(1);
    finish[0]();
    await settle();
    expect(event).toHaveBeenCalledWith({ rushed: true });
    expect(hurry).toHaveBeenLastCalledWith(false);
    // The next reply starts unrushed
    const next = vi.fn();
    gate.run(action(3), { event: next, state: () => {} });
    await settle();
    finish[1]();
    await settle();
    expect(next).toHaveBeenCalledWith({ rushed: false });
    // Straight through: never rushed
    const direct = vi.fn();
    gate.run(action(4, false), { event: direct, state: () => {} });
    expect(direct).toHaveBeenCalledWith({ rushed: false });
  });

  it('idle() resolves at once when nothing waits, else after the drain', async () => {
    let done = false;
    void gate.idle().then(() => { done = true; });
    await settle();
    expect(done).toBe(true);

    const finish = deferPlays();
    const listener = vi.fn();
    const off = gate.onIdle(listener);
    run(state([entry(1), entry(2)]), () => {});
    done = false;
    void gate.idle().then(() => { done = true; });
    await settle();
    expect(done).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    finish[0]();
    await settle();
    expect(done).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    run(action(3), () => {});
    await settle();
    finish[1]();
    await settle();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('flush and clear end a rush and resolve idle()', async () => {
    deferPlays();
    let done = false;
    run(state([entry(1), entry(2)]), () => {});
    await settle();
    gate.rush();
    void gate.idle().then(() => { done = true; });
    gate.flush();
    expect(hurry).toHaveBeenLastCalledWith(false);
    expect(reset).toHaveBeenCalledTimes(1);
    await settle();
    expect(done).toBe(true);

    run(action(3), () => {});
    await settle();
    gate.rush();
    done = false;
    void gate.idle().then(() => { done = true; });
    gate.clear();
    expect(hurry).toHaveBeenCalledTimes(4); // true, false, true, false
    expect(hurry).toHaveBeenLastCalledWith(false);
    expect(reset).toHaveBeenCalledTimes(2);
    await settle();
    expect(done).toBe(true);
    expect(gate.busy()).toBe(false);
  });
});

describe('Quick dice', () => {
  const action = (n: number, rolls = true) => state([...Array.from({ length: n - 1 }, (_, i) => entry(i + 1)), entry(n, rolls)]);

  it('on: every drain is rushed before its dice start and its events get { rushed: true }', async () => {
    makeGate({ quick: () => true });
    const finish = deferPlays();
    const first = vi.fn();
    gate.run(state([entry(1), entry(2)]), { event: first, state: () => {} });
    expect(hurry).toHaveBeenCalledTimes(1);
    expect(hurry).toHaveBeenLastCalledWith(true);
    await settle();
    expect(play).toHaveBeenCalledTimes(1);
    expect(hurry.mock.invocationCallOrder[0]).toBeLessThan(play.mock.invocationCallOrder[0]);
    finish[0]();
    await settle();
    expect(first).toHaveBeenCalledWith({ rushed: true });
    expect(hurry).toHaveBeenLastCalledWith(false); // the drain's end resets, as after a press
    // The next drain is rushed again from its start
    const second = vi.fn();
    gate.run(action(3), { event: second, state: () => {} });
    expect(hurry).toHaveBeenCalledTimes(3);
    expect(hurry).toHaveBeenLastCalledWith(true);
    await settle();
    finish[1]();
    await settle();
    expect(second).toHaveBeenCalledWith({ rushed: true });
    expect(gate.busy()).toBe(false);
  });

  it('on: a reply with nothing to roll still goes straight through, unrushed', () => {
    makeGate({ quick: () => true });
    const direct = vi.fn();
    gate.run(action(2, false), { event: direct, state: () => {} });
    expect(direct).toHaveBeenCalledWith({ rushed: false });
    expect(hurry).not.toHaveBeenCalled();
  });

  it('turned on during a roll: quickChanged() rushes that roll', async () => {
    let on = false;
    makeGate({ quick: () => on });
    gate.quickChanged(); // nothing rolling: nothing happens
    expect(hurry).not.toHaveBeenCalled();
    const finish = deferPlays();
    const event = vi.fn();
    gate.run(state([entry(1), entry(2)]), { event, state: () => {} });
    await settle();
    expect(hurry).not.toHaveBeenCalled();
    gate.quickChanged(); // still off
    expect(hurry).not.toHaveBeenCalled();
    on = true;
    gate.quickChanged();
    gate.quickChanged(); // once is enough
    expect(hurry).toHaveBeenCalledTimes(1);
    expect(hurry).toHaveBeenLastCalledWith(true);
    finish[0]();
    await settle();
    expect(event).toHaveBeenCalledWith({ rushed: true });
    expect(hurry).toHaveBeenLastCalledWith(false);
  });

  it('turned off: the roll in progress stays rushed, the next drain is normal', async () => {
    let on = true;
    makeGate({ quick: () => on });
    const finish = deferPlays();
    const first = vi.fn();
    gate.run(state([entry(1), entry(2)]), { event: first, state: () => {} });
    await settle();
    on = false;
    gate.quickChanged();
    expect(hurry).toHaveBeenCalledTimes(1); // no un-rush mid-roll
    finish[0]();
    await settle();
    expect(first).toHaveBeenCalledWith({ rushed: true });
    const second = vi.fn();
    gate.run(action(3), { event: second, state: () => {} });
    await settle();
    finish[1]();
    await settle();
    expect(second).toHaveBeenCalledWith({ rushed: false });
    expect(hurry).toHaveBeenCalledTimes(2); // true, false: the second drain never hurried
  });

  it('flush and clear still reset a quick drain', async () => {
    makeGate({ quick: () => true });
    deferPlays();
    run(state([entry(1), entry(2)]), () => {});
    await settle();
    gate.flush();
    expect(hurry).toHaveBeenLastCalledWith(false);
    expect(gate.busy()).toBe(false);
    run(action(3), () => {});
    await settle();
    gate.clear();
    expect(hurry).toHaveBeenCalledTimes(4); // true, false, true, false
    expect(gate.busy()).toBe(false);
  });

  it('quick() gets the state whose dice play: a tutorial reply stays normal', async () => {
    const quick = vi.fn((s: GatedState | null | undefined) => s?.mode !== 'tutorial');
    makeGate({ quick });
    const finish = deferPlays();
    const event = vi.fn();
    const tutorial = state([entry(1), entry(2)], 'g1', { mode: 'tutorial' });
    gate.run(tutorial, { event, state: () => {} });
    expect(quick).toHaveBeenLastCalledWith(tutorial);
    await settle();
    gate.quickChanged();
    finish[0]();
    await settle();
    expect(hurry).not.toHaveBeenCalled();
    expect(event).toHaveBeenCalledWith({ rushed: false });
  });
});
