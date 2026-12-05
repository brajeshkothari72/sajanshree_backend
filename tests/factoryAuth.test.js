const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

const { factoryRoleOf, hasFactoryRole } = require("../utils/factory/roles");
const { requireFactoryRole } = require("../middleware/factoryAuth");
const requireAdmin = require("../middleware/adminMiddleware");
const protect = require("../middleware/authMiddleware");
const { isFactoryEnabled, factoryConfigProblem } = require("../config/factory");
const { databaseNameFromUri, isDevDatabaseName, assertDevDatabase } = require("../utils/factory/devGuard");
const { publicUser, resolveNewUserRole } = require("../utils/userAccess");
const { registerUser } = require("../controllers/userController");
const userRoutes = require("../routes/userRoutes");
const factoryRoutes = require("../routes/factoryRoutes");

// ---------- factory roles ----------

test("Admin is owner; Staff has factory access only through factoryRole", () => {
  assert.equal(factoryRoleOf({ role: "Admin" }), "owner");
  assert.equal(factoryRoleOf({ role: "Admin", factoryRole: "manager" }), "owner");
  assert.equal(factoryRoleOf({ role: "Staff", factoryRole: "manager" }), "manager");
  assert.equal(factoryRoleOf({ role: "Staff", factoryRole: "owner" }), "owner");
  assert.equal(factoryRoleOf({ role: "Staff" }), null);
  assert.equal(factoryRoleOf({ role: "Staff", factoryRole: "bogus" }), null);
  assert.equal(factoryRoleOf(null), null);
  assert.equal(factoryRoleOf(undefined), null);
});

test("hasFactoryRole checks the allowed list", () => {
  assert.equal(hasFactoryRole({ role: "Staff", factoryRole: "manager" }, ["owner", "manager"]), true);
  assert.equal(hasFactoryRole({ role: "Staff", factoryRole: "manager" }, ["owner"]), false);
  assert.equal(hasFactoryRole({ role: "Staff" }, ["owner", "manager"]), false);
});

function run(middleware, req) {
  const calls = [];
  middleware(req, {}, (err) => calls.push(err));
  return calls;
}

test("requireFactoryRole: no user is 401, no factory role is 403, allowed role passes", () => {
  const gate = requireFactoryRole("owner", "manager");
  const [noUser] = run(gate, {});
  assert.equal(noUser.status, 401);
  assert.equal(noUser.code, "NOT_AUTHENTICATED");

  const [plainStaff] = run(gate, { user: { role: "Staff" } });
  assert.equal(plainStaff.status, 403);
  assert.equal(plainStaff.code, "FACTORY_FORBIDDEN");

  assert.deepEqual(run(gate, { user: { role: "Staff", factoryRole: "manager" } }), [undefined]);
  assert.deepEqual(run(gate, { user: { role: "Admin" } }), [undefined]);
});

test("requireFactoryRole('owner') keeps a manager out", () => {
  const [err] = run(requireFactoryRole("owner"), { user: { role: "Staff", factoryRole: "manager" } });
  assert.equal(err.status, 403);
});

// ---------- feature flag and secret ----------

test("the factory API is off unless FACTORY_ENABLED is exactly 'true'", () => {
  assert.equal(isFactoryEnabled({}), false);
  assert.equal(isFactoryEnabled({ FACTORY_ENABLED: "false" }), false);
  assert.equal(isFactoryEnabled({ FACTORY_ENABLED: "1" }), false);
  assert.equal(isFactoryEnabled({ FACTORY_ENABLED: "TRUE" }), false);
  assert.equal(isFactoryEnabled({ FACTORY_ENABLED: "true" }), true);
});

test("FACTORY_JWT_SECRET must be set, long enough, and different from JWT_SECRET", () => {
  const good = "f".repeat(32);
  assert.match(factoryConfigProblem({}), /not set/);
  assert.match(factoryConfigProblem({ FACTORY_JWT_SECRET: "   " }), /not set/);
  assert.match(factoryConfigProblem({ FACTORY_JWT_SECRET: "short" }), /shorter/);
  assert.match(factoryConfigProblem({ FACTORY_JWT_SECRET: good, JWT_SECRET: good }), /differ/);
  assert.equal(factoryConfigProblem({ FACTORY_JWT_SECRET: good, JWT_SECRET: "other" }), null);
});

// ---------- dev-database guard ----------

test("databaseNameFromUri reads the name from every URI shape we use", () => {
  assert.equal(databaseNameFromUri("mongodb+srv://u:p@c.mongodb.net/ssg-factory-dev?retryWrites=true"), "ssg-factory-dev");
  assert.equal(databaseNameFromUri("mongodb://localhost:27017/test"), "test");
  assert.equal(databaseNameFromUri("mongodb://h1:1,h2:2/sajanshree"), "sajanshree");
  assert.equal(databaseNameFromUri("mongodb+srv://u:p@c.mongodb.net/?retryWrites=true"), "");
  assert.equal(databaseNameFromUri("mongodb+srv://u:p@c.mongodb.net"), "");
  assert.equal(databaseNameFromUri(""), "");
  assert.equal(databaseNameFromUri(undefined), "");
});

