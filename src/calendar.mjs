// The dates two people share, in the calendar somebody already uses. A plain iCalendar feed (RFC 5545) behind an address of its own, for reading only: it can
// show dates and nothing else, it is off until its person turns it on, and they can take it away. What comes back is written out date by date, because an hour
// that stays the same on the clock is not the same hour in UTC all year.
const DAY = 86_400_000;
const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** At most 75 octets in a line, and never a cut inside a character. */
export const fold = (line) => { const out = []; let at = '', n = 0; for (const c of line) { const b = Buffer.byteLength(c); if (n + b > (out.length ? 74 : 75)) { out.push(at); at = ''; n = 0; } at += c; n += b; } out.push(at); return out.join('\r\n '); };
const utc = (t) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, ''), date = (d, more = 0) => new Date(Date.parse(d.slice(0, 10)) + more * DAY).toISOString().slice(0, 10).replace(/-/g, '');

/** `list`: { id, text, note, due, ends, at }. A day without a time takes the whole day; a time takes half an hour for something to do and an hour for what takes place. */
export function ics(name, list) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//InfoSystemic//Pearline//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${esc(name)}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT4H', 'X-PUBLISHED-TTL:PT4H'];
  for (const e of list) lines.push('BEGIN:VEVENT', `UID:${e.id}-${date(e.due)}@pearline`, `DTSTAMP:${utc(e.at)}`, ...(e.due.length > 10 ? [`DTSTART:${utc(Date.parse(e.due))}`, `DTEND:${utc(Date.parse(e.due) + (e.todo ? 30 : 60) * 60_000)}`] : [`DTSTART;VALUE=DATE:${date(e.due)}`, `DTEND;VALUE=DATE:${date(e.ends ?? e.due, 1)}`, 'TRANSP:TRANSPARENT']), `SUMMARY:${esc(e.text)}`, `DESCRIPTION:${esc(e.note)}`, 'END:VEVENT');
  return `${[...lines, 'END:VCALENDAR'].map(fold).join('\r\n')}\r\n`;
}
