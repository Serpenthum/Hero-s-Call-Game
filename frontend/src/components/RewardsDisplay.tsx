import React, { useState, useEffect, useMemo, useRef } from 'react';
import XPBar from './XPBar';
import Coin from './Coin';
import { getAnimSpeed } from '../battleAnimations';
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

// The coin lines come in one after another (the mockup's battle-end), counted from when the content appears
const CONTENT_MS = 1000;      // the box's content appears
const LINES_LEAD_MS = 400;    // then the XP bar has the stage to itself
const LINE_WAIT_MS = 250;     // the pause before a plain line
const BONUS_WAIT_MS = 520;    // a longer one before a gold bonus line
const LINE_COUNT_MS = 300;    // the total climbs by the line's coins
const COUNT_STEPS_MAX = 24;

// The battle's coin lines, plus one for a level up's coins (the coins gained that no line accounts for)
function linesShown(coinLines: CoinLine[], victoryPointsGained: number, leveledUp: boolean): CoinLine[] {
  const fromLines = coinLines.reduce((sum, line) => sum + line.coins, 0);
  const levelUpCoins = leveledUp ? victoryPointsGained - fromLines : 0;
  return levelUpCoins > 0 ? [...coinLines, { label: 'Level up', coins: levelUpCoins, bonus: false }] : coinLines;
}

