// Plays dice inside hero cards: the D20 hit check with its sum against Defense, then the damage or healing roll.
// It only draws. Locking input and holding back the game state is the caller's job (gate.ts).
import '@fontsource/alegreya-sans/800.css';
import '@fontsource/alegreya-sans/900.css';
import './dice.css';
import { DiceStage, Die, DieLook, ThrowFrom, preloadDiceFont } from './diceRenderer';
import { noteNumberStart } from '../hpImpact';
import type { AmountSpec, CheckSpec, RollGroup, RollSpec } from './types';

if (typeof document !== 'undefined') preloadDiceFont();

const FAST = 0.6; // the same factor the other battle animations use for the Fast setting
const MAX_DICE = 9; // more than this would not fit a frame; the total still shows

const STAMP: Record<CheckSpec['outcome'], string> = {
  hit: 'Hit!', miss: 'Miss', crit: 'Critical!', blocked: 'Blocked', deflected: 'Deflected',
};

const RUSH_K = 0.12; // while rushed, every wait takes this share of its time

let rushOn = false;
const pendingWaits = new Set<() => void>();
const liveOverlays = new Set<Overlay>(); // every frame with dice on it now

const wait = (ms: number) => new Promise<void>(resolve => {
  const done = () => {
    window.clearTimeout(timer);
    pendingWaits.delete(done);
    resolve();
  };
  const timer = window.setTimeout(done, rushOn ? ms * RUSH_K : ms);
  pendingWaits.add(done);
});

// Rushed dice (a press during the dice, or a later action waiting behind them): the dice in the air land at once on
// their numbers, the waits in progress end now and every later wait and throw is short. The result is still shown,
// only quickly. The gate turns it off when its drain ends; with no dice playing, nothing happens.
export function setDiceRush(on: boolean): void {
  rushOn = on;
  const now = performance.now();
  liveOverlays.forEach(o => {
    o.root.classList.toggle('rushed', on);
    if (on) o.stage.hurry(now);
    else o.stage.calm();
  });
  if (on) Array.from(pendingWaits).forEach(done => done());
}

// Until every die in the frame is at rest. Only a rush leaves any in the air after their wait (it ends the wait,
// and they land a moment later), so this is 80 ms at most: it is a plain timer that a rush does not shorten again.
async function atRest(o: Overlay) {
  for (let tries = 0; tries < 4; tries++) {
    const ms = o.stage.restIn(performance.now());
    if (ms <= 0) return;
    await new Promise<void>(resolve => { window.setTimeout(resolve, Math.min(ms, 400)); });
  }
}

function findCard(key: string): HTMLElement | null {
  for (const node of Array.from(document.querySelectorAll<HTMLElement>('[data-anim-key]'))) {
    if (node.dataset.animKey === key) return node;
  }
  return null;
}

// The side of the frame the dice come in from: the side the acting hero is on
function throwSide(card: HTMLElement, fromKey: string | null): ThrowFrom {
  const actor = fromKey ? findCard(fromKey) : null;
  if (!actor || actor === card) return 'top';
  const a = actor.getBoundingClientRect(), b = card.getBoundingClientRect();
  const dx = a.left + a.width / 2 - (b.left + b.width / 2);
  const dy = a.top + a.height / 2 - (b.top + b.height / 2);
  if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 'left' : 'right';
  return dy < 0 ? 'top' : 'bottom';
}

// Where n dice come to rest (fractions of the frame) and how big they are. The left edge is kept for the stat gems.
function spots(n: number, single: number): { at: Array<[number, number]>; size: number } {
  if (n <= 1) return { at: [[0.57, 0.4]], size: single };
  if (n === 2) return { at: [[0.38, 0.36], [0.76, 0.44]], size: 0.2 };
  if (n <= 4) return { at: [[0.4, 0.27], [0.77, 0.3], [0.42, 0.55], [0.77, 0.57]], size: 0.16 };
  const at: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) at.push([0.34 + (i % 3) * 0.24, 0.2 + Math.floor(i / 3) * 0.17]);
  return { at, size: 0.112 };
}

interface Overlay {
  root: HTMLElement;
  stage: DiceStage;
  canvas: HTMLCanvasElement;
  readout: HTMLElement;
  stamp: HTMLElement;
  chip(cls: string, text: string): HTMLElement;
  clearChips(): void;
}

