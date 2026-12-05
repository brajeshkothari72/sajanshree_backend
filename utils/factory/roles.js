"use strict";

// Factory access is separate from User.role (Admin|Staff), whose enum must not
// change (plan 5.2). Admin means owner; a plain Staff user with no factoryRole has
// no factory access at all.

const FACTORY_ROLES = ["owner", "manager"];

function factoryRoleOf(user) {
  if (!user) return null;
  if (user.role === "Admin") return "owner";
  return FACTORY_ROLES.includes(user.factoryRole) ? user.factoryRole : null;
}

function hasFactoryRole(user, allowed) {
  const role = factoryRoleOf(user);
  return role !== null && allowed.includes(role);
}

module.exports = { FACTORY_ROLES, factoryRoleOf, hasFactoryRole };
