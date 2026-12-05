const test = require("node:test");
const assert = require("node:assert/strict");
const { assertPaise, rupeesToPaise, formatPaise } = require("../utils/factory/money");
const { assertCm, metresToCm, formatCm } = require("../utils/factory/length");

test("rupeesToPaise parses exactly, never through float multiplication", () => {
  const cases = [
    ["1804", 180400],
    ["1,804.50", 180450],
    ["₹18.5", 1850],
    [18.1, 1810], // 18.1 * 100 === 1809.9999999999998 as a float
    ["0.05", 5],
    ["-150", -15000],
    ["0", 0],
  ];
  for (const [input, paise] of cases) assert.equal(rupeesToPaise(input), paise, String(input));
});

test("rupeesToPaise rejects rather than rounds or guesses", () => {
  for (const bad of ["1.005", "abc", "", "1.2.3", "1e3", 0.1 + 0.2, NaN, null, undefined]) {
    assert.throws(() => rupeesToPaise(bad), TypeError, String(bad));
  }
});

test("formatPaise uses Indian grouping and Latin digits", () => {
  const cases = [
    [0, "₹0.00"],
    [5, "₹0.05"],
    [99999, "₹999.99"],
    [100000, "₹1,000.00"],
    [180400, "₹1,804.00"],
    [123456700, "₹12,34,567.00"],
    [1000000000, "₹1,00,00,000.00"],
    [-15000, "-₹150.00"],
  ];
  for (const [paise, text] of cases) assert.equal(formatPaise(paise), text);
});

test("money must be an integer number of paise", () => {
  for (const bad of [1.5, NaN, Infinity, "100", null, 2 ** 60]) {
    assert.throws(() => assertPaise(bad), TypeError, String(bad));
    assert.throws(() => formatPaise(bad), TypeError, String(bad));
  }
  assert.equal(assertPaise(0), 0);
});

test("the plan's golden wage adds up to Rs 1,804.00 in integers", () => {
  // Lot L-0007 stitching: M38 and L40 at Rs 18, XL20 at Rs 20.
  const wage = 38 * rupeesToPaise("18") + 40 * rupeesToPaise("18") + 20 * rupeesToPaise("20");
  assert.equal(wage, 180400);
  assert.equal(formatPaise(wage), "₹1,804.00");
});

test("metresToCm parses at centimetre precision", () => {
  const cases = [
    ["118.50", 11850],
    ["120", 12000],
    ["0.5", 50],
    ["1,200.25", 120025],
  ];
  for (const [input, cm] of cases) assert.equal(metresToCm(input), cm, input);
});

test("metresToCm rejects a third decimal, negatives and junk", () => {
  for (const bad of ["118.555", "-1", "abc", "", "1.2.3", NaN, undefined]) {
    assert.throws(() => metresToCm(bad), TypeError, String(bad));
  }
});

test("formatCm prints metres with two decimals", () => {
  assert.equal(formatCm(11850), "118.50 m");
  assert.equal(formatCm(5), "0.05 m");
  assert.equal(formatCm(0), "0.00 m");
  assert.equal(formatCm(-10), "-0.10 m");
  assert.throws(() => formatCm(1.5), TypeError);
  assert.throws(() => assertCm("5"), TypeError);
});

test("plan 7.7 worked example: roll balance ends at exactly 89.00 m", () => {
  const balance = metresToCm("118.50") - metresToCm("30.00") + metresToCm("0.50");
  assert.equal(formatCm(balance), "89.00 m");
});
