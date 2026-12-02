// Tally's bank-ledger vouchers for a period, as the till last read them.
//
// The backend cannot reach Tally - only the till can - so the admin panel
// reconciles against THIS, not against Tally. That is the same arrangement the
// counter's bill list already uses, and it brings the same obligation: say how
// old it is. A snapshot is a photograph, and a voucher entered after it was
// taken is not in it.
const mongoose = require("mongoose");

const bookTransactionSchema = new mongoose.Schema(
  {
    date: Date,
    dateRaw: String,
    direction: { type: String, enum: ["in", "out"] },
    amount: Number,
    partyKey: String,
    voucherType: String,
    voucherNumber: String,
    // The voucher's own id. Numbers shift under Auto Renumber; this does not,
    // and a match a person made by hand points at it.
    guid: String,
  },
  { _id: false }
);

const booksSnapshotSchema = new mongoose.Schema(
  {
    accountNumber: { type: String, required: true },
    periodFrom: { type: Date, required: true },
    periodTo: { type: Date, required: true },
    transactions: [bookTransactionSchema],
    syncedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

// One snapshot per account and period, replaced wholesale on a re-sync - not
// merged - so a voucher deleted or edited in Tally since does not linger.
booksSnapshotSchema.index({ accountNumber: 1, periodFrom: 1, periodTo: 1 }, { unique: true });

module.exports = mongoose.model("BooksSnapshot", booksSnapshotSchema);
