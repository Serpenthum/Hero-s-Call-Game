import React from 'react';
import type { Hero } from '../../types';
import HeroCard from '../HeroCard';
import Coin from '../Coin';
import { CupIcon } from './SurvivalTopBar';
import { ENTRY, MAX_WINS, PACKS, PRIZE } from '../../survival/survivalRules';

interface SurvivalBandProps {
  layout: 'table' | 'focus';
  /** The run is not known yet: an empty band, so neither the ladder nor the team flashes up */
  loading?: boolean;
  /** No paid run: the band shows the prize ladder instead of the team */
  paid: boolean;
  team: Hero[];
  favourites: ReadonlySet<string>;
  left: number;
  used: number;
  onRemove(name: string): void;
}

const XIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M6 6 L18 18 M18 6 L6 18" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" />
  </svg>
);

// The special pack shows with the holographic pack picture (a stand-in until it has its own art)
const Pack = () => <img className="sv-pack" src="/pack1.png" alt="Special pack" draggable={false} />;

const Ladder: React.FC = () => (
  <div className="sv-ladder-wrap">
    <div className="sv-ladder-head">
      <span className="sv-band-head">Prize by wins</span>
      <span className="sv-ladder-line">Win 7 before you lose 3. You get back your {ENTRY} coins at 3 wins.</span>
    </div>
    <ol className="sv-ladder" aria-label="Prize by wins">
      {Array.from({ length: MAX_WINS + 1 }, (_, w) => (
        <li key={w} className={`sv-lad${PRIZE[w] === ENTRY ? ' sv-lad--even' : ''}${PACKS[w] ? ' sv-lad--big' : ''}`}>
          <span className="sv-lad-w" aria-label={`${w} ${w === 1 ? 'win' : 'wins'}`}>{w === MAX_WINS ? <CupIcon /> : w}</span>
          <b><Coin />{PRIZE[w]}</b>
          {PACKS[w] ? <span className="sv-lad-packs">{Array.from({ length: PACKS[w] }, (_, i) => <Pack key={i} />)}</span> : null}
        </li>
      ))}
    </ol>
  </div>
);

/** The band: before a run, the prize ladder; in a run, the three team spots with heroes left and used. */
const SurvivalBand: React.FC<SurvivalBandProps> = ({ layout, loading = false, paid, team, favourites, left, used, onRemove }) => {
  if (loading) return <section className="sv-band sv-band--loading" aria-busy="true" />;
  if (!paid) return <section className="sv-band sv-band--ladder"><Ladder /></section>;
  const table = layout === 'table';
  return (
    <section className="sv-band" aria-label="Your team">
      {table && (
        <div className="sv-band-side">
          <span className="sv-band-head">Your team</span>
          <span>Tap a card to add it</span>
        </div>
      )}
      <div className="sv-team">
        {[0, 1, 2].map(i => {
          const hero = team[i];
          if (!hero) {
            return (
              <div key={`empty-${i}`} className={`sv-tslot sv-tslot--empty${i === team.length ? ' sv-tslot--next' : ''}`}>
                <b>{i + 1}</b>
              </div>
            );
          }
          return (
            <div key={hero.name} className="sv-tslot" data-name={hero.name} role="button" tabIndex={0}
              aria-label={`Take ${hero.name} off the team`}
              onClick={() => onRemove(hero.name)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRemove(hero.name); } }}>
              <HeroCard hero={hero} holo={!!hero.holo} favorite={favourites.has(hero.name)} tiny readable="none" disableHPAnimations />
              <span className="sv-x" aria-hidden="true"><XIcon /></span>
            </div>
          );
        })}
      </div>
      <div className="sv-band-side sv-band-side--right">
        <span><b className="sv-n-left">{left}</b> {table ? 'heroes left' : 'left'}</span>
        <span><b className="sv-n-used">{used}</b> {table ? 'used this run' : 'used'}</span>
      </div>
    </section>
  );
};

export default SurvivalBand;
