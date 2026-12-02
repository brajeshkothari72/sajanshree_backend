const test = require('node:test');
const assert = require('node:assert');
const {
  normParty, pairsFromParties, buildAliasMaps, suggestMatches, findSubsetSum, splitByPeriod,
} = require('../utils/reconciliation/learning');
const { matchTransactions } = require('../utils/reconciliation/matchTransactions');

// Invented parties, amounts and dates throughout - this repo is public.
const day = (d) => new Date(Date.UTC(2026, 3, d));
const bank = (d, direction, amount, partyKey, key) => ({ date: day(d), dateRaw: `${d}`, direction, amount, partyKey, key: key || `${d}-${amount}-${partyKey}` });
const books = (d, direction, amount, partyKey, guid) => ({ date: day(d), dateRaw: `${d}`, direction, amount, partyKey, guid: guid || `${d}-${amount}-${partyKey}` });

// ── the tie rule ────────────────────────────────────────────────────────────

test('interchangeable ties - same party, same amount - are paired, not left for a person', () => {
  const b = [bank(10, 'in', 15000, 'TRUNC', 'b1'), bank(10, 'in', 15000, 'TRUNC', 'b2'), bank(10, 'in', 15000, 'TRUNC', 'b3')];
  const k = [books(10, 'in', 15000, 'Full Name Pvt', 'g1'), books(10, 'in', 15000, 'Full Name Pvt', 'g2'), books(10, 'in', 15000, 'Full Name Pvt', 'g3')];
  const out = matchTransactions(b, k);
  assert.strictEqual(out.matched.length, 3);
  assert.strictEqual(out.bankOnly.length, 0);
  assert.strictEqual(out.booksOnly.length, 0);
  // one-to-one: no voucher used twice
  assert.strictEqual(new Set(out.matched.map((m) => m.books.guid)).size, 3);
});

test('a tie between DIFFERENT parties is still left alone', () => {
  const out = matchTransactions(
    [bank(10, 'in', 15000, 'X', 'b1')],
    [books(10, 'in', 15000, 'Party One', 'g1'), books(10, 'in', 15000, 'Party Two', 'g2')]
  );
  assert.strictEqual(out.matched.length, 0);
  assert.strictEqual(out.bankOnly[0].ambiguousWith, 2);
});

test('an unnamed tie is not treated as interchangeable', () => {
  const out = matchTransactions(
    [bank(10, 'in', 15000, null, 'b1')],
    [books(10, 'in', 15000, null, 'g1'), books(10, 'in', 15000, null, 'g2')]
  );
  assert.strictEqual(out.matched.length, 0, 'two unknown parties are not "the same party"');
});

// ── aliases ─────────────────────────────────────────────────────────────────

test('a confirmed alias outranks a lookalike spelling', () => {
  const aliases = buildAliasMaps([{ bankParty: normParty('ABC TRADERS'), booksParty: 'Z Wholesale Co', confirmed: 2 }]).forward;
  const b = [bank(10, 'out', 5000, 'ABC TRADERS', 'b1')];
  const k = [books(10, 'out', 5000, 'ABC Traders Pvt Ltd', 'lookalike'), books(10, 'out', 5000, 'Z Wholesale Co', 'confirmed')];

  assert.strictEqual(matchTransactions(b, k).matched[0].books.guid, 'lookalike', 'without the alias, spelling wins');
  assert.strictEqual(matchTransactions(b, k, { aliases }).matched[0].books.guid, 'confirmed', 'with it, the person wins');
});

test('only real parties are learned, once each', () => {
  assert.deepStrictEqual(pairsFromParties(['(no name)', ''], ['Some Ledger']), []);
  const pairs = pairsFromParties(['handle1', 'HANDLE1'], ['Alpha & Sons']);
  assert.strictEqual(pairs.length, 1);
  assert.strictEqual(pairs[0].bankParty, 'HANDLE1');
  assert.strictEqual(pairs[0].booksParty, 'Alpha & Sons');
});

test('the alias table reads both ways, and ignores anything no longer confirmed', () => {
  const m = buildAliasMaps([
    { bankParty: 'AAA', booksParty: 'Alpha Ltd', confirmed: 3 },
    { bankParty: 'BBB', booksParty: 'Beta Ltd', confirmed: 0 },
  ]);
  assert.strictEqual(m.forward.get('AAA').get('Alpha Ltd'), 3);
  assert.strictEqual(m.reverse.get('Alpha Ltd').get('AAA'), 3);
  assert.strictEqual(m.forward.has('BBB'), false);
});

