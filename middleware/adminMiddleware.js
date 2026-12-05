"use strict";

// Runs AFTER `protect`. There were no role checks anywhere in the backend; this is
// the first, used to keep account creation to a logged-in Admin.
const requireAdmin = (req, res, next) => {
  if (!req.user) return res.status(401).json({ message: "Not authorized" });
  if (req.user.role !== "Admin") return res.status(403).json({ message: "Admin access required" });
  next();
};

module.exports = requireAdmin;
