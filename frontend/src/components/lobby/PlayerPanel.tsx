import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Coin from '../Coin';
import Icon from '../ui/Icon';
import { ShopIcon, BinderIcon } from '../LobbyIcons';
import config from '../../config';
import { QuestView } from '../../types';
import { getAnimSpeed } from '../../battleAnimations';
import { questKey } from '../../lobby/revealOrder';
import type { RevealPhase } from '../../lobby/useLobbyReveals';
import { QUEST_FX_MS, QUEST_MS } from '../../lobby/revealTimings';
import { clearQuestFx, flyQuestReward, pieceScale, stampBurst, tickSparks } from '../../lobby/questFlight';
import { clearShardFx } from '../../lobby/shardFlight';
import { collectionSummary, heroImageUrl } from '../../lobby/lobbyRules';
import '../../styles/QuestReveal.css';

interface PlayerPanelProps {
  username: string;
  profileIcon: string | null;
  record: string | null;
  daily: QuestView[];
  weekly: QuestView | null;
  weeklyResetAt: string | null;
  // What the reveals have shown so far, by questKey: a quest with a reveal still to play shows this, not the live
  // progress, so it never looks done before its reveal
  shownProgress: Record<string, number>;
  // The quest reveal now playing (its questKey), or null
  revealing: { key: string; phase: RevealPhase } | null;
  resetText: string;
  collection: ReturnType<typeof collectionSummary> | null;
  onOpenProfile(): void;
  onOpenShop(): void;
  onOpenBinder(): void;
}

const DAY_MS = 24 * 60 * 60 * 1000;

// A finished quest is stamped done from this phase of its reveal on
const STAMPED: RevealPhase[] = ['stamp', 'amounts', 'fly'];

// "This week · 3 days left": whole days to the weekly reset, rounded up
function weeklyLabel(resetAt: string | null, now: number): string {
  const ms = resetAt ? Date.parse(resetAt) - now : NaN;
  if (!Number.isFinite(ms)) return 'This week';
  const days = Math.max(1, Math.ceil(ms / DAY_MS));
  return `This week · ${days} ${days === 1 ? 'day' : 'days'} left`;
}

const ms = (value: number) => `${value}ms`;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

// The reveal's timings, handed to the stylesheet (QuestReveal.css) so revealTimings.ts stays the one place for them
const ROW_TIMINGS = {
  '--q-pulse': ms(QUEST_FX_MS.rowPulse),
  '--q-bump': ms(QUEST_FX_MS.tickBump),
  '--q-stamp': ms(QUEST_FX_MS.stampTick),
  '--q-glint': ms(QUEST_FX_MS.glint),
  '--q-glint-delay': ms(QUEST_FX_MS.glintDelay),
  '--q-stamp-pulse': ms(QUEST_FX_MS.stampPulse),
  '--q-stamp-pulse-delay': ms(QUEST_FX_MS.stampPulseDelay),
};
const GAIN_TIMINGS = {
  '--q-pop': ms(QUEST_FX_MS.gainPop),
  '--q-pop-stagger': ms(QUEST_FX_MS.gainStagger),
  '--q-fade': ms(QUEST_FX_MS.gainFade),
  '--q-fade-delay': ms(QUEST_FX_MS.gainFadeDelay),
  '--q-fade-delay-xp': ms(QUEST_FX_MS.gainFadeDelay + QUEST_FX_MS.xpDelay),
} as React.CSSProperties;

// The XP star in "+15 XP" (questFlight.ts flies the same star to the XP bar)
const XpStar: React.FC = () => (
  <svg className="xp-star" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 1.5l2.9 7.6 7.6 2.9-7.6 2.9-2.9 7.6-2.9-7.6L1.5 12l7.6-2.9z" fill="var(--pack-glow)" stroke="var(--brass-dim)" strokeWidth="1.2" strokeLinejoin="round" />
    <circle cx="12" cy="12" r="2.6" fill="var(--card-white)" />
  </svg>
);

interface QuestRowProps {
  quest: QuestView;
  // What the reveals have shown of this quest so far (undefined: no reveal waiting, the row shows its live state)
  shown: number | undefined;
  // The phase of this quest's reveal, if it is the one playing
  revealPhase: RevealPhase | null;
  // The weekly quest's label, or null for a daily
  when: string | null;
  still: boolean;
}

