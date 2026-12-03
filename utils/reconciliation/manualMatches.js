// Matches a person made by hand, and how they are applied.
//
// The automatic matcher pairs rows with the same amount, direction and a close
// date - and stops there on purpose. What it cannot do is the rest: a bank
// charge deducted from a payment, one transfer covering two vouchers, a part
// payment, or several same-amount receipts from one frequent party that it
// refuses to guess between. No amount of cleverness with names fixes those; a
// person has to say "these go together", and the system has to remember it.

// A bank statement has no row id, so a row's identity is built from what is
// printed on it. The occurrence number is what stops two genuinely identical
// rows (same day, same amount, same narration) from collapsing into one - the
// second would otherwise be unmatchable once the first was taken.
function keyBankTransactions(transactions) {
  const seen = new Map();
  return transactions.map((t) => {
    const base = `${t.dateRaw}|${t.direction}|${t.amount}|${String(t.narration || "").slice(0, 80)}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return { ...t, key: `${base}#${n}` };
  });
}

// "02-Apr-26" -> "2026-04-02", read from the printed text rather than from a
// Date: a Date built on one machine and printed on another lands a day out
// across a timezone, which is the last thing a person matching by date needs.
const MONTHS = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
function statementDateToIso(dateRaw) {
  // Both of SBI's styles: "02-Apr-26" and "2 Apr 2026".
  const m = /^(\d{1,2})[- ]([A-Za-z]{3})[- ](\d{4}|\d{2})$/.exec(String(dateRaw || "").trim());
  if (!m || !MONTHS[m[2]]) return "";
  return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${MONTHS[m[2]]}-${m[1].padStart(2, "0")}`;
}

/**
 * Takes the manually matched rows out of both sides BEFORE the automatic
 * matcher runs. Order matters: a same-amount tie the matcher would have
 * refused to guess at becomes a clean one-to-one once a person has resolved
 * the other half of it.
 *
 * @param bankTxns   keyed bank rows (see keyBankTransactions)
 * @param booksTxns  Tally rows, each carrying the voucher's stable guid
 * @param groups     saved matches: { _id, bankKeys[], bookGuids[], note, createdAt }
 */
function applyManualMatches(bankTxns, booksTxns, groups) {
  const usedBank = new Set();
  const usedBooks = new Set();
  const applied = [];

  for (const group of groups) {
    const bank = bankTxns.filter((t) => group.bankKeys.includes(t.key));
    const books = booksTxns.filter((t) => t.guid && group.bookGuids.includes(t.guid));

    // Entirely outside the period being looked at - nothing to take out, and
    // nothing to show either.
    if (!bank.length && !books.length) continue;

    bank.forEach((t) => usedBank.add(t.key));
    books.forEach((t) => usedBooks.add(t.guid));
    applied.push({ id: group._id, note: group.note || "", createdAt: group.createdAt, bank, books });
  }

  return {
    bank: bankTxns.filter((t) => !usedBank.has(t.key)),
    books: booksTxns.filter((t) => !t.guid || !usedBooks.has(t.guid)),
    applied,
  };
}

module.exports = { keyBankTransactions, statementDateToIso, applyManualMatches };
