const mongoose = require("mongoose");

// Append-only record of anything that overrides or corrects the normal flow: void,
// correction, rate override, approval, reprint, PIN reset, device revoke, split,
// cancel. Nothing here is ever updated or deleted.
const auditLogSchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    actorType: { type: String, enum: ["user", "person"], required: true },
    actor: { type: mongoose.Schema.Types.ObjectId },
    device: { type: mongoose.Schema.Types.ObjectId },
    action: { type: String, required: true },
    entity: { type: String },
    entityId: { type: mongoose.Schema.Types.ObjectId },
    before: { type: mongoose.Schema.Types.Mixed },
    after: { type: mongoose.Schema.Types.Mixed },
    reason: { type: String },
  },
  { versionKey: false, collection: "factory_auditlogs" }
);

auditLogSchema.index({ entity: 1, entityId: 1, at: -1 });
auditLogSchema.index({ action: 1, at: -1 });

// Pass the transaction session so the audit row commits or rolls back with the change.
auditLogSchema.statics.record = function record(entry, session) {
  return this.create([entry], { session }).then(([doc]) => doc);
};

module.exports = mongoose.model("FactoryAuditLog", auditLogSchema);
