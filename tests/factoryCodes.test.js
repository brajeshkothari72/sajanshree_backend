const test = require("node:test");
const assert = require("node:assert/strict");
const { formatCode, normalizeCode, qrPayload, parseQr, codeKind } = require("../utils/factory/codes");

test("formatCode pads roll codes to 5 digits and lot codes to 4", () => {
  assert.equal(formatCode("roll", 1), "R-00001");
  assert.equal(formatCode("roll", 12), "R-00012");
  assert.equal(formatCode("lot", 1), "L-0001");
  assert.equal(formatCode("lot", 12345), "L-12345"); // grows, never truncates
  for (const bad of [0, -1, 1.5, "3", NaN]) assert.throws(() => formatCode("lot", bad), TypeError);
  assert.throws(() => formatCode("bundle", 1), TypeError);
});

test("normalizeCode forgives case, spaces and missing zeros", () => {
  const cases = [
    ["l42", "L-0042"],
    [" L 42 ", "L-0042"],
    ["L-0042", "L-0042"],
    ["L0042", "L-0042"],
    ["r12", "R-00012"],
    ["R-00012", "R-00012"],
    ["ssg:l:42", "L-0042"],
    ["SSG:R:00012", "R-00012"],
  ];
  for (const [input, canonical] of cases) assert.equal(normalizeCode(input), canonical, input);
});

test("normalizeCode returns null for anything that is not a roll or lot code", () => {
  for (const bad of ["", "L-", "L-0", "X-12", "L-12x", "L-0042 extra", "12", 42, null, undefined, {}]) {
    assert.equal(normalizeCode(bad), null, String(bad));
  }
});

test("qrPayload carries the SSG: prefix and round-trips through parseQr", () => {
  assert.equal(qrPayload("L-0042"), "SSG:L:0042");
  assert.equal(qrPayload("r12"), "SSG:R:00012");
  assert.equal(parseQr(qrPayload("L-0042")), "L-0042");
  assert.equal(parseQr(qrPayload("R-00012")), "R-00012");
  assert.throws(() => qrPayload("zzz"), TypeError);
});

test("parseQr ignores a stray QR code that has no SSG: prefix", () => {
  assert.equal(parseQr("L-0042"), null); // typed codes go through normalizeCode, scans need the prefix
  assert.equal(parseQr("https://example.com/x"), null);
  assert.equal(parseQr("upi://pay?pa=a@b"), null);
  assert.equal(parseQr("SSG:X:0001"), null);
  assert.equal(parseQr(""), null);
  assert.equal(parseQr(null), null);
  assert.equal(parseQr("ssg:r:12"), "R-00012");
});

test("codeKind tells rolls from lots", () => {
  assert.equal(codeKind("R-00012"), "roll");
  assert.equal(codeKind("l7"), "lot");
  assert.equal(codeKind("nope"), null);
});
