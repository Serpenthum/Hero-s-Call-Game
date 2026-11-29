// The Binder's Achievements side: tabs (General, Heroes, Rare feats, Legacies) above a book that shows every
// achievement the server sent, with its steps, how far along it is and the shards it pays, and the status line.
// The tabs go in the binder's top row, beside the Cards / Achievements buttons.
// Look: docs/superpowers/specs/2026-11-28-quests-achievements-mockup.html, states book-general, book-heroes, book-rare.
//
// The page turn is the card pages' own (BinderBook): each half of the book is a slot holding the page lying there
// and, during a turn, one face of the turning leaf. Pages are keyed by spread and their entries worked out once per
// list, so no page is rebuilt while the leaf moves.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Medal, { MedalPaints } from '../ui/Medal';
import Shard from '../ui/Shard';
import { NextIcon, PrevIcon } from './BinderIcons';
import { BinderStatus } from './BinderStatus';
import useBinderTurn, { TURN_MS } from './useBinderTurn';
import { turnLayout } from './binderRules';
import type { AchievementView, AchievementsView, LegacyAchievementView } from '../../types';

export type AchievementsTab = 'general' | 'heroes' | 'rare' | 'legacies';
type BookEntry = AchievementView | LegacyAchievementView;

interface AchievementsBookProps {
  view: AchievementsView;
  tab: AchievementsTab;
  onTab: (tab: AchievementsTab) => void;
}

const TAB_LABELS: Record<AchievementsTab, string> = { general: 'General', heroes: 'Heroes', rare: 'Rare feats', legacies: 'Legacies' };
const TABS = Object.keys(TAB_LABELS) as AchievementsTab[];
// The heroes a legacy's line lists by name (on a phone, on a computer); the rest are counted
const LEGACY_HEROES_SHOWN = { phone: 4, computer: 10 };

const listOf = (view: AchievementsView, tab: AchievementsTab): BookEntry[] =>
  (tab === 'legacies' ? view.tabs.legacies ?? [] : view.tabs[tab]);

// A legacy's line: the legacy's own plaque, what it asks, its reward, and how far each of your heroes has got
const LegacyEntry: React.FC<{ a: LegacyAchievementView; computer: boolean }> = ({ a, computer }) => {
  const shown = a.progress.slice(0, computer ? LEGACY_HEROES_SHOWN.computer : LEGACY_HEROES_SHOWN.phone);
  const more = a.progress.length - shown.length;
  return (
    <div className={`ae ae--legacy ae-legacy-${a.legacy}${a.done ? ' is-done' : ''}`} data-id={a.id} data-kind="legacy">
      <div className="ae-top">
        <span className="ae-legacy-plaque">{a.name}</span>
        <span className="ae-name">{a.text}</span>
      </div>
      <span className="ae-legacy-reward">
        Reward: the {a.name} legacy on that hero{a.unlocked > 0 ? ` · unlocked on ${a.unlocked} ${a.unlocked === 1 ? 'hero' : 'heroes'}` : ''}
      </span>
      {shown.length > 0 ? (
        <ul className="ae-legacy-heroes">
          {shown.map(h => (
            <li key={h.hero} className={h.done ? 'is-done' : undefined}>
              <b>{h.hero}</b>
              <span className="ae-legacy-bar" aria-hidden="true">
                <i style={{ '--p': Math.min(1, h.value / a.target) } as React.CSSProperties} />
              </span>
              <span className="ae-legacy-num">{h.done ? <><TickIcon />{fmt(h.value)}</> : `${fmt(h.value)} / ${fmt(a.target)}`}</span>
            </li>
          ))}
          {more > 0 && <li className="ae-legacy-more">and {more} more {more === 1 ? 'hero' : 'heroes'}</li>}
        </ul>
      ) : (
        <span className="ae-state">{a.heroes ? `Only ${listNames(a.heroes)} can earn this.` : 'Own a hero to start.'}</span>
      )}
    </div>
  );
};

function listNames(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// Entries a page: 4 on a phone, 6 on a computer (the binder's computer size), 2 rare feats at any size
const PHONE_PER_PAGE = 4;
const COMPUTER_PER_PAGE = 6;
const RARE_PER_PAGE = 2;
const COMPUTER = '(min-width: 1000px) and (min-height: 560px)';

const SIDES = [0, 1] as const;
const SIDE_NAME = ['left', 'right'] as const;
const NO_ART = (): string[] => [];

const fmt = (n: number) => n.toLocaleString('en-US');

const KIND_LABEL = { hard: 'Hard feat', very_hard: 'Very hard feat' } as const;
const KIND_CLASS = { career: 'ae--career', hard: 'ae--hard', very_hard: 'ae--very-hard' } as const;

function useMatches(query: string): boolean {
  const get = () => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches;
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (!list) return;
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener?.('change', onChange);
    return () => list.removeEventListener?.('change', onChange);
  }, [query]);
  return matches;
}

const TickIcon = () => (
  <svg className="ae-tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3.2}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4.5 12.5l5 5L19.5 7" /></svg>
);

