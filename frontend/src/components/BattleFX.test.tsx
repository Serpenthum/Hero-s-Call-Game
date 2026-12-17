// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BattleFX from './BattleFX';
import { battleEventBus, battleOpenersBus, hurryFx, setAnimSpeed, sfx, type BattleEvent, type BattleEventTarget } from '../battleAnimations';
import { cleanup, render, stubBrowserApis } from '../testing/dom';
import { startBattleSound } from '../sound/battleSound';
import { flightsPending, resetFlights, subscribeImpact, type ImpactEvent } from '../battle/hpImpact';

let n = 0;
function target(key: string, delta: number, extra: Partial<BattleEventTarget> = {}): BattleEventTarget {
  return { key, playerId: key.split(':')[0], heroIndex: 0, name: 'X', delta, hpAfter: 5, died: false, revived: false, statusesAdded: [], ...extra };
}
function ev(extra: Partial<BattleEvent>): BattleEvent {
  return {
    id: `fx-${++n}`, kind: 'attack', cast: null,
    actor: { playerId: 'p0', heroIndex: 0, key: 'p0:0', name: 'Ranger' },
    hit: true, crit: false, targetName: 'X', targetKey: 'p1:0',
    targets: [target('p1:0', -3)],
    ...extra
  } as BattleEvent;
}

function heroNode(key: string) {
  const el = document.createElement('div');
  el.dataset.animKey = key;
  el.dataset.heroName = 'X';
  document.body.appendChild(el);
}

