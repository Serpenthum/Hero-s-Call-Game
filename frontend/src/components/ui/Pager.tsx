import React from 'react';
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
export const PagerArrows: React.FC<PagerProps & { onTurn(page: number): void }> = ({ page, pages, onTurn }) => {
  if (pages <= 1) return null;
  return (
    <>
      <button
        type="button"
        className="pg-arrow pg-arrow--prev"
        aria-label="Previous page"
        disabled={page <= 0}
        onClick={() => onTurn(page - 1)}
      >
        <PrevIcon />
      </button>
      <button
        type="button"
        className="pg-arrow pg-arrow--next"
        aria-label="Next page"
        disabled={page >= pages - 1}
        onClick={() => onTurn(page + 1)}
      >
        <NextIcon />
      </button>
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
