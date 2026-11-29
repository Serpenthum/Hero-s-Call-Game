import React from 'react';
import type { Hero } from '../../types';
import type { HandEntry } from '../../survival/survivalRules';
import { READ_TEXT_MIN_PX } from '../../draft/draftRules';
import HeroCard from '../HeroCard';
import { NextIcon, PrevIcon } from '../binder/BinderIcons';

interface SurvivalHandProps {
  layout: 'table' | 'focus';
  /** This page's cards */
  cards: HandEntry[];
  page: number;
  pages: number;
  /** Team names in pick order: a picked card shows its team number */
  team: string[];
  /** Big-card layout: the card shown big (outlined when it is not on the team) */
  peek: string | null;
  /** Cards drawn as name and stats only (big-card layout, too narrow for rules text) */
  tiny: boolean;
  /** Cards can be added to a team (a paid run). Without one the big-card layout still shows a tapped card big. */
  canPick: boolean;
  favourites: ReadonlySet<string>;
  onTap(hero: Hero): void;
  onPage(step: -1 | 1): void;
  /** Shown in place of the cards (the heroes could not be loaded) */
  error?: string | null;
}

/** One row of cards, paged with the Binder's side arrows and page dots. */
const SurvivalHand: React.FC<SurvivalHandProps> = ({
  layout, cards, page, pages, team, peek, tiny, canPick, favourites, onTap, onPage, error = null,
}) => (
  <section className="sv-hand" aria-label="Your heroes">
    {pages > 1 && (
      <>
        <button type="button" className="sv-side-arrow sv-side-arrow--prev" aria-label="Previous page" title="Previous page"
          onClick={() => onPage(-1)}><PrevIcon /></button>
        <button type="button" className="sv-side-arrow sv-side-arrow--next" aria-label="Next page" title="Next page"
          onClick={() => onPage(1)}><NextIcon /></button>
      </>
    )}
    {error && <p className="sv-hand-error" role="alert">{error}</p>}
    <div className="sv-hand-row">
      {cards.map(({ hero, used }) => {
        const at = team.indexOf(hero.name);
        const classes = [
          'sv-hcard',
          at >= 0 ? 'sv-hcard--picked' : '',
          used ? 'sv-hcard--used' : '',
          layout === 'focus' && peek === hero.name && at < 0 ? 'sv-hcard--peek' : '',
        ].filter(Boolean).join(' ');
        const selectable = !used && (canPick || layout === 'focus');
        return (
          <div key={hero.name} className={classes} data-name={hero.name}>
            <HeroCard
              hero={hero}
              holo={!!hero.holo}
              favorite={favourites.has(hero.name)}
              isSelectable={selectable}
              isSelected={at >= 0}
              onClick={selectable ? () => onTap(hero) : undefined}
              // The big-card layout's small cards are read by pressing; on a computer the text is on the card
              readable={layout === 'focus' ? 'press' : 'none'}
              tiny={tiny}
              minTextPx={tiny ? undefined : READ_TEXT_MIN_PX}
              disableHPAnimations
            />
            {at >= 0 && <span className="sv-pick-no" aria-hidden="true">{at + 1}</span>}
            {used && <span className="sv-used-stamp">Used</span>}
          </div>
        );
      })}
    </div>
    {pages > 1 && (
      <div className="sv-pager" aria-hidden="true">
        {Array.from({ length: pages }, (_, i) => <i key={i} className={i === page ? 'sv-pager-on' : undefined} />)}
      </div>
    )}
  </section>
);

export default SurvivalHand;
