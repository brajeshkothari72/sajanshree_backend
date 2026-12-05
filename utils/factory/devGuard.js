"use strict";

// Every seed/reset script must refuse to run unless it is pointed at a throwaway
// database (plan 0.1-1). The live Atlas database holds real orders and customers.

// mongodb[+srv]://user:pass@host1,host2/dbname?opts -> "dbname" ("" when absent).
function databaseNameFromUri(uri) {
  const match = /^mongodb(?:\+srv)?:\/\/[^/?]*\/([^/?]*)/.exec(String(uri || ""));
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function isDevDatabaseName(name) {
  return /dev|test/i.test(String(name || ""));
}

// Call before connecting (with the URI) and again after (with the connected name:
// a URI with no path silently selects the "test" database).
function assertDevDatabase({ uri, productionUri, connectedName } = {}) {
  if (!uri) throw new Error("Refusing to run: FACTORY_DEV_MONGO_URI is not set.");
  if (productionUri && uri === productionUri) {
    throw new Error("Refusing to run: FACTORY_DEV_MONGO_URI is the same as MONGO_URI (production).");
  }
  const name = connectedName !== undefined ? connectedName : databaseNameFromUri(uri);
  if (!isDevDatabaseName(name)) {
    throw new Error(`Refusing to run: database name "${name}" does not contain "dev" or "test".`);
  }
  return name;
}

module.exports = { databaseNameFromUri, isDevDatabaseName, assertDevDatabase };
