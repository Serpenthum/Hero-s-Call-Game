import React, { useEffect, useId, useRef, useState } from 'react';
import HeroCard, { type HeroCardData } from '../HeroCard';
import { getAnimSpeed, speedFactor } from '../../battleAnimations';
import { cardMotionOff } from '../../cards/cardMotion';
import type { ChangeView, NewsPage } from '../../lobby/heroNews';
import type { Hero } from '../../types';
import '../../styles/HeroNews.css';

interface HeroNewsPopupProps {
  // From newsPages (lobby/heroNews.ts): new heroes up to three to a screen, then one screen per changed hero
  pages: NewsPage[];
  // "Got it" on the last screen
  onClose: () => void;
}

// The entrance, in ms at normal speed (HeroNews.css has the same numbers; Fast plays them at 0.6):
// the pop-up fades in, the cards land face down, they flip one by one, then the button appears.
export const HERO_NEWS_MS = {
  lead: 630, // the first screen: the pop-up itself fades in before the cards come
  leadNext: 120, // a screen after Next: the cards come at once
  flip: 990, // the first card's face starts to turn up this long after the lead
  flipStep: 450, // each next card flips this much later
  face: 360,
  buttonGap: 180,
  button: 270,
} as const;

/** How long a screen of `cards` cards takes to come in, from the screen showing to its button being there. */
export function heroNewsEntranceMs(cards: number, first: boolean, factor = 1): number {
  const T = HERO_NEWS_MS;
  const lead = first ? T.lead : T.leadNext;
  return (lead + T.flip + (Math.max(1, cards) - 1) * T.flipStep + T.face + T.buttonGap + T.button) * factor;
}

// The card a changed hero had before: today's hero with the old numbers and wording
const oldCard = (change: ChangeView): HeroCardData => ({
  ...change.after,
  name: change.hero,
  HP: change.before.HP,
  Defense: change.before.Defense,
  Accuracy: change.before.Accuracy,
  BasicAttack: change.before.BasicAttack,
  Ability: change.before.Ability,
  Special: change.before.Special,
});

const CardBack: React.FC = () => (
  <div className="hero-news__back" aria-hidden="true">
    <svg className="hero-news__crest" viewBox="0 0 100 100" fill="currentColor">
      <path d="M50 4l40 14v30c0 24-17 40-40 48C27 88 10 72 10 48V18z" fill="none" stroke="currentColor" strokeWidth="4" />
      <path d="M50 14l31 11v23c0 19-13 31-31 38-18-7-31-19-31-38V25z" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.55" />
      <path d="M50 22l3.5 34h-7zM38 56h24v5H38zM47.5 61h5v14h-5zM46 75h8v4h-8z" />
    </svg>
  </div>
);

// One card's place: its glow (new heroes), its back (only while the entrance plays) and its face
const Slot: React.FC<{ index: number; glow?: boolean; old?: boolean; still: boolean; children: React.ReactNode }> = ({ index, glow = false, old = false, still, children }) => (
  <div className={`hero-news__slot${old ? ' hero-news__slot--old' : ''}`} style={{ '--hn-i': index } as React.CSSProperties}>
    {glow && <div className="hero-news__glow" aria-hidden="true" />}
    {!still && <CardBack />}
    <div className="hero-news__face">
      {children}
      {!still && <div className="hero-news__flash" aria-hidden="true" />}
    </div>
  </div>
);

/**
 * The hero news pop-up: "New Heroes" (the new cards, up to three to a screen) and "Hero Changes" (one changed hero
 * to a screen: its whole old card, an arrow, its whole new card with every change marked green for a buff or red
 * for a nerf). One button: Next, and Got it on the last screen; a page count when there is more than one screen.
 * No X and no Back. Each screen's cards land face down and flip one by one, then the button appears; a tap or a
 * key press during that shows the screen at once. Battle animations off, or the system's reduced motion: no
 * motion, everything is there from the start.
 */
