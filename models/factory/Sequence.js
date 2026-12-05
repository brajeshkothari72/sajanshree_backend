const mongoose = require("mongoose");

// One counter per code family ("roll", "lot", ...). The increment is a single
// atomic $inc, so two people creating a roll at the same moment can never get the
// same code. Pass the transaction session when called inside one.
const sequenceSchema = new mongoose.Schema(
  {
    _id: { type: String },
    seq: { type: Number, default: 0 },
  },
  { versionKey: false, collection: "factory_sequences" }
);

sequenceSchema.statics.next = async function next(name, session) {
  const doc = await this.findOneAndUpdate(
    { _id: name },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session }
  );
  return doc.seq;
};

module.exports = mongoose.model("FactorySequence", sequenceSchema);
