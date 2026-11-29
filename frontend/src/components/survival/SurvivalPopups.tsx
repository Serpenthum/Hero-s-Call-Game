// Survival's pop-ups (dark backdrop over the table, leather panel, the gold main button on the right and the other
// choice on its left) and the opening of the special packs a run won.
import React, { useEffect, useMemo, useRef } from 'react';
import type { SurvivalPackCard, SurvivalSettlement } from '../../types';
import { ENTRY, MAX_WINS, PACKS, PRIZE } from '../../survival/survivalRules';
import { cardMotionOff } from '../../cards/cardMotion';
import { HOLO_CRAFT_PRICE } from '../binder/craftRules';
import Coin from '../Coin';
import PackOpening from '../packs/PackOpening';
import type { PackCard, PackResult } from '../packs/packTypes';
import { CupIcon, SurvivalTrack } from './SurvivalTopBar';

// The special pack shows with the holographic pack picture (as on the prize ladder)
const Pack = () => <img className="sv-pack" src="/pack1.png" alt="Special pack" draggable={false} />;

const PackBox: React.FC<{ count: number; times?: boolean }> = ({ count, times = false }) => (
  <div className="sv-pay-packs">
    <span>Special {count > 1 ? 'packs' : 'pack'}</span>
    <b>
      {Array.from({ length: count }, (_, i) => <Pack key={i} />)}
      {times && count > 1 ? ` × ${count}` : null}
    </b>
  </div>
);

interface PanelProps {
  label: string;
  danger?: boolean;
  /** Escape or a tap on the backdrop (only where the pop-up has a safe way out) */
  onDismiss?(): void;
  children: React.ReactNode;
}

const Panel: React.FC<PanelProps> = ({ label, danger = false, onDismiss, children }) => {
  const panel = useRef<HTMLDivElement>(null);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    // The gold main button takes the keyboard
    panel.current?.querySelector<HTMLButtonElement>('.sv-act')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss.current?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className={`sv-modal${cardMotionOff() ? ' sv-modal--still' : ''}`} onClick={() => onDismiss?.()}>
      <div ref={panel} className={`sv-panel${danger ? ' sv-panel--danger' : ''}`} role="dialog" aria-modal="true" aria-label={label}
        onClick={event => event.stopPropagation()}>
        {children}
      </div>
    </div>
  );
};

interface AbandonPopupProps {
  wins: number;
  losses: number;
  onAbandon(): void;
  onKeep(): void;
}

/** "Abandon run?": the run track and what abandoning now pays, as boxes only (no sentence). */
export const AbandonPopup: React.FC<AbandonPopupProps> = ({ wins, losses, onAbandon, onKeep }) => (
  <Panel label="Abandon run?" danger onDismiss={onKeep}>
    <h3>Abandon run?</h3>
    <SurvivalTrack wins={wins} losses={losses} />
    <div className="sv-pay">
      <div><span>You get</span><b><Coin /> {PRIZE[wins] ?? 0}</b></div>
      {PACKS[wins] ? <PackBox count={PACKS[wins]} /> : null}
    </div>
    <div className="sv-panel-btns">
      <button type="button" className="sv-btn2 sv-btn2--red" onClick={onAbandon}>Abandon run</button>
      <button type="button" className="sv-act" onClick={onKeep}>Keep playing</button>
    </div>
  </Panel>
);

const ordinal = (n: number): string => {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
};

interface RunEndPopupProps {
  wins: number;
  losses: number;
  /** What the run paid (the server's settlement); without one the prize table stands in */
  settlement?: SurvivalSettlement;
  /** The run's special packs are still unopened */
  packsWaiting: boolean;
  onLobby(): void;
  onOpenPacks(): void;
  onNewRun(): void;
}

/** "Run complete!" (7 wins) or "Run over" (3 losses): the track, the prize boxes and the way on. Never says what a special pack holds. */
export const RunEndPopup: React.FC<RunEndPopupProps> = ({ wins, losses, settlement, packsWaiting, onLobby, onOpenPacks, onNewRun }) => {
  const won = wins >= MAX_WINS;
  const packs = settlement ? settlement.packs.length : PACKS[wins] ?? 0;
  const perfect = settlement?.perfectRuns ?? 0;
  return (
    <Panel label={won ? 'Run complete' : 'Run over'}>
      {won && <span className="sv-cup"><CupIcon /></span>}
      <h3>{won ? 'Run complete!' : 'Run over'}</h3>
      <SurvivalTrack wins={wins} losses={losses} />
      <p>
        {won
          ? `Seven wins!${perfect > 0 ? ` Your ${ordinal(perfect)} perfect run.` : ''}`
          : `Your lives ran out after ${wins} ${wins === 1 ? 'win' : 'wins'}.`}
        {settlement?.newBest ? ' New best run.' : ''}
      </p>
      <div className="sv-pay">
        <div><span>Run prize</span><b><Coin /> {settlement?.coins ?? PRIZE[wins] ?? 0}</b></div>
        {packs > 0 ? <PackBox count={packs} times /> : null}
      </div>
      <div className="sv-panel-btns">
        <button type="button" className="sv-btn2" onClick={onLobby}>Back to lobby</button>
        {packs > 0 && packsWaiting
          ? <button type="button" className="sv-act" onClick={onOpenPacks}>Open {packs > 1 ? 'packs' : 'pack'}</button>
          : <button type="button" className="sv-act" onClick={onNewRun}>New run · <Coin /> {ENTRY}</button>}
      </div>
    </Panel>
  );
};

/**
 * The special packs as the pack opening takes them: the holographic cards as its cards, and each pack that gave
 * shards instead (every holographic already owned) as 200 shards on its shards line.
 */
export function prizePackResult(cards: SurvivalPackCard[], newVP = 0): PackResult {
  const heroes: PackCard[] = [];
  let shardPacks = 0;
  for (const card of cards) {
    if (card.kind !== 'shards' && card.hero && card.name) heroes.push({ name: card.name, kind: card.kind, hero: card.hero, holo: card.holo });
    else if (card.kind === 'shards') shardPacks++;
  }
  return { cards: heroes, coinsBack: 0, newVP, shardsGained: shardPacks * HOLO_CRAFT_PRICE };
}

interface SurvivalPrizePacksProps {
  /** The cards already granted (a settlement's packs, or the unseen ones the server kept) */
  cards: SurvivalPackCard[];
  /** The opening is over: tell the server the packs were seen (run.ackPacks) */
  onDone(): void;
}

const noBuy = () => {};

/** Opens the special packs a run won: the shop's pack opening, with nothing to buy. */
export const SurvivalPrizePacks: React.FC<SurvivalPrizePacksProps> = ({ cards, onDone }) => {
  // One result object for as long as the cards are the same cards: a new one would start the opening again
  // (the server sends the list again after a reconnect)
  const key = cards.map(card => `${card.kind}:${card.name ?? ''}`).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const result = useMemo(() => prizePackResult(cards), [key]);
  return <PackOpening prize result={result} price={0} canBuyAnother={false} buying={false} onBuyAnother={noBuy} onDone={onDone} />;
};
