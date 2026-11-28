import React from 'react';
import Shard from '../ui/Shard';
import type { Reveal } from '../../types';
import type { RevealPhase } from '../../lobby/useLobbyReveals';

interface AchievementRevealProps {
  reveal: Reveal;
  phase: RevealPhase;
  still: boolean;
  onSkip(): void;
}

const KICKER = { hard: 'Hard feat', very_hard: 'Very hard feat' } as const;

// One achievement step or feat (or the day-one summary) on its plaque, in the lobby after a battle. It plays by
// itself; a tap anywhere skips it. The look and motion come from AchievementReveal.css (Task 24).
const AchievementReveal: React.FC<AchievementRevealProps> = ({ reveal, phase, still, onSkip }) => {
  if (reveal.kind === 'quest') return null;

  let modifier: string;
  let kicker: string;
  let name: string;
  let sub: string | null = null;
  if (reveal.kind === 'summary') {
    modifier = 'summary';
    kicker = 'Achievements';
    name = `Past play earned ${reveal.steps} achievement ${reveal.steps === 1 ? 'step' : 'steps'}`;
  } else {
    modifier = reveal.strength;
    kicker = reveal.strength === 'normal' ? `Step ${reveal.step ?? 1}` : KICKER[reveal.strength];
    name = reveal.text;
    const parts = [
      reveal.hero,
      reveal.tab === 'rare' ? 'Rare feat' : null,
      reveal.stepTarget !== null ? `${reveal.stepTarget} / ${reveal.stepTarget}` : null,
    ].filter(Boolean);
    sub = parts.length > 0 ? parts.join(' · ') : null;
  }

  return (
    <div
      className={`ach-reveal ach-reveal--${phase}${still ? ' ach-reveal--still' : ''}`}
      role="status"
      onClick={event => { event.stopPropagation(); onSkip(); }}
    >
      <div className={`ach-plaque ach-plaque--${modifier}`}>
        <span className="ach-plaque-kicker">{kicker}</span>
        <span className="ach-plaque-name">{name}</span>
        {sub && <span className="ach-plaque-sub">{sub}</span>}
        <span className="ach-plaque-shards"><Shard /><span>+{reveal.shards} shards</span></span>
      </div>
    </div>
  );
};

export default AchievementReveal;