test("only database names containing dev or test pass the guard", () => {
  for (const ok of ["ssg-factory-dev", "TEST", "Dev1", "factory_test_2"]) assert.equal(isDevDatabaseName(ok), true, ok);
  for (const bad of ["sajanshree", "production", "ssg", "", undefined]) assert.equal(isDevDatabaseName(bad), false, String(bad));
});

test("assertDevDatabase refuses production, a missing URI and a mismatched connection", () => {
  const dev = "mongodb+srv://u:p@c.mongodb.net/ssg-factory-dev";
  const prod = "mongodb+srv://u:p@c.mongodb.net/sajanshree";
  assert.equal(assertDevDatabase({ uri: dev, productionUri: prod }), "ssg-factory-dev");
  assert.throws(() => assertDevDatabase({ uri: prod, productionUri: prod }), /same as MONGO_URI/);
  assert.throws(() => assertDevDatabase({ uri: prod }), /does not contain "dev" or "test"/);
  assert.throws(() => assertDevDatabase({ uri: dev, productionUri: dev }), /same as MONGO_URI/);
  assert.throws(() => assertDevDatabase({}), /not set/);
  // The URI said dev, but the driver ended up on something else.
  assert.throws(() => assertDevDatabase({ uri: dev, connectedName: "sajanshree" }), /does not contain/);
  assert.equal(assertDevDatabase({ uri: dev, connectedName: "ssg-factory-dev" }), "ssg-factory-dev");
});

// ---------- user access: hash never leaves, role is checked ----------

test("publicUser never exposes the password hash or other internals", () => {
  const doc = { _id: "507f1f77bcf86cd799439011", name: "A", email: "a@x.test", password: "$2a$10$hash", role: "Admin", __v: 3 };
  assert.deepEqual(publicUser(doc), { id: "507f1f77bcf86cd799439011", name: "A", email: "a@x.test", role: "Admin" });
  assert.ok(!JSON.stringify(publicUser(doc)).includes("hash"));
  assert.equal(publicUser({ ...doc, factoryRole: "manager" }).factoryRole, "manager");
});

test("a new account defaults to Staff and only accepts known roles", () => {
  assert.equal(resolveNewUserRole(undefined), "Staff");
  assert.equal(resolveNewUserRole(""), "Staff");
  assert.equal(resolveNewUserRole("Admin"), "Admin");
  assert.equal(resolveNewUserRole("Staff"), "Staff");
  assert.equal(resolveNewUserRole("owner"), null);
  assert.equal(resolveNewUserRole("admin"), null);
});

test("requireAdmin: no user is 401, Staff is 403, Admin passes", () => {
  const out = (req) => {
    const res = { status(n) { this.code = n; return this; }, json(b) { this.body = b; return this; } };
    let nextCalled = false;
    requireAdmin(req, res, () => (nextCalled = true));
    return { code: res.code, nextCalled };
  };
  assert.deepEqual(out({}), { code: 401, nextCalled: false });
  assert.deepEqual(out({ user: { role: "Staff" } }), { code: 403, nextCalled: false });
  assert.deepEqual(out({ user: { role: "Admin" } }), { code: undefined, nextCalled: true });
});

test("POST /register is wired protect -> requireAdmin -> registerUser, in that order", () => {
  const layer = userRoutes.stack.find((l) => l.route && l.route.path === "/register" && l.route.methods.post);
  assert.ok(layer, "register route exists");
  assert.deepEqual(layer.route.stack.map((s) => s.handle), [protect, requireAdmin, registerUser]);
});

// ---------- real HTTP, no database ----------

async function request(app, method, path, { headers = {}, body } = {}) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  } finally {
    server.close();
  }
}

test("anonymous registration is refused over real HTTP, even asking for Admin", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/users", userRoutes);
  const res = await request(app, "POST", "/api/users/register", {
    body: { name: "Mallory", email: "m@evil.test", password: "x", role: "Admin" },
  });
  assert.equal(res.status, 401);
  assert.equal(res.json.message, "Not authorized, no token");
});

test("a garbage bearer token cannot register either", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/users", userRoutes);
  process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-not-used-in-prod";
  const res = await request(app, "POST", "/api/users/register", {
    headers: { authorization: "Bearer not.a.jwt" },
    body: { name: "Mallory", email: "m@evil.test", password: "x", role: "Admin" },
  });
  assert.equal(res.status, 401);
});

test("the factory router answers 401 without a token and a JSON 404 for unknown paths", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/factory", factoryRoutes);

  const ping = await request(app, "GET", "/api/factory/admin/ping");
  assert.equal(ping.status, 401);

  const unknown = await request(app, "GET", "/api/factory/nope");
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.json, { message: "No such factory endpoint", code: "NOT_FOUND" });
});
