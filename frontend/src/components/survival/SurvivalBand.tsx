import React from 'react';
import type { Hero } from '../../types';
import HeroCard from '../HeroCard';
import Coin from '../Coin';
import { CupIcon } from './SurvivalTopBar';
import { ENTRY, MAX_WINS, PACKS, PRIZE } from '../../survival/survivalRules';
import type { TeamDrag } from '../../survival/useTeamDrag';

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
  /** A battle result playing on the band (SurvivalResult's steps, as the table reads them) */
  fx?: BandFx | null;
  /** In a run: Abandon, under the counts on the left */
  abandon?: React.ReactNode;
  /** In a run: the main button, on the right */
  act?: React.ReactNode;
  /** Team spots take dropped heroes and can be dragged (not while a result plays) */
  drag?: TeamDrag | null;
}

export interface BandFx {
  /** Win: the team cards are stamped "Used" and grey, one after another */
  spent: boolean;
  /** Win: where each stamped card flies to (px from its spot, to the "used" count); null until it flies */
  fly: { x: number; y: number }[] | null;
  /** Loss: the team glows, it stays picked */
  kept: boolean;
  /** Win: the counts have just changed */
  bump: boolean;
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

/**
 * The band: before a run, the prize ladder; in a run, heroes left and used with Abandon on the left, the three team
 * spots in the middle, the main button on the right. A spot takes a hero dropped on it; a filled spot can be dragged
 * onto another (they swap) or back to the grid (it comes off), or tapped to take it off.
 */
const SurvivalBand: React.FC<SurvivalBandProps> = ({
  layout, loading = false, paid, team, favourites, left, used, onRemove, fx = null, abandon = null, act = null, drag = null,
}) => {
  if (loading) return <section className="sv-band sv-band--loading" aria-busy="true" />;
  if (!paid) return <section className="sv-band sv-band--ladder"><Ladder /></section>;
  const table = layout === 'table';
  // While a result plays the spots belong to its animation: nothing drops on them or drags them
  const live = !fx && drag ? drag : null;
  // The spot that glows is the one the hero will land in: the team has no gaps, so a drop on an empty spot fills the
  // next free one (a team hero dropped there goes last)
  const fromTeam = !!live?.dragging && team.some(h => h.name === live.dragging);
  const target = live?.over == null ? null
    : live.over < team.length ? live.over : fromTeam ? team.length - 1 : team.length;
  const overClass = (i: number) => (target === i && !(fromTeam && team[i]?.name === live?.dragging) ? ' sv-tslot--over' : '');
  return (
    <section className="sv-band" aria-label="Your team">
      <div className="sv-band-side">
        <span className="sv-band-counts">
          <span><b className={`sv-n-left${fx?.bump ? ' sv-count-bump' : ''}`}>{left}</b> {table ? 'heroes left' : 'left'}</span>
          <span><b className={`sv-n-used${fx?.bump ? ' sv-count-bump' : ''}`}>{used}</b> {table ? 'used this run' : 'used'}</span>
        </span>
        {abandon}
      </div>
      <div className={`sv-team${fx?.kept ? ' sv-team--kept' : ''}`}>
        {[0, 1, 2].map(i => {
          const hero = team[i];
          if (!hero) {
            return (
              <div key={`empty-${i}`} data-slot={i}
                className={`sv-tslot sv-tslot--empty${i === team.length ? ' sv-tslot--next' : ''}${overClass(i)}`}>
                <b>{i + 1}</b>
              </div>
            );
          }
          const card = <HeroCard hero={hero} holo={!!hero.holo} favorite={favourites.has(hero.name)} tiny readable="none" disableHPAnimations />;
          if (fx?.spent) {
            // Stamped "Used": no longer a button. The stamps land 170 ms apart and the flights leave 90 ms apart.
            const to = fx.fly?.[i];
            const style = {
              '--sv-i': i,
              ...(to ? { transform: `translate(${to.x}px, ${to.y}px) scale(0.2)`, transitionDelay: `${i * 90}ms` } : null),
            } as React.CSSProperties;
            return (
              <div key={hero.name} className={`sv-tslot sv-tslot--spent${to ? ' sv-tslot--fly' : ''}`} data-name={hero.name} style={style}>
                {card}
                <span className="sv-x sv-x--gone" aria-hidden="true"><XIcon /></span>
                <span className="sv-tslot-stamp">Used</span>
              </div>
            );
          }
          const dragging = live?.dragging === hero.name ? ' sv-tslot--dragging' : '';
          return (
            <div key={hero.name} className={`sv-tslot${overClass(i)}${dragging}`} data-name={hero.name} data-slot={i}
              role="button" tabIndex={0}
              aria-label={`Take ${hero.name} off the team`}
              {...(live ? live.bind(hero.name, { kind: 'slot', index: i }) : {})}
              onClick={() => onRemove(hero.name)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRemove(hero.name); } }}>
              {card}
              <span className="sv-x" aria-hidden="true"><XIcon /></span>
            </div>
          );
        })}
      </div>
      <div className="sv-band-side sv-band-side--right">{act}</div>
    </section>
  );
};

export default SurvivalBand;