function mount(card: HTMLElement): Overlay {
  const root = document.createElement('div');
  root.className = 'dice-overlay';
  root.innerHTML =
    '<div class="dice-clip"><div class="dice-scrim"></div><canvas class="dice-canvas"></canvas></div>' +
    '<div class="dice-stamp"></div><div class="dice-readout"></div>';
  card.appendChild(root);
  const readout = root.querySelector('.dice-readout') as HTMLElement;
  const canvas = root.querySelector('canvas') as HTMLCanvasElement;
  const overlay: Overlay = {
    root,
    stage: new DiceStage(canvas),
    canvas,
    readout,
    stamp: root.querySelector('.dice-stamp') as HTMLElement,
    chip(cls, text) {
      const el = document.createElement('span');
      el.className = `dice-chip ${cls}`;
      // the Defense chip is a hexagon behind its number, like the gem on the card
      if (cls === 'dice-chip-def') el.innerHTML = '<span></span>';
      (el.firstElementChild || el).textContent = text;
      readout.appendChild(el);
      readout.classList.add('on');
      // next frame, so the chip animates in from its hidden state
      requestAnimationFrame(() => el.classList.add('on'));
      return el;
    },
    clearChips() {
      readout.classList.remove('on');
      readout.textContent = '';
    },
  };
  liveOverlays.add(overlay);
  if (rushOn) {
    root.classList.add('rushed');
    overlay.stage.hurry(performance.now());
  }
  requestAnimationFrame(() => root.classList.add('on'));
  return overlay;
}

const CLOSE_MS = 240; // the dice's own fade (diceRenderer LEAVE_MS)

// The frame hands over: the dice fade and the scrim lifts on their own while the battle goes on (the number slams
// where the dice were), then the overlay is taken away.
function close(card: HTMLElement, o: Overlay) {
  card.querySelector('.card-gem-defense')?.classList.remove('dice-gem-pulse');
  liveOverlays.delete(o);
  o.stage.leaveAll();
  o.clearChips();
  o.root.classList.remove('on');
  window.setTimeout(() => {
    o.stage.destroy();
    o.root.remove();
  }, CLOSE_MS);
}

async function playCheck(card: HTMLElement, o: Overlay, check: CheckSpec, from: ThrowFrom, f: number) {
  const two = check.rolls.length > 1;
  const { at, size } = spots(check.rolls.length, 0.29);
  const dice: Die[] = check.rolls.map((value, i) =>
    o.stage.throw({ sides: 20, value, look: 'bone', from, at: at[i], size, durMs: 1100 * f }));
  await wait(1150 * f);

  // With two dice, the one that did not count fades back
  const keptIndex = Math.max(0, check.rolls.indexOf(check.kept));
  dice.forEach((d, i) => { if (i !== keptIndex) d.dim(); });
  const kept = dice[keptIndex];
  const crit = check.outcome === 'crit';
  const dieChip = o.chip('dice-chip-die', String(check.kept));
  if (crit) { kept.crit(); dieChip.classList.add('crit'); }
  await wait((two ? 550 : crit ? 650 : 350) * f);

  if (check.total === null) {
    // Decided without the sum (Ace Up The Sleeve): say why instead
    if (check.auto) { o.chip('dice-chip-auto', check.auto); await wait(500 * f); }
  } else {
    if (check.mod !== 0) {
      o.chip('dice-chip-acc', check.mod > 0 ? `+${check.mod}` : `−${Math.abs(check.mod)}`);
      await wait(380 * f);
      o.chip('dice-chip-eq', '=');
      o.chip('dice-chip-total', String(check.total));
      await wait(380 * f);
    }
    if (check.vs !== null) {
      o.chip('dice-chip-vs', 'vs');
      o.chip('dice-chip-def', String(check.vs));
      card.querySelector('.card-gem-defense')?.classList.add('dice-gem-pulse');
      await wait(320 * f);
    }
  }

  o.stamp.textContent = STAMP[check.outcome];
  o.stamp.className = `dice-stamp ${check.outcome} on`;
  await wait(750 * f);

  card.querySelector('.card-gem-defense')?.classList.remove('dice-gem-pulse');
  o.stage.leaveAll();
  // Rushed, the stamp stays up over the damage dice until the frame closes, so the result is not missed
  if (!rushOn) o.stamp.classList.remove('on');
  o.clearChips();
  await wait(220 * f);
}

async function playAmount(key: string, o: Overlay, amount: AmountSpec, from: ThrowFrom, f: number, alone: boolean) {
  const look: DieLook = amount.kind === 'heal' ? 'emerald' : 'ruby';
  const n = Math.min(amount.dice.length, MAX_DICE);
  const { at, size } = spots(n, 0.27);
  const dur = (alone ? 950 : 850) * f;
  for (let i = 0; i < n; i++) {
    o.stage.throw({ sides: amount.sides[i] || 6, value: amount.dice[i], look, from, at: at[i], size, durMs: dur });
  }
  await wait(dur + 50 * f);
  await atRest(o);
  // A short beat on the landed dice, with no total under them: the big number says it. It slams where the dice
  // rest (between them when there are several) as soon as the battle event plays, while they fade.
  await wait(380 * f);
  const centre = o.stage.restCentre();
  const box = o.canvas.getBoundingClientRect();
  // An abandoned sequence (stopped, its card gone) leaves no start point behind
  if (centre && box.width > 0 && o.root.isConnected) noteNumberStart(key, box.left + centre[0] * box.width, box.top + centre[1] * box.height);
  o.stage.leaveAll();
}

