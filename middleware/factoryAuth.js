"use strict";

const { HttpError } = require("../utils/factory/http");
const { hasFactoryRole } = require("../utils/factory/roles");

// Owner/manager gate for /api/factory/admin/*. Runs AFTER `protect`, which has
// already put the User on req.user. Floor and karigar callers use device + PIN
// sessions instead (later phases) and never reach this.
const requireFactoryRole =
  (...allowed) =>
  (req, res, next) => {
    if (!req.user) return next(new HttpError(401, "NOT_AUTHENTICATED", "Not authenticated"));
    if (!hasFactoryRole(req.user, allowed)) {
      return next(new HttpError(403, "FACTORY_FORBIDDEN", "No factory access for this user"));
    }
    next();
  };

module.exports = { requireFactoryRole };
