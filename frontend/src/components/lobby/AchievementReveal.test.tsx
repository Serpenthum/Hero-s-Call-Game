// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AchievementReveal from './AchievementReveal';
import PlayerPanel from './PlayerPanel';
import type { AchievementStrength, Reveal } from '../../types';
import type { RevealPhase } from '../../lobby/useLobbyReveals';
import { ACHIEVEMENT_MS, PLAQUE_SPLIT_MS, SHARD_FX_MS, SHARD_SOUND_MS, STILL_PLAQUE_MS, summaryTimes } from '../../lobby/revealTimings';
import { cleanup, click, render } from '../../testing/dom';

const step: Reveal = {
  id: 1, kind: 'achievement', achievementId: 'g_wins', tab: 'general', text: 'Win battles', strength: 'normal',
  step: 2, stepTarget: 50, shards: 20, totalsBefore: { shards: 0 },
};
const hard: Reveal = {
  id: 2, kind: 'achievement', achievementId: 'h_monk', tab: 'heroes', text: 'Deflect 2 attacks in one battle', strength: 'hard',
  step: null, stepTarget: null, shards: 60, totalsBefore: { shards: 20 }, hero: 'Monk',
};
const veryHard: Reveal = {
  id: 3, kind: 'achievement', achievementId: 'r_three_one_action', tab: 'rare', text: 'Defeat all 3 enemies with one action',
  strength: 'very_hard', step: null, stepTarget: null, shards: 120, totalsBefore: { shards: 80 },
};
const legacy: Reveal = {
  id: 7, kind: 'achievement', achievementId: 'l_veteran', tab: 'legacies', text: 'Win 10 battles with one hero', strength: 'hard',
  step: null, stepTarget: null, shards: 0, totalsBefore: { shards: 20 }, hero: 'Monk', legacy: { key: 'veteran', value: 10 },
};
const summary: Reveal = { id: 4, kind: 'summary', steps: 6, shards: 150, totalsBefore: { shards: 0 } };
// The day-one plaque with its lines, as the server lists them (one for each step paid)
const DAY_LINES = [
  { id: 'g_wins:1', label: 'Win battles: 10', shards: 10 },
  { id: 'g_wins:2', label: 'Win battles: 50', shards: 20 },
  { id: 'g_best_survival:1', label: 'Best Survival run: 3 wins', shards: 10 },
];
const dayOne: Reveal = { id: 5, kind: 'summary', steps: 3, shards: 40, lines: DAY_LINES, totalsBefore: { shards: 0 } };
// Twelve lines worth 480 shards: the mockup's "a lot"
const dayOneBig: Reveal = {
  id: 6, kind: 'summary', steps: 12, shards: 480, totalsBefore: { shards: 0 },
  lines: Array.from({ length: 12 }, (_, i) => ({ id: `g_level:${i + 1}`, label: `Reach level: ${i + 1}`, shards: 40 })),
};

const show = (reveal: Reveal, onSkip = vi.fn()) => {
  const root = render(<AchievementReveal reveal={reveal} phase="stamp" still={false} onSkip={onSkip} />);
  return root.querySelector('.ach-plaque') as HTMLElement;
};

