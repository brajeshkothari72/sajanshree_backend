const test = require("node:test");
const assert = require("node:assert/strict");
const { istDateKey, weekKey, weekRange, daysBetweenIst } = require("../utils/factory/week");

test("plan 7.5 boundary: Monday 00:00 IST starts the new week", () => {
  assert.equal(weekKey("2026-12-06T18:30:00Z"), "2026-W50"); // Mon 7 Dec 00:00 IST
  assert.equal(weekKey("2026-12-06T18:29:59Z"), "2026-W49"); // Sun 6 Dec 23:59:59 IST
});

test("the IST calendar date, not the UTC one, decides the day", () => {
  assert.equal(istDateKey("2026-12-06T18:30:00Z"), "2026-12-07");
  assert.equal(istDateKey("2026-12-06T18:29:59Z"), "2026-12-06");
  assert.equal(istDateKey("2026-12-06T00:00:00Z"), "2026-12-06");
});

test("ISO weeks across the year boundary", () => {
  assert.equal(weekKey("2026-01-01T12:00:00+05:30"), "2026-W01"); // Thursday: week 1 of 2026
  assert.equal(weekKey("2025-12-29T00:00:00+05:30"), "2026-W01"); // Monday before it belongs to 2026
  assert.equal(weekKey("2025-12-28T23:59:59+05:30"), "2025-W52");
  assert.equal(weekKey("2027-01-01T12:00:00+05:30"), "2026-W53"); // 2026 has 53 ISO weeks
});

test("weekRange is Monday 00:00:00.000 to Sunday 23:59:59.999 IST", () => {
  const { start, end } = weekRange("2026-W50");
  assert.equal(start.toISOString(), "2026-12-06T18:30:00.000Z");
  assert.equal(end.toISOString(), "2026-12-13T18:29:59.999Z");
  assert.equal(weekKey(start), "2026-W50");
  assert.equal(weekKey(end), "2026-W50");
  assert.equal(weekKey(new Date(end.getTime() + 1)), "2026-W51");
});

test("weekRange handles week 53 where it exists and refuses it where it does not", () => {
  assert.equal(weekRange("2026-W53").start.toISOString(), "2026-12-27T18:30:00.000Z");
  assert.throws(() => weekRange("2025-W53"), RangeError);
  assert.throws(() => weekRange("2026-W00"), RangeError);
  assert.throws(() => weekRange("2026-50"), TypeError);
});

test("weekRange and weekKey round-trip for every week of a year", () => {
  for (let w = 1; w <= 53; w += 1) {
    const key = `2026-W${String(w).padStart(2, "0")}`;
    assert.equal(weekKey(weekRange(key).start), key);
  }
});

test("plan 7.8 lateness: given 2 Nov -> 5 Nov is 3 days, 6 Nov is 4, 9 Nov is 7", () => {
  const given = "2026-11-02T10:00:00+05:30";
  assert.equal(daysBetweenIst(given, "2026-11-05T09:00:00+05:30"), 3);
  assert.equal(daysBetweenIst(given, "2026-11-06T09:00:00+05:30"), 4);
  assert.equal(daysBetweenIst(given, "2026-11-09T09:00:00+05:30"), 7);
});

test("lateness counts calendar dates in IST, not 24-hour spans", () => {
  assert.equal(daysBetweenIst("2026-11-02T23:50:00+05:30", "2026-11-03T00:10:00+05:30"), 1);
  assert.equal(daysBetweenIst("2026-11-02T00:10:00+05:30", "2026-11-02T23:50:00+05:30"), 0);
  // 20:00Z on 2 Nov is already 3 Nov 01:30 in India.
  assert.equal(daysBetweenIst("2026-11-02T20:00:00Z", "2026-11-03T10:00:00+05:30"), 0);
});

test("an invalid date is an error, not NaN", () => {
  assert.throws(() => weekKey("not a date"), TypeError);
  assert.throws(() => daysBetweenIst("2026-11-02", undefined), TypeError);
});
