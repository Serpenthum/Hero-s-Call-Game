// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AchievementReveal from './AchievementReveal';
import PlayerPanel from './PlayerPanel';
import type { AchievementStrength, Reveal } from '../../types';
import type { RevealPhase } from '../../lobby/useLobbyReveals';
import { ACHIEVEMENT_MS, PLAQUE_SPLIT_MS, SHARD_FX_MS, SHARD_SOUND_MS, STILL_PLAQUE_MS } from '../../lobby/revealTimings';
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
const summary: Reveal = { id: 4, kind: 'summary', steps: 6, shards: 150, totalsBefore: { shards: 0 } };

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

  it('the day-one summary has its own plaque, with no strength', () => {
    const plaque = show(summary);
    expect(plaque.className).toBe('ach-plaque ach-plaque--summary');
    expect(plaque.textContent).toContain('Past play earned 6 achievement steps');
    expect(plaque.textContent).toContain('+150 shards');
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
