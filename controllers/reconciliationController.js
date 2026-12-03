// Bank reconciliation: the owner uploads a statement from the dashboard, the
// till asks for it to be matched against Tally's own vouchers.
//
// Two different callers, two different auth schemes, same as the counter
// feature: the owner's JWT for upload, the shared TALLY_API_KEY for the
// match call the companion makes on Tally's behalf.

const BankStatement = require("../models/bankStatementModel");
const sbi = require("../utils/reconciliation/bankProfiles/sbi");
const { parseBankStatement } = require("../utils/reconciliation/parseBankStatement");
const { matchTransactions } = require("../utils/reconciliation/matchTransactions");
const ManualMatch = require("../models/manualMatchModel");
const PartyAlias = require("../models/partyAliasModel");
const { pairsFromParties, buildAliasMaps, suggestMatches, splitByPeriod } = require("../utils/reconciliation/learning");
const BooksSnapshot = require("../models/booksSnapshotModel");
const { TillCommand } = require("../models/counterModels");
const { keyBankTransactions, statementDateToIso, applyManualMatches } = require("../utils/reconciliation/manualMatches");

const PROFILES = { sbi };

// --- the owner, uploading a statement from the dashboard --------------------
async function uploadStatement(req, res) {
  const { bankProfile, base64 } = req.body || {};
  // The account number is read from the statement itself below, so only the file is required here.
  if (!base64) return res.status(400).json({ message: "Need the statement file." });

  const profile = PROFILES[bankProfile || "sbi"];
  if (!profile) return res.status(400).json({ message: `No parser for bank "${bankProfile}" yet.` });

  const rawText = Buffer.from(base64, "base64").toString("utf8");
  if (!profile.looksLikeSbi(rawText)) {
    return res.status(400).json({ message: "This doesn't look like a statement export from that bank." });
  }

  const { meta, transactions } = parseBankStatement(rawText, profile);

  // The statement names its own account ("_00000041662720974"), so the caller
  // need not - and a hand-typed number that disagreed with the file would file
  // the statement under the wrong account without a word.
  const printed = String(meta["Account Number"] || "").replace(/\D/g, "").replace(/^0+/, "");
  const accountNumber = String(req.body.accountNumber || printed || "");
  if (!accountNumber) return res.status(400).json({ message: "Could not read the account number from this statement." });
  if (!transactions.length) {
    return res.status(400).json({ message: "No transactions found in that file." });
  }

  const periodFrom = transactions[0].date;
  const periodTo = transactions[transactions.length - 1].date;

  const statement = await BankStatement.findOneAndUpdate(
    { accountNumber, periodFrom, periodTo },
    {
      accountNumber,
      bankProfile: bankProfile || "sbi",
      periodFrom,
      periodTo,
      transactions,
      uploadedBy: req.user?._id,
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  res.status(201).json({
    ok: true,
    accountName: meta["Account Name"],
    // Echoed back because the caller no longer supplies it - the statement does -
    // and it needs to know which account it just filed this under.
    accountNumber,
    periodFrom: statement.periodFrom,
    periodTo: statement.periodTo,
    transactionCount: transactions.length,
  });
}

async function listStatements(req, res) {
  const statements = await BankStatement.find({}, "accountNumber periodFrom periodTo transactions updatedAt")
    .sort({ periodFrom: -1 })
    .limit(20);
  res.json(
    statements.map((s) => ({
      id: s._id,
      accountNumber: s.accountNumber,
      periodFrom: s.periodFrom,
      periodTo: s.periodTo,
      transactionCount: s.transactions.length,
      updatedAt: s.updatedAt,
    }))
  );
}

// --- the till, asking for its own vouchers to be matched ---------------------
//
// The companion sends what IT read from Tally; nothing here reaches back into
// Tally itself. Matching the right statement is by account number and period
// overlap, not an exact date match - the till may ask for a slightly
// different window than what was uploaded.
//
// The matching itself is one function with two callers: the till's own page,
// which hands it the vouchers it just read from Tally, and the admin panel,
// which hands it the last snapshot the till uploaded. Same rules either way -
// two copies would drift, and "it matched on the till but not in the panel"
// is not a bug anyone should have to chase.
// --- what the matcher learns from a person ----------------------------------
async function learn(accountNumber, pairs) {
  for (const p of pairs) {
    await PartyAlias.updateOne(
      { accountNumber, bankParty: p.bankParty, booksParty: p.booksParty },
      { $inc: { confirmed: 1 }, $set: { bankLabel: p.bankLabel } },
      { upsert: true }
    );
  }
}

// Takes back exactly what one match taught, and drops anything left with no
// match standing behind it.
async function unlearn(accountNumber, pairs) {
  for (const p of pairs) {
    await PartyAlias.updateOne({ accountNumber, bankParty: p.bankParty, booksParty: p.booksParty }, { $inc: { confirmed: -1 } });
  }
  await PartyAlias.deleteMany({ accountNumber, confirmed: { $lte: 0 } });
}

// Matches made before the matcher learned anything - or from a page that did
// not say who was who - teach it now, once, from the rows in front of us. Only
// when BOTH sides are in view: a match whose Tally side falls outside this
// period has nothing to learn from yet, and is left for a period that shows it.
async function learnFromEarlierMatches(accountNumber, manual, applied) {
  for (const g of applied) {
    const doc = manual.find((m) => String(m._id) === String(g.id));
    if (!doc || doc.learnedAt || !g.bank.length || !g.books.length) continue;
    const pairs = pairsFromParties(g.bank.map((t) => t.partyKey), g.books.map((t) => t.partyKey));
    await learn(accountNumber, pairs);
    await ManualMatch.updateOne({ _id: doc._id }, { $set: { learned: pairs, learnedAt: new Date() } });
  }
}

async function computeResult(accountNumber, periodFrom, periodTo, booksTransactions) {
  const statement = await BankStatement.findOne({
    accountNumber,
    periodFrom: { $lte: new Date(periodTo) },
    periodTo: { $gte: new Date(periodFrom) },
  }).sort({ periodFrom: -1 });

  if (!statement) {
    return {
      status: 404,
      body: {
        message: `No bank statement uploaded for account ${accountNumber} covering ${periodFrom} to ${periodTo}. Upload it first.`,
      },
    };
  }

  // Keys are made over the WHOLE statement, then the period is applied. A row's
  // key counts how many identical rows came before it, so filtering first would
  // renumber them and a saved match could point at the wrong twin.
  //
  // Dates arrive from Mongo/JSON as strings; the matcher compares real Date
  // objects, and a "days apart" check on a string would be its own silent bug.
  const bankTxns = keyBankTransactions(statement.transactions.map((t) => t.toObject()))
    .map((t) => ({ ...t, date: new Date(t.date) }))
    .filter((t) => t.date >= new Date(periodFrom) && t.date <= new Date(periodTo));
  const booksAll = booksTransactions.map((t) => ({ ...t, date: t.date ? new Date(t.date) : null }));

  // A statement stops on its last transaction, and Tally vouchers dated after it
  // cannot be compared with anything. Left in, every one of them is listed as
  // "not found in the bank" - a claim about the voucher that is simply untrue,
  // and thirty of them bury the three that are real.
  const { inside: booksTxns, outside: booksOutside } = splitByPeriod(booksAll, statement.periodFrom, statement.periodTo);

  // What a person already matched by hand comes out first, so the automatic
  // matcher only sees what is genuinely left.
  const manual = await ManualMatch.find({ accountNumber }).sort({ createdAt: 1 });
  const remaining = applyManualMatches(bankTxns, booksTxns, manual);

  await learnFromEarlierMatches(accountNumber, manual, remaining.applied);
  const maps = buildAliasMaps(await PartyAlias.find({ accountNumber }).lean());
  const result = matchTransactions(remaining.bank, remaining.books, { aliases: maps.forward });

  // One shape for both sides' dates (YYYY-MM-DD), because a person is reading
  // them side by side - the statement prints "02-Apr-26", Tally says 20260402.
  const bankRow = (t) => ({
    key: t.key,
    date: statementDateToIso(t.dateRaw),
    direction: t.direction,
    amount: t.amount,
    party: t.partyKey || "(no name)",
    narration: t.narration,
    ambiguous: Boolean(t.ambiguousWith),
  });
  const booksRow = (t) => ({
    guid: t.guid,
    date: t.dateRaw,
    direction: t.direction,
    amount: t.amount,
    party: t.partyKey || "",
    voucher: `${t.voucherType} ${t.voucherNumber}`,
  });

  const bankLeft = result.bankOnly.map(bankRow);
  const booksLeft = result.booksOnly.map(booksRow);
  const dayIso = (d) => new Date(d).toISOString().slice(0, 10);

  return {
    status: 200,
    body: {
      statementPeriod: { from: statement.periodFrom, to: statement.periodTo },
      // Said, not silently dropped: nothing should vanish from the page.
      outsideStatement: { count: booksOutside, from: dayIso(statement.periodFrom), to: dayIso(statement.periodTo) },
      matched: result.matched.length,
      // Every automatic pair, so the person can check what was decided for them.
      matchedPairs: result.matched.map((m) => ({ bank: bankRow(m.bank), books: booksRow(m.books), confidence: m.confidence })),
      manualMatched: remaining.applied.map((g) => ({
        id: g.id,
        note: g.note,
        createdAt: g.createdAt,
        bank: g.bank.map(bankRow),
        books: g.books.map(booksRow),
      })),
      bankOnly: bankLeft,
      booksOnly: booksLeft,
      // Proposed, never applied: a person presses Accept.
      suggestions: suggestMatches(bankLeft, booksLeft, maps),
    },
  };
}

// The till's own page: it read Tally a moment ago and sends what it found.
async function matchAgainstStatement(req, res) {
  const { accountNumber, periodFrom, periodTo, booksTransactions } = req.body || {};
  if (!accountNumber || !Array.isArray(booksTransactions)) {
    return res.status(400).json({ message: "Need an account number and the books-side transactions." });
  }
  const out = await computeResult(accountNumber, periodFrom, periodTo, booksTransactions);
  res.status(out.status).json(out.body);
}

// --- the admin panel: reconcile against what the till last uploaded ----------
//
// Two steps because the backend cannot reach Tally. "Refresh" asks the till
// (through the same command queue the dispatch slips use) to read the bank
// ledger and upload it; "reconcile" matches that snapshot. Reconciling does not
// need the till switched on at that moment - only the refresh does - which is
// the reason to do it this way rather than asking Tally live each time.

const dayOf = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) ? new Date(`${s}T00:00:00.000Z`) : null);

