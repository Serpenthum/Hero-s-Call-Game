import React, { useState, useEffect } from 'react';
import XPBar from './XPBar';
import Coin from './Coin';
import type { CoinLine } from '../types';
import '../styles/RewardsDisplay.css';

interface RewardsDisplayProps {
  oldXP: number;
  newXP: number;
  xpGained: number;
  oldLevel: number;
  newLevel: number;
  oldVictoryPoints: number;
  newVictoryPoints: number;
  victoryPointsGained: number;
  leveledUp: boolean;
  coinLines?: CoinLine[]; // one line for each thing that paid coins; missing from old servers
}

// The battle's coin lines, plus one for a level up's coins (the coins gained that no line accounts for)
function linesShown(coinLines: CoinLine[], victoryPointsGained: number, leveledUp: boolean): CoinLine[] {
  const fromLines = coinLines.reduce((sum, line) => sum + line.coins, 0);
  const levelUpCoins = leveledUp ? victoryPointsGained - fromLines : 0;
  return levelUpCoins > 0 ? [...coinLines, { label: 'Level up', coins: levelUpCoins, bonus: false }] : coinLines;
}

const RewardsDisplay: React.FC<RewardsDisplayProps> = ({
  newXP,
  xpGained,
  newLevel,
  oldVictoryPoints,
  newVictoryPoints,
  victoryPointsGained,
  leveledUp,
  coinLines
}) => {
  // No lines (an old server, or a friend who left early): the single amount, as before
  const lines = coinLines && coinLines.length > 0 ? linesShown(coinLines, victoryPointsGained, leveledUp) : null;
  const coinsGained = lines ? lines.reduce((sum, line) => sum + line.coins, 0) : victoryPointsGained;
  const [displayVP, setDisplayVP] = useState(oldVictoryPoints);
  const [isVPAnimating, setIsVPAnimating] = useState(false);
  const [showContent, setShowContent] = useState(false);

  // Delay showing content by 1 second
  useEffect(() => {
    const timer = setTimeout(() => {
      setShowContent(true);
    }, 1000);
    return () => clearTimeout(timer);
  }, []);

  // Animate Victory Points counter after content is shown
  useEffect(() => {
    if (victoryPointsGained > 0 && showContent) {
      setIsVPAnimating(true);
      
      const duration = 2500; // 2.5 seconds for slower animation
      const startTime = Date.now();
      const startVP = oldVictoryPoints;
      const endVP = newVictoryPoints;

      const animateVP = () => {
        const elapsed = Date.now() - startTime;
        const progress = Math.min(elapsed / duration, 1);
        
        // Ease-out animation
        const easedProgress = 1 - Math.pow(1 - progress, 3);
        const currentVP = startVP + (endVP - startVP) * easedProgress;
        
        setDisplayVP(Math.floor(currentVP));

        if (progress < 1) {
          requestAnimationFrame(animateVP);
        } else {
          setIsVPAnimating(false);
        }
      };

      requestAnimationFrame(animateVP);
    }
  }, [oldVictoryPoints, newVictoryPoints, victoryPointsGained, showContent]);

  return (
    <div className="rewards-display">
      <h3 className="rewards-title">Battle Rewards</h3>
      
      {showContent && (
        <div className="rewards-content">
          {/* XP Section */}
          <div className="reward-section xp-section">
            <div className="reward-label">
              <span className="label-text">Experience Points</span>
              {xpGained > 0 && (
                <span className="reward-gain xp-gain">+{xpGained} XP</span>
              )}
            </div>
            <div className="xp-bar-wrapper">
              <div className="level-indicator">
                Level {newLevel}
                {leveledUp && <span className="level-up-badge">LEVEL UP!</span>}
              </div>
              <XPBar 
                currentXP={newXP} 
                level={newLevel} 
                animated={true}
                xpGained={xpGained}
                leveledUp={leveledUp}
              />
            </div>
          </div>

          {/* Victory Points Section */}
          <div className="reward-section vp-section">
            <div className="reward-label">
              {lines && <span className="label-text">Coins</span>}
              {coinsGained > 0 && (
                <span className="reward-gain vp-gain">+{coinsGained}</span>
              )}
            </div>
            {lines && (
              <ul className="reward-lines">
                {lines.map((line, i) => (
                  <li key={i} className={`reward-line${line.bonus ? ' reward-line--bonus' : ''}`}>
                    <span className="reward-line-label">{line.label}</span>
                    <b className="reward-line-coins">+{line.coins} <Coin /></b>
                  </li>
                ))}
              </ul>
            )}
            <div className={lines ? 'vp-display reward-total' : 'vp-display'}>
              {lines && <span className="reward-total-label">Your coins</span>}
              <div className={`vp-counter ${isVPAnimating ? 'animating' : ''}`}>
                <Coin className="vp-icon" />
                <span className="vp-number">{displayVP}</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default RewardsDisplay;
