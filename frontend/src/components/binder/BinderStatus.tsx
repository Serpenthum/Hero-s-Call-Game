// The line under the book. Cards: which page, how many heroes are owned, how many are holographic. Achievements:
// which page, how many steps are done and the shards they paid.
import React from 'react';

export const BinderStatus: React.FC<{ text: React.ReactNode }> = ({ text }) => (
  <p className="binder-status" aria-live="polite">{text}</p>
);
