import React, { useEffect, useState } from 'react';
import GameWindow from './ui/GameWindow';
import { PagerArrows, PagerDots } from './ui/Pager';
import { PHONE_PAGES, RULE_BOXES, type RichText, type RuleBox } from '../rules/howToPlayText';
import '../styles/HowToPlay.css';

interface HowToPlayModalProps {
  onClose: () => void;
  // Dev screen only: the phone page to open on, from 1
  initialPage?: number;
}

const PHONE = '(max-height: 500px)';

function useMatches(query: string): boolean {
  const get = () => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches;
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (!list) return;
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener?.('change', onChange);
    return () => list.removeEventListener?.('change', onChange);
  }, [query]);
  return matches;
}

const Rich: React.FC<{ text: RichText }> = ({ text }) => (
  <>{text.map((part, i) => (typeof part === 'string' ? part : <b key={i}>{part.bold}</b>))}</>
);

// One rule: its title, then its sentences or its list of words
const Rule: React.FC<{ rule: RuleBox }> = ({ rule }) => (
  <>
    <h3>{rule.title}</h3>
    {rule.paragraphs?.map((text, i) => <p key={i}><Rich text={text} /></p>)}
    {rule.terms && (
      <dl>
        {rule.terms.map(({ term, text }) => (
          <React.Fragment key={term}>
            <dt>{term}</dt>
            <dd>{text}</dd>
          </React.Fragment>
        ))}
      </dl>
    )}
  </>
);

// A phone page's rules, sorted into the boxes that hold them: Your turn goes under Win, in the same box
function phoneBoxes(ids: RuleBox['id'][]): RuleBox[][] {
  const boxes: RuleBox[][] = [];
  for (const id of ids) {
    const rule = RULE_BOXES.find(box => box.id === id);
    if (!rule) continue;
    const last = boxes[boxes.length - 1];
    if (id === 'turn' && last?.[0].id === 'win') last.push(rule);
    else boxes.push([rule]);
  }
  return boxes;
}

// The rules of the game, in the shared window frame. A computer shows all six boxes at once, three columns by
// two rows. A sideways phone shows them as pages of boxes side by side, turned with the page arrows.
// The words come from rules/howToPlayText.ts and nowhere else.
const HowToPlayModal: React.FC<HowToPlayModalProps> = ({ onClose, initialPage = 1 }) => {
  const phone = useMatches(PHONE);
  const pages = PHONE_PAGES.length;
  const [turnedTo, setTurnedTo] = useState(initialPage - 1);
  const page = Math.max(0, Math.min(pages - 1, Number.isFinite(turnedTo) ? Math.trunc(turnedTo) : 0));

  if (!phone) {
    return (
      <GameWindow title="How to play" onClose={onClose} className="rules-window">
        <div className="htp-boxes">
          {RULE_BOXES.map(rule => (
            <section key={rule.id} className={`htp-box htp-box--${rule.id}`}><Rule rule={rule} /></section>
          ))}
        </div>
      </GameWindow>
    );
  }

  const boxes = phoneBoxes(PHONE_PAGES[page]);
  return (
    <GameWindow title="How to play" onClose={onClose} className="rules-window">
      <div className="htp-stage">
        <div className={`htp-boxes htp-boxes--${boxes.length}`}>
          {boxes.map(rules => (
            <section key={rules[0].id} className={`htp-box htp-box--${rules[0].id}`}>
              {rules.map(rule => <Rule key={rule.id} rule={rule} />)}
            </section>
          ))}
        </div>
        <PagerArrows page={page} pages={pages} onTurn={setTurnedTo} />
      </div>
      <PagerDots page={page} pages={pages} />
    </GameWindow>
  );
};

export default HowToPlayModal;
