const mongoose = require("mongoose");

// Every open decision in plan section 13 lives here with its default, so the owner
// can change it without a code change. Singleton: _id is always "factory".
const num = (def, min = 0) => ({ type: Number, default: def, min });

const settingsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: "factory" },

    label: {
      rollMm: { w: num(50, 10), h: num(30, 10) },
      lotMm: { w: num(75, 10), h: num(50, 10) },
    },

    lateSlowDays: num(4, 1),
    lateDays: num(7, 1),
    deductionApprovalLimitPaise: num(20000), // Rs 200
    clothPerPieceTolerancePct: num(8),
    rollShortfallTolerancePct: num(2),
    // Only Monday (ISO weeks) is supported by utils/factory/week.js.
    weekStartsOn: { type: Number, default: 1, enum: [1] },
    payDay: { type: Number, default: 6, min: 0, max: 6 }, // informational: Saturday
    remnantMinCm: num(100),
    floorSessionHours: num(12, 1),
    karigarSessionDays: num(7, 1),
    undoWindowMinutes: num(10),
    defaultLanguage: { type: String, enum: ["hi", "en"], default: "hi" },

    // Everything that could send a message or touch another system is off until
    // the owner turns it on.
    notify: { enabled: { type: Boolean, default: false } },
    tallyLinkEnabled: { type: Boolean, default: false },
    autosyncOrderStatus: { type: Boolean, default: false },
  },
  { timestamps: true, collection: "factory_settings" }
);

// Read the singleton, creating it with defaults on first use.
settingsSchema.statics.get = function get(session) {
  return this.findOneAndUpdate(
    { _id: "factory" },
    { $setOnInsert: { _id: "factory" } },
    { new: true, upsert: true, setDefaultsOnInsert: true, session }
  );
};

module.exports = mongoose.model("FactorySettings", settingsSchema);
