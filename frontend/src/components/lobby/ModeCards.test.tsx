import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import ModeCards, { ModeCardSpec } from './ModeCards';

const noop = () => {};
const MODES: ModeCardSpec[] = [
  { mode: 'random', title: 'Random', text: 'Quick battle with random teams.', tag: 'Normal', playLabel: 'Play random', onActivate: noop },
  { mode: 'draft', title: 'Draft', text: 'Ban, then pick your team.', tag: 'Ranked', playLabel: 'Play draft', onActivate: noop },
  { mode: 'survival', title: 'Survival', text: 'Win with each hero once.', tag: 'Ranked', playLabel: 'Enter survival', onActivate: noop },
  { mode: 'gauntlet', title: 'Gauntlet', text: 'Face 13 trials with a roster of six.', tag: 'Ranked', playLabel: 'Enter gauntlet', onActivate: noop },
];

const render = (searchingMode: string | null, searchClock = '0:12') =>
  renderToStaticMarkup(<ModeCards modes={MODES} searchingMode={searchingMode} searchClock={searchClock} onLeaveQueue={noop} />);

// The markup of one card: from its opening tag up to the next card (or the end).
const card = (html: string, mode: string) => {
  const start = html.indexOf(`mode-card--${mode}`);
  expect(start).toBeGreaterThan(-1);
  const next = html.indexOf('class="mode-card mode-card--', start + 1);
  return html.slice(html.lastIndexOf('<', start), next === -1 ? undefined : next);
};

describe('ModeCards', () => {
  it('shows the searching card with its clock and a Leave queue button', () => {
    const html = render('draft');
    const draft = card(html, 'draft');
    expect(draft).toContain('mode-card--searching');
    expect(draft).toContain('Finding an opponent · 0:12');
    expect(draft).toContain('Leave queue');
    expect(draft).not.toContain('Play draft');
  });

  it('leaves the other cards as they were while searching', () => {
    const html = render('draft');
    const random = card(html, 'random');
    expect(random).toContain('Play random');
    expect(random).not.toContain('mode-card--searching');
    expect(random).not.toContain('Leave queue');
  });

  it('shows no Leave queue button when not searching', () => {
    const html = render(null);
    expect(html).not.toContain('Leave queue');
    expect(html).not.toContain('mode-card--searching');
    expect(html).toContain('Play draft');
  });

  it('always marks Random as the main card', () => {
    expect(card(render(null), 'random')).toContain('mode-card--main');
    expect(card(render('random'), 'random')).toContain('mode-card--main');
    expect(card(render('draft'), 'draft')).not.toContain('mode-card--main');
  });

  it('gives each card its icon, tag and button', () => {
    const html = render(null);
    for (const m of ['random', 'draft', 'survival', 'gauntlet']) {
      const c = card(html, m);
      expect(c).toContain('mode-card-icon');
      expect(c).toContain('mode-card-go');
    }
    expect(card(html, 'random')).toContain('Normal');
    expect(card(html, 'gauntlet')).toContain('Ranked');
  });

  // The phone layout is CSS only: it keys on the .mode-cards wrapper (with its data-count), inside the sideways-phone block.
  it('on a phone the mode cards stack in one column', () => {
    for (const count of [1, 2, 3]) {
      const html = renderToStaticMarkup(<ModeCards modes={MODES.slice(0, count)} searchingMode={null} searchClock="0:00" onLeaveQueue={noop} />);
      expect(html.startsWith(`<div class="mode-cards" data-count="${count}">`)).toBe(true);
      expect(html.match(/class="mode-card mode-card--/g)).toHaveLength(count);
    }

    const css = readFileSync(resolve(__dirname, '../../styles/Lobby.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const start = css.indexOf('@media (max-height: 500px) {');
    const phone = css.slice(start, css.indexOf('@media (max-height: 500px) and (max-width: 700px)'));
    expect(start).toBeGreaterThan(-1);
    // One column for every count, beside the featured card; the panel is twice the mode column, which is never under 136px
    expect(phone).toMatch(/\.mode-cards,\s*\.mode-cards\[data-count\]\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\);/);
    expect(phone).not.toMatch(/\.mode-cards[^{]*\{[^}]*grid-template-columns:\s*repeat/);
    expect(phone).toMatch(/\.lobby-main\s*\{[^}]*grid-template-columns:\s*auto minmax\(136px, 1fr\) minmax\(0, 2fr\);/);
  });
});
