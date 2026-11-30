import React, { useState } from 'react';
import GameWindow from './ui/GameWindow';
import CloseButton from './CloseButton';
import { Hero } from '../types';
import config from '../config';
import useProfileData from '../profile/useProfileData';
import { pictureChoices, winRate } from '../profile/profileRules';
import '../styles/ProfileModal.css';

interface User {
  id: number;
  username: string;
  victory_points: number;
  survival_wins: number;
  survival_losses: number;
  survival_used_heroes: string[];
  available_heroes: string[];
}

interface ProfileModalProps {
  user: User;
  allHeroes: Hero[];
  isOpen: boolean;
  onClose: () => void;
  onIconChange?: (heroName: string) => void;
  onOpenHowToPlay?: () => void;
  onOpenSettings?: () => void;
  // Dev screens only: the picture chooser is open from the start
  startWithChooser?: boolean;
}

const BEST_RUN_DOTS = 7; // a Survival run ends at seven wins

const heroPicture = (name: string) =>
  `${config.IMAGE_BASE_URL}/hero-images/${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.webp`;

// A picture that fails to load leaves its leather frame empty
const hideBroken = (e: React.SyntheticEvent<HTMLImageElement>) => { e.currentTarget.style.visibility = 'hidden'; };

const QuestionIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M5.2 5.6a2.9 2.9 0 1 1 4.4 2.5c-.9.6-1.6 1.1-1.6 2.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
    <circle cx="8" cy="13.3" r="1.2" fill="currentColor" />
  </svg>
);

const GearIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="currentColor"
      d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.6-.22l-2.39.96a7.03 7.03 0 0 0-1.63-.94l-.36-2.54a.5.5 0 0 0-.5-.42h-3.84a.5.5 0 0 0-.5.42l-.36 2.54c-.59.24-1.13.56-1.63.94l-2.39-.96a.5.5 0 0 0-.6.22L2.7 8.84a.5.5 0 0 0 .12.64l2.03 1.58c-.04.31-.07.63-.07.94s.03.63.07.94L2.82 14.52a.5.5 0 0 0-.12.64l1.92 3.32c.13.22.39.3.6.22l2.39-.96c.5.38 1.04.7 1.63.94l.36 2.54c.04.24.25.42.5.42h3.84c.25 0 .46-.18.5-.42l.36-2.54c.59-.24 1.13-.56 1.63-.94l2.39.96c.22.09.47 0 .6-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"
    />
  </svg>
);

const PenIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 14l1-4 8-8 3 3-8 8z" fill="currentColor" /></svg>
);