// The newest snapshot that covers the whole period asked for.
const coveringSnapshot = (accountNumber, from, to) =>
  BooksSnapshot.findOne({ accountNumber, periodFrom: { $lte: from }, periodTo: { $gte: to } }).sort({ syncedAt: -1 });

async function reconcileFromSnapshot(req, res) {
  const accountNumber = String(req.query.accountNumber || "");
  const from = dayOf(req.query.from);
  const to = dayOf(req.query.to);
  if (!accountNumber || !from || !to) return res.status(400).json({ message: "Need an account and both dates." });

  const snapshot = await coveringSnapshot(accountNumber, from, to);
  if (!snapshot) {
    return res.status(409).json({
      code: "NO_SNAPSHOT",
      message: "Tally has not been read for these dates yet. Press \"Refresh from Tally\" first.",
    });
  }

  // The snapshot may be wider than what was asked for; only the asked-for days.
  const books = snapshot.transactions
    .map((t) => t.toObject())
    .filter((t) => t.date >= from && t.date <= to);

  const out = await computeResult(accountNumber, req.query.from, req.query.to, books);
  if (out.status === 200) out.body.booksSyncedAt = snapshot.syncedAt;
  res.status(out.status).json(out.body);
}

async function requestBooksSync(req, res) {
  const accountNumber = String(req.body?.accountNumber || "");
  const from = dayOf(req.body?.from);
  const to = dayOf(req.body?.to);
  if (!accountNumber || !from || !to || to < from) return res.status(400).json({ message: "Need an account and a valid date range." });

  // Pressing the button twice is one request, not two reads of Tally.
  const outstanding = await TillCommand.findOne({
    type: "syncBooks",
    status: { $in: ["pending", "claimed"] },
    "payload.from": req.body.from,
    "payload.to": req.body.to,
  });
  if (outstanding) return res.json({ ok: true, duplicate: true, id: outstanding._id });

  const command = await TillCommand.create({ type: "syncBooks", payload: { accountNumber, from: req.body.from, to: req.body.to } });
  res.status(202).json({ ok: true, id: command._id });
}

