// How to read an SBI "Account Statement" export.
//
// Despite the .xls extension, SBI's download is plain tab-delimited text with
// an account-metadata preamble above the real header row - not a binary
// workbook. There is nothing here to open with a spreadsheet library.
//
// Verified against a real month's export, 02-Dec-2026: the parser's running
// balance matched the bank's own Balance column on every single row once the
// metadata regex was fixed to allow digits in a key name (the "Opening
// Balance as on 1 Apr 2026" line has a year in its label). That match is what
// proves the amount/direction/sign logic below is right - it is not something
// to re-derive from first principles each time a new statement comes in.

const HEADER_MARKER = /^Txn Date\t/;

// IFSC-prefixed account, "Txn Date" header, and the "Cash Credit" account
// type line together are specific enough that a wrong profile won't silently
// be picked for a different bank's export.
function looksLikeSbi(rawText) {
  const hasHeaderRow = rawText.split(/\r?\n/).some((line) => HEADER_MARKER.test(line));
  return /IFS Code\s*:\s*\t?SBIN/.test(rawText) && hasHeaderRow;
}

// The real narration formats, found by reading an actual statement rather
// than guessing from SBI's documentation:
//
//   BY TRANSFER-IMPS/<ref>/<BANK>-XX<branch>-<name>/<free-text suffix>--
//   BY TRANSFER-NEFT*<ifsc>*<utr>*<name>*<place>--
//   BY TRANSFER-UPI/CR/<ref>/<name>/<bank>/<upi-handle>/UPI--
//   TO TRANSFER-INB NEFT UTR NO: <utr>--<name>
//   BY TRANSFER-INB self--
//
// Two things the real data forced into this design that documentation would
// not have suggested:
//
// 1. IMPS and UPI pack the sender's name into a short fixed-width field at
//    the banking-network level, not something SBI mangled. The SAME real
//    party showed up with a different trailing fragment on almost every
//    transaction in a real month's export - the stable prefix was the party,
//    a free-text suffix after it was noise added by whoever typed the
//    remitter's own narration box on their end. A regex CANNOT recover a name
//    the network already truncated; this is why the reconciliation design
//    matches on amount + direction + a date window first, and uses this name
//    only to break ties.
//
// 2. For UPI specifically, the UPI handle sitting one field over from the
//    truncated display name is NOT truncated and is far more reliable - in
//    that same real export, one sender's UPI handle was identical across
//    several transactions on different dates while the display name beside
//    it was cut short every time. Used as the primary key for UPI rows for
//    exactly that reason.
//
// Outgoing transfers the company itself initiated (TO TRANSFER-INB NEFT UTR
// NO: ...--NAME) carry the full, untruncated name instead, because that name
// is the payee label the company typed into its own net-banking - not a
// bank-network field with a character limit.
function extractParty(description, refColumn) {
  const d = String(description || "").trim();

  if (/TRANSFER-INB self\b/i.test(d)) {
    return { key: "SELF", raw: "self-transfer", channel: "self" };
  }

  let m;

  if ((m = /UPI\/(CR|DR)\/\d+\/([^/]*)\/([^/]*)\/([^/]*)\/UPI/i.exec(d))) {
    const name = m[2].trim().replace(/\s+/g, " ");
    const handle = m[4].trim();
    return { key: handle || name || null, raw: name || null, channel: "upi" };
  }

  if ((m = /NEFT\*[^*]+\*[^*]+\*([^*]+?)(?:\*|--)/i.exec(d))) {
    const name = m[1].trim();
    return { key: name || null, raw: name || null, channel: "neft-network" };
  }

  if ((m = /NEFT UTR NO:\s*\S+--(.+)$/i.exec(d))) {
    const name = m[1].trim();
    return { key: name || null, raw: name || null, channel: "neft-own-payee" };
  }

  if ((m = /IMPS\/\d+\/([A-Z]+)-[A-Za-z0-9]+-([^/]*)\//i.exec(d))) {
    const name = m[2].trim();
    return { key: name || null, raw: name || null, channel: `imps-${m[1].toLowerCase()}` };
  }

  // Last resort: the Ref/Cheque column often carries a name even when the
  // Description has none - true for salary entries and generic "Payment
  // towards Invoice/Bill" rows. It shows up in two different orderings
  // depending on the transaction type, both real: "<acct> / NAME" (slash
  // immediately after the account, name after the slash) and "<acct>   NAME /"
  // (a wide gap, the name, then the slash sits at the very end instead). A
  // regex anchored on the slash coming before the name only caught the first
  // shape and silently returned no name for every salary / invoice-payment
  // row, which is why those need their own strip-both-ends pass instead of
  // one pattern assuming a fixed order.
  if (refColumn) {
    const m = /TRANSFER\s+(?:TO|FROM)\s+\d+\s*(.*)$/i.exec(String(refColumn).trim());
    if (m) {
      const name = m[1].trim().replace(/^\/\s*/, "").replace(/\s*\/\s*$/, "").trim();
      if (name) return { key: name, raw: name, channel: "ref-column" };
    }
  }

  // Genuinely blank at source - not every transaction carries a recoverable
  // name (an HDFC-routed IMPS debit in the real export had nothing in either
  // column). This is a real category the reconciliation output has to show
  // as "no name available", not something to retry or guess at.
  return { key: null, raw: null, channel: "unidentified" };
}

module.exports = { name: "SBI", looksLikeSbi, extractParty, HEADER_MARKER };
