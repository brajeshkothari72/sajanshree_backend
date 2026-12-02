// One thing a person has told the matcher: this name on the bank statement is
// that ledger in Tally.
//
// Counted, not just recorded. Each approved match adds one and each undone
// match takes it back, so an alias is only as strong as the matches still
// standing behind it - and a lesson from a match later found to be wrong
// disappears with it rather than lingering.
const mongoose = require("mongoose");

const partyAliasSchema = new mongoose.Schema(
  {
    accountNumber: { type: String, required: true, index: true },
    // The bank's name, normalised (upper case, letters and digits only) because
    // the statement prints the same party a dozen slightly different ways.
    bankParty: { type: String, required: true },
    // As first seen, for showing to a person.
    bankLabel: String,
    // The Tally ledger name, exactly as Tally has it.
    booksParty: { type: String, required: true },
    confirmed: { type: Number, default: 0 },
  },
  { timestamps: true }
);

partyAliasSchema.index({ accountNumber: 1, bankParty: 1, booksParty: 1 }, { unique: true });

module.exports = mongoose.model("PartyAlias", partyAliasSchema);
