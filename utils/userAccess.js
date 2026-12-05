"use strict";

const ROLES = ["Admin", "Staff"];

// What a login (or any API) may say about a user. Never the whole document: that
// is how the bcrypt hash reached every browser's localStorage.
function publicUser(user) {
  const out = { id: String(user._id), name: user.name, email: user.email, role: user.role };
  if (user.factoryRole) out.factoryRole = user.factoryRole;
  return out;
}

// Role for a new account. Only an Admin can reach registration now, but the role
// is still checked against the enum and defaults to the least-privileged value.
function resolveNewUserRole(requested) {
  if (requested === undefined || requested === null || requested === "") return "Staff";
  return ROLES.includes(requested) ? requested : null;
}

module.exports = { ROLES, publicUser, resolveNewUserRole };
