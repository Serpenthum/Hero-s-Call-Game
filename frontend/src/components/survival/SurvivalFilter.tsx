// The Filter button and the panel it opens, as the Binder's: sort, name search, "Show used heroes", "Favourites first".
import React, { useEffect, useId, useRef, useState } from 'react';
import type { HandSort } from '../../survival/survivalRules';
import { FunnelIcon } from '../binder/BinderIcons';

export interface HandView {
  sort: HandSort;
  query: string;
  showUsed: boolean;
  favouritesFirst: boolean;
}

export const DEFAULT_VIEW: HandView = { sort: 'name', query: '', showUsed: false, favouritesFirst: true };

export const isDefaultView = (v: HandView): boolean =>
  v.sort === DEFAULT_VIEW.sort && v.query.trim() === '' && v.showUsed === DEFAULT_VIEW.showUsed &&
  v.favouritesFirst === DEFAULT_VIEW.favouritesFirst;

const SORTS: [HandSort, string][] = [['name', 'Name'], ['hp', 'HP'], ['defense', 'Defense'], ['accuracy', 'Accuracy'], ['damage', 'Damage']];

interface SurvivalFilterProps {
  view: HandView;
  onChange(v: HandView): void;
  /** Computer: the button says "Filter" beside its icon */
  labelled: boolean;
}

const Switch: React.FC<{ label: string; on: boolean; onToggle(): void }> = ({ label, on, onToggle }) => (
  <button type="button" role="switch" aria-checked={on} className="sv-fp-toggle" onClick={onToggle}>
    {label}
    <span className={`sv-sw${on ? ' sv-sw--on' : ''}`} aria-hidden="true" />
  </button>
);

const SurvivalFilter: React.FC<SurvivalFilterProps> = ({ view, onChange, labelled }) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  // Escape or a tap outside the button and panel closes it
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open]);

  return (
    <div className="sv-filter" ref={rootRef}>
      <button
        type="button"
        className={`sv-bar-btn sv-filter-btn${open ? ' sv-bar-btn--on' : ''}`}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label="Filter, sort and search"
        title="Filter, sort and search"
        onClick={() => setOpen(o => !o)}
      >
        <FunnelIcon />
        {labelled && <span>Filter</span>}
        {!open && !isDefaultView(view) && <span className="sv-filter-dot" aria-hidden="true" />}
      </button>
      {open && (
        <div className="sv-filter-panel" id={panelId} role="dialog" aria-label="Filter">
          <div className="sv-fp-row">
            <span className="sv-fp-head">Sort by</span>
            <div className="sv-fp-chips">
              {SORTS.map(([s, label]) => (
                <button key={s} type="button" className="sv-fp-chip" aria-pressed={view.sort === s}
                  onClick={() => onChange({ ...view, sort: s })}>{label}</button>
              ))}
            </div>
          </div>
          <label className="sv-fp-row">
            <span className="sv-fp-head">Search</span>
            <input
              type="search"
              className="sv-fp-search"
              placeholder="Hero name…"
              autoComplete="off"
              value={view.query}
              onChange={e => onChange({ ...view, query: e.target.value })}
            />
          </label>
          <Switch label="Show used heroes" on={view.showUsed} onToggle={() => onChange({ ...view, showUsed: !view.showUsed })} />
          <Switch label="Favourites first" on={view.favouritesFirst}
            onToggle={() => onChange({ ...view, favouritesFirst: !view.favouritesFirst })} />
        </div>
      )}
    </div>
  );
};

export default SurvivalFilter;
