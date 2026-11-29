// The Survival screen, on Draft's rows: top bar (title, run track, Filter, way out), band (team spots, or the prize
// ladder before a run is paid for), one row of big cards, and the foot with the one main button.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Hero } from '../../types';
import type { SurvivalRun } from '../../survival/useSurvivalRun';
import { handList } from '../../survival/survivalRules';
import { useSurvivalLayout } from '../../survival/useSurvivalLayout';
import { useSurvivalHeroes } from '../../survival/useSurvivalHeroes';
import { READABLE_CARD_MIN_WIDTH, READ_TEXT_MIN_PX } from '../../draft/draftRules';
import { NOT_ENOUGH_COINS, NOT_ENOUGH_MS } from '../shop/shopRules';
import { isHolo } from '../../holoSetting';
import HeroCard from '../HeroCard';
import SurvivalTopBar from './SurvivalTopBar';
import SurvivalFilter, { DEFAULT_VIEW, type HandView } from './SurvivalFilter';
import SurvivalBand from './SurvivalBand';
import SurvivalHand from './SurvivalHand';
import SurvivalFoot from './SurvivalFoot';
import '../../styles/SurvivalTable.css';

export interface SurvivalTableUser {
  id: number;
  victory_points: number;
  favorite_heroes?: string[];
  holo_heroes?: string[];
}

export interface SurvivalTableProps {
  user: SurvivalTableUser;
  run: SurvivalRun;
  searching: boolean;
  onFindBattle(team: Hero[]): void;
  onCancelSearch(): void;
  onReturnToLobby(): void;
}

