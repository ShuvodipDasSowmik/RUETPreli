// All timestamps are "YYYY-MM-DDTHH:MM:SS+06:00" (Dhaka time, whole seconds).

const TS_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const isRealDate = (y, m, d) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

const isValidTimestamp = (value) => {
  if (typeof value !== 'string') return false;
  const match = TS_PATTERN.exec(value);
  if (!match) return false;
  const [y, mo, d, h, mi, s] = match.slice(1).map(Number);
  return isRealDate(y, mo, d) && h < 24 && mi < 60 && s < 60;
};

const isValidDate = (value) => {
  if (typeof value !== 'string') return false;
  const match = DATE_PATTERN.exec(value);
  return Boolean(match) && isRealDate(Number(match[1]), Number(match[2]), Number(match[3]));
};

// Epoch milliseconds of a valid timestamp.
const parseTimestamp = (value) => Date.parse(value);

// Shifts an epoch to "Dhaka wall clock" so UTC getters read Dhaka time.
const toDhakaWall = (epochMs) => epochMs + DHAKA_OFFSET_MS;

const dhakaHour = (epochMs) => new Date(toDhakaWall(epochMs)).getUTCHours();

// Identifies one Dhaka clock hour (e.g. 23:00–23:59 on a given day).
const dhakaHourBucket = (epochMs) => Math.floor(toDhakaWall(epochMs) / HOUR_MS);

// Calendar day number in Dhaka, comparable with dateDayNumber.
const dhakaDayNumber = (epochMs) => Math.floor(toDhakaWall(epochMs) / DAY_MS);

const dateDayNumber = (dateString) => {
  const [y, m, d] = dateString.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
};

const wholeMinutesBetween = (fromMs, toMs) => Math.floor((toMs - fromMs) / MINUTE_MS);

module.exports = {
  MINUTE_MS, isValidTimestamp, isValidDate, parseTimestamp, dhakaHour, dhakaHourBucket,
  dhakaDayNumber, dateDayNumber, wholeMinutesBetween,
};
