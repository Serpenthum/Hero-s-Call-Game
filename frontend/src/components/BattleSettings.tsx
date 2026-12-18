import React, { useEffect, useRef, useState } from 'react';
import Icon from './ui/Icon';
import '../styles/Switch.css';
import '../styles/SettingsModal.css';
import '../styles/BattleSettings.css';
import { AnimSpeed, getAnimSpeed, getQuickDice, onQuickDiceChange, setAnimSpeed, setQuickDice, sfx } from '../battleAnimations';
import {
  getMusicEnabled, getMusicVolume, getSfxEnabled, getSfxVolume,
  setMusicEnabled, setMusicVolume, setSfxEnabled, setSfxVolume
} from '../sound/settings';

// The battle's gear button (bottom right, where Surrender used to float) and its small window: music, sound effects,
// Quick dice, animation speed and Surrender (David, 2026-12-17). The same settings as the main Settings window.
interface BattleSettingsProps {
  // Surrender is offered only to a player in a real battle (not spectators, not the tutorial)
  canSurrender: boolean;
  // Quick dice is hidden in the tutorial (it stays slow so every animation is seen)
  showQuickDice: boolean;
  onSurrender: () => void;
}

const SPEEDS: Array<{ value: AnimSpeed; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'fast', label: 'Fast' },
  { value: 'normal', label: 'Normal' }
];

const fill = (percent: number) => ({ '--sett-fill': `${percent}%` }) as React.CSSProperties;

const BattleSettings: React.FC<BattleSettingsProps> = ({ canSurrender, showQuickDice, onSurrender }) => {
  const [open, setOpen] = useState(false);
  const [speed, setSpeed] = useState<AnimSpeed>(getAnimSpeed);
  const [quick, setQuick] = useState<boolean>(getQuickDice);
  const [sfxOn, setSfxOn] = useState(getSfxEnabled);
  const [sfxVolume, setSfxVolumeShown] = useState(() => Math.round(getSfxVolume() * 100));
  const [musicOn, setMusicOn] = useState(getMusicEnabled);
  const [musicVolume, setMusicVolumeShown] = useState(() => Math.round(getMusicVolume() * 100));
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => onQuickDiceChange(setQuick), []);

  // A tap outside the window, or Escape, closes it
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const switchButton = (label: string, on: boolean, toggle: () => void) => (
    <button
      type="button"
      className={`sett-switch sett-switch--small${on ? ' on' : ''}`}
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={toggle}
    />
  );

  return (
    <div className="battle-settings" ref={boxRef}>
      {open && (
        <div className="battle-settings-window" role="dialog" aria-label="Battle settings">
          <div className="battle-settings-row">
            <span>Music</span>
            <div className="sett-vol">
              <input
                className="sett-slider"
                type="range"
                min={0}
                max={100}
                step={1}
                value={musicVolume}
                disabled={!musicOn}
                aria-label="Music volume"
                onChange={e => { const v = Number(e.target.value); setMusicVolume(v / 100); setMusicVolumeShown(v); }}
                style={fill(musicVolume)}
              />
              {switchButton('Music', musicOn, () => { setMusicEnabled(!musicOn); setMusicOn(!musicOn); })}
            </div>
          </div>
          <div className="battle-settings-row">
            <span>Sound effects</span>
            <div className="sett-vol">
              <input
                className="sett-slider"
                type="range"
                min={0}
                max={100}
                step={1}
                value={sfxVolume}
                disabled={!sfxOn}
                aria-label="Sound effects volume"
                onChange={e => { const v = Number(e.target.value); setSfxVolume(v / 100); setSfxVolumeShown(v); }}
                onPointerUp={() => sfx.hit(false)}
                onKeyUp={() => sfx.hit(false)}
                style={fill(sfxVolume)}
              />
              {switchButton('Sound effects', sfxOn, () => { setSfxEnabled(!sfxOn); setSfxOn(!sfxOn); })}
            </div>
          </div>
          <div className="battle-settings-row">
            <span>Animations</span>
            <div className="sett-seg" role="group" aria-label="Animation speed">
              {SPEEDS.map(option => (
                <button
                  key={option.value}
                  type="button"
                  className={speed === option.value ? 'on' : ''}
                  aria-pressed={speed === option.value}
                  onClick={() => { setAnimSpeed(option.value); setSpeed(option.value); }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          {/* With animations Off there are no dice to speed up */}
          {showQuickDice && speed !== 'off' && (
            <div className="battle-settings-row battle-settings-row--inline">
              <span>Quick dice</span>
              {switchButton('Quick dice', quick, () => setQuickDice(!quick))}
            </div>
          )}
          {canSurrender && (
            <button
              type="button"
              className="ui-btn ui-btn--danger battle-settings-surrender"
              onClick={() => { setOpen(false); onSurrender(); }}
            >
              <Icon name="flag" />
              Surrender
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        className={`ui-btn battle-settings-button${open ? ' open' : ''}`}
        aria-label="Battle settings"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="gear" size={20} />
      </button>
    </div>
  );
};

export default BattleSettings;
