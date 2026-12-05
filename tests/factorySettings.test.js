const test = require("node:test");
const assert = require("node:assert/strict");
const Settings = require("../models/factory/Settings");
const AuditLog = require("../models/factory/AuditLog");
const Sequence = require("../models/factory/Sequence");
const User = require("../models/userModel");

// Schema-level checks only: they build documents in memory and never connect.

test("Settings defaults are exactly the plan section 13 defaults", () => {
  const s = new Settings().toObject();
  assert.equal(s._id, "factory");
  assert.deepEqual(s.label, { rollMm: { w: 50, h: 30 }, lotMm: { w: 75, h: 50 } });
  assert.equal(s.lateSlowDays, 4);
  assert.equal(s.lateDays, 7);
  assert.equal(s.deductionApprovalLimitPaise, 20000);
  assert.equal(s.clothPerPieceTolerancePct, 8);
  assert.equal(s.rollShortfallTolerancePct, 2);
  assert.equal(s.weekStartsOn, 1);
  assert.equal(s.payDay, 6);
  assert.equal(s.remnantMinCm, 100);
  assert.equal(s.floorSessionHours, 12);
  assert.equal(s.karigarSessionDays, 7);
  assert.equal(s.undoWindowMinutes, 10);
  assert.equal(s.defaultLanguage, "hi");
});

test("everything that could send or sync is off by default", () => {
  const s = new Settings().toObject();
  assert.equal(s.notify.enabled, false);
  assert.equal(s.tallyLinkEnabled, false);
  assert.equal(s.autosyncOrderStatus, false);
});

test("Settings rejects nonsense values", () => {
  assert.ok(new Settings({ weekStartsOn: 0 }).validateSync(), "only Monday is supported");
  assert.ok(new Settings({ lateDays: 0 }).validateSync());
  assert.ok(new Settings({ deductionApprovalLimitPaise: -1 }).validateSync());
  assert.ok(new Settings({ defaultLanguage: "fr" }).validateSync());
  assert.equal(new Settings({ lateDays: 10 }).validateSync(), undefined);
});

test("factory collections are namespaced so they can be found and removed as a set", () => {
  for (const model of [Settings, AuditLog, Sequence]) {
    assert.match(model.collection.name, /^factory_/);
  }
});

test("an audit entry needs an actor type and an action", () => {
  assert.ok(new AuditLog({}).validateSync());
  assert.ok(new AuditLog({ actorType: "robot", action: "void" }).validateSync());
  assert.equal(new AuditLog({ actorType: "user", action: "void", reason: "typo" }).validateSync(), undefined);
});

test("User.factoryRole accepts owner/manager only, and the password is not selected by default", () => {
  const base = { name: "A", email: "a@x.test", password: "hash" };
  assert.equal(new User({ ...base, factoryRole: "manager" }).validateSync(), undefined);
  assert.ok(new User({ ...base, factoryRole: "janitor" }).validateSync());
  assert.equal(new User(base).factoryRole, undefined);
  assert.equal(User.schema.path("password").options.select, false);
  assert.deepEqual(User.schema.path("role").enumValues, ["Admin", "Staff"], "the role enum must not change");
});