// One quest row. While its reveal plays it carries the phase as classes (the motion is in QuestReveal.css), shows
// the amounts beside itself once stamped, and sends the loose pieces off (questFlight.ts).
const QuestRow: React.FC<QuestRowProps> = ({ quest, shown, revealPhase, when, still }) => {
  const key = questKey(quest.scope, quest.id);
  // A reveal never shows more than the quest's live progress. One left unplayed from an earlier day or week,
  // when the same quest was drawn, does not drive today's row: progress only rises within a period.
  const pending = shown !== undefined && shown <= quest.progress;
  const phase = pending ? revealPhase : null;
  const stamped = phase !== null && STAMPED.includes(phase);
  // A quest with a reveal still to play is done only once its reveal stamps it
  const isDone = quest.completed && (!pending || stamped);
  const progress = pending ? shown : quest.progress;
  const target = Math.max(1, quest.target);
  const percent = isDone ? 100 : clamp01(progress / target) * 100;
  // Its reveal ends with the stamp and the amounts (a quest that only moved ends with a small tick)
  const finishing = quest.completed && pending;
  const showGains = !still && finishing && (phase === 'amounts' || phase === 'fly');

  const rowRef = useRef<HTMLLIElement>(null);
  const gainsRef = useRef<HTMLDivElement>(null);
  // Where the bar fills from: the progress the row showed before its bar started to fill
  const fromRef = useRef(progress);
  const from = phase === null || phase === 'glow' ? progress : fromRef.current;
  useLayoutEffect(() => {
    if (phase === null || phase === 'glow') fromRef.current = progress;
  });

  // While the bar fills, the number counts up along with it (in at most 24 steps), arriving as the bar does
  const counting = phase === 'fill' && !still;
  const [counted, setCounted] = useState<number | null>(null);
  useEffect(() => {
    if (!counting) return;
    const start = fromRef.current;
    const steps = Math.min(Math.abs(progress - start), 24);
    if (steps === 0) return;
    let step = 0;
    const timer = window.setInterval(() => {
      step++;
      setCounted(Math.round(start + ((progress - start) * step) / steps));
      if (step >= steps) window.clearInterval(timer);
    }, (finishing ? QUEST_MS.fill : QUEST_FX_MS.fillMoved) / steps);
    return () => {
      window.clearInterval(timer);
      setCounted(null);
    };
  }, [counting, progress, finishing]);
  const number = counting ? counted ?? from : progress;

  // The amounts sit beside the row, on the side of the screen that has room, level with its middle. They are an
  // overlay on the page, so they change nothing in the panel.
  useLayoutEffect(() => {
    const row = rowRef.current;
    const gains = gainsRef.current;
    if (!showGains || !row || !gains) return;
    const box = row.getBoundingClientRect();
    const gap = 12 * pieceScale();
    const width = gains.offsetWidth;
    const height = gains.offsetHeight;
    const onLeft = box.left + box.width / 2 > window.innerWidth / 2;
    const x = onLeft ? box.left - gap - width : box.right + gap;
    const y = box.top + box.height / 2 - height / 2;
    gains.style.left = `${Math.max(4, Math.min(window.innerWidth - width - 4, x))}px`;
    gains.style.top = `${Math.max(4, Math.min(window.innerHeight - height - 4, y))}px`;
  }, [showGains]);

  const { coins, xp } = quest.reward;
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (still || !phase || !row) return;
    if (phase === 'fill' && !finishing) {
      const timer = window.setTimeout(() => {
        const fill = row.querySelector('.lobby-quest-bar > i');
        if (fill) tickSparks(fill);
      }, QUEST_FX_MS.fillMoved);
      return () => window.clearTimeout(timer);
    }
    if (phase === 'stamp') {
      const timer = window.setTimeout(() => {
        const tick = row.querySelector('.lobby-quest-progress');
        if (tick) stampBurst(tick);
      }, QUEST_FX_MS.stampBurstAt);
      return () => window.clearTimeout(timer);
    }
    if (phase === 'fly' && finishing) {
      const gains = gainsRef.current;
      return flyQuestReward({
        lobby: row.closest('.lobby') ?? document,
        coinsFrom: gains?.querySelector('.coin-icon') ?? null,
        xpFrom: gains?.querySelector('.xp-star') ?? null,
        coins,
        xp,
      });
    }
  }, [phase, finishing, still, coins, xp]);

  const classes = ['lobby-quest'];
  if (when !== null) classes.push('lobby-quest--weekly');
  if (isDone) classes.push('completed');
  if (phase) classes.push('is-revealing', `is-${phase}`, finishing ? 'is-finishing' : 'is-moving');
  const style = phase ? {
    ...ROW_TIMINGS,
    '--q-glow': ms(finishing ? QUEST_FX_MS.glowDone : QUEST_FX_MS.glowMoved),
    '--q-fill': ms(finishing ? QUEST_MS.fill : QUEST_FX_MS.fillMoved),
    '--q-from': percent > 0 ? clamp01(((from / target) * 100) / percent) : 1,
  } as React.CSSProperties : undefined;
  return (
    <li ref={rowRef} className={classes.join(' ')} data-quest={key} data-phase={phase ?? undefined} style={style}>
      {when !== null && <span className="lobby-quest-when">{when}</span>}
      {phase && <span className="lobby-quest-glow" aria-hidden="true" />}
      <div className="lobby-quest-top">
        <span className="lobby-quest-text">{quest.text}</span>
        <span className="lobby-quest-progress">
          {isDone ? <Icon name="check" title="Done" /> : `${number}/${quest.target}`}
        </span>
      </div>
      <div className="lobby-quest-foot">
        <div className="lobby-quest-bar">
          <i style={{ width: `${percent}%` }} />
          {phase && <b className="lobby-quest-glint" aria-hidden="true" />}
        </div>
        <span className={`lobby-quest-reward${isDone ? ' is-paid' : ''}`}>
          <Coin /><span>{coins}</span>
          <span className="lobby-dot" aria-hidden="true">·</span>
          <span>{xp} XP</span>
        </span>
      </div>
      {showGains && createPortal(
        <div ref={gainsRef} className={`quest-gains${phase === 'fly' ? ' is-flying' : ''}`} style={GAIN_TIMINGS} aria-hidden="true">
          {coins > 0 && <span className="quest-gain quest-gain--coins"><Coin />+{coins}</span>}
          {xp > 0 && <span className="quest-gain quest-gain--xp"><XpStar />+{xp} XP</span>}
        </div>,
        document.body,
      )}
    </li>
  );
};

