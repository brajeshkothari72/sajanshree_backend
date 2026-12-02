// Matches the bank side against the books side.
//
// Deliberately NOT matching on party name as the primary key. The bank side
// proved (against a real statement) that IMPS/UPI truncate the remitter's
// name to a short fixed-width field, so the same real party can carry a
// different name fragment on every single transaction. Amount + direction +
// a date window is the reliable signal; the name is used only to rank
// between several equally-plausible candidates, never to rule one out.

const { normParty } = require("./learning");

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
function matchTransactions(bankTxns, booksTxns, { aliases } = {}) {
  const usedBooks = new Set();
  const matched = [];
  const bankOnly = [];

  for (const bank of bankTxns) {
    // What a person has already confirmed this bank party to be, in Tally.
    const known = aliases && aliases.get(normParty(bank.partyKey));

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
        // A confirmed alias outranks any resemblance of spelling: a person has
        // said these are the same party, which is worth more than the first six
        // letters happening to agree.
        score:
          nameScore(bank.partyKey, books.partyKey) +
          (known && known.has(books.partyKey) ? 4 : 0) -
          daysApart(books.date, bank.date) * 0.1,
      }))
      .sort((a, b) => b.score - a.score);

    // Several candidates tied for first. If they are all the SAME party at the
    // same amount they are interchangeable: whichever one is paired, the books
    // come out identical, and only which receipt carries which date differs.
    // Declining to choose there is not caution, it is just work - it is what
    // left three pairs of identical receipts for a person to match by hand.
    const top = candidates.length ? candidates.filter((c) => Math.abs(c.score - candidates[0].score) < 1e-9) : [];
    const interchangeable =
      top.length > 1 && top[0].books.partyKey && top.every((c) => c.books.partyKey === top[0].books.partyKey);

    if (candidates.length === 0) {
      bankOnly.push(bank);
    } else if (candidates.length === 1 || candidates[0].score > candidates[1].score || interchangeable) {
      // One plausible match, a clear leader, or a set that cannot differ.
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