// The profile window. One markup for both sizes: ProfileModal.css lays it out as three columns on a computer and
// as two on a sideways phone, where the words marked "prof-pc" are left out ("Best Survival", "86 times").
const ProfileModal: React.FC<ProfileModalProps> = ({ user, allHeroes, isOpen, onClose, onIconChange, onOpenHowToPlay, onOpenSettings, startWithChooser = false }) => {
  const { stats, loading, collection, mostPlayed, level, saveIcon } = useProfileData(user, allHeroes, isOpen);
  const [showChooser, setShowChooser] = useState(startWithChooser);

  if (!isOpen) return null;

  const tools = (
    <>
      {onOpenHowToPlay && (
        <button type="button" className="gw-tool" onClick={onOpenHowToPlay}><QuestionIcon />How to play</button>
      )}
      {onOpenSettings && (
        <button type="button" className="gw-tool" onClick={onOpenSettings}><GearIcon />Settings</button>
      )}
    </>
  );

  // The frame shows at once; the body waits for the numbers
  if (!stats || !level) {
    return (
      <GameWindow title="Profile" onClose={onClose} tools={tools} className="profile-window">
        <p className="prof-wait">{loading ? 'Loading profile…' : 'The profile could not be loaded. Close it and try again.'}</p>
      </GameWindow>
    );
  }

  const picture = stats.profile_icon || 'Sorcerer';
  const bestRun = stats.highest_survival_run || 0;
  const tiles: { value: React.ReactNode; label: React.ReactNode; dots?: boolean }[] = [
    { value: stats.total_wins || 0, label: 'Wins' },
    { value: stats.total_losses || 0, label: 'Losses' },
    { value: winRate(stats.total_wins || 0, stats.total_losses || 0), label: 'Win rate' },
    { value: bestRun, label: <>Best Survival<span className="prof-pc"> run</span></>, dots: true },
  ];

  const pickPicture = async (name: string) => {
    if (await saveIcon(name)) {
      onIconChange?.(name);
      setShowChooser(false);
    }
  };

  return (
    <GameWindow title="Profile" onClose={onClose} tools={tools} className="profile-window">
      <div className="prof">
        <div className="prof-who">
          <button type="button" className="prof-pic" aria-label="Change picture" onClick={() => setShowChooser(true)}>
            <img src={heroPicture(picture)} alt={picture} onError={hideBroken} />
            <span className="prof-pic-strip"><PenIcon />Change picture</span>
          </button>
          <div
            className="prof-name"
            title={user.username}
            style={{ ['--name-len' as string]: Math.max(1, user.username.length) }}
          >
            {user.username}
          </div>
          {/* Room kept for the player's title: nothing is drawn here yet */}
          <div className="prof-title-room" aria-hidden="true" />
          <div className="prof-level">
            <span className="prof-medal">{level.level}</span>
            <div className="prof-level-bar">
              <div className="prof-level-text">
                <span>Level {level.level}</span>
                <span>{level.xp} / {level.needed}<span className="prof-pc"> XP</span></span>
              </div>
              <div className="prof-track">
                <i style={{ width: `${Math.max(0, Math.min(100, (level.xp / level.needed) * 100))}%` }} />
              </div>
            </div>
          </div>
        </div>

        <div className="prof-mid">
          <h3 className="prof-label prof-label-record">Record</h3>
          <div className="prof-tiles">
            {tiles.map((tile, i) => (
              <div className="prof-tile" key={i}>
                <b>{tile.value}</b>
                <span>{tile.label}</span>
                {tile.dots && (
                  <div className="prof-dots" aria-hidden="true">
                    {Array.from({ length: BEST_RUN_DOTS }, (_, d) => <i key={d} className={d < bestRun ? 'on' : undefined} />)}
                  </div>
                )}
              </div>
            ))}
          </div>
          <h3 className="prof-label prof-label-coll">Collection</h3>
          <div className="prof-coll">
            {collection.map(row => (
              <div className={`prof-row prof-row-${row.key}`} key={row.key}>
                <span className="prof-row-name">{row.label}</span>
                <div className="prof-track">
                  <i style={{ width: row.have !== null && row.of ? `${Math.min(100, (row.have / row.of) * 100)}%` : 0 }} />
                </div>
                <em>
                  {row.have === null ? '–' : (
                    <>{row.have}{row.of !== null && <span className="prof-of"> of {row.of}</span>}</>
                  )}
                </em>
              </div>
            ))}
          </div>
          {/* Room kept for the "This season" box: nothing is drawn here yet */}
          <div className="prof-season-room" aria-hidden="true" />
        </div>

        <div className="prof-most">
          <h3 className="prof-label">Most played</h3>
          {mostPlayed.length === 0 ? (
            <p className="prof-most-none">Play a battle to see your most played heroes.</p>
          ) : (
            <div className="prof-most-list">
              {mostPlayed.map(({ hero, times }, i) => (
                <div className={`prof-mp${i === 0 ? ' prof-mp-top' : ''}`} key={hero.name}>
                  <div className="prof-mp-pic"><img src={heroPicture(hero.name)} alt="" onError={hideBroken} /></div>
                  <div className="prof-mp-text">
                    <b>{hero.name}</b>
                    <span className="prof-used"><span className="prof-pc">Played </span>{times} {times === 1 ? 'time' : 'times'}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* The picture chooser, in its plain form: the next step redraws it as its own window */}
      {showChooser && (
        <div className="icon-selector-overlay">
          <div className="icon-selector">
            <div className="icon-selector-header">
              <h3>Choose your picture</h3>
              <CloseButton onClick={() => setShowChooser(false)} />
            </div>
            <div className="available-icons">
              {pictureChoices(allHeroes, user.available_heroes, picture).map(hero => (
                <button
                  type="button"
                  key={hero.name}
                  className={`icon-option${hero.name === picture ? ' selected' : ''}`}
                  onClick={() => pickPicture(hero.name)}
                >
                  <span className="icon-option-image">
                    <img src={heroPicture(hero.name)} alt="" decoding="async" loading="lazy" onError={hideBroken} />
                  </span>
                  <span className="icon-option-name">{hero.name}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </GameWindow>
  );
};

export default ProfileModal;
