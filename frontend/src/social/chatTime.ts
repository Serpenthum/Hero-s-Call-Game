// Message times. The server's history gives SQLite stamps ("2026-12-15 16:10:00", in UTC); a message just
// sent gives an ISO stamp. Both are read as UTC and shown in the player's own time.
export function parseStamp(stamp: string): Date {
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(stamp) ? stamp : `${stamp.replace(' ', 'T')}Z`;
  return new Date(iso);
}

export function timeLabel(stamp: string): string {
  const date = parseStamp(stamp);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase();
}

const dayStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
const DAY_MS = 24 * 60 * 60 * 1000;

// The heading over a day's first message: Today, Yesterday, or the date.
export function dayLabel(stamp: string, now: Date = new Date()): string {
  const date = parseStamp(stamp);
  if (Number.isNaN(date.getTime())) return '';
  const daysAgo = Math.round((dayStart(now) - dayStart(date)) / DAY_MS);
  if (daysAgo === 0) return 'Today';
  if (daysAgo === 1) return 'Yesterday';
  return date.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

// Messages with a day heading wherever the day changes. A chat that never leaves one day has no heading.
export function withDayBreaks<T extends { created_at: string }>(messages: T[], now: Date = new Date()): Array<{ day: string | null; message: T }> {
  const labels = messages.map(m => dayLabel(m.created_at, now));
  const oneDay = labels.every(label => label === labels[0]);
  return messages.map((message, i) => ({
    day: !oneDay && labels[i] && labels[i] !== labels[i - 1] ? labels[i] : null,
    message,
  }));
}