// What an achievement pays: a tick once it is all done, else the shards (a career's next step, or the feat)
const Pay: React.FC<{ done: boolean; shards: number }> = ({ done, shards }) => (done ? (
  <span className="ae-pay ae-done" title="Done"><TickIcon /></span>
) : (
  <span className="ae-pay"><Shard label="shards" /><span className="ae-pay-n">{fmt(shards)}</span></span>
));

const Name: React.FC<{ a: AchievementView }> = ({ a }) => (
  <span className="ae-name">{a.hero && <b className="ae-hero">{a.hero}</b>}{a.hero ? ' ' : ''}{a.text}</span>
);

// The tag on a line for a hero the player does not own, at the end of the line's second row
const Locked: React.FC<{ a: AchievementView }> = ({ a }) =>
  (a.hero && a.owned === false ? <span className="ae-unowned">Locked</span> : null);

const featState = (a: AchievementView) => (a.done ? `Done · ${fmt(a.shards)} shards earned` : 'Not done yet');

function entryClass(a: AchievementView, extra = ''): string {
  return `ae ${KIND_CLASS[a.kind]}${extra}${a.done ? ' is-done' : ''}${a.hero && a.owned === false ? ' is-unowned' : ''}`;
}

// One achievement on a page
const Entry = React.memo<{ a: AchievementView; rare: boolean }>(({ a, rare }) => {
  if (rare) {
    return (
      <div className={entryClass(a, ' rare')} data-id={a.id} data-kind={a.kind}>
        {/* The medal stays dark until the feat is done */}
        <span className={`ae-medal ${a.done ? 'is-lit' : 'is-dark'}`}><Medal className="ae-medal-art" strength={a.kind === 'very_hard' ? 'very_hard' : 'hard'} /></span>
        <div className="ae-body">
          <span className="ae-kind">{a.kind === 'career' ? '' : KIND_LABEL[a.kind]}</span>
          <span className="ae-name">{a.text}</span>
          <span className="ae-state">{featState(a)}</span>
        </div>
        <Pay done={a.done} shards={a.shards} />
      </div>
    );
  }

  if (a.kind !== 'career') {
    return (
      <div className={entryClass(a)} data-id={a.id} data-kind={a.kind}>
        <div className="ae-top"><Name a={a} /><Pay done={a.done} shards={a.shards} /></div>
        <div className="ae-feat">
          <span className="ae-kind">{KIND_LABEL[a.kind]}</span>
          <span className="ae-state">{featState(a)}</span>
          <Locked a={a} />
        </div>
      </div>
    );
  }

  const steps = a.steps ?? [];
  const value = a.value ?? 0;
  const next = steps.findIndex(s => value < s);
  const target = steps[next < 0 ? steps.length - 1 : next];
  return (
    <div className={entryClass(a)} data-id={a.id} data-kind={a.kind}>
      <div className="ae-top"><Name a={a} /><Pay done={a.done} shards={a.shards} /></div>
      <div className="ae-track">
        {steps.map((s, i) => {
          const from = i === 0 ? 0 : steps[i - 1];
          const fill = Math.max(0, Math.min(1, (value - from) / (s - from)));
          return (
            <React.Fragment key={s}>
              {i > 0 && <span className="ae-link" style={{ '--fill': fill } as React.CSSProperties} />}
              <span className={`ae-pip${value >= s ? ' on' : i === next ? ' next' : ''}`}>
                {value >= s && <TickIcon />}{fmt(s)}
              </span>
            </React.Fragment>
          );
        })}
        <span className="ae-num">{a.done ? 'Done' : `${fmt(value)} / ${fmt(target ?? value)}`}</span>
        <Locked a={a} />
      </div>
    </div>
  );
});
Entry.displayName = 'AchievementEntry';

// One page: its entries in rows, the empty rows left blank
const Page = React.memo<{ entries: BookEntry[]; rows: number; rare: boolean; computer: boolean }>(({ entries, rows, rare, computer }) => (
  <div className={`abook-page${rare ? ' abook-page--rare' : ''}`} style={{ '--abook-rows': rows } as React.CSSProperties}>
    {entries.map(a => (a.kind === 'legacy' ? <LegacyEntry key={a.id} a={a} computer={computer} /> : <Entry key={a.id} a={a} rare={rare} />))}
  </div>
));
Page.displayName = 'AchievementsPage';

// A page in a slot: lying flat, or a face of the turning leaf.
interface Sheet { spread: number; role: 'flat' | 'front' | 'back' }

