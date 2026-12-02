// Matches the bank side against the books side.
//
// Deliberately NOT matching on party name as the primary key. The bank side
// proved (against a real statement) that IMPS/UPI truncate the remitter's
// name to a short fixed-width field, so the same real party can carry a
// different name fragment on every single transaction. Amount + direction +
// a date window is the reliable signal; the name is used only to rank
// between several equally-plausible candidates, never to rule one out.

const DATE_WINDOW_DAYS = 5; // covers ordinary clearing/entry lag, not a guess -
// cheque clearing and late data entry are both normal and both real.
const AMOUNT_TOLERANCE = 0.5; // paise-level rounding, not a loose match

function daysApart(a, b) {
  if (!a || !b) return Infinity;
  return Math.abs(a.getTime() - b.getTime()) / 86400000;
}

// Cheap, dependency-free similarity: does either normalized name contain a
// meaningful chunk of the other. Good enough to RANK candidates; never used
// to reject one, since a truncated bank name can share almost nothing with
// the full name typed into Tally.
function nameScore(bankKey, booksKey) {
  if (!bankKey || !booksKey) return 0;
  const a = String(bankKey).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const b = String(booksKey).toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!a || !b) return 0;
  if (a === b) return 3;
  if (b.includes(a) || a.includes(b)) return 2;
  // Share a decent-length prefix - the UPI/IMPS truncation keeps the start of
  // a name, so this catches "SHREE GA" against "SHREE GARMENTS" even when
  // full containment fails either direction.
  const prefix = Math.min(a.length, b.length, 6);
  return a.slice(0, prefix) === b.slice(0, prefix) ? 1 : 0;
}

/**
 * @param {Array} bankTxns - from parseBankStatement
 * @param {Array} booksTxns - from parseTallyLedger
 */
function matchTransactions(bankTxns, booksTxns) {
  const usedBooks = new Set();
  const matched = [];
  const bankOnly = [];

  for (const bank of bankTxns) {
    const candidates = booksTxns
      .map((books, index) => ({ books, index }))
      .filter(
        ({ books, index }) =>
          !usedBooks.has(index) &&
          books.direction === bank.direction &&
          Math.abs(books.amount - bank.amount) <= AMOUNT_TOLERANCE &&
          daysApart(books.date, bank.date) <= DATE_WINDOW_DAYS
      )
      .map(({ books, index }) => ({
        books,
        index,
        score: nameScore(bank.partyKey, books.partyKey) - daysApart(books.date, bank.date) * 0.1,
      }))
      .sort((a, b) => b.score - a.score);

    if (candidates.length === 0) {
      bankOnly.push(bank);
    } else if (candidates.length === 1 || candidates[0].score > candidates[1].score) {
      // One plausible match, or a clear leader among several - take it.
      usedBooks.add(candidates[0].index);
      matched.push({ bank, books: candidates[0].books, confidence: candidates[0].score > 1 ? "high" : "low" });
    } else {
      // Tied candidates (e.g. two receipts of the same amount on the same
      // day) - guessing which is which risks reconciling the wrong voucher
      // to the wrong transaction. Left for a human, not resolved here.
      bankOnly.push({ ...bank, ambiguousWith: candidates.length });
    }
  }

  const booksOnly = booksTxns.filter((_, index) => !usedBooks.has(index));
  return { matched, bankOnly, booksOnly };
}

module.exports = { matchTransactions, nameScore, DATE_WINDOW_DAYS };
