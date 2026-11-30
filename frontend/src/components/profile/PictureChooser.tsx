import React, { useLayoutEffect, useRef, useState } from 'react';
import GameWindow from '../ui/GameWindow';
import { PagerArrows, PagerDots } from '../ui/Pager';
import { Hero } from '../../types';
import { chooserGrid, heroPicture, pictureChoices, startPage } from '../../profile/profileRules';

interface PictureChooserProps {
  heroes: Hero[];
  // Names of the heroes the player owns
  owned: string[];
  // The picture in use now
  current: string;
  // Saves the picture; true when it was saved (the profile then closes this window)
  onPick(name: string): Promise<boolean>;
  onClose(): void;
}

// One picture with its name under it, and the room between pictures. These match ProfileModal.css (.pic-*):
// label = the gap under the square plus one line of the name.
const COMPUTER_CELL = { pic: 92, label: 23, gapX: 12, gapY: 14 };
const PHONE_CELL = { pic: 56, label: 17, gapX: 8, gapY: 8 };
const PHONE = '(max-height: 500px)';

const TickIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3 8.5l3.2 3.2L13 5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
  </svg>
);

// The window where a player picks a profile picture, drawn over the profile. Only heroes the player owns, in
// name order. The pictures keep their size: heroes that do not fit go to further pages, turned with the side
// arrows, and the page holding the current picture opens first.
const PictureChooser: React.FC<PictureChooserProps> = ({ heroes, owned, current, onPick, onClose }) => {
  const gridRef = useRef<HTMLDivElement>(null);
  const [grid, setGrid] = useState<{ cols: number; rows: number; perPage: number } | null>(null);
  // The page the player turned to; until then the page holding the current picture shows
  const [turnedTo, setTurnedTo] = useState<number | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  // How many pictures fit: measured from the grid's box, again whenever the window changes size
  useLayoutEffect(() => {
    const box = gridRef.current;
    if (!box) return;
    const phone = window.matchMedia(PHONE);
    const measure = () => {
      // The box's own size, not its size on screen (a scaled parent must not change the count)
      const width = box.clientWidth;
      const height = box.clientHeight;
      if (width <= 0 || height <= 0) return;
      const next = chooserGrid(width, height, phone.matches ? PHONE_CELL : COMPUTER_CELL);
      setGrid(was => (was && was.cols === next.cols && was.rows === next.rows ? was : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    phone.addEventListener('change', measure);
    return () => {
      observer.disconnect();
      phone.removeEventListener('change', measure);
    };
  }, []);

  const choices = pictureChoices(heroes, owned, current);
  const perPage = grid?.perPage ?? 1;
  const pages = grid ? Math.max(1, Math.ceil(choices.length / perPage)) : 1;
  const page = Math.max(0, Math.min(pages - 1, turnedTo ?? startPage(choices, current, perPage)));
  const shown = grid ? choices.slice(page * perPage, (page + 1) * perPage) : [];

  const pick = async (name: string) => {
    if (saving) return;
    setSaving(name);
    try {
      await onPick(name);
    } finally {
      setSaving(null);
    }
  };

  return (
    <GameWindow title="Choose your picture" onClose={onClose} className="picture-window">
      <div className="pic-stage">
        <div className="pic-grid" ref={gridRef} style={{ ['--pic-cols' as string]: grid?.cols ?? 1 }}>
          {shown.map(hero => {
            const isCurrent = hero.name === current;
            return (
              <button
                type="button"
                key={hero.name}
                className={`pic-choice${isCurrent ? ' pic-choice--current' : ''}${saving === hero.name ? ' pic-choice--saving' : ''}`}
                aria-pressed={isCurrent}
                onClick={() => pick(hero.name)}
              >
                <span className="pic-square">
                  <img
                    src={heroPicture(hero.name)}
                    alt=""
                    decoding="async"
                    onError={e => { e.currentTarget.style.visibility = 'hidden'; }}
                  />
                  {isCurrent && <span className="pic-tick"><TickIcon /></span>}
                </span>
                <span className="pic-name">{hero.name}</span>
              </button>
            );
          })}
        </div>
        <PagerArrows page={page} pages={pages} onTurn={setTurnedTo} />
      </div>
      {/* The dots' room is always kept, so the grid's box is the same size with one page or several */}
      <div className="pic-dots-room"><PagerDots page={page} pages={pages} /></div>
      <p className="pic-foot">Tap a hero you own. New heroes show up here when you get them.</p>
    </GameWindow>
  );
};

export default PictureChooser;
