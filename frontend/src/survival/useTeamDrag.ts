import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DragFrom, DropOn } from './teamDrag';

// Dragging heroes onto, between and off the Survival team spots, with a mouse or a finger.
// A mouse (or pen) drag starts once the pointer moves 8px. A finger on a team spot drags the same way; a finger on a
// grid card must hold still for HOLD_MS first, so a swipe still scrolls the grid. Team spots carry data-slot="<i>",
// the grid is .sv-grid: the drop is read from what is under the pointer when it is let go.

export const HOLD_MS = 300;
export const MOVE_PX = 8;

export interface TeamDrag {
  /** Spread on the element the hero is dragged by (a grid card, a filled team spot) */
  bind(name: string, from: DragFrom): { onPointerDown(e: React.PointerEvent<HTMLElement>): void };
  /** The hero being dragged, or null */
  dragging: string | null;
  /** A finger is holding this grid card (it lifts on the next move) */
  holding: string | null;
  /** The team spot under the dragged card */
  over: number | null;
  /** The card that follows the pointer (render it anywhere: it is portalled to the page) */
  ghost: React.ReactNode;
}

interface Options {
  /** The table: touch moves are held here while a card is lifted, and the long-press menu is kept off its cards */
  root: React.RefObject<HTMLElement | null>;
  enabled: boolean;
  onMove(name: string, from: DragFrom, to: DropOn): void;
  /** The card drawn under the pointer, at this width */
  ghostCard(name: string, width: number): React.ReactNode;
}

