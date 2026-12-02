// Turns parsed bank transactions into a CSV a non-technical person can open
// directly in Excel - no library needed, which matters right now: this
// project just had a malicious dependency land in its boot path, and the
// honest engineering call is to not reach for a new npm package when a plain
// CSV satisfies "create a reconciliation sheet" on its own.
//
// Only the parsing/formatting CODE lives in this repo. The CSV this produces
// holds real customer names and real transaction amounts and must never be
// committed - same rule that kept the real statement's figures out of the
// test fixtures.

// RFC 4180: wrap in quotes and double any internal quote, but only when the
// field actually needs it - quoting every cell makes a diff/preview harder to
// read for no benefit.
function csvCell(value) {
  const text = String(value == null ? "" : value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvRow(cells) {
  return cells.map(csvCell).join(",") + "\r\n";
}

/**
 * @param {{meta: object, transactions: Array}} parsed - parseBankStatement's output
 * @param {{ok: boolean, opening: number, closing: number, mismatches: Array}} validation
 */
function buildBankCsv(parsed, validation) {
  const { meta, transactions } = parsed;
  let out = "";

  out += csvRow(["Bank statement — parsed transactions"]);
  out += csvRow(["Account", meta["Account Name"] || "", meta["Account Number"] || ""]);
  out += csvRow(["Period requested", meta["Start Date"] || "", "to", meta["End Date"] || ""]);
  out += csvRow([
    "Balance check",
    validation.ok ? "PASSED — matches the bank's own balance column on every row" : "FAILED — see mismatches below",
  ]);
  out += csvRow([]);

  out += csvRow(["Date", "Direction", "Amount", "Party", "Channel", "Narration"]);
  for (const t of transactions) {
    out += csvRow([
      t.dateRaw,
      t.direction === "in" ? "Received" : "Paid",
      t.amount,
      t.partyKey || "(no name extracted)",
      t.channel,
      t.narration,
    ]);
  }

  out += csvRow([]);
  const totalIn = transactions.filter((t) => t.direction === "in").reduce((s, t) => s + t.amount, 0);
  const totalOut = transactions.filter((t) => t.direction === "out").reduce((s, t) => s + t.amount, 0);
  const unnamed = transactions.filter((t) => !t.partyKey).length;
  out += csvRow(["Summary"]);
  out += csvRow(["Transactions", transactions.length]);
  out += csvRow(["Total received", totalIn.toFixed(2)]);
  out += csvRow(["Total paid", totalOut.toFixed(2)]);
  out += csvRow(["Net movement", (totalIn - totalOut).toFixed(2)]);
  out += csvRow(["Opening balance", validation.opening]);
  out += csvRow(["Closing balance (computed)", validation.closing != null ? validation.closing.toFixed(2) : ""]);
  out += csvRow(["Transactions with no extractable party name", unnamed]);

  if (!validation.ok && validation.mismatches.length) {
    out += csvRow([]);
    out += csvRow(["Balance mismatches — the parse did not reconcile, treat this file as unverified"]);
    out += csvRow(["Date", "Computed balance", "Statement balance"]);
    for (const m of validation.mismatches) out += csvRow([m.dateRaw, m.computed.toFixed(2), m.statement]);
  }

  out += csvRow([]);
  out += csvRow([
    "Books side (Tally) not yet matched — this sheet is the bank side only, pending a Tally bank-ledger export for the same period.",
  ]);

  return out;
}

/**
 * The actual deliverable: bank vs books, matched / bank-only / books-only,
 * with counts up front since that is the first thing anyone opening this
 * will want to know.
 */
function buildReconciliationCsv({ matched, bankOnly, booksOnly }) {
  let out = "";
  out += csvRow(["Bank reconciliation"]);
  out += csvRow(["Matched", matched.length]);
  out += csvRow(["In the bank statement but not found in Tally", bankOnly.length]);
  out += csvRow(["In Tally but not found in the bank statement", booksOnly.length]);
  out += csvRow([]);

  out += csvRow(["MATCHED"]);
  out += csvRow(["Date", "Direction", "Amount", "Bank party", "Tally party", "Confidence", "Tally voucher"]);
  for (const m of matched) {
    out += csvRow([
      m.bank.dateRaw,
      m.bank.direction === "in" ? "Received" : "Paid",
      m.bank.amount,
      m.bank.partyKey || "",
      m.books.partyKey || "",
      m.confidence,
      `${m.books.voucherType} ${m.books.voucherNumber}`,
    ]);
  }

  out += csvRow([]);
  out += csvRow(["IN THE BANK STATEMENT, NOT FOUND IN TALLY"]);
  out += csvRow(["Date", "Direction", "Amount", "Party", "Note"]);
  for (const b of bankOnly) {
    out += csvRow([
      b.dateRaw,
      b.direction === "in" ? "Received" : "Paid",
      b.amount,
      b.partyKey || "(no name extracted)",
      b.ambiguousWith ? `${b.ambiguousWith} equally-likely vouchers in Tally - needs a human to pick` : "",
    ]);
  }

  out += csvRow([]);
  out += csvRow(["IN TALLY, NOT FOUND IN THE BANK STATEMENT"]);
  out += csvRow(["Date", "Direction", "Amount", "Party", "Voucher"]);
  for (const b of booksOnly) {
    out += csvRow([b.dateRaw, b.direction === "in" ? "Received" : "Paid", b.amount, b.partyKey || "", `${b.voucherType} ${b.voucherNumber}`]);
  }

  return out;
}

module.exports = { buildBankCsv, buildReconciliationCsv, csvCell, csvRow };
