import { describe, it, expect } from 'vitest';
import { orderReveals, questKey, displayTotals, questsOf, xpForLevel, fromAbsoluteXP } from './revealOrder';
import type { AchievementStrength, QuestView, QuestsUpdate, Reveal } from '../types';

const quest = (id: number, done: boolean, reward = { coins: 10, xp: 15 }): Reveal => ({
  id,
  kind: 'quest',
  questId: `d_quest${id}`,
  scope: 'daily',
  text: 'Play 3 battles',
  target: 3,
  before: 0,
  after: done ? 3 : 1,
  done,
  reward,
  totalsBefore: { coins: 0, level: 1, xp: 0 },
});

const achievement = (id: number, strength: AchievementStrength): Reveal => ({
  id,
  kind: 'achievement',
  achievementId: `a_${id}`,
  tab: strength === 'normal' ? 'general' : 'rare',
  text: 'Win battles',
  strength,
  step: strength === 'normal' ? 1 : null,
  stepTarget: strength === 'normal' ? 1 : null,
  shards: 10,
  totalsBefore: { shards: 0 },
});

const summary = (id: number): Reveal => ({ id, kind: 'summary', steps: 3, shards: 30, totalsBefore: { shards: 0 } });

const ids = (reveals: Reveal[]) => reveals.map(r => r.id);

describe('orderReveals', () => {
  it('quests come first, forward-only before finished', () => {
    const reveals = [achievement(1, 'normal'), quest(2, true), quest(3, false), quest(4, true), quest(5, false)];
    expect(ids(orderReveals(reveals))).toEqual([3, 5, 2, 4, 1]);
  });

  it('the day-one summary comes first of the achievements', () => {
    const reveals = [achievement(1, 'normal'), summary(2), quest(3, false)];
    expect(ids(orderReveals(reveals))).toEqual([3, 2, 1]);
  });

  it('achievements go normal, hard, very hard', () => {
    const reveals = [achievement(1, 'very_hard'), achievement(2, 'normal'), achievement(3, 'hard'), achievement(4, 'normal')];
    expect(ids(orderReveals(reveals))).toEqual([2, 4, 3, 1]);
  });
});

describe('questKey', () => {
  it('is the scope and the id', () => {
    expect(questKey('weekly', 'w_play20')).toBe('weekly:w_play20');
  });
});

describe('displayTotals', () => {
  it('displayTotals takes off unplayed quest coins and XP', () => {
    expect(xpForLevel(3)).toBe(75);
    // Before the quest: level 3 with 70 XP. +15 XP crossed into level 4 (10 XP), paying 20 level-up coins.
    expect(displayTotals({ coins: 130, level: 4, xp: 10 }, [quest(1, true)])).toEqual({ coins: 100, level: 3, xp: 70 });
  });

  it('displayTotals never goes below zero', () => {
    const weekly = quest(1, true, { coins: 50, xp: 50 });
    expect(displayTotals({ coins: 5, level: 1, xp: 3 }, [weekly])).toEqual({ coins: 0, level: 1, xp: 0 });
  });
});

describe('questsOf', () => {
  it('questsOf reads an old server\'s list', () => {
    const old = { id: 'win1', text: 'Win a battle', progress: 1, target: 1, completed: true, reward: { xp: 15, vp: 5 } };
    const update = { quests: [old as unknown as QuestView], completed: [] } as QuestsUpdate;
    expect(questsOf(update)).toEqual({
      daily: [{ ...old, scope: 'daily', reward: { coins: 5, xp: 15 } }],
      weekly: null,
    });
  });

  it('reads the dailies and the weekly from a new server', () => {
    const daily: QuestView = {
      id: 'd_win2', scope: 'daily', text: 'Win 2 battles', progress: 1, target: 2, completed: false,
      reward: { coins: 10, xp: 15 },
    };
    const weekly: QuestView = {
      id: 'w_play20', scope: 'weekly', text: 'Play 20 battles', progress: 1, target: 20, completed: false,
      reward: { coins: 50, xp: 50 },
    };
    expect(questsOf({ daily: [daily], weekly, quests: [daily, weekly], completed: [] })).toEqual({ daily: [daily], weekly });
  });
});

// Moved from useQuestReveal.test.ts (Task 16)
describe('quest reveal XP levels', () => {
  it('fromAbsoluteXP goes past level 20', () => {
    // Levels 1-19 need 25 * (1 + ... + 19) = 4750, then levels 20 and 21 need 500 each
    expect(fromAbsoluteXP(5750)).toEqual({ level: 22, xp: 0 });
    expect(fromAbsoluteXP(5749)).toEqual({ level: 21, xp: 499 });
  });

  it('xpForLevel(20) and (30) are 500', () => {
    expect(xpForLevel(1)).toBe(25);
    expect(xpForLevel(19)).toBe(475);
    expect(xpForLevel(20)).toBe(500);
    expect(xpForLevel(30)).toBe(500);
  });
});