describe('BattleFX sounds', () => {
  beforeEach(() => {
    stubBrowserApis();
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', () => 1);
    (HTMLElement.prototype as unknown as { animate: () => object }).animate = () => ({});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    setAnimSpeed('normal');
    heroNode('p0:0');
    heroNode('p1:0');
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('BattleFX no longer calls sfx.swing/miss/cast/heal/hit', () => {
    const spies = (['miss', 'cast', 'heal', 'hit', 'death'] as const).map(k => vi.spyOn(sfx, k).mockImplementation(() => {}));
    render(<BattleFX gameOverResult={null} />);
    act(() => {
      battleEventBus.emit(ev({}));
      battleEventBus.emit(ev({ hit: false, targets: [] }));
      battleEventBus.emit(ev({ kind: 'ability', cast: 'damage', crit: true }));
      battleEventBus.emit(ev({ kind: 'ability', cast: 'heal', targets: [target('p0:0', 4)] }));
      battleEventBus.emit(ev({ kind: 'tick', actor: null, targets: [target('p1:0', -1)] }));
      vi.runAllTimers();
    });
    const [miss, cast, heal, hit] = spies;
    expect(miss).not.toHaveBeenCalled();
    expect(cast).not.toHaveBeenCalled();
    expect(heal).not.toHaveBeenCalled();
    expect(hit).not.toHaveBeenCalled();
    expect('swing' in sfx).toBe(false);
  });

  it('death plays exactly once per kill (from the battle sound listener) at normal and off speed', () => {
    const death = vi.spyOn(sfx, 'death').mockImplementation(() => {});
    const stop = startBattleSound();
    render(<BattleFX gameOverResult={null} />);
    for (const speed of ['normal', 'off'] as const) {
      death.mockClear();
      setAnimSpeed(speed);
      act(() => {
        battleEventBus.emit(ev({ targets: [target('p1:0', -9, { died: true, hpAfter: 0 })] }));
        vi.runAllTimers();
      });
      expect(death, speed).toHaveBeenCalledTimes(1);
    }
    stop();
  });

  it('BattleFX itself no longer plays the death sound', () => {
    const death = vi.spyOn(sfx, 'death').mockImplementation(() => {});
    render(<BattleFX gameOverResult={null} />);
    act(() => {
      battleEventBus.emit(ev({ targets: [target('p1:0', -9, { died: true, hpAfter: 0 })] }));
      vi.runAllTimers();
    });
    expect(death).not.toHaveBeenCalled();
  });

  for (const speed of ['normal', 'off'] as const) {
    it(`win and lose each play exactly once with animation speed ${speed}`, () => {
      const win = vi.spyOn(sfx, 'win').mockImplementation(() => {});
      const lose = vi.spyOn(sfx, 'lose').mockImplementation(() => {});
      setAnimSpeed(speed);
      render(<BattleFX gameOverResult="victory" />);
      act(() => { vi.runAllTimers(); });
      expect(win).toHaveBeenCalledTimes(1);
      expect(lose).not.toHaveBeenCalled();
      cleanup();
      render(<BattleFX gameOverResult="defeat" />);
      act(() => { vi.runAllTimers(); });
      expect(lose).toHaveBeenCalledTimes(1);
      expect(win).toHaveBeenCalledTimes(1);
    });
  }
});

describe('BattleFX sends numbers to the cards', () => {
  let container: HTMLElement;
  let lands: ImpactEvent[];
  let unsubscribe: () => void;

  beforeEach(() => {
    stubBrowserApis();
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', () => 1);
    (HTMLElement.prototype as unknown as { animate: () => object }).animate = () => ({});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    setAnimSpeed('normal');
    heroNode('p0:0');
    heroNode('p1:0');
    lands = [];
    unsubscribe = subscribeImpact('p1:0', e => { lands.push(e); });
    container = render(<BattleFX gameOverResult={null} />);
  });
  afterEach(() => {
    unsubscribe();
    cleanup();
    resetFlights();
    delete (document as unknown as { hidden?: boolean }).hidden;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('announces the flight synchronously, before the state can render', () => {
    act(() => { battleEventBus.emit(ev({})); });
    expect(flightsPending('p1:0')).toBe(1);
  });

  it('announces nothing with animations Off, in a hidden tab, or for a card not on screen', () => {
    setAnimSpeed('off');
    battleEventBus.emit(ev({}));
    expect(flightsPending('p1:0')).toBe(0);

    setAnimSpeed('normal');
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    battleEventBus.emit(ev({}));
    expect(flightsPending('p1:0')).toBe(0);
    delete (document as unknown as { hidden?: boolean }).hidden;

    act(() => { battleEventBus.emit(ev({ targetKey: 'p1:5', targets: [target('p1:5', -3)] })); });
    expect(flightsPending('p1:5')).toBe(0);
  });

  it('lands with the target hpAfter and kind at impact + hang + 300 ms', () => {
    act(() => { battleEventBus.emit(ev({ targets: [target('p1:0', -3, { hpAfter: 7 })] })); });
    act(() => { vi.advanceTimersByTime(160 + 460 + 300 - 1); });
    expect(lands).toEqual([]);
    act(() => { vi.advanceTimersByTime(1); });
    expect(lands).toEqual([{ type: 'land', hpAfter: 7, kind: 'hit' }]);
    expect(flightsPending('p1:0')).toBe(0);

    act(() => { battleEventBus.emit(ev({ crit: true, targets: [target('p1:0', -8, { hpAfter: 0 })] })); });
    act(() => { vi.advanceTimersByTime(160 + 620 + 300 - 1); });
    expect(lands).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(1); });
    expect(lands[1]).toEqual({ type: 'land', hpAfter: 0, kind: 'crit' });
  });

  it('a rushed event sets no input lock and its number lands at the Fast factor', () => {
    act(() => { battleEventBus.emit(ev({})); });
    expect(container.querySelector('.battle-fx-lock')).not.toBeNull();
    act(() => { vi.runAllTimers(); });
    expect(container.querySelector('.battle-fx-lock')).toBeNull();
    lands = [];

    act(() => { battleEventBus.emit(ev({ pace: 'rushed', targets: [target('p1:0', -3, { hpAfter: 4 })] })); });
    expect(container.querySelector('.battle-fx-lock')).toBeNull();
    // Impact at the Normal 160 ms, then hang + flight at 0.6: 760 * 0.6 = 456 ms
    act(() => { vi.advanceTimersByTime(160 + 455); });
    expect(lands).toEqual([]);
    act(() => { vi.advanceTimersByTime(2); });
    expect(lands).toEqual([{ type: 'land', hpAfter: 4, kind: 'hit' }]);
  });

  // Angel's Resurrect: the ally's row goes from 5 straight to 8 (the server never shows it at 0)
  const resurrected = (extra: Partial<BattleEvent> = {}) => ev({
    targets: [target('p1:0', 3, { hpAfter: 8 })],
    triggers: [{ key: 'p1:1', name: 'Angel', special: 'Resurrect', targetKey: 'p1:0' }],
    ...extra
  });

  it('a press while an animation plays brings the rest of it forward; the next event plays at its own pace', () => {
    heroNode('p1:1');
    act(() => { battleEventBus.emit(resurrected()); });
    // 100 ms in, the player presses: the 820 ms left to the landing take 0.3 of that
    act(() => { vi.advanceTimersByTime(100); });
    act(() => { hurryFx(); });
    act(() => { vi.advanceTimersByTime(245); });
    expect(lands).toEqual([]);
    act(() => { vi.advanceTimersByTime(2); });
    expect(lands).toEqual([{ type: 'land', hpAfter: 0, kind: 'hit' }]);
    // The order holds. The card's own count down to 0 is not hurried, so Angel still waits 650 ms for it
    act(() => { vi.advanceTimersByTime(645); });
    expect(container.querySelector('.battle-fx-res-spark')).toBeNull();
    act(() => { vi.advanceTimersByTime(5); });
    expect(container.querySelector('.battle-fx-res-spark')).not.toBeNull();
    expect(container.querySelector('.battle-fx-pillar')).toBeNull();
    // Then the pillar and the healing number, hurried
    act(() => { vi.advanceTimersByTime(0.3 * (420 + 900 + 460 + 300) + 5); });
    expect(lands[1]).toEqual({ type: 'land', hpAfter: 8, kind: 'heal' });
    // Once everything has run out, the next event is back at the normal pace
    act(() => { vi.advanceTimersByTime(10000); });
    lands.length = 0;
    act(() => { battleEventBus.emit({ ...resurrected(), id: 'again' }); });
    act(() => { vi.advanceTimersByTime(160 + 460 + 300 - 1); });
    expect(lands).toEqual([]);
    act(() => { vi.advanceTimersByTime(1); });
    expect(lands).toHaveLength(1);
  });

  it("Angel's Resurrect lands two numbers: down to 0, then the health it came back with at the pillar's flash", () => {
    heroNode('p1:1');
    act(() => { battleEventBus.emit(resurrected()); });
    expect(flightsPending('p1:0')).toBe(1);
    // What it lost (5) lands as a hit to 0; the healing number is already announced, so the card waits at 0
    act(() => { vi.advanceTimersByTime(160 + 460 + 300); });
    expect(lands).toEqual([{ type: 'land', hpAfter: 0, kind: 'hit' }]);
    expect(flightsPending('p1:0')).toBe(1);
    // Nothing of the resurrection shows before that landing or while the card counts down and stands at 0 (700 ms);
    // then Angel answers for 420 ms, and only then the pillar falls
    expect(container.querySelector('.battle-fx-pillar')).toBeNull();
    act(() => { vi.advanceTimersByTime(699); });
    expect(container.querySelector('.battle-fx-res-spark')).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(container.querySelector('.battle-fx-res-spark')).not.toBeNull();
    act(() => { vi.advanceTimersByTime(419); });
    expect(container.querySelector('.battle-fx-pillar')).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(container.querySelector('.battle-fx-pillar')).not.toBeNull();
    // The flash 900 ms after the pillar starts, then the healing number's own hang and flight
    act(() => { vi.advanceTimersByTime(900 + 460 + 300 - 1); });
    expect(lands).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(1); });
    expect(lands[1]).toEqual({ type: 'land', hpAfter: 8, kind: 'heal' });
    expect(flightsPending('p1:0')).toBe(0);
    // The healing number has its own, longer snap time, counted from its announcement
    expect(lands.some(e => e.type === 'snap')).toBe(false);
  });

  // Wizard's Arcane Shield: the blocked hero's row has no health change, only the used-shield status
  const blocked = () => ev({ targets: [target('p1:0', 0, { statusesAdded: ['arcaneShieldUsed'] })] });

  it("Arcane Shield's bubble is held over the card at once and breaks at the impact", () => {
    const card = document.querySelector<HTMLElement>('[data-anim-key="p1:0"]')!;
    card.appendChild(Object.assign(document.createElement('div'), { className: 'shield-bubble' }));
    act(() => { battleEventBus.emit(blocked()); });
    // The copy is there before the state without the shield can render; no number flies for a blocked hit
    expect(container.querySelector('.battle-fx-bubble')).not.toBeNull();
    expect(flightsPending('p1:0')).toBe(0);
    act(() => { vi.advanceTimersByTime(159); });
    expect(container.querySelector('.battle-fx-shard')).toBeNull();
    // The impact at 160 ms: "Blocked", then the pieces when the bubble bursts and the copy goes
    act(() => { vi.advanceTimersByTime(1 + 240); });
    expect(document.querySelector('.battle-fx-float')?.textContent).toBe('Blocked');
    expect(container.querySelectorAll('.battle-fx-shard').length).toBe(16);
    act(() => { vi.advanceTimersByTime(60); });
    expect(container.querySelector('.battle-fx-bubble')).toBeNull();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(container.querySelector('.battle-fx-shard')).toBeNull();
  });

  it('a card that shows no bubble gets none to break', () => {
    act(() => { battleEventBus.emit(blocked()); });
    expect(container.querySelector('.battle-fx-bubble')).toBeNull();
    act(() => { vi.runAllTimers(); });
    expect(container.querySelector('.battle-fx-shard')).toBeNull();
  });

  it('without the revived ally in the event (an older server) the row plays as one number', () => {
    heroNode('p1:1');
    act(() => { battleEventBus.emit(resurrected({ triggers: [{ key: 'p1:1', name: 'Angel', special: 'Resurrect' }] })); });
    act(() => { vi.advanceTimersByTime(160 + 460 + 300); });
    expect(lands).toEqual([{ type: 'land', hpAfter: 8, kind: 'heal' }]);
    expect(container.querySelector('.battle-fx-pillar')).toBeNull();
  });
});

