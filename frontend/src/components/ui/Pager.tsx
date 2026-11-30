import React, { useLayoutEffect, useRef } from 'react';
import { NextIcon, PrevIcon } from '../binder/BinderIcons';
import '../../styles/Pager.css';

interface PagerProps {
  // The page shown, from 0
  page: number;
  pages: number;
}

// The side arrows of anything that turns pages: two round brass buttons, one at each side of the nearest
// positioned box (give that box `position: relative` and leave room for them at its sides). Nothing is drawn
// for a single page. The arrow that has nowhere to go stays in place, faded.
// A screen reader hears "Page 2 of 3" after each turn; those words are not drawn.
export const PagerArrows: React.FC<PagerProps & { onTurn(page: number): void }> = ({ page, pages, onTurn }) => {
  const prevRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  // The arrow that takes the keyboard's focus once the turn is drawn
  const focusAfterTurn = useRef<'prev' | 'next' | null>(null);

  // A turn to the first or last page switches off the arrow that was pressed. A switched-off button cannot
  // hold the keyboard's focus, so the focus moves to the other arrow instead of dropping to the page behind.
  // (The other arrow may itself be switched off until the turn is drawn, so the move waits for that.)
  useLayoutEffect(() => {
    const to = focusAfterTurn.current;
    focusAfterTurn.current = null;
    if (to) (to === 'prev' ? prevRef : nextRef).current?.focus({ preventScroll: true });
  }, [page]);

  if (pages <= 1) return null;

  const turn = (to: number, pressed: 'prev' | 'next') => {
    const button = (pressed === 'prev' ? prevRef : nextRef).current;
    const atEnd = to <= 0 || to >= pages - 1;
    if (atEnd && button && document.activeElement === button) focusAfterTurn.current = pressed === 'prev' ? 'next' : 'prev';
    onTurn(to);
  };

  return (
    <>
      <button
        ref={prevRef}
        type="button"
        className="pg-arrow pg-arrow--prev"
        aria-label="Previous page"
        disabled={page <= 0}
        onClick={() => turn(page - 1, 'prev')}
      >
        <PrevIcon />
      </button>
      <button
        ref={nextRef}
        type="button"
        className="pg-arrow pg-arrow--next"
        aria-label="Next page"
        disabled={page >= pages - 1}
        onClick={() => turn(page + 1, 'next')}
      >
        <NextIcon />
      </button>
      <span className="pg-status" role="status">Page {page + 1} of {pages}</span>
    </>
  );
};

// One dot per page, the shown page's dot bright. Nothing is drawn for a single page.
export const PagerDots: React.FC<PagerProps> = ({ page, pages }) => {
  if (pages <= 1) return null;
  return (
    <div className="pg-dots" aria-hidden="true">
      {Array.from({ length: pages }, (_, i) => <i key={i} className={i === page ? 'pg-dot-on' : undefined} />)}
    </div>
  );
};
