import React, { useLayoutEffect, useState } from 'react';
import { chooseLayout } from '../draft/draftRules';

// Sizes for the Survival table. The layout is Draft's rule (chooseLayout: five readable cards across, or the big-card
// layout); the sizes inside it are Survival's own chrome, from the approved mockup (1280x720, 844x390, 640x360).
// SurvivalTable.css uses the same numbers.

export interface SurvivalLayout {
  layout: 'table' | 'focus';
  per: number; // hand cards per page
  handCard: number; // hand card width, px
  slot: number; // team spot width, px
  bigCard: number; // big card width (focus only), px
}

const FACE = 391 / 260; // card height over width
export const SURVIVAL_CHROME = {
  table: { bar: 56, foot: 76, bandPad: 10, gap: 16, arrow: 52, arrowIn: 18, slot: 92, pager: 18 },
  focus: { bar: 44, foot: 54, bandPad: 8, gap: 10, arrow: 34, arrowIn: 4, pager: 18, bigPad: 16 },
} as const;

const MAX_CARD = 260;
const MIN_CARD = 60;
// Big-card layout: the most cards a page (up to five) whose width still fills this share of the hand's height
const FOCUS_FILL = 0.9;

export function computeSurvivalLayout(w: number, h: number): SurvivalLayout {
  if (!(w > 0) || !(h > 0)) return computeSurvivalLayout(1280, 720);
  const layout = chooseLayout(w, h);
  if (layout === 'table') {
    const c = SURVIVAL_CHROME.table;
    const band = Math.ceil(c.slot * FACE) + 2 * c.bandPad + 1;
    const handH = h - c.bar - band - c.foot - c.pager - 24;
    const handW = w - 2 * (c.arrowIn + c.arrow + 8);
    const handCard = Math.max(MIN_CARD, Math.min(MAX_CARD, Math.floor(Math.min((handW - 4 * c.gap) / 5, handH / FACE))));
    return { layout, per: 5, handCard, slot: c.slot, bigCard: 0 };
  }
  const c = SURVIVAL_CHROME.focus;
  // As on Draft: the big card runs the full height on the left; the bar and the foot sit on the right only
  const bigCard = Math.max(120, Math.floor(Math.min((h - c.bigPad) / FACE, w * 0.4)));
  const right = w - bigCard - c.bigPad;
  // Team spots: about an eighth of the height (42px at 360 high, 46px at 390)
  const slot = Math.max(30, Math.min(56, Math.round(h * 0.118)));
  const handH = h - c.bar - c.foot - (Math.ceil(slot * FACE) + 2 * c.bandPad) - c.pager - 10;
  const handW = right - 2 * (c.arrowIn + c.arrow / 2);
  const fit = (n: number) => Math.floor(Math.min((handW - (n - 1) * c.gap) / n, handH / FACE));
  const tallest = Math.floor(handH / FACE);
  let per = 5;
  while (per > 1 && fit(per) < FOCUS_FILL * tallest) per--;
  const handCard = Math.max(MIN_CARD, Math.min(MAX_CARD, fit(per)));
  return { layout, per, handCard, slot, bigCard };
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
