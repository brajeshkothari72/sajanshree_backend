"use strict";

// The business runs in IST (UTC+05:30, no DST). Every date-based rule - the pay
// week, "today", days a lot has been out - is decided here and never from the
// server's own timezone: Render runs in UTC, so a naive new Date().getDay() would
// put a Sunday-night-IST give into the wrong week.

const IST_OFFSET_MS = 330 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Calendar date in IST as a UTC-midnight timestamp, so plain arithmetic is exact.
function istDayStamp(date) {
  const t = new Date(date).getTime();
  if (Number.isNaN(t)) throw new TypeError(`Invalid date: ${date}`);
  const ist = new Date(t + IST_OFFSET_MS);
  return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
}

function istDateKey(date) {
  return new Date(istDayStamp(date)).toISOString().slice(0, 10);
}

// ISO week (Monday start) of the IST calendar date, e.g. "2026-W50".
// Settings.weekStartsOn is fixed at Monday; only ISO weeks are supported.
function weekKey(date) {
  const stamp = istDayStamp(date);
  const mondayBased = (new Date(stamp).getUTCDay() + 6) % 7; // Mon=0 .. Sun=6
  const thursday = stamp + (3 - mondayBased) * DAY_MS; // the ISO week belongs to its Thursday's year
  const year = new Date(thursday).getUTCFullYear();
  const week = 1 + Math.floor((thursday - Date.UTC(year, 0, 1)) / (7 * DAY_MS));
  return `${year}-W${String(week).padStart(2, "0")}`;
}

// [start, end] instants of an ISO week in IST: Monday 00:00:00.000 .. Sunday 23:59:59.999.
function weekRange(key) {
  const match = /^(\d{4})-W(\d{2})$/.exec(key);
  if (!match) throw new TypeError(`Not a week key: ${key}`);
  const year = Number(match[1]);
  const week = Number(match[2]);
  const jan4 = Date.UTC(year, 0, 4); // 4 January is always in ISO week 1
  const week1Monday = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY_MS;
  const startIstMidnight = week1Monday + (week - 1) * 7 * DAY_MS;
  const start = new Date(startIstMidnight - IST_OFFSET_MS);
  if (weekKey(start) !== key) throw new RangeError(`No such week: ${key}`); // e.g. 2026-W53
  return { start, end: new Date(start.getTime() + 7 * DAY_MS - 1) };
}

// Whole IST calendar days from `from` to `to` (lateness counts dates, not 24 h spans).
function daysBetweenIst(from, to) {
  return Math.round((istDayStamp(to) - istDayStamp(from)) / DAY_MS);
}

module.exports = { IST_OFFSET_MS, istDateKey, weekKey, weekRange, daysBetweenIst };