const HeroNewsPopup: React.FC<HeroNewsPopupProps> = ({ pages, onClose }) => {
  const titleId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [still] = useState(cardMotionOff);
  const [factor] = useState(() => speedFactor(getAnimSpeed()));
  const [index, setIndex] = useState(0);
  // The screen's entrance is over (or was cut short): everything is shown and the button acts
  const [settled, setSettled] = useState(still);

  const at = Math.min(index, pages.length - 1);
  const page: NewsPage | undefined = pages[at];
  const cards = !page ? 0 : page.kind === 'new' ? page.heroes.length : 2;

  useEffect(() => {
    if (still || cards === 0) return;
    const timer = window.setTimeout(() => setSettled(true), heroNewsEntranceMs(cards, at === 0, factor));
    return () => window.clearTimeout(timer);
  }, [at, cards, still, factor]);

  // The keyboard's focus sits on the button (a new one each screen), and goes back where it was on closing
  useEffect(() => {
    buttonRef.current?.focus({ preventScroll: true });
  }, [at]);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    buttonRef.current?.focus({ preventScroll: true });
    return () => { if (before?.isConnected) before.focus({ preventScroll: true }); };
  }, []);

  if (!page) return null;

  const last = at >= pages.length - 1;
  const next = () => {
    if (last) onClose();
    else {
      setSettled(still); // the next screen comes in with its own entrance
      setIndex(at + 1);
    }
  };
  // During the entrance a tap (or Enter/Space, which a button turns into a click) only finishes the entrance
  const finishEntrance = (event: React.MouseEvent) => {
    if (settled) return;
    event.stopPropagation();
    event.preventDefault();
    setSettled(true);
  };
  // The button is the only control: Tab stays on it
  const keepFocus = (event: React.KeyboardEvent) => {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    buttonRef.current?.focus({ preventScroll: true });
  };

  // New heroes keep one card size on every screen when any screen holds three
  const three = pages.some(p => p.kind === 'new' && p.heroes.length > 2);
  const card = (hero: HeroCardData, extra?: Partial<React.ComponentProps<typeof HeroCard>>) => (
    <HeroCard hero={hero} readable="none" disableHPAnimations eagerArt holo={false} enchanted={false} gilded={false} legacy={null} {...extra} />
  );

  const rootClass = `hero-news${still ? ' hero-news--still' : ''}${settled ? ' hero-news--settled' : ''}`;
  const vars = {
    '--hn-k': factor,
    '--hn-lead': `${at === 0 ? HERO_NEWS_MS.lead : HERO_NEWS_MS.leadNext}ms`,
    '--hn-n': cards,
  } as React.CSSProperties;

  return (
    <div className={rootClass} style={vars} onClickCapture={finishEntrance} onKeyDown={keepFocus}>
      <div className="hero-news__scrim" aria-hidden="true" />
      <div className="hero-news__panel" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="hero-news__head">
          <h2 id={titleId} className="hero-news__title">{page.kind === 'new' ? 'New Heroes' : 'Hero Changes'}</h2>
        </div>

        {page.kind === 'new' ? (
          <div key={at} className={`hero-news__body hero-news__body--new${three ? ' hero-news__body--three' : ''}`}>
            {page.heroes.map((hero: Hero, i) => (
              <Slot key={hero.name} index={i} glow still={still}>{card(hero)}</Slot>
            ))}
          </div>
        ) : (
          <div key={at} className="hero-news__body hero-news__body--change">
            <div className="hero-news__col" style={{ '--hn-i': 0 } as React.CSSProperties}>
              <span className="hero-news__tag hero-news__tag--old">Before</span>
              <Slot index={0} old still={still}>{card(oldCard(page.change))}</Slot>
            </div>
            <svg className="hero-news__arrow" viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="becomes">
              <path d="M8 32h46M38 14l18 18-18 18" />
            </svg>
            <div className="hero-news__col" style={{ '--hn-i': 1 } as React.CSSProperties}>
              <span className="hero-news__tag">Now</span>
              <Slot index={1} still={still}>
                {card(page.change.after, { statMarks: page.change.stats, textLines: [...page.change.ability, ...page.change.special] })}
              </Slot>
            </div>
          </div>
        )}

        <div className="hero-news__foot">
          {pages.length > 1 && <span className="hero-news__count">{at + 1} / {pages.length}</span>}
          <button key={at} ref={buttonRef} type="button" className="ui-btn ui-btn--primary hero-news__btn" onClick={next}>
            {last ? 'Got it' : 'Next'}
            {!last && (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 5l7 7-7 7" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export default HeroNewsPopup;
