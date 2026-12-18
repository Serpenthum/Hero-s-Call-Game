import React, { useState } from 'react';
import config from '../../config';
import { heroArtUrl } from '../../heroArt';

interface FriendAvatarProps {
  name: string;
  // Their profile hero; without one (or when its picture does not load) the first letter of the name shows
  icon?: string | null;
  online?: boolean;
}

// The round picture beside a player's name in Friends, the chat and the message pill
const FriendAvatar: React.FC<FriendAvatarProps> = ({ name, icon, online }) => {
  const [failedIcon, setFailedIcon] = useState<string | null>(null);
  const showIcon = !!icon && failedIcon !== icon;
  return (
    <span className={`fd-av${online ? ' fd-av--on' : ''}${showIcon ? ' fd-av--pic' : ''}`} aria-hidden="true">
      {showIcon
        ? <img src={heroArtUrl(icon, config.IMAGE_BASE_URL)} alt="" draggable={false} onError={() => setFailedIcon(icon)} />
        : name.charAt(0).toUpperCase()}
      {online && <i className="fd-dot" />}
    </span>
  );
};

export default FriendAvatar;
