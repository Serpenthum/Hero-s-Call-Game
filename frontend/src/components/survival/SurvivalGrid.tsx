import React from 'react';
import type { Hero } from '../../types';
import type { HandEntry } from '../../survival/survivalRules';
import type { TeamDrag } from '../../survival/useTeamDrag';
import { READ_TEXT_MIN_PX } from '../../draft/draftRules';
import HeroCard from '../HeroCard';

interface SurvivalGridProps {
  layout: 'table' | 'focus';
  cards: HandEntry[];
  /** Team names in battle order: a card on the team shows its spot number */
  team: string[];
  /** Big-card layout: the card shown big on the left (outlined when it is not on the team) */
  peek: string | null;
  /** Cards can be added to a team (a paid run). Without one the big-card layout still shows a tapped card big. */
  canPick: boolean;
  favourites: ReadonlySet<string>;
  onTap(hero: Hero): void;
  drag: TeamDrag;
  /** Shown in place of the cards (the heroes could not be loaded) */
  error?: string | null;
}

/**
 * Every hero, in a grid that scrolls: full cards on a computer, tiny cards (gems and name) beside the big card on a
 * phone. A tap adds a hero or takes it off; a drag puts it on a team spot (useTeamDrag).
 */
const SurvivalGrid: React.FC<SurvivalGridProps> = ({ layout, cards, team, peek, canPick, favourites, onTap, drag, error = null }) => {
  const tiny = layout === 'focus';
  return (
    <section className="sv-grid" aria-label="Your heroes">
      {error && <p className="sv-hand-error" role="alert">{error}</p>}
      {cards.map(({ hero, used }) => {
        const at = team.indexOf(hero.name);
        const classes = [
          'sv-gcard',
          at >= 0 ? 'sv-gcard--picked' : '',
          used ? 'sv-gcard--used' : '',
          tiny && peek === hero.name && at < 0 ? 'sv-gcard--peek' : '',
          drag.dragging === hero.name ? 'sv-gcard--dragging' : '',
          drag.holding === hero.name ? 'sv-gcard--holding' : '',
        ].filter(Boolean).join(' ');
        // A used hero can still be shown big on a phone; it is never picked or dragged
        const selectable = used ? tiny : canPick || tiny;
        const dragProps = canPick && !used ? drag.bind(hero.name, { kind: 'grid' }) : {};
        return (
          <div key={hero.name} className={classes} data-name={hero.name} {...dragProps}>
            <HeroCard
              hero={hero}
              holo={!!hero.holo}
              favorite={favourites.has(hero.name)}
              isSelectable={selectable}
              isSelected={at >= 0}
              onClick={selectable ? () => onTap(hero) : undefined}
              readable="none"
              tiny={tiny}
              minTextPx={tiny ? undefined : READ_TEXT_MIN_PX}
              disableHPAnimations
            />
            {at >= 0 && <span className="sv-pick-no" aria-hidden="true">{at + 1}</span>}
            {used && <span className="sv-used-band">Used</span>}
          </div>
        );
      })}
    </section>
  );
};

export default SurvivalGrid;
