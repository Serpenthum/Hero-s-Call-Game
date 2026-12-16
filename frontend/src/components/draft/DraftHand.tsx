import React from 'react';
import { Hero } from '../../types';
import { DraftStep, READ_TEXT_MIN_PX } from '../../draft/draftRules';
import HeroCard from '../HeroCard';

export interface DraftHandProps {
  cards: Hero[];
  chosen: string | null;
  step: DraftStep;
  locked: boolean;
  onChoose(name: string): void;
  /** Big-card layout: once locked (sent, waiting on the other player), a tap shows the card big instead. */
  onPeek?(hero: Hero): void;
  /** The big-card layout: the hint tells the player a tap shows the card big. */
  layout?: 'table' | 'focus';
  /** The cards are drawn as tiny cards (name and stats only): there is no rules text to keep readable. */
  tiny?: boolean;
  /** Laid across the hand area (the opponent-away notice). */
  banner?: React.ReactNode;
}

const hint = (step: DraftStep, layout: 'table' | 'focus') => {
  if (layout === 'focus') {
    return step === 0 ? (
      <><b>Ban one.</b> Tap a card to read it.</>
    ) : (
      <><b>Pick one.</b> Tap a card to read it.</>
    );
  }
  return step === 0 ? (
    <><b>Ban one.</b> Your opponent gets this hand next.</>
  ) : (
    <><b>Pick one</b> for your team.</>
  );
};

/** The hint line and the hand you hold. Each card is sized by the table's --draft-card-w. */
const DraftHand: React.FC<DraftHandProps> = ({ cards, chosen, step, locked, onChoose, onPeek, layout = 'table', tiny = false, banner }) => (
  <>
    <p className={`draft-hint${step === 0 ? ' draft-hint--ban' : ''}`}>{hint(step, layout)}</p>
    <div className={`draft-hand${step === 0 ? ' draft-hand--ban' : ''}${locked ? ' draft-hand--locked' : ''}`}>
      {banner}
      {cards.map((hero, i) => {
        const isChosen = chosen === hero.name;
        // Your ban, sent and waiting for the server: stamped and greyed.
        const banned = step === 0 && locked && isChosen;
        const peek = locked && onPeek ? () => onPeek(hero) : undefined;
        return (
          <div
            key={hero.name}
            className={`draft-hand-card${isChosen ? ' draft-hand-card--chosen' : ''}${banned ? ' draft-hand-card--banned' : ''}`}
            data-name={hero.name}
            style={{ '--i': i } as React.CSSProperties}
            // The card slides into this place; a tap on the place itself (the card not there yet) chooses it too.
            onClick={e => {
              if (e.target !== e.currentTarget) return;
              if (!locked) onChoose(hero.name);
              else peek?.();
            }}
          >
            {banned && <span className="draft-stamp" aria-hidden="true">Banned</span>}
            <HeroCard
              hero={hero}
              holo={!!hero.holo}
              isSelectable={!locked}
              isSelected={isChosen}
              onClick={() => onChoose(hero.name)}
              onInspect={peek}
              readable="press"
              // Every card that shows its rules text keeps the 12px floor, in both layouts; only tiny cards
              // (name and stats, no rules text) go without.
              minTextPx={tiny ? undefined : READ_TEXT_MIN_PX}
              disableHPAnimations
            />
          </div>
        );
      })}
    </div>
  </>
);

export default DraftHand;
