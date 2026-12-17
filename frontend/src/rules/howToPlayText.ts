// The How to play rules, as data. The How to play window reads only this file.
// Every line was checked against the server on 2026-11-30 (task-3-report.md lists the code behind each one);
// Sudden death on 2026-12-02 (backend/gameManager.js applySuddenDeath).
// Change a line here only after checking it against backend/gameManager.js, utils.js and economy.js.

/** A run of text; { bold } is a word the window shows in bold. */
export type RichText = (string | { bold: string })[];

export interface RuleBox {
  id: 'win' | 'turn' | 'attack' | 'abilities' | 'words' | 'modes';
  title: string;
  paragraphs?: RichText[];
  terms?: { term: string; text: string }[];
}

/** The six boxes, in the order the window shows them (three columns by two rows on a computer). */
export const RULE_BOXES: RuleBox[] = [
  {
    id: 'win',
    title: 'Win',
    paragraphs: [
      ['Defeat all three enemy heroes.'],
      ['Long matches go to ', { bold: 'sudden death' }, ': every hero loses health at the end of each turn, more each time. You get a warning 5 turns before. If both teams fall together, the one with more health wins.'],
    ],
  },
  {
    id: 'turn',
    title: 'Your turn',
    paragraphs: [
      [
        'Your next hero in line acts. It can ',
        { bold: 'attack once' },
        ' and ',
        { bold: 'use its ability once' },
        ', in any order. Then end your turn.',
      ],
    ],
  },
  {
    id: 'attack',
    title: 'Attacking',
    paragraphs: [
      [
        'Roll a 20-sided die and add your ',
        { bold: 'Accuracy' },
        ". Reach the target's ",
        { bold: 'Defense' },
        ' and you hit. Then roll your damage dice.',
      ],
      ['Rolling a 20 on an attack or ability is a ', { bold: 'critical hit' }, ': full damage, no roll.'],
    ],
  },
  {
    id: 'abilities',
    title: 'Abilities and specials',
    paragraphs: [
      [
        'Most heroes have one ',
        { bold: 'ability' },
        ' you choose to use and one ',
        { bold: 'special' },
        ' that works by itself. Some cards change the usual rules, so tap a card to read it.',
      ],
      ["If you go first, your first hero can't use its ability on turn 1."],
    ],
  },
  {
    id: 'words',
    title: 'Words on cards',
    terms: [
      { term: 'Advantage', text: 'Roll twice, keep the higher.' },
      { term: 'Disadvantage', text: 'Roll twice, keep the lower.' },
      { term: 'Taunt', text: 'Must Focus the hero that taunted it. If two heroes taunted it, it can Focus either one.' },
      { term: 'Poison', text: 'Damage at the end of its turn. Mech is immune.' },
      { term: 'Silence', text: 'No abilities.' },
      { term: 'Disarm', text: 'No attacks.' },
      { term: 'Cleanse', text: 'Removes every debuff.' },
    ],
  },
  {
    id: 'modes',
    title: 'Modes',
    terms: [
      { term: 'Random', text: 'You both get a random team.' },
      { term: 'Draft', text: 'Ban one hero, then pick three.' },
      { term: 'Survival', text: 'Costs 20 coins. Win 7 battles before you lose 3. Heroes that win are used up for the run.' },
      { term: 'Friends', text: 'Challenge a friend to a Draft battle.' },
    ],
  },
];

/** Phone pages: page 1 draws Win and Your turn in one box, so four ids make three boxes. */
export const PHONE_PAGES: RuleBox['id'][][] = [
  ['win', 'turn', 'attack', 'abilities'],
  ['words', 'modes'],
];