type QuestListProps = Pick<PlayerPanelProps, 'daily' | 'weekly' | 'weeklyResetAt' | 'shownProgress' | 'revealing'>;

// Today's dailies, then the weekly. Animations off (or reduced motion): rows only ever show their values.
const QuestList: React.FC<QuestListProps> = ({ daily, weekly, weeklyResetAt, shownProgress, revealing }) => {
  const still = getAnimSpeed() === 'off';
  // Leaving the lobby takes any sparks still in the air with it
  useEffect(() => clearQuestFx, []);
  return (
    <ul className="lobby-quests">
      {(weekly ? [...daily, weekly] : daily).map(quest => {
        const key = questKey(quest.scope, quest.id);
        return (
          <QuestRow
            key={key}
            quest={quest}
            shown={key in shownProgress ? shownProgress[key] : undefined}
            revealPhase={revealing?.key === key ? revealing.phase : null}
            when={quest.scope === 'weekly' ? weeklyLabel(weeklyResetAt, Date.now()) : null}
            still={still}
          />
        );
      })}
    </ul>
  );
};

// The Binder tile. An achievement's shards land in it (shardFlight.ts): its blue glow is laid over it, so nothing
// changes its size. Leaving the lobby takes any shards still in the air with it.
const BinderTile: React.FC<{ onOpen(): void }> = ({ onOpen }) => {
  useEffect(() => clearShardFx, []);
  return (
    <button type="button" className="lobby-tile binder-tile" data-tutorial="collection" onClick={onOpen}>
      <BinderIcon className="lobby-tile-icon" />
      <span>Binder</span>
      <i className="lobby-tile-glow" aria-hidden="true" />
    </button>
  );
};

// The player's ledger beside the table: who you are, today's quests, your collection, Shop and Binder.
const PlayerPanel: React.FC<PlayerPanelProps> = ({
  username, profileIcon, record, daily, weekly, weeklyResetAt, shownProgress, revealing, resetText, collection,
  onOpenProfile, onOpenShop, onOpenBinder,
}) => (
  <aside className="lobby-panel">
    <div className="lobby-who">
      {/* The portrait and the name both open the profile */}
      <button type="button" className="lobby-portrait" onClick={onOpenProfile} aria-label="Open profile" title="Profile">
        {profileIcon && <img src={heroImageUrl(config.IMAGE_BASE_URL, profileIcon)} alt="" />}
      </button>
      <div className="lobby-who-text">
        <h2 className="lobby-who-name">
          <button type="button" className="lobby-name-btn" onClick={onOpenProfile} aria-label={`${username}, open profile`} title="Profile">
            {username}
          </button>
        </h2>
        {record && <small className="lobby-record">{record}</small>}
      </div>
    </div>

    <div className="lobby-sec">
      <h3 className="lobby-sec-title">Quests</h3>
      <small className="lobby-sec-note">{resetText}</small>
    </div>
    {daily.length === 0 && !weekly ? (
      <p className="lobby-empty">No quests today. New ones arrive at midnight UTC.</p>
    ) : (
      <QuestList daily={daily} weekly={weekly} weeklyResetAt={weeklyResetAt} shownProgress={shownProgress} revealing={revealing} />
    )}

    {collection && (
      <div className="lobby-collection">
        <div className="lobby-sec">
          <h3 className="lobby-sec-title">Collection</h3>
          <small className="lobby-sec-note">{collection.owned} of {collection.total} heroes</small>
        </div>
        <div className="lobby-collection-body">
          <div className="lobby-quest-bar">
            <i style={{ width: `${collection.total ? (collection.owned / collection.total) * 100 : 0}%` }} />
          </div>
          <div className="lobby-collection-counts">
            <Icon name="star" size={14} className="lobby-fav-star" />
            <span>{collection.favorites} {collection.favorites === 1 ? 'favourite' : 'favourites'}</span>
            {collection.holo !== null && (
              <>
                <span className="lobby-dot" aria-hidden="true">·</span>
                <span className="lobby-holo-count">{collection.holo} holographic</span>
              </>
            )}
          </div>
        </div>
      </div>
    )}

    <div className="lobby-tiles">
      <button type="button" className="lobby-tile shop-tile" onClick={onOpenShop}>
        <ShopIcon className="lobby-tile-icon" />
        <span>Shop</span>
      </button>
      <BinderTile onOpen={onOpenBinder} />
    </div>
  </aside>
);

export default PlayerPanel;
