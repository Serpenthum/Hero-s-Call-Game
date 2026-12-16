// The Survival screen, on Draft's rows: top bar (title, run track, Filter, way out), band (team spots, or the prize
// ladder before a run is paid for), one row of big cards, and the foot with the one main button.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Hero } from '../../types';
import type { SurvivalResult as BattleResult, SurvivalRun } from '../../survival/useSurvivalRun';
import { handList } from '../../survival/survivalRules';
import { useSurvivalLayout } from '../../survival/useSurvivalLayout';
import { useSurvivalHeroes } from '../../survival/useSurvivalHeroes';
import { READABLE_CARD_MIN_WIDTH, READ_TEXT_MIN_PX } from '../../draft/draftRules';
import { NOT_ENOUGH_COINS, NOT_ENOUGH_MS } from '../shop/shopRules';
import { cardMotionOff } from '../../cards/cardMotion';
import HeroCard from '../HeroCard';
import SurvivalTopBar from './SurvivalTopBar';
import SurvivalFilter, { DEFAULT_VIEW, type HandView } from './SurvivalFilter';
import SurvivalBand from './SurvivalBand';
import SurvivalHand from './SurvivalHand';
import SurvivalFoot from './SurvivalFoot';
import SurvivalResult, { stepReached, type ResultStep } from './SurvivalResult';
import { AbandonPopup, RunEndPopup, SurvivalPrizePacks } from './SurvivalPopups';
import '../../styles/SurvivalTable.css';
import { type LooksAccount, withLooks } from '../../cards/looks';

export interface SurvivalTableUser extends LooksAccount {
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
  /** Special packs were just opened here: the player (holographics, heroes, shards) should be fetched again */
  onPacksOpened?(): void;
  /** The team (names) the player just fought with: picked again on arrival after a loss or a tie, never after a win */
  initialTeam?: string[];
}

