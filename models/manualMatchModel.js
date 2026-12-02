// A match a person made by hand between bank rows and Tally vouchers.
//
// A group, not a pair: one transfer can cover two vouchers, and one voucher
// can be settled by two transfers. The totals are stored with it because the
// difference between the two sides is the interesting part - a bank charge, a
// short payment - and worth being able to see later without re-deriving it.
const mongoose = require("mongoose");

const manualMatchSchema = new mongoose.Schema(
  {
    accountNumber: { type: String, required: true, index: true },
    // Identities, not copies: the bank row's printed-text key and the Tally
    // voucher's guid. Everything else is read fresh from the sources each time,
    // so a corrected statement or an edited voucher is never shown stale.
    bankKeys: { type: [String], required: true },
    bookGuids: { type: [String], required: true },
    bankTotal: Number,
    booksTotal: Number,
    note: { type: String, default: "" },
  },
  { timestamps: true }
);

module.exports = mongoose.model("ManualMatch", manualMatchSchema);