const SurvivalTable: React.FC<SurvivalTableProps> = ({ user, run, searching, onFindBattle, onCancelSearch, onReturnToLobby }) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const sizes = useSurvivalLayout(rootRef);
  const { layout } = sizes;

  // While a battle result waits to play, the table shows the run as it was before it (the result layer plays it
  // forward and calls run.ackResult)
  const shown = run.pending ? run.pending.before : run.state;
  const paid = !!shown?.paid;
  const usedHeroes = shown?.usedHeroes ?? [];

  const { heroes: fetched, failed: heroesFailed } = useSurvivalHeroes(user.id);
  // Holographic owned heroes show holographic; the team sent to the server is the server's own hero objects
  const heroes = useMemo(() => fetched.map(h => (isHolo(user, h.name) ? { ...h, holo: true } : h)), [fetched, user]);
  const favourites = useMemo(() => new Set(user.favorite_heroes ?? []), [user.favorite_heroes]);

  const [view, setView] = useState<HandView>(DEFAULT_VIEW);
  const entries = useMemo(
    () => handList(heroes, { ...view, usedHeroes, favourites: [...favourites] }),
    [heroes, view, usedHeroes, favourites],
  );

  // The team, in pick order (names). It stays picked after a loss or a tie; a new or ended run starts it empty.
  const [team, setTeam] = useState<string[]>([]);
  const runKey = paid ? `run-${shown?.run}` : 'none';
  const [teamRun, setTeamRun] = useState(runKey);
  if (teamRun !== runKey) {
    setTeamRun(runKey);
    setTeam([]);
  }
  const teamHeroes = team.map(n => heroes.find(h => h.name === n)).filter((h): h is Hero => !!h);

  // Big-card layout: the card tapped last shows big
  const [peek, setPeek] = useState<string | null>(null);

  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(entries.length / sizes.per));
  const shownPage = Math.min(page, pages - 1);
  const pageCards = entries.slice(shownPage * sizes.per, shownPage * sizes.per + sizes.per);
  const changeView = (v: HandView) => {
    setView(v);
    setPage(0);
  };

  const [short, setShort] = useState(false);
  useEffect(() => {
    if (!short) return;
    const t = setTimeout(() => setShort(false), NOT_ENOUGH_MS);
    return () => clearTimeout(t);
  }, [short]);

  // Swapping a hero while searching cancels the search (the queued team is no longer this one)
  const changeTeam = (next: (t: string[]) => string[]) => {
    if (searching) onCancelSearch();
    setTeam(next);
  };
  const tap = (hero: Hero) => {
    setPeek(hero.name);
    if (!paid || usedHeroes.includes(hero.name)) return;
    const name = hero.name;
    if (team.includes(name)) changeTeam(t => t.filter(n => n !== name));
    else if (team.length < 3) changeTeam(t => (t.includes(name) || t.length >= 3 ? t : [...t, name]));
  };
  const remove = (name: string) => {
    if (peek === name) setPeek(null);
    changeTeam(t => t.filter(n => n !== name));
  };

  const find = () => {
    const picked = team.map(n => fetched.find(h => h.name === n)).filter((h): h is Hero => !!h);
    if (picked.length === 3) onFindBattle(picked);
  };
  const abandon = () => {
    if (searching) onCancelSearch();
    run.abandon();
  };

  const used = usedHeroes.length;
  const left = heroes.filter(h => !h.disabled && !usedHeroes.includes(h.name)).length;
  const tiny = layout === 'focus' && sizes.handCard < READABLE_CARD_MIN_WIDTH;

  // Nothing tapped yet: the first card of the page shows big, so the left side is never an empty box
  const bigName = peek ?? team[team.length - 1] ?? pageCards[0]?.hero.name ?? null;
  const bigHero = bigName ? heroes.find(h => h.name === bigName) ?? null : null;

  const style = {
    '--sv-card-w': `${sizes.handCard}px`,
    '--sv-card-scale': sizes.handCard / 260,
    '--sv-slot-w': `${sizes.slot}px`,
    '--sv-slot-scale': sizes.slot / 260,
    '--sv-big-w': `${sizes.bigCard}px`,
    '--sv-big-scale': sizes.bigCard / 260,
  } as React.CSSProperties;

  const bar = (
    <SurvivalTopBar
      layout={layout}
      wins={shown?.wins ?? 0}
      losses={shown?.losses ?? 0}
      filter={<SurvivalFilter view={view} onChange={changeView} labelled={layout === 'table'} />}
      onLeave={onReturnToLobby}
    />
  );
  const band = (
    <SurvivalBand layout={layout} loading={!shown} paid={paid} team={teamHeroes} favourites={favourites} left={left} used={used} onRemove={remove} />
  );
  const hand = (
    <SurvivalHand
      layout={layout}
      cards={pageCards}
      page={shownPage}
      pages={pages}
      team={team}
      peek={peek}
      tiny={tiny}
      canPick={paid}
      error={heroesFailed ? 'Could not load your heroes.' : null}
      favourites={favourites}
      onTap={tap}
      onPage={step => setPage((shownPage + step + pages) % pages)}
    />
  );

  return (
    <div
      ref={rootRef}
      className={`sv sv--${layout}${searching ? ' sv--searching' : ''}`}
      style={style}
    >
      {bar}
      {layout === 'table' ? (
        <>
          {band}
          {hand}
        </>
      ) : (
        <div className="sv-mid">
          <aside className="sv-big" aria-live="polite">
            {bigHero ? (
              <div className="sv-big-card" key={bigHero.name} data-name={bigHero.name}>
                <HeroCard hero={bigHero} holo={!!bigHero.holo} favorite={favourites.has(bigHero.name)} readable="none"
                  minTextPx={READ_TEXT_MIN_PX} disableHPAnimations />
              </div>
            ) : (
              <p className="sv-big-empty">Tap a card to read it here</p>
            )}
          </aside>
          <div className="sv-right">
            {band}
            {hand}
          </div>
        </div>
      )}
      <SurvivalFoot
        layout={layout}
        mode={!shown ? 'loading' : paid ? 'run' : 'start'}
        coins={user.victory_points ?? 0}
        picked={teamHeroes.length}
        searching={searching}
        note={short ? NOT_ENOUGH_COINS : run.startError}
        onStart={run.start}
        onShort={() => setShort(true)}
        onFind={find}
        onCancel={onCancelSearch}
        onAbandon={abandon}
      />
      {/* The result of a battle (run.pending) plays above the table here, then calls run.ackResult */}
    </div>
  );
};

export default SurvivalTable;
