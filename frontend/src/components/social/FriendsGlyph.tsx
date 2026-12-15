import React from 'react';

// The two-people mark on every Friends button.
const FriendsGlyph: React.FC = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="9" cy="8" r="4" />
    <path d="M1.5 21c0-4 3.4-7 7.5-7s7.5 3 7.5 7z" />
    <circle cx="17.5" cy="9" r="3" />
    <path d="M17 14.2c3.2.2 5.5 2.6 5.5 5.8h-4" />
  </svg>
);

export default FriendsGlyph;
