// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import AchievementReveal from './AchievementReveal';
import type { Reveal } from '../../types';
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
});
