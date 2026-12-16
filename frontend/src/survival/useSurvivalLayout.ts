import React, { useLayoutEffect, useState } from 'react';
import { chooseLayout } from '../draft/draftRules';

// Sizes for the Survival table. The layout is Draft's rule (chooseLayout): on a computer ('table') the hero grid shows
// full cards; on a phone ('focus') the big card runs the full height on the left and the grid shows tiny cards beside
// it. The grid scrolls, so only its card width and column count are worked out here. SurvivalTable.css uses the same
// numbers.

export interface SurvivalLayout {
  layout: 'table' | 'focus';
  gridCard: number; // grid card width, px
  cols: number; // grid columns
  slot: number; // team spot width, px
  bigCard: number; // big card width (focus only), px
}

const FACE = 391 / 260; // card height over width
export const SURVIVAL_CHROME = {
  table: { slot: 92, gridPad: 14, gridGap: 14, scrollbar: 10 },
  focus: { bigPad: 16, gridPad: 10, gridGap: 8, scrollbar: 6 },
} as const;

const MAX_CARD = 260;
// The narrowest full card the computer grid uses (its rules text keeps 12px: HeroCard minTextPx); six fit at 1280
export const GRID_CARD_MIN = 190;

const columns = (width: number, min: number, gap: number) => Math.max(1, Math.floor((width + gap) / (min + gap)));

export function computeSurvivalLayout(w: number, h: number): SurvivalLayout {
  if (!(w > 0) || !(h > 0)) return computeSurvivalLayout(1280, 720);
  const layout = chooseLayout(w, h);
  if (layout === 'table') {
    const c = SURVIVAL_CHROME.table;
    const inner = w - 2 * c.gridPad - c.scrollbar;
    const cols = columns(inner, GRID_CARD_MIN, c.gridGap);
    const gridCard = Math.min(MAX_CARD, Math.floor((inner - (cols - 1) * c.gridGap) / cols));
    return { layout, gridCard, cols, slot: c.slot, bigCard: 0 };
  }
  const c = SURVIVAL_CHROME.focus;
  // As on Draft: the big card runs the full height on the left
  const bigCard = Math.max(120, Math.floor(Math.min((h - c.bigPad) / FACE, w * 0.4)));
  // Team spots: about an eighth of the height (42px at 360 high, 46px at 390)
  const slot = Math.max(30, Math.min(56, Math.round(h * 0.118)));
  // Tiny cards: about a fifth of the height (86px wide at 390 high)
  const tiny = Math.max(70, Math.min(110, Math.round(h * 0.22)));
  const inner = w - bigCard - c.bigPad - 2 * c.gridPad - c.scrollbar;
  const cols = columns(inner, tiny, c.gridGap);
  return { layout, gridCard: tiny, cols, slot, bigCard };
}

/** Measures the Survival table and sizes everything on it (the 1280x720 sizes until it is measured). */
export function useSurvivalLayout(root: React.RefObject<HTMLElement>): SurvivalLayout {
  const [m, setM] = useState<{ w: number; h: number } | null>(null);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const next = { w: Math.round(r.width), h: Math.round(r.height) };
      setM(prev => (prev && prev.w === next.w && prev.h === next.h ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [root]);

  return computeSurvivalLayout(m?.w ?? 0, m?.h ?? 0);
}
