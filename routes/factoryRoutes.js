const express = require("express");
const protect = require("../middleware/authMiddleware");
const { requireFactoryRole } = require("../middleware/factoryAuth");
const { factoryRoleOf } = require("../utils/factory/roles");
const { HttpError, factoryErrorHandler } = require("../utils/factory/http");

// Mounted by server.js only when FACTORY_ENABLED=true and configured. Later phases
// add the device, floor and me sub-routers here, each with its own auth scheme.
const router = express.Router();

// Owner/manager (existing JWT + a factory role). Phase 0 has one route, only so the
// gate can be exercised; real endpoints arrive with Phase 1.
router.get("/admin/ping", protect, requireFactoryRole("owner", "manager"), (req, res) => {
  res.json({ ok: true, factoryRole: factoryRoleOf(req.user) });
});

router.use((req, res, next) => next(new HttpError(404, "NOT_FOUND", "No such factory endpoint")));
router.use(factoryErrorHandler);

module.exports = router;
