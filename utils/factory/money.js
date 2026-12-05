"use strict";

// Money is an integer number of paise everywhere (plan 0.1-6). Floats drift:
// 0.1 + 0.2 !== 0.3, and a wage that is one paisa out is a dispute with a karigar.

function assertPaise(n) {
  if (!Number.isSafeInteger(n)) {
    throw new TypeError(`Money must be an integer number of paise, got ${n}`);
  }
  return n;
}

// "1,804", "₹1804.50", 18.5 -> paise. Parsed digit by digit, never multiplied as
// a float (1.005 * 100 === 100.49999999999999). More than two decimals is an error,
// not a silent rounding.
function rupeesToPaise(input) {
  const text = String(input).replace(/[₹,\s]/g, "");
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new TypeError(`Not a rupee amount: ${input}`);
  const [, sign, whole, frac = ""] = match;
  const paise = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  assertPaise(paise);
  return sign ? -paise : paise;
}

// Indian digit grouping (12,34,567.00), Latin digits even in Hindi (plan 5.6).
function formatPaise(paise) {
  assertPaise(paise);
  const abs = Math.abs(paise);
  const rupees = String(Math.floor(abs / 100));
  const last3 = rupees.slice(-3);
  const rest = rupees.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}` : last3;
  return `${paise < 0 ? "-" : ""}₹${grouped}.${String(abs % 100).padStart(2, "0")}`;
}

module.exports = { assertPaise, rupeesToPaise, formatPaise };