// A deflected blow: the deflecting hero's guard flares, the blow flies back across the board and strikes this card.
// The dice for what it does roll straight after.
async function playDeflect(card: HTMLElement, fromKey: string | null, f: number) {
  const src = fromKey ? findCard(fromKey) : null;
  if (!src || src === card) return;
  const a = src.getBoundingClientRect(), b = card.getBoundingClientRect();
  const ax = a.left + a.width / 2, ay = a.top + a.height * 0.42;
  const bx = b.left + b.width / 2, by = b.top + b.height * 0.42;
  const em = a.width / 20;
  const made: HTMLElement[] = [];
  const el = (cls: string, x: number, y: number) => {
    const node = document.createElement('div');
    node.className = cls;
    node.style.left = `${x}px`;
    node.style.top = `${y}px`;
    node.style.fontSize = `${em}px`;
    document.body.appendChild(node);
    made.push(node);
    return node;
  };
  try {
    // the guard: a ring snaps open on the deflecting hero, who rocks back
    el('dice-deflect-ring', ax, ay).animate(
      [{ transform: 'translate(-50%, -50%) scale(0.3)', opacity: 1 }, { transform: 'translate(-50%, -50%) scale(1.25)', opacity: 0 }],
      { duration: 420 * f, easing: 'ease-out', fill: 'forwards' });
    src.animate([{ transform: 'scale(1)' }, { transform: 'scale(0.96)', offset: 0.3 }, { transform: 'scale(1)' }], { duration: 300 * f });
    await wait(170 * f);
    // the blow, turned around
    const angle = Math.atan2(by - ay, bx - ax);
    el('dice-deflect-bolt', ax, ay).animate(
      [
        { transform: `translate(-50%, -50%) rotate(${angle}rad) scaleX(0.3)`, opacity: 0.2 },
        { transform: `translate(calc(-50% + ${(bx - ax) * 0.5}px), calc(-50% + ${(by - ay) * 0.5}px)) rotate(${angle}rad) scaleX(1.5)`, opacity: 1, offset: 0.5 },
        { transform: `translate(calc(-50% + ${bx - ax}px), calc(-50% + ${by - ay}px)) rotate(${angle}rad) scaleX(0.6)`, opacity: 1 },
      ],
      { duration: 360 * f, easing: 'ease-in', fill: 'forwards' });
    await wait(360 * f);
    made[1]?.remove();
    // it lands
    el('dice-deflect-hit', bx, by).animate(
      [{ transform: 'translate(-50%, -50%) scale(0.2)', opacity: 1 }, { transform: 'translate(-50%, -50%) scale(1.3)', opacity: 0 }],
      { duration: 300 * f, easing: 'ease-out', fill: 'forwards' });
    card.animate(
      [{ transform: 'translate(0, 0)' }, { transform: `translate(${Math.cos(angle) * 7}px, ${Math.sin(angle) * 7}px)` }, { transform: 'translate(0, 0)' }],
      { duration: 240 * f, easing: 'ease-out' });
    await wait(170 * f);
  } finally {
    window.setTimeout(() => made.forEach(node => node.remove()), 400);
  }
}

async function playSpec(spec: RollSpec, f: number) {
  if (!spec.check && !(spec.amount && spec.amount.dice.length)) return;
  const card = findCard(spec.key);
  if (!card) return;
  if (spec.intro === 'deflect') await playDeflect(card, spec.from, f);
  const overlay = mount(card);
  try {
    const from = throwSide(card, spec.from);
    if (spec.check) await playCheck(card, overlay, spec.check, from, f);
    if (spec.amount && spec.amount.dice.length) await playAmount(spec.key, overlay, spec.amount, from, f, !spec.check);
  } finally {
    close(card, overlay);
  }
}

// Plays the groups in order. Inside a group every hero's frame rolls at once; rolls that share a frame take turns.
// Always resolves, whatever goes wrong: a battle must never wait on its dice.
export async function playDice(groups: RollGroup[], speed: 'fast' | 'normal'): Promise<void> {
  if (typeof document === 'undefined' || document.hidden) return; // nobody is watching
  const f = speed === 'fast' ? FAST : 1;
  for (const group of groups) {
    const frames = new Map<string, RollSpec[]>();
    for (const spec of group) frames.set(spec.key, [...(frames.get(spec.key) || []), spec]);
    await Promise.all(Array.from(frames.values()).map(async specs => {
      for (const spec of specs) {
        try { await playSpec(spec, f); } catch (err) { console.error('dice roll failed', err); }
      }
    }));
  }
}
