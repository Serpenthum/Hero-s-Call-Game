// The Binder's Achievements side: three tabs (General, Heroes, Rare feats) above a book that shows every
// achievement the server sent, with its steps, how far along it is and the shards it pays, and the status line.
// The tabs go in the binder's top row, beside the Cards / Achievements buttons.
// Look: docs/superpowers/specs/2026-11-28-quests-achievements-mockup.html, states book-general, book-heroes, book-rare.
//
// The page turn is the card pages' own (BinderBook): each half of the book is a slot holding the page lying there
// and, during a turn, one face of the turning leaf. Pages are keyed by spread and their entries worked out once per
// list, so no page is rebuilt while the leaf moves.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Shard from '../ui/Shard';
import { NextIcon, PrevIcon } from './BinderIcons';
import { BinderStatus } from './BinderStatus';
import useBinderTurn, { TURN_MS } from './useBinderTurn';
import { turnLayout } from './binderRules';
import type { AchievementView, AchievementsView } from '../../types';

export type AchievementsTab = 'general' | 'heroes' | 'rare';

interface AchievementsBookProps {
  view: AchievementsView;
  tab: AchievementsTab;
  onTab: (tab: AchievementsTab) => void;
}

const TAB_LABELS: Record<AchievementsTab, string> = { general: 'General', heroes: 'Heroes', rare: 'Rare feats' };
const TABS = Object.keys(TAB_LABELS) as AchievementsTab[];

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

// The brass and the ember the medals are filled with, drawn once for the whole book
const MedalPaints = () => (
  <svg className="abook-paints" width="0" height="0" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="abook-brass" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" style={{ stopColor: 'var(--pack-spark)' }} />
        <stop offset="0.5" style={{ stopColor: 'var(--brass-hi)' }} />
        <stop offset="1" style={{ stopColor: 'var(--brass-dim)' }} />
      </linearGradient>
      <radialGradient id="abook-ember" cx="0.4" cy="0.3" r="0.8">
        <stop offset="0" style={{ stopColor: 'var(--mode-flame-core)' }} />
        <stop offset="0.45" style={{ stopColor: 'var(--ember-hi)' }} />
        <stop offset="1" style={{ stopColor: 'color-mix(in srgb, var(--ember) 60%, var(--card-black))' }} />
      </radialGradient>
    </defs>
  </svg>
);

const SUN = 'M32 1L37.4 11.7L47.5 5.2L46.8 17.2L58.8 16.5L52.3 26.6L63 32L52.3 37.4L58.8 47.5L46.8 46.8L47.5 58.8L37.4 52.3'
  + 'L32 63L26.6 52.3L16.5 58.8L17.2 46.8L5.2 47.5L11.7 37.4L1 32L11.7 26.6L5.2 16.5L17.2 17.2L16.5 5.2L26.6 11.7z';

// A rare feat's medal: a brass shield with a flame for a hard feat, a brass sun round a gem for a very hard one
const MedalIcon: React.FC<{ veryHard: boolean }> = ({ veryHard }) => (veryHard ? (
  <svg className="ae-medal-art" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <g strokeLinejoin="round">
      <path d={SUN} fill="url(#abook-brass)" stroke="var(--card-ink)" strokeWidth="2" />
      <circle cx="32" cy="32" r="19" fill="var(--walnut)" stroke="var(--card-ink)" strokeWidth="2" />
      <circle cx="32" cy="32" r="16" fill="none" stroke="var(--brass-hi)" strokeWidth="1.5" />
      <path d="M32 18 L43 31 L32 47 L21 31 z" fill="url(#abook-ember)" stroke="var(--card-ink)" strokeWidth="1.6" />
      <path d="M32 18 L36 31 L32 47 M21 31 H43 M32 18 L28 31 L32 47" fill="none" stroke="var(--mode-flame-core)" strokeWidth="1.1" opacity="0.8" />
      <path d="M26.5 25 L30 21" fill="none" stroke="var(--card-white)" strokeWidth="2" strokeLinecap="round" opacity="0.8" />
    </g>
  </svg>
) : (
  <svg className="ae-medal-art" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <g strokeLinejoin="round">
      <path d="M32 3 L57 11 V30 C57 46 47 56 32 62 C17 56 7 46 7 30 V11 z" fill="url(#abook-brass)" stroke="var(--card-ink)" strokeWidth="2.5" />
      <path d="M32 9.5 L51 15.5 V30 C51 43 43 51 32 55.5 C21 51 13 43 13 30 V15.5 z" fill="var(--walnut)" stroke="var(--brass-dim)" strokeWidth="1.5" />
      <path d="M32 14c2 7.5 9.5 10 9.5 19.5a9.5 9.5 0 0 1-19 0c0-3.4 1.3-5.7 3.2-7.6.6 2.8 1.9 4.4 3.8 5.1C28.6 26 29.2 19.5 32 14z"
        fill="url(#abook-ember)" stroke="var(--card-ink)" strokeWidth="1.4" />
      <path d="M32 43a4.8 4.8 0 0 1-4.8-4.8c0-2.9 2.4-4 4.8-8 2.4 4 4.8 5.1 4.8 8A4.8 4.8 0 0 1 32 43z" fill="var(--mode-flame-core)" />
    </g>
  </svg>
));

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
        <span className={`ae-medal ${a.done ? 'is-lit' : 'is-dark'}`}><MedalIcon veryHard={a.kind === 'very_hard'} /></span>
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
const Page = React.memo<{ entries: AchievementView[]; rows: number; rare: boolean }>(({ entries, rows, rare }) => (
  <div className={`abook-page${rare ? ' abook-page--rare' : ''}`} style={{ '--abook-rows': rows } as React.CSSProperties}>
    {entries.map(a => <Entry key={a.id} a={a} rare={rare} />)}
  </div>
));
Page.displayName = 'AchievementsPage';

// A page in a slot: lying flat, or a face of the turning leaf.
interface Sheet { spread: number; role: 'flat' | 'front' | 'back' }

export const AchievementsBook: React.FC<AchievementsBookProps> = ({ view, tab, onTab }) => {
  const computer = useMatches(COMPUTER);
  const rare = tab === 'rare';
  const per = rare ? RARE_PER_PAGE : computer ? COMPUTER_PER_PAGE : PHONE_PER_PAGE;
  const list = view.tabs[tab];
  const spreads = Math.max(1, Math.ceil(list.length / (2 * per)));

  // The spread showing, for the tab it was turned on: a new tab opens on its first spread
  const [at, setAt] = useState<{ tab: AchievementsTab; spread: number }>({ tab, spread: 0 });
  const spread = at.tab === tab ? Math.min(at.spread, spreads - 1) : 0;
  const tabNow = useRef(tab);
  tabNow.current = tab;

  // A spread's two pages, worked out once per list so a page's props stay the same from one render to the next
  const pagesOf = useMemo(() => {
    const cache = new Map<number, [AchievementView[], AchievementView[]]>();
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
      {TABS.map(t => (
        <button key={t} type="button" className={`abook-tab abook-tab--${t}`} aria-pressed={t === tab} onClick={() => onTab(t)}>
          {TAB_LABELS[t]} <small className="abook-tab-count">{view.tabs[t].length}</small>
        </button>
      ))}
    </div>
  );

  return (
    <>
      {topRow === undefined ? null : topRow ? createPortal(tabs, topRow) : tabs}
      <div className="binder-stage abook-stage">
        <MedalPaints />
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
                      <Page entries={pagesOf(sheet.spread)[side]} rows={per} rare={rare} />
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
