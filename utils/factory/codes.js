"use strict";

// Roll and lot codes: R-00001, L-0001. The QR carries the code behind an "SSG:"
// prefix so a stray QR (a product barcode, a UPI code) is ignored by the scanner.

const KINDS = {
  roll: { letter: "R", width: 5 },
  lot: { letter: "L", width: 4 },
};
const LETTER_TO_KIND = { R: "roll", L: "lot" };
const QR_PREFIX = "SSG:";

function formatCode(kind, n) {
  const spec = KINDS[kind];
  if (!spec) throw new TypeError(`Unknown code kind: ${kind}`);
  if (!Number.isSafeInteger(n) || n < 1) throw new TypeError(`Code number must be a positive integer, got ${n}`);
  return `${spec.letter}-${String(n).padStart(spec.width, "0")}`;
}

// Forgiving on purpose: it is typed by hand when a label will not scan.
// "l42", " L 42 ", "L0042", "ssg:l:42" -> "L-0042". Anything else -> null.
function normalizeCode(input) {
  if (typeof input !== "string") return null;
  const text = input.trim().toUpperCase().replace(/^SSG:/, "");
  const match = /^([RL])[\s:-]*0*(\d{1,15})$/.exec(text);
  if (!match) return null;
  const n = Number(match[2]);
  if (!Number.isSafeInteger(n) || n < 1) return null;
  return formatCode(LETTER_TO_KIND[match[1]], n);
}

function qrPayload(code) {
  const canonical = normalizeCode(code);
  if (!canonical) throw new TypeError(`Not a roll or lot code: ${code}`);
  return `${QR_PREFIX}${canonical[0]}:${canonical.slice(2)}`;
}

// Scanner output -> canonical code. Unlike normalizeCode, the prefix is REQUIRED,
// so a QR that did not come from our labels is rejected.
function parseQr(text) {
  if (typeof text !== "string" || !text.trim().toUpperCase().startsWith(QR_PREFIX)) return null;
  return normalizeCode(text);
}

function codeKind(code) {
  const canonical = normalizeCode(code);
  return canonical ? LETTER_TO_KIND[canonical[0]] : null;
}

module.exports = { formatCode, normalizeCode, qrPayload, parseQr, codeKind };