describe('BattleFX: a taunt lands', () => {
  const made: { cls: string; text: string }[] = [];
  beforeEach(() => {
    stubBrowserApis();
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', () => 1);
    made.length = 0;
    (HTMLElement.prototype as unknown as { animate: () => object }).animate = function (this: HTMLElement) {
      made.push({ cls: this.className, text: this.textContent ?? '' });
      return {};
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    setAnimSpeed('normal');
    heroNode('p0:0');
    heroNode('p1:0');
    heroNode('p1:1');
    document.querySelector<HTMLElement>('[data-anim-key="p0:0"]')!.dataset.heroName = 'Warden';
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('each taunted card gets a line and the taunt mark, no words; the taunter shouts once', () => {
    render(<BattleFX gameOverResult={null} />);
    act(() => {
      battleEventBus.emit(ev({
        kind: 'ability', cast: 'damage',
        targets: [target('p1:0', -2), target('p1:1', -1)],
        taunts: [{ key: 'p1:0', byKey: 'p0:0' }, { key: 'p1:1', byKey: 'p0:0' }],
      }));
      vi.runAllTimers();
    });
    const count = (cls: string) => made.filter(m => m.cls === cls).length;
    expect(count('battle-fx-taunt-shout')).toBe(1);
    expect(count('battle-fx-taunt-line')).toBe(2);
    expect(count('battle-fx-mark-box')).toBeGreaterThanOrEqual(2);
    expect(document.querySelectorAll('.battle-fx-mark--debuff use[href="#i-taunt"]').length).toBe(0); // gone when done
    expect(made.some(m => /taunted/i.test(m.text))).toBe(false);
  });

  it('a taunt on a hero that ignores Taunt lands, then its mark breaks in two', () => {
    render(<BattleFX gameOverResult={null} />);
    act(() => {
      battleEventBus.emit(ev({
        kind: 'ability', cast: 'damage', targets: [target('p1:0', -2), target('p1:1', -1)],
        taunts: [{ key: 'p1:0', byKey: 'p0:0', ignored: true }, { key: 'p1:1', byKey: 'p0:0' }],
      }));
      vi.runAllTimers();
    });
    expect(made.filter(m => m.cls === 'battle-fx-taunt-piece')).toHaveLength(2);
    expect(made.filter(m => m.cls === 'battle-fx-taunt-rage')).toHaveLength(1);
    expect(made.some(m => m.text === 'Ignores Taunt')).toBe(false);
  });

  it('every taunt on a hero that ignores Taunt breaks, however many taunters there are', () => {
    heroNode('p0:1');
    heroNode('p0:2');
    render(<BattleFX gameOverResult={null} />);
    act(() => {
      battleEventBus.emit(ev({
        kind: 'ability', cast: 'damage', targets: [target('p1:0', -2)],
        taunts: ['p0:0', 'p0:1', 'p0:2'].map(byKey => ({ key: 'p1:0', byKey, ignored: true })),
      }));
      vi.runAllTimers();
    });
    expect(made.filter(m => m.cls === 'battle-fx-taunt-piece')).toHaveLength(6);
    expect(made.filter(m => m.cls === 'battle-fx-taunt-rage')).toHaveLength(3);
  });

  it('a taunt that ended cracks the Taunted badge off its card; a card without the badge plays nothing', () => {
    const badge = document.createElement('span');
    badge.dataset.badge = 'taunted';
    document.querySelector('[data-anim-key="p1:0"]')!.appendChild(badge);
    render(<BattleFX gameOverResult={null} />);
    act(() => {
      battleEventBus.emit(ev({ kind: 'tick', tauntsEnded: ['p1:0', 'p1:1'] }));
      vi.runAllTimers();
    });
    // The whole badge shivers, then its two halves fall
    expect(made.filter(m => m.cls === 'battle-fx-taunt-piece')).toHaveLength(3);
  });

  it('poison landing: a cloud and a counting mark on the card; an immune hero breaks the mark', () => {
    render(<BattleFX gameOverResult={null} />);
    act(() => {
      battleEventBus.emit(ev({
        kind: 'ability', cast: 'damage', targets: [target('p1:0', -3)],
        poisons: [{ key: 'p1:0', added: 3, total: 3 }], poisonImmune: ['p1:1'],
      }));
      vi.runAllTimers();
    });
    expect(made.filter(m => m.cls === 'battle-fx-poison-puff')).toHaveLength(10);
    expect(made.filter(m => m.cls === 'battle-fx-mark-count').map(m => m.text)).toEqual(['1', '2', '3']);
    expect(made.filter(m => m.cls === 'battle-fx-taunt-piece')).toHaveLength(2);
  });

  it("poison's damage: the badge lets a drop go to the health gem; no flying number", () => {
    const card = document.querySelector('[data-anim-key="p1:0"]')!;
    const badge = document.createElement('span');
    badge.dataset.badge = 'poison';
    const gem = document.createElement('span');
    gem.className = 'card-gem-hp';
    card.append(badge, gem);
    render(<BattleFX gameOverResult={null} />);
    act(() => {
      battleEventBus.emit(ev({ kind: 'tick', targets: [{ ...target('p1:0', -3), poisoned: true }] }));
      vi.runAllTimers();
    });
    expect(made.filter(m => m.cls === 'battle-fx-poison-drop')).toHaveLength(1);
    expect(made.filter(m => m.cls === 'battle-fx-poison-loss').map(m => m.text)).toEqual(['\u22123']);
    expect(made.some(m => m.cls.startsWith('battle-fx-number'))).toBe(false);
  });

  it('a Turret is built on its Engineer; the Beast arrives with paw prints', () => {
    render(<BattleFX gameOverResult={null} />);
    act(() => {
      battleEventBus.emit(ev({ kind: 'ability', cast: 'summon', targets: [], summons: [{ key: 'p0:0', kind: 'turret', count: 1, added: 1 }] }));
      vi.advanceTimersByTime(2500);
    });
    expect(made.some(m => m.cls === 'battle-fx-turret-base')).toBe(true);
    expect(made.some(m => m.cls === 'battle-fx-mark-box' && m.text === '1')).toBe(true);
    made.length = 0;
    act(() => {
      battleEventBus.emit(ev({ kind: 'ability', cast: 'summon', targets: [], summons: [{ key: 'p0:0', kind: 'beast', count: 1, added: 1 }] }));
      vi.advanceTimersByTime(2500);
    });
    expect(made.filter(m => m.cls === 'battle-fx-pawprint')).toHaveLength(4);
  });

  it('the Turrets fire one bolt and one number per Turret, two on the same hero', () => {
    render(<BattleFX gameOverResult={null} />);
    act(() => {
      battleEventBus.emit(ev({
        kind: 'tick', actor: null, targetKey: null,
        targets: [target('p1:0', -5, { hpAfter: 5 }), target('p1:1', -1, { hpAfter: 9 })],
        triggers: [{ key: 'p0:0', name: 'Engineer', special: 'Turrets', hits: [{ key: 'p1:0', lost: 3 }, { key: 'p1:1', lost: 1 }, { key: 'p1:0', lost: 2 }] }],
      }));
      vi.advanceTimersByTime(6000);
    });
    expect(made.filter(m => m.cls === 'battle-fx-turret-aim')).toHaveLength(3);
    expect(made.filter(m => m.cls === 'battle-fx-turret-bolt')).toHaveLength(3);
    const numbers = Array.from(new Set(made.filter(m => m.cls.startsWith('battle-fx-number')).map(m => m.text)));
    expect(numbers.sort()).toEqual(['1', '2', '3']);
  });

  it('a Turret given up breaks in front of the Engineer; a fallen hero\'s summon badge breaks off', () => {
    render(<BattleFX gameOverResult={null} />);
    const engineer = document.querySelector<HTMLElement>('[data-anim-key="p1:0"]')!;
    const badge = document.createElement('span');
    badge.dataset.badge = 'turrets';
    engineer.appendChild(badge);
    act(() => {
      battleEventBus.emit(ev({ targets: [], turretSacrifices: ['p1:0'] }));
      vi.advanceTimersByTime(2000);
    });
    expect(made.filter(m => m.cls === 'battle-fx-taunt-piece')).toHaveLength(2);
    made.length = 0;
    act(() => {
      battleEventBus.emit(ev({ targets: [target('p1:0', -5, { hpAfter: 0, died: true })], summonsLost: [{ key: 'p1:0', kind: 'turret', count: 2 }] }));
      vi.advanceTimersByTime(5000);
    });
    // The badge's copy rattles whole, then its two halves fall
    expect(made.filter(m => m.cls === 'battle-fx-taunt-piece')).toHaveLength(3);
  });

  it('Elemental Strike: a bolt and a die per Totem, and a critical is louder', () => {
    render(<BattleFX gameOverResult={null} />);
    const strike = (crit: boolean) => ev({
      kind: 'ability', cast: 'summon', abilityName: 'Elemental Strike', crit,
      summons: [{ key: 'p0:0', kind: 'totem', count: 3, added: 1 }], totemDice: [4, 2, 1], targets: [target('p1:0', -7)],
    });
    act(() => { battleEventBus.emit(strike(false)); vi.advanceTimersByTime(5000); });
    expect(made.filter(m => m.cls === 'battle-fx-totem-head').length).toBeGreaterThanOrEqual(3);
    expect(made.filter(m => m.cls === 'battle-fx-totem-bolt')).toHaveLength(3);
    expect(Array.from(new Set(made.filter(m => m.cls === 'battle-fx-totem-die').map(m => m.text))).sort()).toEqual(['1', '2', '4']);
    expect(made.some(m => m.cls.includes('battle-fx-summon-ring--crit'))).toBe(false);
    // The Totem it added is the head on the pole: no separate mark flies to the badge
    expect(made.some(m => m.cls === 'battle-fx-mark-box')).toBe(false);
    made.length = 0;
    act(() => { battleEventBus.emit(strike(true)); vi.advanceTimersByTime(5000); });
    expect(made.filter(m => m.cls === 'battle-fx-totem-bolt crit')).toHaveLength(3);
    expect(made.filter(m => m.cls.includes('battle-fx-summon-ring--element'))).toHaveLength(3);
    expect(made.some(m => m.cls.includes('battle-fx-summon-ring--crit'))).toBe(true);
  });

  it('the Beast\'s attack rakes its target; a critical rakes twice', () => {
    render(<BattleFX gameOverResult={null} />);
    const claws = () => document.querySelectorAll('.battle-fx-claws').length;
    act(() => {
      battleEventBus.emit(ev({ kind: 'ability', cast: 'damage', variant: 'beast_attack' }));
      vi.advanceTimersByTime(420);
    });
    expect(made.some(m => m.cls === 'battle-fx-beast-streak')).toBe(true);
    expect(claws()).toBe(1);
    act(() => { vi.advanceTimersByTime(5000); });
    act(() => {
      battleEventBus.emit(ev({ kind: 'ability', cast: 'damage', variant: 'beast_attack', crit: true }));
      vi.advanceTimersByTime(560);
    });
    expect(claws()).toBe(2);
    expect(document.querySelector('.battle-fx-claws.crit')).not.toBeNull();
  });

  it('the start-of-battle specials play one after another; none with animations off', () => {
    render(<BattleFX gameOverResult={null} />);
    const openers = [
      { key: 'p0:0', name: 'Shaman', special: 'Totemic Bond', tone: 'buff' as const, gem: 'defense' as const, delta: 1, targets: ['p0:0'] },
      { key: 'p1:0', name: 'Reaper', special: 'Aura of Dread', tone: 'debuff' as const, gem: 'defense' as const, delta: -1, targets: ['p0:0'] },
    ];
    act(() => { battleOpenersBus.emit(openers); vi.advanceTimersByTime(1000); });
    expect(made.some(m => m.cls.includes('battle-fx-summon-ring--brass'))).toBe(true);
    expect(made.some(m => m.cls.includes('battle-fx-summon-ring--debuff'))).toBe(false);
    act(() => { vi.advanceTimersByTime(1500); });
    expect(made.some(m => m.cls.includes('battle-fx-summon-ring--debuff'))).toBe(true);
    made.length = 0;
    setAnimSpeed('off');
    act(() => { battleOpenersBus.emit(openers); vi.advanceTimersByTime(5000); });
    expect(made.filter(m => m.cls.includes('battle-fx'))).toHaveLength(0);
  });

  it('an event without taunts, or with animations off, plays none of it', () => {
    render(<BattleFX gameOverResult={null} />);
    act(() => { battleEventBus.emit(ev({})); vi.runAllTimers(); });
    setAnimSpeed('off');
    act(() => { battleEventBus.emit(ev({ taunts: [{ key: 'p1:0', byKey: 'p0:0' }] })); vi.runAllTimers(); });
    expect(made.some(m => m.cls.startsWith('battle-fx-taunt'))).toBe(false);
  });
});

