"use strict";

// The factory system ships dark: with FACTORY_ENABLED unset or "false" the
// /api/factory routes are not even mounted, so merging and deploying are safe.

const MIN_SECRET_LENGTH = 32;

const isFactoryEnabled = (env = process.env) => env.FACTORY_ENABLED === "true";

// Returns why the factory API must not start, or null when it is fine.
// FACTORY_JWT_SECRET has to differ from JWT_SECRET: that separation is what stops
// a factory (floor/karigar) token from ever passing the existing `protect`.
function factoryConfigProblem(env = process.env) {
  const secret = env.FACTORY_JWT_SECRET;
  if (!secret || !secret.trim()) return "FACTORY_JWT_SECRET is not set";
  if (secret.length < MIN_SECRET_LENGTH) {
    return `FACTORY_JWT_SECRET is shorter than ${MIN_SECRET_LENGTH} characters`;
  }
  if (secret === env.JWT_SECRET) return "FACTORY_JWT_SECRET must differ from JWT_SECRET";
  return null;
}

module.exports = { MIN_SECRET_LENGTH, isFactoryEnabled, factoryConfigProblem };