export const AchievementsBook: React.FC<AchievementsBookProps> = ({ view, tab, onTab }) => {
  const computer = useMatches(COMPUTER);
  const rare = tab === 'rare';
  // Legacies take two to a page as rare feats do: each lists its heroes
  const per = rare || tab === 'legacies' ? RARE_PER_PAGE : computer ? COMPUTER_PER_PAGE : PHONE_PER_PAGE;
  const list = listOf(view, tab);
  const spreads = Math.max(1, Math.ceil(list.length / (2 * per)));

  // The spread showing, for the tab it was turned on: a new tab opens on its first spread
  const [at, setAt] = useState<{ tab: AchievementsTab; spread: number }>({ tab, spread: 0 });
  const spread = at.tab === tab ? Math.min(at.spread, spreads - 1) : 0;
  const tabNow = useRef(tab);
  tabNow.current = tab;

  // A spread's two pages, worked out once per list so a page's props stay the same from one render to the next
  const pagesOf = useMemo(() => {
    const cache = new Map<number, [BookEntry[], BookEntry[]]>();
    return (s: number) => {
      let pages = cache.get(s);
      if (!pages) {
        const start = s * 2 * per;
        cache.set(s, pages = [list.slice(start, start + per), list.slice(start + per, start + 2 * per)]);
      }
      return pages;
    };
  }, [list, per]);

  const { turn, request, land } = useBinderTurn({
    spread,
    spreads,
    viewKey: `${tab}|${per}`,
    onSpreadChange: s => setAt({ tab: tabNow.current, spread: s }),
    artFor: NO_ART,
  });

  const sheets = (side: 0 | 1): Sheet[] => {
    if (!turn) return [{ spread, role: 'flat' }];
    const layout = turnLayout(turn.from, turn.to, turn.dir);
    const under = side === 0 ? layout.underLeft : layout.underRight;
    const leaf: Sheet = layout.leafFront.side === side
      ? { spread: layout.leafFront.spread, role: 'front' }
      : { spread: layout.leafBack.spread, role: 'back' };
    return [{ spread: under.spread, role: 'flat' }, leaf];
  };

  const spreadRef = useRef<HTMLDivElement>(null);

  // The tabs sit in the binder's top row, straight after the Cards / Achievements buttons
  const [topRow, setTopRow] = useState<Element | null>();
  useLayoutEffect(() => {
    setTopRow(spreadRef.current?.closest('.binder')?.querySelector('.binder-top') ?? null);
  }, []);

  // The leaf has landed when the front face's animation ends
  useEffect(() => {
    const el = spreadRef.current;
    if (!el) return;
    const onEnd = (e: Event) => {
      if ((e.target as Element).classList?.contains('binder-leaf--front')) land();
    };
    el.addEventListener('animationend', onEnd);
    return () => el.removeEventListener('animationend', onEnd);
  }, [land]);

  const steps = `${view.stepsDone} ${view.stepsDone === 1 ? 'step' : 'steps'} done`;
  const status = (
    <span className="abook-status">
      {`Page ${spread + 1} of ${spreads} · ${steps} · `}<Shard />{`${fmt(view.shardsEarned)} shards earned from achievements`}
    </span>
  );
  const bookClass = `binder-book abook${turn ? ' binder-book--leafed' : ''}${turn?.phase === 'moving' ? ' binder-book--turning' : ''}`;

  const tabs = (
    <div className="abook-tabs" role="group" aria-label="Achievement lists">
      {TABS.filter(t => t !== 'legacies' || view.tabs.legacies).map(t => (
        <button key={t} type="button" className={`abook-tab abook-tab--${t}`} aria-pressed={t === tab} onClick={() => onTab(t)}>
          {TAB_LABELS[t]} <small className="abook-tab-count">{listOf(view, t).length}</small>
        </button>
      ))}
    </div>
  );

  return (
    <>
      {topRow === undefined ? null : topRow ? createPortal(tabs, topRow) : tabs}
      <div className="binder-stage abook-stage">
        {/* The brass and the ember the medals are filled with, drawn once for the whole book */}
        <MedalPaints className="abook-paints" />
        <div className={bookClass} data-tab={tab} style={{ '--turn-ms': `${TURN_MS}ms` } as React.CSSProperties}>
          <div className="binder-spread abook-spread" ref={spreadRef}>
            {SIDES.map(side => {
              const inSlot = sheets(side);
              return (
                <div key={side} className={`binder-slot binder-slot--${SIDE_NAME[side]}`}>
                  {inSlot.map(sheet => (
                    <div
                      key={sheet.spread}
                      className={`binder-side binder-side--${SIDE_NAME[side]}${sheet.role === 'flat' ? '' : ` binder-leaf binder-leaf--${sheet.role}`}`}
                    >
                      <Page entries={pagesOf(sheet.spread)[side]} rows={per} rare={rare} computer={computer} />
                      {sheet.role !== 'flat' && <div className="binder-shade" />}
                    </div>
                  ))}
                  {turn && <div className={`binder-cast binder-cast--${inSlot[1].role === 'front' ? 'lift' : 'fall'}`} />}
                </div>
              );
            })}
            <div className="binder-rings" aria-hidden="true"><span /><span /><span /></div>
          </div>
          {spreads > 1 && (
            <>
              <button type="button" className="binder-arrow binder-arrow--prev abook-arrow" aria-label="Previous page" title="Previous page"
                onClick={() => request(-1)}><PrevIcon /></button>
              <button type="button" className="binder-arrow binder-arrow--next abook-arrow" aria-label="Next page" title="Next page"
                onClick={() => request(1)}><NextIcon /></button>
            </>
          )}
        </div>
      </div>
      <BinderStatus text={status} />
    </>
  );
};
