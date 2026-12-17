import React, { useEffect, useState } from 'react';
import { cardMotionOff } from '../cards/cardMotion';
import '../styles/Taunt.css';

// The taunted turn, before its focus is chosen: a line of ember light from the taunted hero's card to each enemy
// taunting it (battle/focus.ts tauntLock), for everyone watching. The cards are found by their data-anim-key
// ("<playerId>:<slot>") and measured again while the line shows, since cards move (a resize, a lunge).
interface TauntTetherProps {
  fromKey: string | null;
  toKeys: string[];
}

interface Line {
  key: string;
  d: string;
}

const REMEASURE_MS = 300;

const cardRect = (key: string): DOMRect | null => {
  const esc = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(key) : key.replace(/"/g, '\\"');
  const el = document.querySelector<HTMLElement>(`[data-anim-key="${esc}"]`);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? rect : null;
};

// A gentle curve between the two cards, from a third of the way out of the taunted card to the taunter's middle.
// Each further line bends a little more, so two lines from one card fan apart.
export function tetherPath(from: DOMRect, to: DOMRect, index: number): string {
  const ax = from.left + from.width / 2;
  const ay = from.top + from.height / 2;
  const bx = to.left + to.width / 2;
  const by = to.top + to.height / 2;
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy) || 1;
  const inset = Math.min(len * 0.25, from.height * 0.3);
  const x1 = ax + (dx / len) * inset;
  const y1 = ay + (dy / len) * inset;
  const bend = len * (0.1 + index * 0.07);
  const cx = (x1 + bx) / 2 + (dy / len) * bend;
  const cy = (y1 + by) / 2 - (dx / len) * bend;
  const r = (n: number) => Math.round(n * 10) / 10;
  return `M${r(x1)} ${r(y1)} Q${r(cx)} ${r(cy)} ${r(bx)} ${r(by)}`;
}

const TauntTether: React.FC<TauntTetherProps> = ({ fromKey, toKeys }) => {
  const [lines, setLines] = useState<Line[]>([]);
  const targets = toKeys.join('|');

  useEffect(() => {
    if (!fromKey || !targets) {
      setLines([]);
      return;
    }
    const keys = targets.split('|');
    const measure = () => {
      const from = cardRect(fromKey);
      const next: Line[] = [];
      if (from) {
        keys.forEach((key, index) => {
          const to = cardRect(key);
          if (to) next.push({ key, d: tetherPath(from, to, index) });
        });
      }
      setLines(prev => (prev.length === next.length && prev.every((line, i) => line.key === next[i].key && line.d === next[i].d) ? prev : next));
    };
    measure();
    const timer = window.setInterval(measure, REMEASURE_MS);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [fromKey, targets]);

  if (lines.length === 0) return null;
  return (
    <svg className={`taunt-tether${cardMotionOff() ? ' taunt-tether--still' : ''}`} aria-hidden="true">
      {lines.map((line, index) => (
        // Keyed by the taunter alone: a re-measure moves the line without drawing it again
        <g key={line.key} style={{ '--tether-delay': `${index * 0.12}s` } as React.CSSProperties}>
          <path className="taunt-tether-glow" d={line.d} pathLength={100} />
          <path className="taunt-tether-core" d={line.d} pathLength={100} />
          <path className="taunt-tether-flow" d={line.d} pathLength={100} />
        </g>
      ))}
    </svg>
  );
};

export default TauntTether;
