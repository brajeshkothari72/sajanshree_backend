const test = require('node:test');
const assert = require('node:assert');
const { keyBankTransactions, statementDateToIso, applyManualMatches } = require('../utils/reconciliation/manualMatches');
const { matchTransactions } = require('../utils/reconciliation/matchTransactions');
const { parseTallyLedger } = require('../utils/reconciliation/parseTallyLedger');

// Invented rows only - this repo is public, same rule as every other fixture.
const bankRow = (dateRaw, direction, amount, narration, date) => ({
  dateRaw, direction, amount, narration, partyKey: 'X', date: date || new Date(Date.UTC(2026, 3, 10)),
});

test('two genuinely identical bank rows get different keys', () => {
  const rows = keyBankTransactions([
    bankRow('10-Apr-26', 'in', 5000, 'SAME NARRATION'),
    bankRow('10-Apr-26', 'in', 5000, 'SAME NARRATION'),
  ]);
  assert.notStrictEqual(rows[0].key, rows[1].key);
});

test('a row keeps the same key whatever else is in the list', () => {
  const a = keyBankTransactions([bankRow('10-Apr-26', 'in', 5000, 'N1'), bankRow('11-Apr-26', 'out', 70, 'N2')]);
  const b = keyBankTransactions([bankRow('10-Apr-26', 'in', 5000, 'N1')]);
  assert.strictEqual(a[0].key, b[0].key);
});

test('reads the statement date from its printed text, not through a Date', () => {
  assert.strictEqual(statementDateToIso('02-Apr-26'), '2026-04-02');
  assert.strictEqual(statementDateToIso('31-Dec-26'), '2026-12-31');
  assert.strictEqual(statementDateToIso('garbage'), '');
});

test('a manual match takes both sides out, and leaves everything else', () => {
  const bank = keyBankTransactions([bankRow('10-Apr-26', 'out', 20000, 'A'), bankRow('11-Apr-26', 'out', 999, 'B')]);
  const books = [
    { guid: 'g1', direction: 'out', amount: 25000 },
    { guid: 'g2', direction: 'out', amount: 999 },
  ];
  // Different amounts - exactly what the automatic matcher can never pair.
  const groups = [{ _id: 'm1', bankKeys: [bank[0].key], bookGuids: ['g1'], note: 'bank charge' }];

  const out = applyManualMatches(bank, books, groups);
  assert.strictEqual(out.bank.length, 1);
  assert.strictEqual(out.bank[0].amount, 999);
  assert.strictEqual(out.books.length, 1);
  assert.strictEqual(out.books[0].guid, 'g2');
  assert.strictEqual(out.applied.length, 1);
  assert.strictEqual(out.applied[0].note, 'bank charge');
});

test('one transfer can settle two vouchers', () => {
  const bank = keyBankTransactions([bankRow('10-Apr-26', 'in', 30000, 'LUMP')]);
  const books = [{ guid: 'g1', direction: 'in', amount: 10000 }, { guid: 'g2', direction: 'in', amount: 20000 }];
  const out = applyManualMatches(bank, books, [{ _id: 'm', bankKeys: [bank[0].key], bookGuids: ['g1', 'g2'] }]);
  assert.strictEqual(out.bank.length, 0);
  assert.strictEqual(out.books.length, 0);
  assert.strictEqual(out.applied[0].books.length, 2);
});

test('a match for a different period is neither applied nor shown', () => {
  const bank = keyBankTransactions([bankRow('10-Apr-26', 'in', 5000, 'N')]);
  const out = applyManualMatches(bank, [], [{ _id: 'm', bankKeys: ['some other month|in|1|x#1'], bookGuids: ['not-here'] }]);
  assert.strictEqual(out.applied.length, 0);
  assert.strictEqual(out.bank.length, 1);
});

test('resolving one of two same-amount rows lets the automatic matcher finish the other', () => {
  // A tie the matcher still refuses on its own: two receipts of the same
  // amount, and two vouchers of the same amount from DIFFERENT parties, so
  // which goes with which is a real question. (Two vouchers from the SAME party
  // are interchangeable, and are paired without asking - see learning.test.js.)
  // Once a person pairs one of them, the remainder is no longer a tie.
  const day = new Date(Date.UTC(2026, 3, 10));
  const bank = keyBankTransactions([
    bankRow('10-Apr-26', 'in', 15000, 'R1', day),
    bankRow('10-Apr-26', 'in', 15000, 'R2', day),
  ]);
  const books = [
    { guid: 'g1', direction: 'in', amount: 15000, date: day, partyKey: 'Party One' },
    { guid: 'g2', direction: 'in', amount: 15000, date: day, partyKey: 'Party Two' },
  ];

  const alone = matchTransactions(bank, books);
  assert.strictEqual(alone.matched.length, 0, 'a tie is left for a human');

  const remaining = applyManualMatches(bank, books, [{ _id: 'm', bankKeys: [bank[0].key], bookGuids: ['g1'] }]);
  const rest = matchTransactions(remaining.bank, remaining.books);
  assert.strictEqual(rest.matched.length, 1);
  assert.strictEqual(rest.bankOnly.length, 0);
});

test('a Tally voucher dated 2 April reads as 2 April, whatever timezone this runs in', () => {
  const xml = `<VOUCHER VCHTYPE="Receipt"><GUID>abc-123</GUID><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><VOUCHERNUMBER>1</VOUCHERNUMBER><DATE TYPE="Date">20260402</DATE>
<ALLLEDGERENTRIES.LIST><LEDGERNAME>Some Party</LEDGERNAME><AMOUNT>100.00</AMOUNT></ALLLEDGERENTRIES.LIST>
<ALLLEDGERENTRIES.LIST><LEDGERNAME>Test Bank Ltd</LEDGERNAME><AMOUNT>-100.00</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER>`;
  const { transactions } = parseTallyLedger(xml, 'Test Bank Ltd');
  assert.strictEqual(transactions[0].dateRaw, '2026-04-02');
  assert.strictEqual(transactions[0].guid, 'abc-123');
});
