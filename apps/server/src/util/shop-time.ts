/**
 * Days as the shop sees them.
 *
 * Bills are stored with a universal time stamp. "Today's sales" must mean today in the SHOP's own timezone, not in the
 * timezone of whatever computer the server runs on: the cloud runs in UTC, 5½ hours behind India, so without this a
 * dinner at 11 pm would land on the wrong day.
 */

/** The day (2026-04-01) a moment falls on, in the shop's timezone. */
export function shopDay(when: Date | string, tz: string): string {
  const d = typeof when === 'string' ? new Date(when) : when;
  return d.toLocaleDateString('en-CA', { timeZone: tz || 'Asia/Kolkata' });
}

/** How far ahead of UTC a timezone is at a moment, in milliseconds. */
function offsetMs(at: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(at));
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(at / 1000) * 1000;
}

/** The exact moment a day starts in the shop's timezone (as an ISO string). */
export function dayStart(day: string, tz: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  const zone = tz || 'Asia/Kolkata';
  let t = guess - offsetMs(guess, zone);
  t = guess - offsetMs(t, zone); // once more, in case the offset changes during that day
  return new Date(t).toISOString();
}

/** [start, end) of a day, as ISO strings, in the shop's timezone. */
export function dayRange(day: string, tz: string): [string, string] {
  const next = new Date(`${day}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return [dayStart(day, tz), dayStart(next.toISOString().slice(0, 10), tz)];
}

/** Every day from `from` to `to`, inclusive. */
export function daysBetween(from: string, to: string, limit = 800): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < limit; ) {
    out.push(d);
    const n = new Date(`${d}T12:00:00Z`);
    n.setUTCDate(n.getUTCDate() + 1);
    d = n.toISOString().slice(0, 10);
  }
  return out;
}
