import React from 'react';
import Coin from '../Coin';
import Icon from '../ui/Icon';
import { ShopIcon, BinderIcon } from '../LobbyIcons';
import config from '../../config';
import { QuestView } from '../../types';
import { questKey } from '../../lobby/revealOrder';
import type { RevealPhase } from '../../lobby/useLobbyReveals';
import { collectionSummary, heroImageUrl } from '../../lobby/lobbyRules';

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
      <ul className="lobby-quests">
        {(weekly ? [...daily, weekly] : daily).map(quest => {
          const key = questKey(quest.scope, quest.id);
          const pending = key in shownProgress;
          const phase = revealing?.key === key ? revealing.phase : null;
          const stamped = phase !== null && STAMPED.includes(phase);
          // A quest with a reveal still to play is done only once its reveal stamps it
          const isDone = quest.completed && (!pending || stamped);
          const progress = pending ? shownProgress[key] : quest.progress;
          const percent = isDone ? 100 : Math.max(0, Math.min(100, (progress / Math.max(1, quest.target)) * 100));
          const isWeekly = quest.scope === 'weekly';
          const classes = ['lobby-quest'];
          if (isWeekly) classes.push('lobby-quest--weekly');
          if (isDone) classes.push('completed');
          if (phase) classes.push('is-revealing');
          if (isDone && pending) classes.push('just-completed');
          return (
            <li key={key} className={classes.join(' ')} data-quest={key} data-phase={phase ?? undefined}>
              {isWeekly && <span className="lobby-quest-when">{weeklyLabel(weeklyResetAt, Date.now())}</span>}
              <div className="lobby-quest-top">
                <span className="lobby-quest-text">{quest.text}</span>
                <span className="lobby-quest-progress">
                  {isDone ? <Icon name="check" title="Done" /> : `${progress}/${quest.target}`}
                </span>
              </div>
              <div className="lobby-quest-foot">
                <div className="lobby-quest-bar"><i style={{ width: `${percent}%` }} /></div>
                <span className={`lobby-quest-reward${isDone ? ' is-paid' : ''}`}>
                  <Coin /><span>{quest.reward.coins}</span>
                  <span className="lobby-dot" aria-hidden="true">·</span>
                  <span>{quest.reward.xp} XP</span>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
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
      <button type="button" className="lobby-tile binder-tile" data-tutorial="collection" onClick={onOpenBinder}>
        <BinderIcon className="lobby-tile-icon" />
        <span>Binder</span>
      </button>
    </div>
  </aside>
);

export default PlayerPanel;