const sumCoins = (lines: CoinLine[]) => lines.reduce((sum, line) => sum + line.coins, 0);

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
  const linesNow = coinLines && coinLines.length > 0 ? linesShown(coinLines, victoryPointsGained, leveledUp) : null;
  const linesKey = linesNow ? linesNow.map(line => `${line.label}|${line.coins}|${line.bonus ? 1 : 0}`).join(';') : '';
  // The same lines keep the same list, so a parent drawing again does not restart them
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lines = useMemo(() => linesNow, [linesKey]);
  const coinsGained = lines ? sumCoins(lines) : victoryPointsGained;

  // "Battle animations: off" (which also follows reduced motion): everything stands at its final value at once.
  // A tap on the box does the same to a box that is still moving.
  const [still] = useState(() => getAnimSpeed() === 'off');
  const [skipped, setSkipped] = useState(false);
  const atEnd = still || skipped;

  const [displayVP, setDisplayVP] = useState(oldVictoryPoints);
  const [isVPAnimating, setIsVPAnimating] = useState(false);
  const [showContent, setShowContent] = useState(still);
  const [shown, setShown] = useState(0);   // how many lines have come in
  const [landed, setLanded] = useState(0); // how many lines the total has finished counting
  const shownRef = useRef(0);
  // The highest total and "+N" this box has had on screen. Coin numbers only ever climb: lines that arrive after
  // the single amount has started counting (a Survival bonus on a slow day) carry on from what is showing.
  // A box with another starting balance is another battle's, and starts afresh.
  const floor = useRef({ from: oldVictoryPoints, coins: oldVictoryPoints, gain: 0 });
  if (floor.current.from !== oldVictoryPoints) {
    floor.current = { from: oldVictoryPoints, coins: oldVictoryPoints, gain: 0 };
  }

  // Delay showing content by 1 second
  useEffect(() => {
    if (atEnd) return;
    const timer = setTimeout(() => {
      setShowContent(true);
    }, CONTENT_MS);
    return () => clearTimeout(timer);
  }, [atEnd]);

  // With lines: each comes in after its pause, and the total climbs by its coins. More lines arriving later
  // (a Survival bonus joining its battle's box) carry on from the lines already in.
  useEffect(() => {
    if (!lines || !showContent || atEnd) return;
    setIsVPAnimating(false);
    const from = Math.min(shownRef.current, lines.length);
    if (from === lines.length) {
      setDisplayVP(newVictoryPoints);
      return;
    }
    const timers: ReturnType<typeof setTimeout>[] = [];
    let have = oldVictoryPoints + sumCoins(lines.slice(0, from));
    setDisplayVP(have);
    let at = from === 0 ? LINES_LEAD_MS : 0;
    for (let i = from; i < lines.length; i++) {
      const start = have;
      // The last line lands on the true balance
      const end = i === lines.length - 1 ? newVictoryPoints : have + lines[i].coins;
      at += lines[i].bonus ? BONUS_WAIT_MS : LINE_WAIT_MS;
      timers.push(setTimeout(() => {
        shownRef.current = i + 1;
        setShown(i + 1);
      }, at));
      const steps = Math.min(Math.abs(end - start), COUNT_STEPS_MAX);
      for (let step = 1; step <= steps; step++) {
        timers.push(setTimeout(() => {
          setDisplayVP(Math.round(start + (end - start) * step / steps));
        }, at + LINE_COUNT_MS * step / steps));
      }
      at += LINE_COUNT_MS;
      // The total swells as its count lands (not when the screen already showed more than this)
      if (end > floor.current.coins) timers.push(setTimeout(() => setLanded(i + 1), at));
      have = end;
    }
    return () => timers.forEach(clearTimeout);
  }, [lines, showContent, atEnd, oldVictoryPoints, newVictoryPoints]);

  // Without lines: animate the counter after content is shown
  useEffect(() => {
    if (lines || atEnd) return;
    if (victoryPointsGained > 0 && showContent) {
      setIsVPAnimating(true);
      let stopped = false;

      const duration = 2500; // 2.5 seconds for slower animation
      const startTime = Date.now();
      const startVP = oldVictoryPoints;
      const endVP = newVictoryPoints;

      const animateVP = () => {
        if (stopped) return;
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
      return () => { stopped = true; };
    }
  }, [lines, atEnd, oldVictoryPoints, newVictoryPoints, victoryPointsGained, showContent]);

  // A tap ends the motion: every line in, the true balance, the XP bar at its new value
  const skip = () => {
    if (atEnd) return;
    setSkipped(true);
    setShowContent(true);
  };

  const linesIn = lines ? (atEnd ? lines.length : Math.min(shown, lines.length)) : 0;
  // At the end the true values show; on the way there, never less than the box has already shown
  const gainOfLines = lines ? sumCoins(lines.slice(0, linesIn)) : coinsGained;
  const gainShown = atEnd ? coinsGained : Math.max(gainOfLines, floor.current.gain);
  const coinsShown = atEnd ? newVictoryPoints : Math.max(displayVP, floor.current.coins);
  if (showContent) {
    floor.current.coins = coinsShown;
    floor.current.gain = gainShown;
  }

  return (
    <div className={`rewards-display${atEnd ? ' rewards-display--still' : ''}`} onClick={skip}>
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
                key={atEnd ? 'still' : 'moving'}
                currentXP={newXP}
                level={newLevel}
                animated={!atEnd}
                xpGained={xpGained}
                leveledUp={leveledUp && !atEnd}
              />
            </div>
          </div>

          {/* Victory Points Section */}
          <div className="reward-section vp-section">
            <div className="reward-label">
              {lines && <span className="label-text">Coins</span>}
              {coinsGained > 0 && (
                <span
                  key={atEnd ? 'end' : gainShown}
                  className={`reward-gain vp-gain${!atEnd && linesIn > 0 && gainOfLines >= gainShown ? ' vp-gain--bump' : ''}`}
                >
                  +{gainShown}{lines && <Coin />}
                </span>
              )}
            </div>
            {lines && (
              <ul className="reward-lines">
                {lines.map((line, i) => (
                  <li
                    key={i}
                    className={`reward-line${line.bonus ? ' reward-line--bonus' : ''}${
                      i >= linesIn ? ' reward-line--waiting' : atEnd ? '' : ' reward-line--in'}`}
                  >
                    <span className="reward-line-label">{line.label}</span>
                    <b className="reward-line-coins">+{line.coins} <Coin /></b>
                  </li>
                ))}
              </ul>
            )}
            <div className={lines ? 'vp-display reward-total' : 'vp-display'}>
              {lines && <span className="reward-total-label">Your coins</span>}
              <div className={`vp-counter ${isVPAnimating && !atEnd ? 'animating' : ''}`}>
                <Coin className="vp-icon" />
                <span
                  key={atEnd ? 'end' : landed}
                  className={`vp-number${!atEnd && landed > 0 ? ' vp-number--bump' : ''}`}
                >
                  {coinsShown}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default RewardsDisplay;
