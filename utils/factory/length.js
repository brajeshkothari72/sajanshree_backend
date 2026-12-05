"use strict";

// Cloth length is an integer number of centimetres everywhere (plan 0.1-6), so a
// roll balance can never end up as 88.99999999 m.

function assertCm(n) {
  if (!Number.isSafeInteger(n)) {
    throw new TypeError(`Length must be an integer number of cm, got ${n}`);
  }
  return n;
}

// "118.50" -> 11850. Digit-wise like money; centimetre precision, so a third
// decimal is rejected rather than rounded. Negative input is refused: a length
// someone types is never negative (differences are computed, not typed).
function metresToCm(input) {
  const text = String(input).replace(/[\s,]/g, "");
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new TypeError(`Not a length in metres: ${input}`);
  const [, whole, frac = ""] = match;
  return assertCm(Number(whole) * 100 + Number(frac.padEnd(2, "0")));
}

function formatCm(cm) {
  assertCm(cm);
  const abs = Math.abs(cm);
  return `${cm < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")} m`;
}

module.exports = { assertCm, metresToCm, formatCm };
