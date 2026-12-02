// Turns Tally's own voucher export into the same common schema the bank side
// uses: { date, amount, direction, partyKey, voucherType, voucherNumber }.
//
// Two things found by querying a real company's real vouchers for this exact
// account, not assumed from Tally's documentation:
//
// 1. Receipt, Payment and Contra vouchers carry their lines under
//    ALLLEDGERENTRIES.LIST, not LEDGERENTRIES.LIST - the tag every other
//    query in this project has used successfully for Sales vouchers. Asking
//    for the wrong one doesn't error, it just returns zero entries, which
//    would have looked like "no bank activity that month" rather than the
//    parsing bug it actually was.
//
// 2. The sign on the bank ledger's own line is the OPPOSITE of what the bank
//    statement shows for the same transaction, confirmed against real data:
//    a Receipt (money arriving) posts NEGATIVE to the bank ledger, a Payment
//    posts POSITIVE - because the bank is an asset in the books, and a
//    receipt is a debit to it, which Tally stores as negative in this
//    export. The bank's own statement calls the identical movement a
//    "Credit". Matching on the bank's Dr/Cr label directly would pair every
//    receipt with every payment.

const CRLF_ENTITY = /&#13;|&#10;/g;

function xmlUnescape(value) {
  return String(value || "")
    .replace(CRLF_ENTITY, " ")
    .replace(/&amp;/g, "&")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

// UTC midnight, not local. A local-midnight Date printed with toISOString()
// lands a day EARLY on any machine east of Greenwich - this one is on IST, so
// a voucher dated 2 April printed as 1 April. That is not cosmetic: the date
// is what a person matching by hand is looking at.
function parseTallyDate(value) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(value || "").trim());
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
}

/**
 * @param {string} rawXml - the voucher collection's XML response
 * @param {string} bankLedgerName - the exact ledger name as entered in Tally,
 *   e.g. "State Bank of India" - found empirically per company, not guessed:
 *   see scripts/export-tally-ledger.js for how it was identified.
 */
function parseTallyLedger(rawXml, bankLedgerName) {
  const transactions = [];
  const multiParty = []; // vouchers with more than one non-bank line - flagged, not guessed at

  for (const block of rawXml.split("<VOUCHER ").slice(1)) {
    const voucherType = (/<VOUCHERTYPENAME>([^<]*)/.exec(block) || [, ""])[1];
    if (!["Receipt", "Payment", "Contra"].includes(voucherType)) continue;

    const voucherNumber = (/<VOUCHERNUMBER>([^<]*)/.exec(block) || [, ""])[1].trim();
    // The voucher's own id. Numbers shift under Auto Renumber; this does not,
    // which is what lets a match a person made last week still find its voucher.
    const guid = (/<GUID>([^<]*)/.exec(block) || [, ""])[1].trim();
    const date = parseTallyDate((/<DATE[^>]*>([^<]*)/.exec(block) || [, ""])[1]);

    const entries = block.split("<ALLLEDGERENTRIES.LIST>").slice(1).map((entry) => {
      const name = xmlUnescape((/<LEDGERNAME>([^<]*)/.exec(entry) || [, ""])[1]);
      const amount = Number((/<AMOUNT>([^<]*)/.exec(entry) || [, "0"])[1]);
      return { name, amount };
    });

    const bankLine = entries.find((e) => e.name === bankLedgerName);
    if (!bankLine || !bankLine.amount) continue; // not this ledger, or a zero-value line

    // Negative on the bank's own line means money arrived (a receipt, in this
    // company's books); positive means it left. The opposite of the bank's
    // own statement wording for the same movement.
    const direction = bankLine.amount < 0 ? "in" : "out";
    const amount = Math.abs(bankLine.amount);

    const otherLines = entries.filter((e) => e.name !== bankLedgerName && e.name);
    if (otherLines.length > 1) {
      // A split receipt/payment across several parties, or a line with a bank
      // charge alongside the party. Real, not an error - but guessing which
      // name is "the" party would be worse than asking a human to look.
      multiParty.push({ voucherNumber, names: otherLines.map((e) => e.name) });
    }

    transactions.push({
      date,
      dateRaw: date ? date.toISOString().slice(0, 10) : "",
      direction,
      amount,
      partyKey: otherLines[0]?.name || null,
      voucherType,
      voucherNumber,
      guid,
    });
  }

  return { transactions, multiParty };
}

module.exports = { parseTallyLedger, xmlUnescape, parseTallyDate };
