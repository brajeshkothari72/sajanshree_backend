// A bank statement, parsed once on upload and kept ready to match against
// whatever the till sends up. The owner uploads the file; nothing here talks
// to a bank directly.
const mongoose = require("mongoose");

const transactionSchema = new mongoose.Schema(
  {
    date: Date,
    dateRaw: String,
    direction: { type: String, enum: ["in", "out"] },
    amount: Number,
    partyKey: String,
    partyRaw: String,
    channel: String,
    narration: String,
  },
  { _id: false }
);

const bankStatementSchema = new mongoose.Schema(
  {
    accountNumber: { type: String, required: true, index: true },
    bankProfile: { type: String, default: "sbi" },
    periodFrom: Date,
    periodTo: Date,
    transactions: [transactionSchema],
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

// One statement per account per period, overwritten on re-upload rather than
// accumulated - a corrected re-download of the same month should replace the
// old parse, not sit alongside it as a second, conflicting source.
bankStatementSchema.index({ accountNumber: 1, periodFrom: 1, periodTo: 1 }, { unique: true });

module.exports = mongoose.model("BankStatement", bankStatementSchema);
