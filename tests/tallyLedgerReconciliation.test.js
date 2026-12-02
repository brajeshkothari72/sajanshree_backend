const test = require('node:test');
const assert = require('node:assert');
const { parseTallyLedger } = require('../utils/reconciliation/parseTallyLedger');
const { matchTransactions } = require('../utils/reconciliation/matchTransactions');

// Invented voucher XML shaped like a real export, no real party names or
// amounts - same rule as every other fixture in this project.
function voucherXml({ type, number, bankAmount, partyName, partyAmount }) {
  return `<VOUCHER VCHTYPE="${type}">
<VOUCHERTYPENAME>${type}</VOUCHERTYPENAME>
<VOUCHERNUMBER>${number}</VOUCHERNUMBER>
<DATE TYPE="Date">20260410</DATE>
<ALLLEDGERENTRIES.LIST>
<LEDGERNAME>${partyName}</LEDGERNAME>
<AMOUNT>${partyAmount}</AMOUNT>
</ALLLEDGERENTRIES.LIST>
<ALLLEDGERENTRIES.LIST>
<LEDGERNAME>Test Bank Ltd</LEDGERNAME>
<AMOUNT>${bankAmount}</AMOUNT>
</ALLLEDGERENTRIES.LIST>
</VOUCHER>`;
}

test('a Receipt posts negative to the bank ledger, meaning money arrived', () => {
  const xml = voucherXml({ type: 'Receipt', number: '1', bankAmount: '-5000.00', partyName: 'Test Customer', partyAmount: '5000.00' });
  const { transactions } = parseTallyLedger(xml, 'Test Bank Ltd');
  assert.strictEqual(transactions.length, 1);
  assert.strictEqual(transactions[0].direction, 'in');
  assert.strictEqual(transactions[0].amount, 5000);
  assert.strictEqual(transactions[0].partyKey, 'Test Customer');
});

test('a Payment posts positive to the bank ledger, meaning money left', () => {
  const xml = voucherXml({ type: 'Payment', number: '2', bankAmount: '3000.00', partyName: 'Test Supplier', partyAmount: '-3000.00' });
  const { transactions } = parseTallyLedger(xml, 'Test Bank Ltd');
  assert.strictEqual(transactions[0].direction, 'out');
  assert.strictEqual(transactions[0].amount, 3000);
});

test('ignores voucher types that are not Receipt/Payment/Contra, and ledgers that are not the bank', () => {
  const sales = `<VOUCHER VCHTYPE="Sales"><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>9</VOUCHERNUMBER><DATE TYPE="Date">20260410</DATE><ALLLEDGERENTRIES.LIST><LEDGERNAME>Some Customer</LEDGERNAME><AMOUNT>1000.00</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER>`;
  const otherBank = voucherXml({ type: 'Receipt', number: '3', bankAmount: '-1000.00', partyName: 'X', partyAmount: '1000.00' }).replace('Test Bank Ltd', 'A Different Bank');
  const { transactions } = parseTallyLedger(sales + otherBank, 'Test Bank Ltd');
  assert.strictEqual(transactions.length, 0);
});

test('flags a voucher with more than one non-bank line instead of guessing which party it is', () => {
  const split = `<VOUCHER VCHTYPE="Receipt"><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><VOUCHERNUMBER>7</VOUCHERNUMBER><DATE TYPE="Date">20260410</DATE>
<ALLLEDGERENTRIES.LIST><LEDGERNAME>Customer A</LEDGERNAME><AMOUNT>3000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
<ALLLEDGERENTRIES.LIST><LEDGERNAME>Customer B</LEDGERNAME><AMOUNT>2000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
<ALLLEDGERENTRIES.LIST><LEDGERNAME>Test Bank Ltd</LEDGERNAME><AMOUNT>-5000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
</VOUCHER>`;
  const { transactions, multiParty } = parseTallyLedger(split, 'Test Bank Ltd');
  assert.strictEqual(transactions.length, 1);
  assert.strictEqual(multiParty.length, 1);
  assert.strictEqual(multiParty[0].names.length, 2);
});

function bankTxn(dateRaw, direction, amount, partyKey) {
  return { dateRaw, date: new Date(`2026-${dateRaw.slice(3,6)}`.replace('Apr', '04') + '-' + dateRaw.slice(0,2)), direction, amount, partyKey };
}
function booksTxn(dateStr, direction, amount, partyKey, voucherNumber) {
  return { dateRaw: dateStr, date: new Date(dateStr), direction, amount, partyKey, voucherType: 'Receipt', voucherNumber };
}

test('matches on amount + direction + date window, not on the party name', () => {
  // Deliberately dissimilar names - a truncated bank name against a full
  // Tally name - because that mismatch is the real, proven case from the
  // actual bank statement this was built against.
  const bank = [bankTxn('10-Apr-26', 'in', 5000, 'ABCDEFGH')];
  const books = [booksTxn('2026-04-10', 'in', 5000, 'A Completely Different Spelling Pvt Ltd', '1')];
  const result = matchTransactions(bank, books);
  assert.strictEqual(result.matched.length, 1);
  assert.strictEqual(result.bankOnly.length, 0);
  assert.strictEqual(result.booksOnly.length, 0);
});

test('refuses to guess between two equally-plausible candidates', () => {
  const bank = [bankTxn('10-Apr-26', 'in', 15000, 'SAME')];
  const books = [
    booksTxn('2026-04-10', 'in', 15000, 'Party One', '1'),
    booksTxn('2026-04-10', 'in', 15000, 'Party Two', '2'),
  ];
  const result = matchTransactions(bank, books);
  assert.strictEqual(result.matched.length, 0);
  assert.strictEqual(result.bankOnly.length, 1);
  assert.strictEqual(result.bankOnly[0].ambiguousWith, 2);
  assert.strictEqual(result.booksOnly.length, 2);
});

test('a transaction with nothing on the other side ends up alone on its own side', () => {
  const bank = [bankTxn('10-Apr-26', 'out', 7000, 'NOBODY')];
  const result = matchTransactions(bank, []);
  assert.strictEqual(result.bankOnly.length, 1);
  assert.strictEqual(result.matched.length, 0);
});

test('does not match across direction, even at the same amount and date', () => {
  const bank = [bankTxn('10-Apr-26', 'in', 5000, 'X')];
  const books = [booksTxn('2026-04-10', 'out', 5000, 'X', '1')];
  const result = matchTransactions(bank, books);
  assert.strictEqual(result.matched.length, 0);
  assert.strictEqual(result.bankOnly.length, 1);
  assert.strictEqual(result.booksOnly.length, 1);
});
