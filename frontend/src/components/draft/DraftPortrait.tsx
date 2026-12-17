import React from 'react';
import config from '../../config';
import { heroArtUrl } from '../../heroArt';
import { Hero } from '../../types';
import { useCardReader } from '../../cards/CardReader';
import { useLongPress } from '../../cards/useLongPress';
import { getHoloEffects } from '../../holoSetting';

export const heroImage = (name: string): string => heroArtUrl(name, config.IMAGE_BASE_URL);

interface DraftPortraitProps {
  hero: Hero;
  enemy?: boolean;
  onRead(hero: Hero): void;
}

/** A round hero portrait: tap shows the card (onRead), hold or right-click opens the large reader. */
const DraftPortrait: React.FC<DraftPortraitProps> = ({ hero, enemy = false, onRead }) => {
  const reader = useCardReader();
  const press = useLongPress(() => reader.open(hero, { holo: !!hero.holo }));
  const classes = ['draft-portrait', enemy ? 'draft-portrait--enemy' : '', hero.holo && getHoloEffects() ? 'draft-portrait--holo' : '']
    .filter(Boolean)
    .join(' ');
  return (
    <button
      type="button"
      className={classes}
      title={hero.name}
      aria-label={hero.name}
      data-name={hero.name}
      onClick={() => onRead(hero)}
      {...press}
    >
      <img src={heroImage(hero.name)} alt="" draggable={false} decoding="async" />
    </button>
  );
};

export default DraftPortrait;