const SurvivalTable: React.FC<SurvivalTableProps> = ({
  user, run, searching, onFindBattle, onCancelSearch, onReturnToLobby, onPacksOpened, initialTeam,
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const sizes = useSurvivalLayout(rootRef);
  const { layout } = sizes;

  // While a battle result waits to play, the table shows the run as it was before it; SurvivalResult plays it
  // forward step by step (the mark, the Used stamps, the flight, the counts), and at its end the table takes the
  // run as it is now (run.ackResult)
  const pending = run.pending;
  // With animations off nothing plays: the table shows the run as it is now, under a banner that stands still
  const playing = pending && !cardMotionOff() ? pending : null;
  const shown = playing ? playing.before : run.state;
  const paid = !!shown?.paid;
  const usedHeroes = shown?.usedHeroes ?? [];
  const [play, setPlay] = useState<{ result: BattleResult; step: ResultStep } | null>(null);
  const step = playing && play?.result === playing ? play.step : null;
  const won = playing?.type === 'win';
  const lost = playing?.type === 'loss';
  const marked = !!playing && stepReached(step, 'mark');
  const counted = won && stepReached(step, 'count');
  const flying = won && stepReached(step, 'fly');

  // The run that just ended (its pop-up shows once the result has played), and the Abandon question
  const [ended, setEnded] = useState<BattleResult | null>(null);
  const [asking, setAsking] = useState(false);
  if (ended && !pending && run.state?.paid) setEnded(null);
  if (asking && (!paid || pending)) setAsking(false);

  const [heroesVersion, setHeroesVersion] = useState(0);
  const { heroes: fetched, failed: heroesFailed } = useSurvivalHeroes(user.id, heroesVersion);
  // Holographic owned heroes show holographic; the team sent to the server is the server's own hero objects
  const heroes = useMemo(() => fetched.map(h => withLooks(user, h)), [fetched, user]);
  const favourites = useMemo(() => new Set(user.favorite_heroes ?? []), [user.favorite_heroes]);

  const [view, setView] = useState<HandView>(DEFAULT_VIEW);
  const entries = useMemo(
    () => handList(heroes, { ...view, usedHeroes, favourites: [...favourites] }),
    [heroes, view, usedHeroes, favourites],
  );

  // The team, in pick order (names). It stays picked after a loss or a tie; a new or ended run starts it empty.
  // Coming back from a battle it starts as the team that fought (initialTeam), unless that battle was a win: one
  // waiting to play, or one that already played (a hero of the team is used up)
  const seedTeam = (): string[] => {
    if (!initialTeam?.length || !shown?.paid) return [];
    if (pending) return pending.type === 'win' ? [] : initialTeam;
    return initialTeam.some(n => usedHeroes.includes(n)) ? [] : initialTeam;
  };
  const [team, setTeam] = useState<string[]>(seedTeam);
  const runKey = paid ? `run-${shown?.run}` : 'none';
  const [teamRun, setTeamRun] = useState(runKey);
  // A run still loading on arrival: the team that fought is picked once it has loaded
  const [seedWaits, setSeedWaits] = useState(!shown);
  if (seedWaits && shown) {
    setSeedWaits(false);
    setTeamRun(runKey);
    setTeam(seedTeam());
  } else if (teamRun !== runKey) {
    setTeamRun(runKey);
    setTeam([]);
  }
  // A win: the heroes that fought are the ones the win used up; they show in the team spots while it plays
  const fought = playing && won ? playing.after.usedHeroes.filter(n => !playing.before.usedHeroes.includes(n)) : [];
  // (a win shown standing still has its team spots empty already)
  const shownTeam = pending?.type === 'win' && !playing ? [] : fought.length > 0 ? fought : team;
  const teamHeroes = shownTeam.map(n => heroes.find(h => h.name === n)).filter((h): h is Hero => !!h);

  // The flight: from each team spot to the "used this run" count, measured as it starts
  const [fly, setFly] = useState<{ x: number; y: number }[] | null>(null);
  useLayoutEffect(() => {
    if (!flying) {
      setFly(null);
      return;
    }
    const root = rootRef.current;
    const target = root?.querySelector('.sv-n-used')?.getBoundingClientRect();
    if (!root || !target) return;
    setFly(Array.from(root.querySelectorAll('.sv-tslot--spent')).map(slot => {
      const box = slot.getBoundingClientRect();
      return {
        x: target.left + target.width / 2 - box.left - box.width / 2,
        y: target.top + target.height / 2 - box.top - box.height / 2,
      };
    }));
  }, [flying]);

  // The result has played: a win leaves the team spots empty (a loss or a tie keeps the team), and a run that
  // ended opens its pop-up
  const finishResult = () => {
    if (!pending) return;
    if (pending.type === 'win') setTeam([]);
    if (pending.runEnded) setEnded(pending);
    setPlay(null);
    run.ackResult();
  };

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
    // While a win plays no team is sent: its heroes are used up, and the button already reads "Pick 3 more"
    if (pending?.type === 'win') return;
    // Straight after a loss or a tie, before its banner has gone: the result counts as played
    if (pending) {
      finishResult();
      if (pending.runEnded) return;
    }
    const picked = team.map(n => fetched.find(h => h.name === n)).filter((h): h is Hero => !!h);
    if (picked.length === 3) onFindBattle(picked);
  };
  const packsDone = () => {
    run.ackPacks();
    setHeroesVersion(v => v + 1);
    onPacksOpened?.();
  };
  // No "Run over" pop-up after an abandon: the table goes back to the prize ladder (a pack won at 6 wins opens)
  const abandon = () => {
    setAsking(false);
    if (searching) onCancelSearch();
    run.abandon();
  };
  // Leaving for the lobby while searching leaves the queue too
  const leave = () => {
    if (searching) onCancelSearch();
    onReturnToLobby();
  };

  const countedUsed = playing && counted ? playing.after.usedHeroes : usedHeroes;
  const used = countedUsed.length;
  const left = heroes.filter(h => !h.disabled && !countedUsed.includes(h.name)).length;
  const tiny = layout === 'focus' && sizes.handCard < READABLE_CARD_MIN_WIDTH;

  // Nothing tapped yet: the first card of the page shows big, so the left side is never an empty box
  const bigName = peek ?? shownTeam[shownTeam.length - 1] ?? pageCards[0]?.hero.name ?? null;
  const bigHero = bigName ? heroes.find(h => h.name === bigName) ?? null : null;

  const endedRun = ended && !pending && !paid ? ended : null;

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
      wins={(playing && won && marked ? playing.after : shown)?.wins ?? 0}
      losses={(playing && lost && marked ? playing.after : shown)?.losses ?? 0}
      fx={marked ? (won ? 'pop' : lost ? 'crack' : null) : null}
      filter={<SurvivalFilter view={view} onChange={changeView} labelled={layout === 'table'} />}
      onLeave={leave}
    />
  );
  const band = (
    <SurvivalBand layout={layout} loading={!shown} paid={paid} team={teamHeroes} favourites={favourites} left={left} used={used} onRemove={remove}
      fx={playing ? {
        spent: won && stepReached(step, 'stamp'),
        fly: flying ? fly : null,
        kept: lost && stepReached(step, 'kept'),
        bump: counted,
      } : null} />
  );
  const hand = (
    <SurvivalHand
      layout={layout}
      cards={pageCards}
      page={shownPage}
      pages={pages}
      team={shownTeam}
      peek={peek}
      tiny={tiny}
      canPick={paid}
      error={heroesFailed ? 'Could not load your heroes.' : null}
      favourites={favourites}
      onTap={tap}
      onPage={step => setPage((shownPage + step + pages) % pages)}
    />
  );

  const foot = (
    <SurvivalFoot
      layout={layout}
      mode={!shown ? 'loading' : paid ? 'run' : 'start'}
      coins={user.victory_points ?? 0}
      // A win's team is spent: the button reads at once what it will read after the win
      picked={pending?.type === 'win' ? 0 : teamHeroes.length}
      searching={searching}
      note={short ? NOT_ENOUGH_COINS : run.startError}
      onStart={run.start}
      onShort={() => setShort(true)}
      onFind={find}
      onCancel={onCancelSearch}
      onAbandon={() => setAsking(true)}
    />
  );

  return (
    <>
    <div
      ref={rootRef}
      className={`sv sv--${layout}${searching ? ' sv--searching' : ''}`}
      style={style}
    >
      {layout === 'table' ? (
        <>
          {bar}
          {band}
          {hand}
          {foot}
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
            {bar}
            {band}
            {hand}
            {foot}
          </div>
        </div>
      )}
      {pending && (
        <SurvivalResult result={pending} onDone={finishResult} onStep={next => setPlay({ result: pending, step: next })} />
      )}
      {asking && paid && !pending && (
        <AbandonPopup wins={shown?.wins ?? 0} losses={shown?.losses ?? 0} onAbandon={abandon} onKeep={() => setAsking(false)} />
      )}
      {endedRun && (
        <RunEndPopup
          wins={endedRun.settlement?.wins ?? endedRun.after.wins}
          losses={endedRun.after.losses}
          settlement={endedRun.settlement}
          packsWaiting={run.packReveal.length > 0}
          onLobby={() => { setEnded(null); onReturnToLobby(); }}
          onOpenPacks={() => setEnded(null)}
          onNewRun={() => { setEnded(null); run.start(); }}
        />
      )}
    </div>
    {/* Special packs won and not opened yet (just now, or before this visit): the prize opening, once. It covers
        the whole screen, so it sits beside the table, not in it. */}
    {!pending && !endedRun && run.packReveal.length > 0 && (
      <SurvivalPrizePacks cards={run.packReveal} onDone={packsDone} />
    )}
    </>
  );
};

export default SurvivalTable;