// What the panel polls while it waits: how fresh the data is, and what became
// of the last request, so a till that is switched off says so rather than
// leaving a spinner turning for ever.
async function booksStatus(req, res) {
  const accountNumber = String(req.query.accountNumber || "");
  const from = dayOf(req.query.from);
  const to = dayOf(req.query.to);
  if (!accountNumber || !from || !to) return res.status(400).json({ message: "Need an account and both dates." });

  const snapshot = await coveringSnapshot(accountNumber, from, to);
  const command = await TillCommand.findOne({
    type: "syncBooks",
    "payload.from": req.query.from,
    "payload.to": req.query.to,
  }).sort({ createdAt: -1 });

  res.json({
    syncedAt: snapshot?.syncedAt || null,
    transactionCount: snapshot?.transactions.length ?? null,
    request: command ? { status: command.status, error: command.error, at: command.createdAt } : null,
  });
}

// --- the till, uploading a snapshot (shared key) -----------------------------
async function putBooksSnapshot(req, res) {
  const { accountNumber, periodFrom, periodTo, transactions } = req.body || {};
  const from = dayOf(periodFrom);
  const to = dayOf(periodTo);
  if (!accountNumber || !from || !to || !Array.isArray(transactions)) {
    return res.status(400).json({ message: "Need an account, both dates and the transactions." });
  }
  const snapshot = await BooksSnapshot.findOneAndUpdate(
    { accountNumber, periodFrom: from, periodTo: to },
    { accountNumber, periodFrom: from, periodTo: to, transactions, syncedAt: new Date() },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  res.status(201).json({ ok: true, transactionCount: snapshot.transactions.length });
}

// --- a person matching rows by hand -------------------------------------------
const MAX_PER_SIDE = 50;
const cleanList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x).slice(0, MAX_PER_SIDE) : []);

