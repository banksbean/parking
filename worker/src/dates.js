// Calendar-date helpers. Dates are YYYY-MM-DD strings in Bend's time zone.

const TZ = 'America/Los_Angeles';

export function bendDate(ms = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(ms));
}

export function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
}

export function addDays(date, n) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
}

// Epoch ms of midnight in Bend at the start of `date` (UTC-7 in summer, UTC-8 in winter).
export function bendMidnight(date) {
  const summer = Date.parse(`${date}T07:00:00Z`);
  return bendDate(summer) === date ? summer : summer + 36e5;
}

export function fmtRange(start, end) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });
  const s = f.format(new Date(start));
  const e = f.format(new Date(end));
  return s === e ? `all day ${s}` : `${s} through ${e}`;
}
