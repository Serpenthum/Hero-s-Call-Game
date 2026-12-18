import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Coin from './Coin';
import Icon from './ui/Icon';
import config from '../config';
import { heroArtUrl } from '../heroArt';
import { getAnimSpeed, speedFactor } from '../battleAnimations';
import { battleEndPlan, type EndPlan, type EndRewards } from '../battle/battleEnd';
import '../styles/BattleEnd.css';

// The end of a battle, with no box: the title lands on the dimmed battlefield, the team lines up (survivors lit,
// the fallen grey), the win plaque comes in and each living hero pays its coin, the bonuses are stamped, the coins
// fly to the coin pill, the XP bar fills. A tap ends the motion with everything at its final value; "Battle
// animations: off" (which also follows reduced motion) shows it that way from the start.

export type BattleEndTone = 'win' | 'loss' | 'tie' | 'plain';

export interface BattleEndHero {
  name: string;
  alive: boolean;
}

interface BattleEndProps {
  tone: BattleEndTone;
  title: string;
  // Why the battle ended, for the endings that need saying (a tie, sudden death, a disconnect, the tutorial)
  message?: string | null;
  team: BattleEndHero[];
  rewards?: EndRewards | null;
  mode?: string | null;
  onReturn?: () => void;
}

// The sequence, in ms (the mockup's option C)
const PURSE_MS = 500;
const TEAM_MS = 900;
const TEAM_GAP_MS = 130;
const REWARDS_MS = 1750;       // the first plaque, at the earliest
const SETTLE_MS = 250;         // rewards that have just arrived may still be joined by their coin lines
const NO_REWARDS_MS = 900;     // with no rewards by then, the button comes in without them
const BONUS_WAIT_MS = 620;
const PLAIN_WAIT_MS = 250;
const PLAQUE_MS = 450;
const PLAQUE_FLY_MS = 200;
const BONUS_FLY_MS = 330;
const HERO_MS = 380;
const HERO_FLY_MS = 260;
const XP_LEAD_MS = 650;
const XP_START_MS = 350;
const XP_FILL_MS = 900;
const XP_FILL_UP_MS = 650;
const XP_UP_MS = 700;
const XP_REFILL_MS = 500;
const LEVEL_COINS_MS = 500;
const COUNT_MS = 260;
const FLY_MS = 620;
const FLY_GAP_MS = 75;
const TILTS = [-3, 2.5, -2];
const MOTES = 26;

// A name's longest word fits the card at full size up to this many letters; longer ones shrink to fit
const NAME_FIT = 8;
const nameFit = (name: string) => Math.min(1, NAME_FIT / Math.max(1, ...name.split(/\s+/).map(word => word.length)));

// A run's steps: timers that stop together
class Steps {
  private timers = new Set<ReturnType<typeof setTimeout>>();
  dead = false;
  constructor(private factor: number) {}
  later(ms: number, run: () => void) {
    if (this.dead) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.dead) run();
    }, ms * this.factor);
    this.timers.add(timer);
  }
  kill() {
    this.dead = true;
    this.timers.forEach(clearTimeout);
    this.timers.clear();
  }
}

// A number that climbs to its target in a few steps
function useCount(target: number, ms: number, instant: boolean): number {
  const [shown, setShown] = useState(target);
  const at = useRef(target);
  useEffect(() => {
    const from = at.current;
    if (instant || ms <= 0 || from === target) {
      at.current = target;
      setShown(target);
      return;
    }
    const steps = Math.min(Math.abs(target - from), 12);
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (let step = 1; step <= steps; step++) {
      timers.push(setTimeout(() => {
        const p = step / steps;
        const value = Math.round(from + (target - from) * (1 - Math.pow(1 - p, 3)));
        at.current = value;
        setShown(value);
      }, ms * step / steps));
    }
    return () => timers.forEach(clearTimeout);
  }, [target, ms, instant]);
  return instant ? target : shown;
}

interface Shown {
  purse: boolean;
  slots: number;      // team places that have come in
  plaques: number;    // plaques that have come in
  paid: number[];     // team places whose coin has popped
  xpIn: boolean;
  xpStage: 0 | 1 | 2 | 3; // start, filling, the new level's empty bar, the new level filling
  button: boolean;
  got: number;        // coins that have landed in the pill
  hits: number;       // landings, so the pill swells again on each
  done: boolean;
}

const START: Shown = { purse: false, slots: 0, plaques: 0, paid: [], xpIn: false, xpStage: 0, button: false, got: 0, hits: 0, done: false };

