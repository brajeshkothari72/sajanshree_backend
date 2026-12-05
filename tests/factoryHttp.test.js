const test = require("node:test");
const assert = require("node:assert/strict");
const { HttpError, asyncHandler, factoryErrorHandler } = require("../utils/factory/http");

function fakeRes() {
  return {
    headersSent: false,
    statusCode: null,
    body: null,
    status(n) {
      this.statusCode = n;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
}

test("an HttpError keeps its own status, code and details", () => {
  const res = fakeRes();
  const err = new HttpError(409, "LOT_ALREADY_HELD", "Lot is held", { holder: "Ramesh" });
  factoryErrorHandler(err, {}, res, () => assert.fail("must not fall through"));
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, { message: "Lot is held", code: "LOT_ALREADY_HELD", details: { holder: "Ramesh" } });
});

test("an HttpError without details sends no details key", () => {
  const res = fakeRes();
  factoryErrorHandler(new HttpError(404, "NOT_FOUND", "gone"), {}, res, () => {});
  assert.deepEqual(res.body, { message: "gone", code: "NOT_FOUND" });
});

test("an unexpected error is a plain 500 that leaks nothing", () => {
  const res = fakeRes();
  const original = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args);
  try {
    const err = new Error("connection string mongodb://user:secret@host failed");
    factoryErrorHandler(err, {}, res, () => {});
  } finally {
    console.error = original;
  }
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { message: "Server error", code: "SERVER_ERROR" });
  assert.ok(!JSON.stringify(res.body).includes("secret"));
  assert.equal(logged.length, 1, "the real error is logged for us");
});

test("a client error from Express (bad JSON) stays a 4xx", () => {
  const res = fakeRes();
  const err = Object.assign(new SyntaxError("Unexpected token"), { status: 400, type: "entity.parse.failed" });
  factoryErrorHandler(err, {}, res, () => {});
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: "Bad request", code: "BAD_REQUEST" });
});

test("if headers are already sent the error is handed on, not re-sent", () => {
  const res = fakeRes();
  res.headersSent = true;
  let passed = null;
  const err = new Error("late");
  factoryErrorHandler(err, {}, res, (e) => (passed = e));
  assert.equal(passed, err);
  assert.equal(res.statusCode, null);
});

test("asyncHandler forwards a rejected promise to next() instead of hanging", async () => {
  const boom = new HttpError(400, "BAD", "bad");
  let received = null;
  await asyncHandler(async () => {
    throw boom;
  })({}, {}, (e) => (received = e));
  assert.equal(received, boom);
});

test("asyncHandler also catches a synchronous throw", async () => {
  const boom = new Error("sync");
  let received = null;
  await asyncHandler(() => {
    throw boom;
  })({}, {}, (e) => (received = e));
  assert.equal(received, boom);
});
