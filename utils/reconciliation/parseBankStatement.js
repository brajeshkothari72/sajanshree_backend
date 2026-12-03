// Turns a raw bank-export text file into the common shape both sides of a
// reconciliation need to be in before anything can be compared:
//
//   { date, amount, direction: "in" | "out", partyKey, partyRaw, channel, narration }
//
// Column layout and narration parsing are the bank's own business (see
// bankProfiles/), but date parsing, amount parsing and the
// metadata-vs-transaction split are the same job for any tab-delimited
// export of this shape, so they live here once rather than in every profile.

const MONTHS = { Jan:0,Feb:1,Mar:2,Apr:3,May:4,Jun:5,Jul:6,Aug:7,Sep:8,Oct:9,Nov:10,Dec:11 };

// SBI prints dates two ways depending on the export: "02-Apr-26" (savings) and
// "2 Apr 2026" (the cash-credit statement).
const DATE_RE = /^(\d{1,2})[- ]([A-Za-z]{3})[- ](\d{4}|\d{2})$/;

// "DD-Mon-YY", e.g. "02-Apr-26". Not new Date("02-Apr-26") - that format is
// not reliably parsed across JS engines, and silently returning Invalid Date
// here would surface as a transaction that mysteriously can't be date-matched
// rather than as the parsing bug it actually is.
function parseStatementDate(value) {
  const m = DATE_RE.exec(String(value || "").trim());
  if (!m || !(m[2] in MONTHS)) return null;
  const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return new Date(year, MONTHS[m[2]], Number(m[1]));
}

// Indian comma grouping, quoted, sometimes negative: "-1,23,456.78".
// Blank cells (a lone space, or nothing) are legitimately "no value here" -
// an SBI row has an amount in EITHER Debit or Credit, never both - and must
// come back null rather than 0, or an empty Debit cell would look like a
// real zero-rupee debit.
function parseAmount(value) {
  const cleaned = String(value || "").replace(/"/g, "").replace(/,/g, "").trim();
  return cleaned ? Number(cleaned) : null;
}

// The preamble above the transaction table: "Key   :   value" pairs such as
// Account Number, Opening Balance, Start Date. Digits are allowed in the key
// deliberately - "Opening Balance as on 1 Apr 2026" has a year in its own
// label, and excluding digits here silently dropped the opening balance,
// which then made every running-balance check look like a sign-logic bug
// when the real fault was this regex.
function parseMetadata(lines, headerMarker) {
  const meta = {};
  for (const line of lines) {
    if (headerMarker.test(line)) break;
    const m = /^([A-Za-z0-9 .()%]+?)\s*:\s*\t?(.*)$/.exec(line);
    if (m) {
      const key = m[1].trim();
      const value = m[2].replace(/"/g, "").trim();
      if (key && value) meta[key] = value;
    }
  }
  return meta;
}

/**
 * @param {string} rawText - the statement file's contents, read as utf8
 * @param {{extractParty: Function, HEADER_MARKER: RegExp}} profile - a
 *   bankProfiles/* module
 */
function parseBankStatement(rawText, profile) {
  const lines = rawText.split(/\r?\n/);
  const meta = parseMetadata(lines, profile.HEADER_MARKER);

  const transactions = [];
  for (const line of lines) {
    if (!/^\d{1,2}[- ][A-Za-z]{3}[- ]\d{2,4}\s*\t/.test(line)) continue;
    const columns = line.split("\t");
    const [txnDateCol, , descriptionCol, refCol, , debitCol, creditCol, balanceCol] = columns;

    const credit = parseAmount(creditCol);
    const debit = parseAmount(debitCol);
    const party = profile.extractParty(descriptionCol, refCol);

    transactions.push({
      date: parseStatementDate(txnDateCol),
      dateRaw: String(txnDateCol || "").trim(),
      direction: credit !== null ? "in" : "out",
      amount: credit !== null ? credit : debit,
      balance: parseAmount(balanceCol),
      partyKey: party.key,
      partyRaw: party.raw,
      channel: party.channel,
      narration: String(descriptionCol || "").trim(),
    });
  }

  return { meta, transactions };
}

// Walks the bank's own running balance alongside the parsed transactions.
// This is the cheap, powerful check: it proves the amount/direction/sign
// logic is right using only the bank's own numbers, with no need for the
// Tally side to exist yet. A single sign error anywhere makes every later
// row diverge and stay diverged - it does not self-correct - so this either
// passes cleanly or names the exact row where it broke.
function validateRunningBalance(meta, transactions, openingBalanceKey) {
  const opening = parseAmount(meta[openingBalanceKey]);
  if (opening === null) {
    return { ok: false, mismatches: [], reason: `Could not find "${openingBalanceKey}" in the statement header.` };
  }

  let running = opening;
  const mismatches = [];
  for (const txn of transactions) {
    running += txn.direction === "in" ? txn.amount : -txn.amount;
    if (Math.abs(running - txn.balance) > 0.01) {
      mismatches.push({ dateRaw: txn.dateRaw, computed: running, statement: txn.balance });
    }
  }
  return { ok: mismatches.length === 0, opening, closing: running, mismatches };
}

module.exports = { parseBankStatement, parseStatementDate, parseAmount, validateRunningBalance };