// ── suggestions ─────────────────────────────────────────────────────────────

const maps = () => buildAliasMaps([{ bankParty: normParty('DELTAX'), booksParty: 'Delta Enterprises', confirmed: 2 }]);
const iso = (d) => `2026-04-${String(d).padStart(2, '0')}`;
const bRow = (d, direction, amount, party, key) => ({ key, date: iso(d), direction, amount, party });
const kRow = (d, direction, amount, party, guid) => ({ guid, date: iso(d), direction, amount, party });

test('suggests the same amount across a date gap the matcher would never cross', () => {
  const s = suggestMatches([bRow(7, 'out', 10000, 'DELTAX', 'b1')], [kRow(16, 'out', 10000, 'Delta Enterprises', 'g1')], maps());
  assert.strictEqual(s.length, 1);
  assert.deepStrictEqual(s[0].bankKeys, ['b1']);
  assert.deepStrictEqual(s[0].bookGuids, ['g1']);
  assert.strictEqual(Math.round(s[0].gapDays), 9);
  assert.match(s[0].reason, /9 days apart/);
});

test('suggests nothing about a party nobody has matched before', () => {
  assert.deepStrictEqual(suggestMatches([bRow(7, 'out', 10000, 'STRANGER', 'b1')], [kRow(8, 'out', 10000, 'Delta Enterprises', 'g1')], maps()), []);
});

test('never suggests across Received and Paid, or to a different Tally party', () => {
  const s = suggestMatches(
    [bRow(7, 'out', 10000, 'DELTAX', 'b1')],
    [kRow(8, 'in', 10000, 'Delta Enterprises', 'g1'), kRow(8, 'out', 10000, 'Someone Else', 'g2')],
    maps()
  );
  assert.deepStrictEqual(s, []);
});

test('suggests several vouchers that add up to one transfer', () => {
  const s = suggestMatches(
    [bRow(10, 'out', 25000, 'DELTAX', 'b1')],
    [kRow(10, 'out', 15000, 'Delta Enterprises', 'g1'), kRow(11, 'out', 10000, 'Delta Enterprises', 'g2'), kRow(12, 'out', 7777, 'Delta Enterprises', 'g3')],
    maps()
  );
  assert.strictEqual(s.length, 1);
  assert.deepStrictEqual(s[0].bankKeys, ['b1']);
  assert.deepStrictEqual([...s[0].bookGuids].sort(), ['g1', 'g2']);
});

test('suggests several transfers that add up to one voucher', () => {
  const s = suggestMatches(
    [bRow(13, 'in', 15000, 'DELTAX', 'b1'), bRow(13, 'in', 15000, 'DELTAX', 'b2')],
    [kRow(13, 'in', 30000, 'Delta Enterprises', 'g1')],
    maps()
  );
  assert.strictEqual(s.length, 1);
  assert.deepStrictEqual([...s[0].bankKeys].sort(), ['b1', 'b2']);
  assert.deepStrictEqual(s[0].bookGuids, ['g1']);
});

test('the same suggestion is never listed twice', () => {
  // The bank row finds the voucher AND the voucher finds the bank row.
  const s = suggestMatches([bRow(7, 'out', 10000, 'DELTAX', 'b1')], [kRow(16, 'out', 10000, 'Delta Enterprises', 'g1')], maps());
  assert.strictEqual(s.length, 1);
});

test('subset sums stop at three rows and return nothing rather than guess', () => {
  const rows = [1, 2, 3, 4].map((n) => ({ amount: n * 1000 }));
  assert.strictEqual(findSubsetSum(rows, 10000), null, 'all four would be needed');
  assert.strictEqual(findSubsetSum(rows, 6000).length, 3);
  assert.strictEqual(findSubsetSum([{ amount: 5000 }], 5000), null, 'one row is a plain match, not a sum');
});

// ── period ──────────────────────────────────────────────────────────────────

test('vouchers dated outside the statement are set aside and counted, not reported as missing', () => {
  const rows = [{ date: '2026-04-02' }, { date: '2026-04-15' }, { date: '2026-04-16' }, { date: '2026-04-30' }];
  const out = splitByPeriod(rows, new Date('2026-04-02T00:00:00Z'), new Date('2026-04-15T00:00:00Z'));
  assert.strictEqual(out.inside.length, 2);
  assert.strictEqual(out.outside, 2);
});
