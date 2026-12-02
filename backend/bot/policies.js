// Quick move choosers for the bot (brain module: no Node-only features).
// Each battle policy is (gm, game, side, candidates, rng, memo) -> Move, always one of `candidates` (non-empty).
// `memo` is a per-game object the caller keeps. fastPolicy and quickRoutine name no hero, so a new hero never
// breaks them. They take the dial's play options last (`play`, bot v2): absent or {} is the v1 routine, the same
// moves from the same rng draws; { focus: 'danger' } focuses by danger (danger.js) instead of fewest HP;
// { ally: 'best' } gives an ability that asks for an ally to the ally it helps most (danger.js pickAlly);
// { special: 'timed' } uses an activated special when it pays, at any point of the turn (danger.js specialPlan).
const { TURN_CAP, listCandidates, playMove, autoEndIfIdle, turnsOf, sideToAct } = require('./moves');
const { pickFocus, pickAlly, pickAllyAbility, specialPlan } = require('./danger');

const NO_PLAY = Object.freeze({});

const pickOne = (items, rng) => items[Math.floor(rng() * items.length)];
const ofType = (candidates, type) => candidates.filter(c => c.type === type);

function shuffled(items, rng) {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// The enemy heroes behind the focus candidates, skipping Vanished ones the acting hero can't focus (the engine
// would refuse them) unless that leaves none
function focusTargets(gm, game, side, candidates) {
  const focus = ofType(candidates, 'focus');
  if (focus.length === 0) return [];
  const enemies = gm.standingTeam(game, 1 - side).filter(Boolean);
  const acting = gm.getActingHero(game);
  const rows = focus.map(move => ({ move, hero: enemies.find(h => h.name === move.target) })).filter(r => r.hero);
  const focusable = rows.filter(({ hero }) => !hero.statusEffects?.untargetable ||
    (acting && hero.statusEffects.untargetableAttackerId === acting.id));
  if (focusable.length > 0) return focusable;
  return rows.length > 0 ? rows : focus.map(move => ({ move, hero: null }));
}

const hpOf = hero => (hero ? hero.currentHP : Infinity);

// Uniform over the candidates
function randomPolicy(gm, game, side, candidates, rng) {
  return pickOne(candidates, rng);
}

// As tutorialBotStep in gameServer.js: focus Druid if listed, else the enemy with the fewest HP; then ability 0;
// then attack; then the Chrono Shift pick; Return control before End turn; then End turn.
function tutorialPolicy(gm, game, side, candidates, rng) {
  const targets = focusTargets(gm, game, side, candidates);
  if (targets.length > 0) {
    const druid = targets.find(t => t.move.target === 'Druid');
    if (druid) return druid.move;
    return targets.reduce((low, t) => (hpOf(t.hero) < hpOf(low.hero) ? t : low)).move;
  }
  const steps = [
    c => c.type === 'ability' && c.index === 0,
    c => c.type === 'attack',
    c => c.type === 'chronoPick' && c.index === 0,
    c => c.type === 'returnControl',
    c => c.type === 'endTurn'
  ];
  for (const step of steps) {
    const found = candidates.find(step);
    if (found) return found;
  }
  return candidates[0];
}

// Spec "Fast policy": one action in ten is a random candidate, but never End turn or Return control while
// anything else is listed (a random End turn threw away about one turn in ten, and the routine lost 60% of its
// games to the tutorial one); else the quick routine below, with the same play options.
function fastPolicy(gm, game, side, candidates, rng, memo, play = NO_PLAY) {
  if (rng() < 0.1) {
    const acts = candidates.filter(c => c.type !== 'endTurn' && c.type !== 'returnControl');
    return pickOne(acts.length > 0 ? acts : candidates, rng);
  }
  return quickRoutine(gm, game, side, candidates, rng, memo, play);
}

// The fast policy without its random action (the brain also leans on it, see brain.js): focus the fewest-HP
// enemy (ties at random), make a pending Chrono Shift pick (random ability), use an ability (random order, unused
// ones first; a random listed ally), attack, an activated special with a 1-in-3 chance per turn, Return control,
// End turn. play.focus 'danger' replaces only the fewest-HP focus (pickFocus, no rng draw); play.ally 'best'
// replaces the random ally and the random Chrono Shift pick (pickAlly, pickAllyAbility, no rng draw for either).
// play.special 'timed' replaces the 1-in-3 special: before the ability and the attack it asks specialPlan; 'now'
// plays the special, 'later' goes on and asks again on the next move, 'no' leaves it for the rest of this hero's
// turn (memo.specialNo). No rng draw for it.
function quickRoutine(gm, game, side, candidates, rng, memo, play = NO_PLAY) {
  const p = play || NO_PLAY;

  const targets = focusTargets(gm, game, side, candidates);
  if (targets.length > 0) {
    if (p.focus === 'danger') return pickFocus(gm, game, side, targets).move;
    const low = Math.min(...targets.map(t => hpOf(t.hero)));
    return pickOne(targets.filter(t => hpOf(t.hero) === low), rng).move;
  }

  // A pending Chrono Shift pick finishes the ability that opened it
  const chronoPicks = ofType(candidates, 'chronoPick');
  if (chronoPicks.length > 0) {
    if (p.ally === 'best') return pickAllyAbility(gm, game, side, chronoPicks);
    return pickOne(chronoPicks, rng);
  }

  if (p.special === 'timed') {
    const special = candidates.find(c => c.type === 'special');
    if (special) {
      const acting = gm.getActingHero(game);
      const key = `${turnsOf(game)}:${acting ? acting.id : ''}`;
      if (memo.specialNo !== key) {
        const plan = specialPlan(gm, game, side, acting, candidates);
        if (plan === 'now') return special;
        if (plan === 'no') memo.specialNo = key;
      }
    }
  }

  const abilities = ofType(candidates, 'ability');
  if (abilities.length > 0) {
    const player = game.players[side];
    const acting = gm.getActingHero(game);
    const used = (player && player.usedAbilities) || [];
    const isUsed = index => !!(acting && acting.Ability && acting.Ability[index] && used.includes(acting.Ability[index].name));
    const indices = shuffled([...new Set(abilities.map(c => c.index))], rng);
    indices.sort((a, b) => Number(isUsed(a)) - Number(isUsed(b)));
    const chosen = abilities.filter(c => c.index === indices[0]);
    if (p.ally === 'best' && chosen.length > 1 && chosen[0].ally) {
      return pickAlly(gm, game, side, acting, indices[0], chosen);
    }
    return pickOne(chosen, rng);
  }

  const attack = candidates.find(c => c.type === 'attack');
  if (attack) return attack;

  const special = p.special === 'timed' ? null : candidates.find(c => c.type === 'special');
  if (special) {
    const turn = turnsOf(game);
    if (memo.specialTurn !== turn) {
      memo.specialTurn = turn;
      memo.specialYes = rng() < 1 / 3;
    }
    if (memo.specialYes) return special;
  }

  const back = candidates.find(c => c.type === 'returnControl');
  if (back) return back;

  const end = candidates.find(c => c.type === 'endTurn');
  if (end) return end;
  // Draft, setup and initiative choices, or End turn already refused: any candidate
  return pickOne(candidates, rng);
}

// A uniform ban or pick for `side`, or null when it has nothing to choose
function randomDraftMove(game, side, rng) {
  const player = game.players[side];
  if (!player || game.phase !== 'draft') return null;
  const cards = (player.draftCards || []).map(h => h.name);
  if (cards.length === 0) return null;
  if (game.currentDraftPhase === 0 && !player.bannedCard) return { type: 'ban', card: pickOne(cards, rng) };
  if (player.team.length < game.currentDraftPhase) return { type: 'pick', card: pickOne(cards, rng) };
  return null;
}

// Share of the total remaining HP that `side`'s heroes hold (0.5 when no one has any)
function hpShare(game, side) {
  const hp = s => game.players[s].team.reduce((sum, h) => sum + Math.max(0, h.currentHP || 0), 0);
  const mine = hp(side);
  const total = mine + hp(1 - side);
  return total > 0 ? mine / total : 0.5;
}

// Runs every auto end-turn the server would (one after another, as each new turn may start idle)
function settleIdle(gm, game) {
  while (game.phase === 'battle' && turnsOf(game) < TURN_CAP && autoEndIfIdle(gm, game)) { /* next turn */ }
}

// playout(gm, game, side, rng, { cutoff, play }) -> 1 | 0.5 | 0 for `side` (or its HP share with `cutoff`).
// Both sides play fastPolicy with the play options `play` on `game`, which must be registered in gm (a copy in a
// scratch manager). A refused move is dropped from that step's list and the policy asks again. Stops at 'ended' or the turn cap (0.5).
function playout(gm, game, side, rng, { cutoff = null, play = NO_PLAY } = {}) {
  const memo = {};
  const stopAt = cutoff === null || cutoff === undefined ? TURN_CAP : Math.min(TURN_CAP, turnsOf(game) + cutoff);
  for (;;) {
    settleIdle(gm, game);
    if (game.phase === 'ended' || turnsOf(game) >= stopAt) break;
    const seat = sideToAct(gm, game);
    if (seat === null) {
      if (game.phase === 'ended') break;
      throw new Error(`playout: no side to act in phase ${game.phase}`);
    }
    let candidates = listCandidates(gm, game, seat);
    let accepted = false;
    while (candidates.length > 0) {
      const move = fastPolicy(gm, game, seat, candidates, rng, memo, play);
      const result = playMove(gm, game, seat, move);
      if (result && result.success) { accepted = true; break; }
      candidates = candidates.filter(c => c !== move);
    }
    if (!accepted) throw new Error(`playout: every move refused in phase ${game.phase}`);
  }
  if (game.phase === 'ended') {
    if (game.winner === 'TIE') return 0.5;
    return game.winner === game.players[side].id ? 1 : 0;
  }
  if (turnsOf(game) >= TURN_CAP) return 0.5;
  return hpShare(game, side);
}

module.exports = {
  randomPolicy, tutorialPolicy, fastPolicy, quickRoutine, randomDraftMove, playout, settleIdle, focusTargets
};
