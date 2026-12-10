// Timestamp helpers. All event timestamps are "YYYY-MM-DDTHH:MM:SS+06:00" (Bangladesh time).

const TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function validYMD(y, m, d) {
  if (m < 1 || m > 12 || d < 1) return false;
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= dim;
}

// Returns epoch seconds, or null if malformed.
export function parseTs(s) {
  if (typeof s !== "string") return null;
  const m = TS_RE.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number);
  if (!validYMD(y, mo, d) || h > 23 || mi > 59 || se > 59) return null;
  return Date.UTC(y, mo - 1, d, h, mi, se) / 1000 - 6 * 3600;
}

// "YYYY-MM-DD" -> day number (days since epoch), or null if malformed.
export function parseDate(s) {
  if (typeof s !== "string") return null;
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const [y, mo, d] = m.slice(1).map(Number);
  if (!validYMD(y, mo, d)) return null;
  return Date.UTC(y, mo - 1, d) / 86400000;
}

// Dhaka clock hour (0-23) of an epoch-seconds instant.
export function dhakaHour(epoch) {
  return new Date((epoch + 6 * 3600) * 1000).getUTCHours();
}

// Dhaka calendar day number of an epoch-seconds instant.
export function dhakaDay(epoch) {
  return Math.floor((epoch + 6 * 3600) / 86400);
}

// Key of the Dhaka clock hour, e.g. "2026-12-10T23".
export function dhakaHourKey(epoch) {
  return new Date((epoch + 6 * 3600) * 1000).toISOString().slice(0, 13);
}