async function createManualMatch(req, res) {
  const { accountNumber, note, bankTotal, booksTotal } = req.body || {};
  const bankKeys = cleanList(req.body?.bankKeys);
  const bookGuids = cleanList(req.body?.bookGuids);
  // Who is who, as the person saw it on screen. Descriptive labels only - the
  // worst a wrong one can do is a suggestion that gets dismissed.
  const pairs = pairsFromParties(cleanList(req.body?.bankParties), cleanList(req.body?.booksParties));

  // Both sides, always. A match is a statement that these belong together; a
  // bank row with nothing on the other end is "needs a voucher", not a match.
  if (!accountNumber || !bankKeys.length || !bookGuids.length) {
    return res.status(400).json({ message: "A match needs at least one bank row and one Tally voucher." });
  }

  // A row can only be in one match. The page hides matched rows, so this is
  // for a stale tab or a double click, not the normal path - and silently
  // letting a row into two groups would make the second one unreachable.
  const clash = await ManualMatch.findOne({
    accountNumber,
    $or: [{ bankKeys: { $in: bankKeys } }, { bookGuids: { $in: bookGuids } }],
  });
  if (clash) {
    return res.status(409).json({ message: "One of those rows is already matched. Reload the page." });
  }

  const match = await ManualMatch.create({
    accountNumber,
    bankKeys,
    bookGuids,
    bankTotal: Number(bankTotal) || 0,
    booksTotal: Number(booksTotal) || 0,
    note: String(note || "").slice(0, 300),
    learned: pairs,
    learnedAt: new Date(),
  });
  await learn(accountNumber, pairs);
  res.status(201).json({ ok: true, id: match._id, learned: pairs.length });
}

// Undoing deletes the match; both sides simply reappear on the next reconcile.
async function deleteManualMatch(req, res) {
  const deleted = await ManualMatch.findByIdAndDelete(req.params.id);
  if (!deleted) return res.status(404).json({ message: "No such match." });
  // A match that is undone is a lesson withdrawn.
  if (deleted.learnedAt && deleted.learned?.length) await unlearn(deleted.accountNumber, deleted.learned);
  res.json({ ok: true });
}

// What the matcher has learned, shown plainly, with a way to take any of it
// back. A wrong lesson has to be one click to remove, or nobody will trust it.
async function listAliases(req, res) {
  const accountNumber = String(req.query.accountNumber || "");
  const rows = await PartyAlias.find({ accountNumber, confirmed: { $gte: 1 } }).sort({ confirmed: -1, bankLabel: 1 });
  res.json(rows.map((a) => ({ id: a._id, bankParty: a.bankLabel || a.bankParty, booksParty: a.booksParty, confirmed: a.confirmed })));
}

async function deleteAlias(req, res) {
  const deleted = await PartyAlias.findByIdAndDelete(req.params.id);
  if (!deleted) return res.status(404).json({ message: "No such lesson." });
  res.json({ ok: true });
}

module.exports = {
  uploadStatement,
  listStatements,
  matchAgainstStatement,
  createManualMatch,
  deleteManualMatch,
  reconcileFromSnapshot,
  requestBooksSync,
  booksStatus,
  putBooksSnapshot,
  listAliases,
  deleteAlias,
};
