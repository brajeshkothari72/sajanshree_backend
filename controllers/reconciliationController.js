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

const PROFILES = { sbi };

// --- the owner, uploading a statement from the dashboard --------------------
async function uploadStatement(req, res) {
  const { accountNumber, bankProfile, base64 } = req.body || {};
  if (!accountNumber || !base64) {
    return res.status(400).json({ message: "Need an account number and the statement file." });
  }

  const profile = PROFILES[bankProfile || "sbi"];
  if (!profile) return res.status(400).json({ message: `No parser for bank "${bankProfile}" yet.` });

  const rawText = Buffer.from(base64, "base64").toString("utf8");
  if (!profile.looksLikeSbi(rawText)) {
    return res.status(400).json({ message: "This doesn't look like a statement export from that bank." });
  }

  const { meta, transactions } = parseBankStatement(rawText, profile);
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
async function matchAgainstStatement(req, res) {
  const { accountNumber, periodFrom, periodTo, booksTransactions } = req.body || {};
  if (!accountNumber || !Array.isArray(booksTransactions)) {
    return res.status(400).json({ message: "Need an account number and the books-side transactions." });
  }

  const statement = await BankStatement.findOne({
    accountNumber,
    periodFrom: { $lte: new Date(periodTo) },
    periodTo: { $gte: new Date(periodFrom) },
  }).sort({ periodFrom: -1 });

  if (!statement) {
    return res.status(404).json({
      message: `No bank statement uploaded for account ${accountNumber} covering ${periodFrom} to ${periodTo}. Upload it from the dashboard first.`,
    });
  }

  // Dates arrive from Mongo/JSON as strings; the matcher compares real Date
  // objects, and rebuilding one real "day apart" check on a string would be
  // its own silent bug.
  const bankTxns = statement.transactions
    .filter((t) => t.date >= new Date(periodFrom) && t.date <= new Date(periodTo))
    .map((t) => ({ ...t.toObject(), date: new Date(t.date) }));
  const booksTxns = booksTransactions.map((t) => ({ ...t, date: t.date ? new Date(t.date) : null }));

  const result = matchTransactions(bankTxns, booksTxns);

  res.json({
    statementPeriod: { from: statement.periodFrom, to: statement.periodTo },
    matched: result.matched.length,
    bankOnly: result.bankOnly.map((t) => ({
      date: t.dateRaw,
      direction: t.direction,
      amount: t.amount,
      party: t.partyKey || "(no name)",
      ambiguous: Boolean(t.ambiguousWith),
    })),
    booksOnly: result.booksOnly.map((t) => ({
      date: t.dateRaw,
      direction: t.direction,
      amount: t.amount,
      party: t.partyKey || "",
      voucher: `${t.voucherType} ${t.voucherNumber}`,
    })),
  });
}

module.exports = { uploadStatement, listStatements, matchAgainstStatement };
