import React, { useEffect, useState } from 'react';
import { socketService } from '../socketService';
import GameWindow from './ui/GameWindow';
import '../styles/Switch.css';
import '../styles/SettingsModal.css';
import {
  AnimSpeed,
  getAnimSpeed,
  setAnimSpeed,
  getAutoEndTurnEnabled,
  setAutoEndTurnEnabled,
  sfx
} from '../battleAnimations';
import { getHoloEffects, setHoloEffects } from '../holoSetting';
import {
  getSfxEnabled,
  setSfxEnabled,
  getSfxVolume,
  setSfxVolume,
  getMusicEnabled,
  setMusicEnabled,
  getMusicVolume,
  setMusicVolume
} from '../sound/settings';
import { CREDITS_TEXT } from '../sound/credits';

interface SettingsModalProps {
  onClose: () => void;
}

const SPEED_OPTIONS: Array<{ value: AnimSpeed; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'fast', label: 'Fast' },
  { value: 'normal', label: 'Normal' }
];

const SettingsModal: React.FC<SettingsModalProps> = ({ onClose }) => {
  const [speed, setSpeed] = useState<AnimSpeed>(getAnimSpeed);
  const [sfxOn, setSfxOn] = useState(getSfxEnabled);
  const [volume, setVolume] = useState(() => Math.round(getSfxVolume() * 100));
  const [musicOn, setMusicOn] = useState(getMusicEnabled);
  const [musicVolume, setMusicVolumeState] = useState(() => Math.round(getMusicVolume() * 100));
  const [autoEnd, setAutoEnd] = useState(getAutoEndTurnEnabled);
  const [holoOn, setHoloOn] = useState(getHoloEffects);
  // undefined = measuring, null = no answer
  const [ping, setPing] = useState<number | null | undefined>(undefined);

  useEffect(() => {
    let active = true;
    const measure = async () => {
      const result = await socketService.ping();
      if (active) setPing(result);
    };
    measure();
    const timer = window.setInterval(measure, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const pingLevel = ping === undefined ? '' : ping === null ? 'bad' : ping < 100 ? 'good' : ping < 250 ? 'ok' : 'bad';
  const pingHint = ping === null
    ? 'No response from the server'
    : ping === undefined
      ? 'Measuring...'
      : ping < 100 ? 'Connection is fast' : ping < 250 ? 'Some delay on clicks is expected' : 'Slow connection: clicks will feel laggy';

  const changeSpeed = (value: AnimSpeed) => {
    setAnimSpeed(value);
    setSpeed(value);
  };

  const toggleSfx = () => {
    setSfxEnabled(!sfxOn);
    setSfxOn(!sfxOn);
  };

  const changeVolume = (value: number) => {
    setSfxVolume(value / 100);
    setVolume(value);
  };

  const toggleMusic = () => {
    setMusicEnabled(!musicOn);
    setMusicOn(!musicOn);
  };

  const changeMusicVolume = (value: number) => {
    setMusicVolume(value / 100);
    setMusicVolumeState(value);
  };

  const toggleHolo = () => {
    setHoloEffects(!holoOn);
    setHoloOn(!holoOn);
  };

  const toggleAutoEnd = () => {
    setAutoEndTurnEnabled(!autoEnd);
    setAutoEnd(!autoEnd);
    socketService.setAutoEndTurn(!autoEnd);
  };

  // How far along its track a slider is filled, for the CSS that draws the track
  const fill = (percent: number) => ({ '--sett-fill': `${percent}%` }) as React.CSSProperties;

  const row = (title: string, line: string, control: React.ReactNode) => (
    <div className="sett-row">
      <div className="sett-text">
        <b>{title}</b>
        <small>{line}</small>
      </div>
      {control}
    </div>
  );

  const onOff = (label: string, on: boolean, toggle: () => void) => (
    <button
      type="button"
      className={`sett-switch${on ? ' on' : ''}`}
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={toggle}
    />
  );

  return (
    <GameWindow title="Settings" onClose={onClose} className="settings-window">
      <div className="sett">
        <div className="sett-groups">
          <section className="sett-group">
            <h3 className="sett-lab">Battle</h3>
            {row('Battle animations', 'Speed of attacks and abilities', (
              <div className="sett-seg" role="group" aria-label="Animation speed">
                {SPEED_OPTIONS.map(option => (
                  <button
                    key={option.value}
                    type="button"
                    className={speed === option.value ? 'on' : ''}
                    aria-pressed={speed === option.value}
                    onClick={() => changeSpeed(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            ))}
            {row('Auto end turn', 'Ends your turn when nothing is left to do', onOff('Auto end turn', autoEnd, toggleAutoEnd))}
            {row('Holographic shine', 'Rainbow shine on holographic cards', onOff('Holographic shine', holoOn, toggleHolo))}
          </section>

          <section className="sett-group">
            <h3 className="sett-lab">Sound</h3>
            {row('Sound effects', 'Battle and menu sounds', (
              <div className="sett-vol">
                <input
                  className="sett-slider"
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={volume}
                  disabled={!sfxOn}
                  aria-label="Sound effects volume"
                  onChange={e => changeVolume(Number(e.target.value))}
                  onPointerUp={() => sfx.hit(false)}
                  onKeyUp={() => sfx.hit(false)}
                  style={fill(volume)}
                />
                {onOff('Sound effects', sfxOn, toggleSfx)}
              </div>
            ))}
            {row('Music', 'In menus and battles', (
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
                  onChange={e => changeMusicVolume(Number(e.target.value))}
                  style={fill(musicVolume)}
                />
                {onOff('Music', musicOn, toggleMusic)}
              </div>
            ))}
            {row('Connection', pingHint, (
              <span className={`sett-ping ${pingLevel}`.trim()}>
                {ping === undefined ? '...' : ping === null ? 'No signal' : `${ping} ms`}
              </span>
            ))}
          </section>
        </div>

        <p className="sett-cred"><b>Credits</b>{CREDITS_TEXT}</p>
      </div>
    </GameWindow>
  );
};

export default SettingsModal;