describe('AchievementReveal', () => {
  afterEach(cleanup);

  it('AchievementReveal shows the step, the strength and the shards', () => {
    const normal = show(step);
    expect(normal.classList.contains('ach-plaque--normal')).toBe(true);
    expect(normal.textContent).toContain('Step 2');
    expect(normal.textContent).toContain('Win battles');
    expect(normal.textContent).toContain('+20 shards');
    cleanup();

    const feat = show(hard);
    expect(feat.classList.contains('ach-plaque--hard')).toBe(true);
    expect(feat.textContent).toContain('Hard feat');
    expect(feat.textContent).toContain('Monk');
    expect(feat.textContent).toContain('+60 shards');
    cleanup();

    const rare = show(veryHard);
    expect(rare.classList.contains('ach-plaque--very_hard')).toBe(true);
    expect(rare.textContent).toContain('Very hard feat');
    expect(rare.textContent).toContain('+120 shards');
  });

  it('a legacy unlocked shows the legacy\'s plaque where the shards would be', () => {
    const plaque = show(legacy);
    expect(plaque.textContent).toContain('Legacy unlocked');
    expect(plaque.textContent).toContain('Win 10 battles with one hero');
    expect(plaque.textContent).toContain('Monk');
    expect(plaque.querySelector('.ach-plaque-legacy.ach-legacy-veteran')?.textContent).toBe('Veteran · 10 wins');
    expect(plaque.querySelector('.ach-plaque-shards')).toBeNull();
  });

  it('the day-one summary has its own plaque, with no strength', () => {
    const plaque = show(summary);
    expect(plaque.className).toBe('ach-plaque ach-plaque--summary');
    expect(plaque.textContent).toContain('Past play earned 6 achievement steps');
    expect(plaque.textContent).toContain('+150 shards');
    // A reveal stored before the lines existed: no list
    expect(plaque.querySelector('.ach-day-list')).toBeNull();
  });

  it('the day-one plaque shows the steps and the shards', () => {
    vi.useFakeTimers();
    try {
      const root = render(<AchievementReveal reveal={dayOne} phase="drop" still={false} onSkip={() => undefined} />);
      const reveal = root.querySelector('.ach-reveal') as HTMLElement;
      const plaque = root.querySelector('.ach-plaque') as HTMLElement;
      // As strong as a hard feat: the lobby dims and light turns behind it
      expect(plaque.className).toBe('ach-plaque ach-plaque--summary');
      expect(reveal.classList.contains('ach-reveal--is-summary')).toBe(true);
      expect(reveal.querySelectorAll('.ach-scrim')).toHaveLength(1);
      expect(reveal.querySelectorAll('.ach-rays')).toHaveLength(1);
      expect(plaque.querySelector('.ach-plaque-kicker')?.textContent).toBe('Achievements');
      expect(plaque.querySelector('.ach-plaque-name')?.textContent).toBe('Past play earned 3 achievement steps');

      // One line for each step, in the server's order, its number picked out
      const lines = Array.from(plaque.querySelectorAll('li.ach-day-line'));
      expect(lines.map(li => li.querySelector('.ach-day-label')?.textContent)).toEqual(DAY_LINES.map(l => l.label));
      expect(lines.map(li => li.querySelector('.ach-day-label b')?.textContent)).toEqual(['10', '50', '3 wins']);
      expect(lines.map(li => li.querySelector('.ach-day-shards')?.textContent)).toEqual(['+10', '+20', '+10']);
      // Three lines stay in one column
      expect(reveal.classList.contains('ach-reveal--day-wide')).toBe(false);
      expect((plaque.querySelector('.ach-day-list') as HTMLElement).style.getPropertyValue('--cols')).toBe('1');

      // The total counts up as the lines tick in: the first at 620 + 90 ms, then one every 90 ms
      const T = summaryTimes(3, 40);
      expect(T.step).toBe(90);
      expect(reveal.style.getPropertyValue('--a-line-step')).toBe('90ms');
      expect(reveal.style.getPropertyValue('--a-glint-at')).toBe('890ms');
      const total = () => plaque.querySelector('.ach-plaque-shards')?.textContent;
      expect(total()).toBe('+0 shards');
      act(() => { vi.advanceTimersByTime(620 + 90 - 1); });
      expect(total()).toBe('+0 shards');
      act(() => { vi.advanceTimersByTime(1); });
      expect(total()).toBe('+10 shards');
      act(() => { vi.advanceTimersByTime(90); });
      expect(total()).toBe('+30 shards');
      act(() => { vi.advanceTimersByTime(90); });
      expect(total()).toBe('+40 shards');
    } finally {
      vi.useRealTimers();
    }
  });

  it('the day-one plaque: many lines go in two columns, and a longer list is read for longer', () => {
    const plaque = show(dayOneBig);
    const reveal = plaque.closest('.ach-reveal') as HTMLElement;
    expect(reveal.classList.contains('ach-reveal--day-wide')).toBe(true);
    const list = plaque.querySelector('.ach-day-list') as HTMLElement;
    expect(list.style.getPropertyValue('--cols')).toBe('2');
    expect(list.style.getPropertyValue('--rows')).toBe('6');
    expect(plaque.querySelectorAll('li.ach-day-line')).toHaveLength(12);

    // The mockup's three states: 2 lines (30 shards), 12 (480) and 20 (890)
    const little = summaryTimes(2, 30);
    const lot = summaryTimes(12, 480);
    const most = summaryTimes(20, 890);
    expect([little.total, lot.total, most.total]).toEqual([4165, 6420, 6925]);
    // Twenty lines tick in faster, so the list never takes more than 1.1 s to fill
    expect([little.step, lot.step, most.step]).toEqual([90, 90, 55]);
    // Read for 1.5 s plus 90 ms a line, 3 s at most
    expect([little.stamp, lot.stamp, most.stamp]).toEqual([1920, 3720, 4160]);
    // One shard for every 45 paid, 4 to 12 of them
    expect([little.shardCount, lot.shardCount, most.shardCount]).toEqual([4, 11, 12]);
    // Animations off: 2.3 to 3.4 s
    expect([little.still, lot.still, most.still]).toEqual([2320, 2920, 3400]);
    // No lines (an older reveal): as a short list
    expect(summaryTimes(0, 150)).toMatchObject({ step: 0, counted: 620, stamp: 1560, shardCount: 4, still: 2200 });
  });

  it('a tap on the plaque skips it', () => {
    const onSkip = vi.fn();
    click(show(hard, onSkip));
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it('carries its phase, and says when it is the still version', () => {
    const root = render(<AchievementReveal reveal={step} phase="shards" still onSkip={() => undefined} />);
    const reveal = root.querySelector('.ach-reveal') as HTMLElement;
    expect(reveal.classList.contains('ach-reveal--shards')).toBe(true);
    expect(reveal.classList.contains('ach-reveal--still')).toBe(true);
  });

  it('each strength carries its class and lasts its time', () => {
    const BY_STRENGTH: Record<AchievementStrength, Reveal> = { normal: step, hard, very_hard: veryHard };
    for (const strength of ['normal', 'hard', 'very_hard'] as const) {
      const plaque = show(BY_STRENGTH[strength]);
      expect(plaque.className).toBe(`ach-plaque ach-plaque--${strength}`);
      const root = plaque.closest('.ach-reveal') as HTMLElement;
      expect(root.classList.contains(`ach-reveal--is-${strength}`)).toBe(true);
      // The bigger ones dim the lobby and have light behind them; the biggest opens from a flare
      expect(root.querySelectorAll('.ach-scrim')).toHaveLength(strength === 'normal' ? 0 : 1);
      expect(root.querySelectorAll('.ach-rays')).toHaveLength(strength === 'normal' ? 0 : strength === 'hard' ? 1 : 2);
      expect(root.querySelectorAll('.ach-flare')).toHaveLength(strength === 'very_hard' ? 1 : 0);
      // Its times reach the stylesheet
      expect(root.style.getPropertyValue('--a-plaque-in')).toMatch(/^\d+ms$/);
      cleanup();
    }
    // About 3 s, about 4 s, and 5.5 to 6 s
    expect(Math.abs(ACHIEVEMENT_MS.normal - 3000)).toBeLessThanOrEqual(200);
    expect(Math.abs(ACHIEVEMENT_MS.hard - 4000)).toBeLessThanOrEqual(200);
    expect(ACHIEVEMENT_MS.very_hard).toBeGreaterThanOrEqual(5500);
    expect(ACHIEVEMENT_MS.very_hard).toBeLessThanOrEqual(6000);
  });
});

// The plaque in the lobby, beside the player panel whose Binder tile its shards fly to
describe('AchievementReveal shards', () => {
  // jsdom has no Web Animations: a stand-in whose animations end on the (fake) clock, and a note of each one
  let played: { el: Element; ms: number }[] = [];
  const prototype = Element.prototype as { animate?: unknown };
  let setShown: (reveal: Reveal | null) => void = () => undefined;

  const Lobby = ({ first, phase, still }: { first: Reveal; phase: RevealPhase; still: boolean }) => {
    const [reveal, setReveal] = useState<Reveal | null>(first);
    setShown = setReveal;
    return (
      <div className="lobby">
        <PlayerPanel
          username="Ada" profileIcon={null} record={null}
          daily={[]} weekly={null} weeklyResetAt={null}
          shownProgress={{}} revealing={null}
          resetText="" collection={null}
          onOpenProfile={() => {}} onOpenShop={() => {}} onOpenBinder={() => {}}
        />
        {reveal && <AchievementReveal reveal={reveal} phase={phase} still={still} onSkip={() => {}} />}
      </div>
    );
  };
  const lobby = (first: Reveal, phase: RevealPhase, still = false) => {
    vi.useFakeTimers();
    played = [];
    prototype.animate = function animate(this: Element, _frames: unknown, options: { duration: number; delay?: number }) {
      const ms = (options.delay ?? 0) + options.duration;
      played.push({ el: this, ms });
      let cancel: () => void = () => undefined;
      const finished = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        cancel = () => { clearTimeout(timer); reject(new Error('cancelled')); };
      });
      finished.catch(() => undefined);
      return { finished, cancel: () => cancel() };
    };
    return render(<Lobby first={first} phase={phase} still={still} />);
  };
  // Moves the clock on and lets what the ended animations set off happen
  const advance = (ms: number) => act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
  const flying = () => document.querySelectorAll('.shard-fx .shard-piece--shard').length;
  const amount = () => document.querySelector('.shard-fx .shard-gain');
  const glows = (root: HTMLElement) => played.filter(p => p.el === root.querySelector('.binder-tile .lobby-tile-glow'));
  const leave = () => {
    cleanup();
    delete prototype.animate;
    vi.useRealTimers();
  };

  afterEach(leave);

  it('the Binder tile glows and shows the amount when the shards land', async () => {
    const CASES = [
      { reveal: step, strength: 'normal', shards: 3, first: 880, last: 1050, rings: 0, text: '+20' },
      { reveal: hard, strength: 'hard', shards: 6, first: 1120, last: 1470, rings: 1, text: '+60' },
      { reveal: veryHard, strength: 'very_hard', shards: 12, first: 1420, last: 2058, rings: 2, text: '+120' },
    ] as const;
    for (const c of CASES) {
      const root = lobby(c.reveal, 'shards');
      // The shards are out of the plaque; the tile has not answered yet
      expect(flying()).toBe(c.shards);
      expect(root.querySelector('.binder-tile .lobby-tile-glow')).not.toBeNull();
      expect(glows(root)).toHaveLength(0);
      expect(amount()).toBeNull();

      // The first one lands as the coin sound plays: the tile's glow flashes
      expect(SHARD_SOUND_MS[c.strength]).toBe(c.first);
      await advance(c.first - 1);
      expect(flying()).toBe(c.shards);
      expect(glows(root)).toHaveLength(0);
      await advance(1);
      expect(flying()).toBe(c.shards - 1);
      expect(glows(root).map(g => g.ms)).toEqual([SHARD_FX_MS.tileFlash]);
      expect(amount()).toBeNull();

      // The last one lands: rings for the bigger ones, the glow holds, the amount rises out of the tile
      await advance(c.last - c.first - 1);
      expect(amount()).toBeNull();
      await advance(1);
      expect(flying()).toBe(0);
      expect(amount()?.textContent).toBe(c.text);
      expect(document.querySelectorAll('.shard-fx .shard-piece--tilering')).toHaveLength(c.rings);
      const tier = c.rings + 1;
      expect(glows(root).slice(-1)[0]?.ms).toBe(SHARD_FX_MS.answerGlow + SHARD_FX_MS.answerGlowPerTier * tier);
      // All of it inside the plaque's time
      expect(c.last).toBeLessThan(ACHIEVEMENT_MS[c.strength] - PLAQUE_SPLIT_MS[c.strength].drop - PLAQUE_SPLIT_MS[c.strength].stamp);

      // The reveal ends: the amount finishes by itself, then goes
      act(() => setShown(null));
      expect(amount()?.textContent).toBe(c.text);
      await advance(SHARD_FX_MS.amount + SHARD_FX_MS.amountPerTier * tier);
      expect(amount()).toBeNull();
      leave();
    }
  });

  it('a plaque cut short loses its shards and the Binder answers at once', async () => {
    const root = lobby(veryHard, 'shards');
    await advance(1000);
    expect(flying()).toBe(12);
    expect(amount()).toBeNull();

    act(() => setShown(null));
    expect(flying()).toBe(0);
    expect(amount()?.textContent).toBe('+120');
    expect(glows(root)).toHaveLength(1);

    // Leaving the lobby takes everything with it
    cleanup();
    expect(document.querySelector('.shard-fx')).toBeNull();
  });

  it("the day-one plaque's shards stream into the Binder like a hard feat's", async () => {
    const T = summaryTimes(12, 480);
    const root = lobby(dayOneBig, 'shards');
    // Its shards are leaving: the total stands at its full amount, and eleven shards ring it
    expect(root.querySelector('.ach-plaque--summary .ach-plaque-shards')?.textContent).toBe('+480 shards');
    expect(flying()).toBe(11);
    expect(amount()).toBeNull();

    // The first lands 260 + 260 + 620 ms in
    expect(T.firstLand).toBe(1140);
    await advance(T.firstLand - 1);
    expect(flying()).toBe(11);
    expect(glows(root)).toHaveLength(0);
    await advance(1);
    expect(flying()).toBe(10);
    expect(glows(root).map(g => g.ms)).toEqual([SHARD_FX_MS.tileFlash]);

    // The last lands 10 x 65 ms later: one ring (as a hard feat), and the amount rises out of the tile
    expect(T.lastLand).toBe(1790);
    await advance(T.lastLand - T.firstLand - 1);
    expect(amount()).toBeNull();
    await advance(1);
    expect(flying()).toBe(0);
    expect(amount()?.textContent).toBe('+480');
    expect(document.querySelectorAll('.shard-fx .shard-piece--tilering')).toHaveLength(1);
    expect(T.lastLand).toBeLessThan(T.shards);
  });

  it('the day-one plaque cut short: the Binder answers at once with the full amount', async () => {
    lobby(dayOneBig, 'stamp');
    await advance(800); // two lines in
    expect(document.querySelector('.ach-plaque--summary .ach-plaque-shards')?.textContent).toBe('+80 shards');
    act(() => setShown(null));
    expect(flying()).toBe(0);
    expect(amount()?.textContent).toBe('+480');
  });

  it('animations off: the day-one plaque stands still with every line and the full total', () => {
    const root = lobby(dayOne, 'shards', true);
    expect(root.querySelector('.ach-reveal')?.classList.contains('ach-reveal--still')).toBe(true);
    expect(root.querySelectorAll('li.ach-day-line')).toHaveLength(3);
    expect(root.querySelector('.ach-plaque--summary .ach-plaque-shards')?.textContent).toBe('+40 shards');
    expect(document.querySelectorAll('.shard-fx .shard-piece')).toHaveLength(0);
    expect(played).toHaveLength(0);
    expect(amount()?.textContent).toBe('+40');
    act(() => { vi.advanceTimersByTime(summaryTimes(3, 40).still); });
    expect(played).toHaveLength(0);
    expect(root.querySelector('.ach-plaque--summary .ach-plaque-shards')?.textContent).toBe('+40 shards');
    act(() => setShown(null));
    expect(amount()).toBeNull();
  });

  it('animations off: the plaque shows still for 2 s, no shards fly', () => {
    expect(STILL_PLAQUE_MS).toBe(2000);
    const root = lobby(hard, 'shards', true);
    expect(root.querySelector('.ach-reveal')?.classList.contains('ach-reveal--still')).toBe(true);
    expect(root.querySelector('.ach-plaque--hard')?.textContent).toContain('+60 shards');
    // Nothing moves: no pieces, and no animation was started on anything
    expect(document.querySelectorAll('.shard-fx .shard-piece')).toHaveLength(0);
    expect(played).toHaveLength(0);
    // The amount simply stands over the Binder tile while the plaque shows, and goes with it
    expect(amount()?.textContent).toBe('+60');
    act(() => { vi.advanceTimersByTime(STILL_PLAQUE_MS); });
    expect(played).toHaveLength(0);
    act(() => setShown(null));
    expect(amount()).toBeNull();
  });
});
