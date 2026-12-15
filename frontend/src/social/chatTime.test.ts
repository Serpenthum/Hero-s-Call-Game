import { describe, expect, it } from 'vitest';
import { dayLabel, parseStamp, withDayBreaks } from './chatTime';

describe('parseStamp', () => {
  it('reads a SQLite stamp as UTC', () => {
    expect(parseStamp('2026-12-15 16:10:00').toISOString()).toBe('2026-12-15T16:10:00.000Z');
  });
  it('reads an ISO stamp as it is', () => {
    expect(parseStamp('2026-12-15T16:10:00.000Z').toISOString()).toBe('2026-12-15T16:10:00.000Z');
  });
});

describe('dayLabel', () => {
  const now = new Date(2026, 11, 15, 18, 0, 0);
  const local = (d: Date) => d.toISOString();
  it('names today and yesterday', () => {
    expect(dayLabel(local(new Date(2026, 11, 15, 9, 0, 0)), now)).toBe('Today');
    expect(dayLabel(local(new Date(2026, 11, 14, 23, 0, 0)), now)).toBe('Yesterday');
  });
  it('gives a date for older days and nothing for a bad stamp', () => {
    expect(dayLabel(local(new Date(2026, 11, 10, 9, 0, 0)), now)).not.toMatch(/Today|Yesterday/);
    expect(dayLabel('not a date', now)).toBe('');
  });
});

describe('withDayBreaks', () => {
  const now = new Date(2026, 11, 15, 18, 0, 0);
  const at = (day: number, hour: number) => ({ created_at: new Date(2026, 11, day, hour).toISOString() });
  it('puts a heading where the day changes', () => {
    const rows = withDayBreaks([at(14, 19), at(14, 20), at(15, 16)], now);
    expect(rows.map(r => r.day)).toEqual(['Yesterday', null, 'Today']);
  });
  it('leaves a one-day chat without headings', () => {
    expect(withDayBreaks([at(15, 9), at(15, 10)], now).map(r => r.day)).toEqual([null, null]);
  });
});
