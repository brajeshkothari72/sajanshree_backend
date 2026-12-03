const test = require('node:test');
const assert = require('node:assert');
const sbi = require('../utils/reconciliation/bankProfiles/sbi');
const { parseBankStatement, validateRunningBalance } = require('../utils/reconciliation/parseBankStatement');

// Every narration shape below is invented - same structure as SBI's real
// export format, none of it this company's real customers, amounts or
// account number. This repo is public; a real statement's party names and
// figures have no business being in it, the same way a real customer's
// dispatch-slip photo should never have been.

test('pulls a party name out of every real SBI narration shape', () => {
  const cases = [
    {
      channel: 'imps-bob',
      narration: 'BY TRANSFER-IMPS/700000000001/BOB-XX111-TESTCORP/somejunk--',
      refColumn: 'TRANSFER FROM 9000000000001 / ',
      expectedKey: 'TESTCORP',
    },
    {
      channel: 'neft-network',
      narration: 'BY TRANSFER-NEFT*HDFC0000001*HDFCH00000000001*ACME TRADERS*BAT--',
      refColumn: 'TRANSFER FROM 90000000000 / ',
      expectedKey: 'ACME TRADERS',
    },
    {
      channel: 'upi',
      // The real-world finding this case guards: the UPI handle is the
      // stable identifier, not the truncated display name beside it.
      narration: 'BY TRANSFER-UPI/CR/700000000002/TEST   X/BARB/sometestid/UPI--',
      refColumn: 'TRANSFER FROM 9000000000002 / ',
      expectedKey: 'sometestid',
    },
    {
      channel: 'neft-own-payee',
      narration: 'TO TRANSFER-INB NEFT UTR NO: HDFC000000000001--SOME PARTY NAME',
      refColumn: 'NEFT INB: ABCDEFGH1                              TRANSFER TO 9000000000003 / SOME PARTY NAME',
      expectedKey: 'SOME PARTY NAME',
    },
    {
      channel: 'ref-column fallback',
      // Real case: a salary-type narration carries no name at all in the
      // Description, only in the Ref/Cheque column.
      narration: 'TO TRANSFER-INB Salary Payment--',
      refColumn: 'CT0ATESTXX               TRANSFER TO 90000000004                         A TEST EMPLOYEE / ',
      expectedKey: 'A TEST EMPLOYEE',
    },
    {
      channel: 'self',
      narration: 'BY TRANSFER-INB self--',
      refColumn: 'CIAATESTXX               TRANSFER FROM 90000000005                         SOME COMPANY NAME / ',
      expectedKey: 'SELF',
    },
  ];

  for (const c of cases) {
    const result = sbi.extractParty(c.narration, c.refColumn);
    assert.strictEqual(result.key, c.expectedKey, `channel: ${c.channel}`);
  }
});

test('returns no name, not a guess, when the remitter field is genuinely blank', () => {
  // The real case this guards: an IMPS debit whose remitter-name field (and
  // the Ref column) were both blank at source. The channel is still reported
  // - it was recognisably an IMPS/HDFC transaction - only the name is absent,
  // which is more honest than collapsing it into "channel unknown" too.
  const result = sbi.extractParty('TO TRANSFER-IMPS/700000000003/HDFC-xx000-/--', 'TRANSFER TO 9000000000006 / ');
  assert.strictEqual(result.key, null);
  assert.strictEqual(result.channel, 'imps-hdfc');
});

test('falls back to fully unidentified only when no channel is recognisable at all', () => {
  const result = sbi.extractParty('SOME FUTURE NARRATION FORMAT NOBODY HAS SEEN YET', '');
  assert.strictEqual(result.key, null);
  assert.strictEqual(result.channel, 'unidentified');
});

test('parses a synthetic statement and the running balance ties out exactly', () => {
  // Minimal but real-shaped: the preamble lines a real export carries, then
  // three transactions whose net effect is checkable by hand.
  const fixture = [
    'Account Name       :                \tTEST GARMENTS COMPANY',
    'IFS Code                     :\tSBIN0000000',
    'Account Type                 :\tCash Credit',
    'Opening Balance as on 1 Jan 2026        :\t"-1,00,000.00"',
    'Start Date          :\t01-Jan-26',
    'End Date            :\t31-Jan-26',
    'Txn Date\tValue Date\tDescription\tRef No./Cheque No.\tBranch Code\t        Debit\tCredit\tBalance',
    '02-Jan-26\t02-Jan-26\t   BY TRANSFER-NEFT*HDFC0000001*HDFCH00000000001*ACME TRADERS*BAT--\tTRANSFER FROM 90000000000 / \t1234\t \t"25,000.00"\t"-75,000.00"',
    '03-Jan-26\t03-Jan-26\t   TO TRANSFER-INB NEFT UTR NO: HDFC000000000002--SOME SUPPLIER\tNEFT INB: XX1                              TRANSFER TO 90000000001 / SOME SUPPLIER\t5678\t"10,000.00"\t \t"-85,000.00"',
    '04-Jan-26\t04-Jan-26\t   BY TRANSFER-INB self--\tCIAAXX1                  TRANSFER FROM 90000000002                         TEST GARMENTS COMPANY / \t5678\t \t"5,000.00"\t"-80,000.00"',
  ].join('\r\n');

  const { meta, transactions } = parseBankStatement(fixture, sbi);

  assert.strictEqual(transactions.length, 3);
  assert.deepStrictEqual(
    transactions.map((t) => [t.direction, t.amount, t.partyKey]),
    [
      ['in', 25000, 'ACME TRADERS'],
      ['out', 10000, 'SOME SUPPLIER'],
      ['in', 5000, 'SELF'],
    ]
  );

  const check = validateRunningBalance(meta, transactions, 'Opening Balance as on 1 Jan 2026');
  assert.strictEqual(check.ok, true);
  assert.strictEqual(check.opening, -100000);
  assert.strictEqual(check.closing, -80000);
});

test('names the exact row where a sign or amount error breaks the running balance', () => {
  const fixture = [
    'IFS Code                     :\tSBIN0000000',
    'Opening Balance as on 1 Jan 2026        :\t"-1,00,000.00"',
    'Txn Date\tValue Date\tDescription\tRef No./Cheque No.\tBranch Code\t        Debit\tCredit\tBalance',
    // Balance column deliberately wrong (should be -75,000.00) to prove a
    // mismatch is reported rather than silently accepted.
    '02-Jan-26\t02-Jan-26\t   BY TRANSFER-NEFT*HDFC0000001*HDFCH00000000001*ACME TRADERS*BAT--\tTRANSFER FROM 90000000000 / \t1234\t \t"25,000.00"\t"-99,000.00"',
  ].join('\r\n');

  const { meta, transactions } = parseBankStatement(fixture, sbi);
  const check = validateRunningBalance(meta, transactions, 'Opening Balance as on 1 Jan 2026');

  assert.strictEqual(check.ok, false);
  assert.strictEqual(check.mismatches.length, 1);
  assert.strictEqual(check.mismatches[0].dateRaw, '02-Jan-26');
});

test('reads the "2 Apr 2026" date style the cash-credit export uses', () => {
  const { parseStatementDate } = require('../utils/reconciliation/parseBankStatement');
  assert.strictEqual(parseStatementDate('2 Apr 2026 ').getTime(), new Date(2026, 3, 2).getTime());
  assert.strictEqual(parseStatementDate('02-Apr-26').getTime(), new Date(2026, 3, 2).getTime());
  assert.strictEqual(parseStatementDate('nonsense'), null);
});