interface Press {
  name: string;
  from: DragFrom;
  id: number;
  x: number;
  y: number;
  width: number;
  held: boolean;
  live: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

const slotAt = (x: number, y: number): HTMLElement | null =>
  (document.elementFromPoint(x, y)?.closest('[data-slot]') as HTMLElement | null) ?? null;

export function dropAt(x: number, y: number): DropOn {
  const under = document.elementFromPoint(x, y);
  const slot = under?.closest('[data-slot]') as HTMLElement | null;
  if (slot) return { kind: 'slot', index: Number(slot.dataset.slot) };
  if (under?.closest('.sv-grid')) return { kind: 'grid' };
  return { kind: 'none' };
}

export function useTeamDrag({ root, enabled, onMove, ghostCard }: Options): TeamDrag {
  const press = useRef<Press | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [holding, setHolding] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [at, setAt] = useState<{ x: number; y: number; width: number } | null>(null);
  const moveRef = useRef(onMove);
  moveRef.current = onMove;
  const detach = useRef<() => void>(() => {});
  // After a drop, the click that may follow it is not a tap: swallowed once, for a moment (removed on unmount too)
  const unEat = useRef<() => void>(() => {});

  const reset = useCallback(() => {
    const p = press.current;
    if (p?.timer) clearTimeout(p.timer);
    press.current = null;
    detach.current();
    detach.current = () => {};
    setDragging(null);
    setHolding(null);
    setOver(null);
    setAt(null);
  }, []);

  // Turned off mid-drag (a result starts playing, the run ends): drop nothing
  useEffect(() => {
    if (!enabled && press.current) reset();
  }, [enabled, reset]);
  useEffect(() => () => {
    reset();
    unEat.current();
  }, [reset]);

  // While a card is held or lifted, a finger's move drags it instead of scrolling; a long press opens no menu; and the
  // browser's own picture drag (Firefox ignores -webkit-user-drag) never starts on the table
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onTouchMove = (e: TouchEvent) => {
      if (press.current?.held) e.preventDefault();
    };
    const onMenu = (e: Event) => {
      if ((e.target as Element | null)?.closest?.('.sv-gcard, .sv-tslot')) e.preventDefault();
    };
    const onDragStart = (e: Event) => e.preventDefault();
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('contextmenu', onMenu);
    el.addEventListener('dragstart', onDragStart);
    return () => {
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('contextmenu', onMenu);
      el.removeEventListener('dragstart', onDragStart);
    };
  }, [root]);

  const bind = useCallback((name: string, from: DragFrom) => ({
    onPointerDown(e: React.PointerEvent<HTMLElement>) {
      if (!enabled || e.button > 0 || press.current) return;
      if ((e.target as Element).closest('.sv-x')) return;
      const width = e.currentTarget.getBoundingClientRect().width;
      const p: Press = {
        name, from, id: e.pointerId, x: e.clientX, y: e.clientY, width,
        held: !(e.pointerType === 'touch' && from.kind === 'grid'), live: false, timer: null,
      };
      if (!p.held) {
        p.timer = setTimeout(() => {
          p.timer = null;
          p.held = true;
          setHolding(name);
          navigator.vibrate?.(12);
        }, HOLD_MS);
      }
      press.current = p;

      const move = (ev: PointerEvent) => {
        const cur = press.current;
        if (!cur || ev.pointerId !== cur.id) return;
        // The mouse button came up where we did not see it (outside the window): drop nothing
        if (ev.pointerType === 'mouse' && ev.buttons === 0) return reset();
        if (!cur.live) {
          if (Math.hypot(ev.clientX - cur.x, ev.clientY - cur.y) < MOVE_PX) return;
          // A finger that moves before the hold is up is scrolling the grid
          if (!cur.held) return reset();
          cur.live = true;
          setHolding(null);
          setDragging(cur.name);
        }
        ev.preventDefault();
        setAt({ x: ev.clientX, y: ev.clientY, width: Math.max(cur.width, 90) });
        const slot = slotAt(ev.clientX, ev.clientY);
        const index = slot ? Number(slot.dataset.slot) : null;
        setOver(index !== null && !(cur.from.kind === 'slot' && cur.from.index === index) ? index : null);
      };
      const up = (ev: PointerEvent) => {
        const cur = press.current;
        if (!cur || ev.pointerId !== cur.id) return;
        const live = cur.live;
        reset();
        if (!live) return; // a tap: the card's own click handles it
        moveRef.current(cur.name, cur.from, dropAt(ev.clientX, ev.clientY));
        // A mouse drop is followed by a click: it is not also a tap on whatever is under it. (A finger drag sends
        // no click, so nothing is swallowed after one.)
        if (ev.pointerType === 'touch') return;
        unEat.current();
        const eat = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault(); };
        const timer = setTimeout(() => unEat.current(), 60);
        unEat.current = () => {
          clearTimeout(timer);
          window.removeEventListener('click', eat, { capture: true });
          unEat.current = () => {};
        };
        window.addEventListener('click', eat, { capture: true, once: true });
      };
      const cancel = (ev: PointerEvent) => {
        if (press.current && ev.pointerId === press.current.id) reset();
      };
      const key = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') reset();
      };
      // The window lost focus mid-drag (alt-tab, a call): the release may never come, so drop nothing
      const lost = () => reset();
      const hidden = () => { if (document.hidden) reset(); };
      window.addEventListener('pointermove', move, { passive: false });
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', cancel);
      window.addEventListener('keydown', key);
      window.addEventListener('blur', lost);
      document.addEventListener('visibilitychange', hidden);
      detach.current = () => {
        window.removeEventListener('blur', lost);
        document.removeEventListener('visibilitychange', hidden);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
        window.removeEventListener('keydown', key);
      };
    },
  }), [enabled, reset]);

  const ghost = dragging && at
    ? createPortal(
      React.createElement('div', {
        className: 'sv-ghost',
        'aria-hidden': true,
        style: {
          left: at.x, top: at.y, width: at.width, height: (at.width * 391) / 260,
          '--hero-card-scale': at.width / 260,
        } as React.CSSProperties,
      }, ghostCard(dragging, at.width)),
      document.body,
    )
    : null;

  return { bind, dragging, holding, over, ghost };
}