const BattleEnd: React.FC<BattleEndProps> = ({ tone, title, message, team, rewards, mode, onReturn }) => {
  const [speed] = useState(getAnimSpeed);
  const still = speed === 'off';
  const [skipped, setSkipped] = useState(false);
  const atEnd = still || skipped;
  const [shown, setShown] = useState<Shown>(START);
  const [introDone, setIntroDone] = useState(false);

  const aliveKey = team.map(hero => (hero.alive ? 1 : 0)).join('');
  const planNow = rewards ? battleEndPlan(rewards, team.map(hero => hero.alive), mode) : null;
  const planKey = planNow ? planNow.key : '';
  // The same rewards keep the same plan, so a parent drawing again restarts nothing
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const plan = useMemo<EndPlan | null>(() => planNow, [planKey, aliveKey]);

  const rootRef = useRef<HTMLDivElement>(null);
  const stepsRef = useRef<Steps | null>(null);
  const startedKey = useRef<string | null>(null);
  const hasRewards = useRef(false);
  hasRewards.current = !!plan;

  const motes = useMemo(() => Array.from({ length: MOTES }, () => ({
    left: `${(Math.random() * 100).toFixed(1)}%`,
    '--s': `${(2 + Math.random() * 3).toFixed(1)}px`,
    '--d': `${(5 + Math.random() * 6).toFixed(1)}s`,
    '--w': `${(Math.random() * -9).toFixed(1)}s`,
    '--x': (Math.random() * 8 - 4).toFixed(1),
  } as React.CSSProperties)), []);

  const clearFlights = () => rootRef.current?.querySelectorAll('.be-fly').forEach(el => el.remove());

  const finish = useCallback(() => {
    stepsRef.current?.kill();
    clearFlights();
    setSkipped(true);
  }, []);

  // Coins fly from one thing to the coin pill; each landing pays its share
  const fly = (from: string, sprites: number, amount: number) => {
    const steps = stepsRef.current;
    const root = rootRef.current;
    if (!steps || steps.dead || !root || amount <= 0) return;
    const land = (coins: number) => setShown(s => ({ ...s, got: s.got + coins, hits: s.hits + 1 }));
    const a = root.querySelector(from);
    const b = root.querySelector('.be-purse .coin-icon');
    if (!a || !b || typeof (a as HTMLElement).animate !== 'function') {
      land(amount);
      return;
    }
    const count = Math.max(1, Math.min(sprites, amount));
    const share = (i: number) => Math.floor(amount * (i + 1) / count) - Math.floor(amount * i / count);
    const frame = root.getBoundingClientRect();
    const ar = a.getBoundingClientRect();
    const br = b.getBoundingClientRect();
    const size = Math.max(14, Math.min(frame.width, frame.height * 16 / 9) * 0.022);
    const ax = ar.left + ar.width / 2 - frame.left - size / 2;
    const ay = ar.top + ar.height / 2 - frame.top - size / 2;
    const bx = br.left + br.width / 2 - frame.left - size / 2;
    const by = br.top + br.height / 2 - frame.top - size / 2;
    const sprite = b.cloneNode(true) as SVGElement;
    for (let i = 0; i < count; i++) {
      const el = document.createElement('div');
      el.className = 'be-fly';
      el.style.width = el.style.height = `${size}px`;
      el.appendChild(sprite.cloneNode(true));
      root.appendChild(el);
      const jx = (Math.random() - 0.5) * size * 3;
      const jy = -size * (1.5 + Math.random() * 2.5);
      const flight = el.animate([
        { transform: `translate(${ax}px,${ay}px) scale(.4)`, opacity: 0 },
        { transform: `translate(${ax + jx}px,${ay + jy}px) scale(1.15)`, opacity: 1, offset: 0.28, easing: 'cubic-bezier(.5,0,.8,.4)' },
        { transform: `translate(${bx}px,${by}px) scale(.8)`, opacity: 1 },
      ], { duration: FLY_MS, delay: i * FLY_GAP_MS, fill: 'both', easing: 'ease-out' });
      let paid = false;
      const pay = () => {
        if (paid) return;
        paid = true;
        el.remove();
        if (!steps.dead) land(share(i));
      };
      flight.onfinish = pay;
      // The landing never waits on the animation (a hidden tab holds animations back)
      setTimeout(pay, FLY_MS + i * FLY_GAP_MS + 60);
    }
  };

  // The title, the coin pill and the team; with no rewards by then, the button
  useEffect(() => {
    if (still) return;
    const steps = new Steps(speedFactor(speed));
    stepsRef.current = steps;
    steps.later(PURSE_MS, () => setShown(s => ({ ...s, purse: true })));
    for (let i = 0; i < team.length; i++) {
      steps.later(TEAM_MS + i * TEAM_GAP_MS, () => setShown(s => ({ ...s, slots: Math.max(s.slots, i + 1) })));
    }
    steps.later(REWARDS_MS, () => setIntroDone(true));
    steps.later(REWARDS_MS + NO_REWARDS_MS, () => {
      if (!hasRewards.current) setShown(s => ({ ...s, button: true }));
    });
    return () => {
      steps.kill();
      clearFlights();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The rewards, once they are here: plaques, each living hero's coin, the XP bar, then the button
  useEffect(() => {
    const steps = stepsRef.current;
    if (!plan || !introDone || atEnd || !steps || steps.dead) return;
    if (startedKey.current !== null) {
      // Rewards that changed while they were playing (coin lines that came late): straight to the true values
      if (startedKey.current !== plan.key) finish();
      return;
    }
    const settle = setTimeout(() => {
      startedKey.current = plan.key;
      let at = 0;
      plan.plaques.forEach((plaque, i) => {
        if (i > 0) at += plaque.bonus ? BONUS_WAIT_MS : PLAIN_WAIT_MS;
        steps.later(at, () => {
          setShown(s => ({ ...s, plaques: i + 1 }));
          steps.later(plaque.bonus ? BONUS_FLY_MS : PLAQUE_FLY_MS,
            () => fly(`[data-plaque="${i}"] .coin-icon`, 5, plaque.coins));
        });
        at += PLAQUE_MS;
        plaque.heroes.forEach(place => {
          steps.later(at, () => {
            setShown(s => ({ ...s, paid: [...s.paid, place] }));
            steps.later(HERO_FLY_MS, () => fly(`[data-slot="${place}"] .be-plus .coin-icon`, 1, 1));
          });
          at += HERO_MS;
        });
      });
      if (plan.plaques.length > 0) at += XP_LEAD_MS;
      steps.later(at, () => {
        setShown(s => ({ ...s, xpIn: true }));
        steps.later(XP_START_MS, () => {
          setShown(s => ({ ...s, xpStage: 1 }));
          let took = XP_FILL_MS + 200;
          if (plan.xp.up) {
            took = XP_UP_MS + XP_REFILL_MS + 300 + (plan.levelUpCoins > 0 ? LEVEL_COINS_MS + 700 : 700);
            steps.later(XP_UP_MS, () => {
              setShown(s => ({ ...s, xpStage: 2 }));
              steps.later(40, () => setShown(s => ({ ...s, xpStage: 3 })));
              steps.later(LEVEL_COINS_MS, () => fly('.be-ribbon', 8, plan.levelUpCoins));
            });
          }
          steps.later(took, () => setShown(s => ({ ...s, button: true })));
          // The last coins have landed: the pill reads the true balance
          steps.later(took + FLY_MS + 8 * FLY_GAP_MS, () => setShown(s => ({ ...s, done: true })));
        });
      });
    }, SETTLE_MS);
    return () => clearTimeout(settle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, introDone, atEnd]);

  const skip = () => {
    if (!atEnd) finish();
  };

  // What is on screen: at the end everything, at its true value
  const view: Shown = atEnd
    ? { ...START, purse: true, slots: team.length, plaques: plan ? plan.plaques.length : 0,
      paid: plan ? plan.plaques.flatMap(p => p.heroes) : [], xpIn: true, xpStage: 3, button: true, done: true }
    : shown;
  const xp = plan ? plan.xp : null;
  const levelUp = !!xp?.up && view.xpStage >= 2;

  // The pill's coins only ever climb, and end on the true balance
  const coinsTarget = !plan ? 0 : view.done ? plan.coinsTo : Math.min(plan.coinsTo, plan.coinsFrom + view.got);
  const coinFloor = useRef({ from: plan ? plan.coinsFrom : 0, coins: 0 });
  if (plan && coinFloor.current.from !== plan.coinsFrom) coinFloor.current = { from: plan.coinsFrom, coins: 0 };
  const coinsShown = view.done ? coinsTarget : Math.max(coinsTarget, coinFloor.current.coins);
  coinFloor.current.coins = coinsShown;
  const coins = useCount(coinsShown, COUNT_MS, atEnd);

  const xpTarget = !xp ? 0 : view.xpStage === 0 ? xp.from : view.xpStage === 1 ? xp.to : xp.up ? xp.up.xp : xp.to;
  const xpCountMs = view.xpStage === 1 ? (xp?.up ? XP_FILL_UP_MS : XP_FILL_MS) : 0;
  const xpNumber = useCount(xpTarget, xpCountMs, atEnd);
  const xpNeed = xp ? (levelUp && xp.up ? xp.up.need : xp.need) : 1;
  const xpWidth = !xp ? 0 : view.xpStage === 0 ? xp.from / xp.need
    : view.xpStage === 1 ? xp.to / xp.need
    : view.xpStage === 2 ? 0
    : xp.up ? xp.up.xp / xp.up.need : xp.to / xp.need;
  const xpFillMs = atEnd ? 0 : view.xpStage === 1 ? (xp?.up ? XP_FILL_UP_MS : XP_FILL_MS) : view.xpStage === 3 ? XP_REFILL_MS : 0;

  const classes = ['game-over-overlay', 'battle-end', `battle-end--${tone}`];
  if (atEnd) classes.push('battle-end--still');
  if (still) classes.push('battle-end--off');
  if (message) classes.push('battle-end--note');
  if (title.length > 9) classes.push('battle-end--long');

  return (
    <div ref={rootRef} className={classes.join(' ')} onClick={skip}>
      {tone === 'win' && <div className="be-rays" />}
      {(tone === 'win' || tone === 'loss') && (
        <div className="be-motes">{motes.map((style, i) => <i key={i} style={style} />)}</div>
      )}
      <div className="be-col">
        {plan && (
          <span className={`be-purse${view.purse ? ' in' : ''}`}>
            <span key={view.hits} className={`be-purse-in${!atEnd && view.hits > 0 ? ' hit' : ''}`}>
              <Coin /><span className="be-purse-n">{coins}</span>
            </span>
          </span>
        )}
        <div className="be-head">
          <h2 className="be-title">{title}</h2>
          <div className="be-flare" />
          {message && <p className="be-message">{message}</p>}
        </div>
        <div className="be-team">
          {team.map((hero, i) => (
            <div
              key={i}
              data-slot={i}
              className={`be-slot ${hero.alive ? 'alive' : 'dead'}${i < view.slots ? ' in' : ''}${view.paid.includes(i) ? ' pay' : ''}`}
              style={{ '--tilt': `${TILTS[i % TILTS.length]}deg` } as React.CSSProperties}
            >
              <span className="be-card">
                <img src={heroArtUrl(hero.name, config.IMAGE_BASE_URL)} alt="" draggable={false} />
                <b className="be-name" style={{ '--fit': nameFit(hero.name) } as React.CSSProperties}>{hero.name}</b>
              </span>
              {plan && plan.plaques.some(p => p.heroes.includes(i)) && (
                <span className="be-plus">+1 <Coin /></span>
              )}
            </div>
          ))}
        </div>
        <div className="be-spoils">
          {plan && plan.plaques.map((plaque, i) => (
            <div key={i} data-plaque={i} className={`be-plaque${plaque.bonus ? ' bonus' : ''}${i < view.plaques ? ' in' : ''}`}>
              <i className="be-plaque-icon"><Icon name={plaque.icon} size={24} /></i>
              {plaque.label && <span className="be-plaque-label">{plaque.label}</span>}
              <b className="be-plaque-coins">+{plaque.coins} <Coin /></b>
            </div>
          ))}
        </div>
        {xp && (
          <div className={`be-xpbox${view.xpIn ? ' in' : ''}`}>
            <div className={`be-xp${levelUp ? ' up' : ''}`}>
              <div className="be-xp-top">
                <b className="be-xp-level">Level <i key={levelUp ? 'up' : 'at'}>{levelUp && xp.up ? xp.up.level : xp.level}</i></b>
                {xp.gain > 0 && <span className={`be-xp-gain${view.xpStage >= 1 ? ' in' : ''}`}>+{xp.gain} XP</span>}
              </div>
              <div className="be-xp-bar">
                <div className="be-xp-fill" style={{ width: `${Math.min(100, xpWidth * 100)}%`, transitionDuration: `${xpFillMs}ms` }} />
                <div className="be-xp-flash" />
                <span className="be-xp-num">{xpNumber}/{xpNeed} XP</span>
              </div>
              {xp.up && levelUp && (
                <>
                  <div className="be-ribbon">
                    Level {xp.up.level}!
                    {plan && plan.levelUpCoins > 0 && <span className="be-ribbon-coins">+{plan.levelUpCoins} <Coin /></span>}
                  </div>
                  <i className="be-ring" />
                </>
              )}
            </div>
          </div>
        )}
        <div className={`be-btns${view.button ? ' in' : ''}`}>
          <button
            className="return-to-lobby-button"
            onClick={event => { event.stopPropagation(); onReturn?.(); }}
            tabIndex={view.button ? 0 : -1}
          >
            Return to Lobby
          </button>
        </div>
      </div>
    </div>
  );
};

export default BattleEnd;
