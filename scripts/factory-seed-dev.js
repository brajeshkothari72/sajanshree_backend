// Seeds a THROWAWAY database for factory development: settings defaults, the code
// counters, and two fake users (owner + manager). Fake data only (plan 12).
//
//   FACTORY_DEV_MONGO_URI=mongodb+srv://.../ssg-factory-dev  node scripts/factory-seed-dev.js
//   ... add --reset to first empty the factory collections and the seeded users.
//
// It deliberately reads FACTORY_DEV_MONGO_URI, never MONGO_URI, and refuses to run
// unless the database name contains "dev" or "test" (checked before AND after
// connecting). The live Atlas database holds real orders and customers.

require("dotenv").config();
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const { assertDevDatabase } = require("../utils/factory/devGuard");

const User = require("../models/userModel");
const Settings = require("../models/factory/Settings");
const Sequence = require("../models/factory/Sequence");
const AuditLog = require("../models/factory/AuditLog");

const DEV_USERS = [
  { name: "Dev Owner", email: "owner@factory-dev.test", role: "Admin" },
  { name: "Dev Manager", email: "manager@factory-dev.test", role: "Staff", factoryRole: "manager" },
];

async function main() {
  const uri = process.env.FACTORY_DEV_MONGO_URI;
  assertDevDatabase({ uri, productionUri: process.env.MONGO_URI });

  await mongoose.connect(uri);
  try {
    const name = assertDevDatabase({ uri, productionUri: process.env.MONGO_URI, connectedName: mongoose.connection.name });
    console.log(`Connected to dev database "${name}".`);

    if (process.argv.includes("--reset")) {
      await Promise.all([Settings.deleteMany({}), Sequence.deleteMany({}), AuditLog.deleteMany({})]);
      await User.deleteMany({ email: { $in: DEV_USERS.map((u) => u.email) } });
      console.log("Reset: factory collections and seeded dev users removed.");
    }

    await Settings.get();
    for (const seq of ["roll", "lot"]) {
      await Sequence.updateOne({ _id: seq }, { $setOnInsert: { seq: 0 } }, { upsert: true });
    }

    // One password for both fake users, printed once. Supply your own with
    // FACTORY_DEV_SEED_PASSWORD; it is never stored anywhere but as a bcrypt hash.
    const password = process.env.FACTORY_DEV_SEED_PASSWORD || crypto.randomBytes(9).toString("base64url");
    let created = 0;
    for (const u of DEV_USERS) {
      if (await User.exists({ email: u.email })) continue;
      await User.create({ ...u, password: await bcrypt.hash(password, 10) });
      created += 1;
    }
    console.log(
      created
        ? `Created ${created} dev user(s). Password: ${password}`
        : "Dev users already exist; password unchanged."
    );
    console.log("Seed complete.");
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { main };
