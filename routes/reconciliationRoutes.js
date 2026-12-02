const express = require("express");
const protect = require("../middleware/authMiddleware");
const tallyAuth = require("../middleware/tallyAuthMiddleware");
const reconciliation = require("../controllers/reconciliationController");

const router = express.Router();

// --- the owner, on a JWT session ---------------------------------------------
router.post("/statements", protect, reconciliation.uploadStatement);
router.get("/statements", protect, reconciliation.listStatements);

// --- the till companion, on the shared key -----------------------------------
// Same upload logic as above, reused as-is - the operator types a file path
// into Tally instead of a browser, but it is still a base64 file arriving at
// an HTTP endpoint either way. TDL has no file-picker dialog to show a
// browse screen with (the same reason the dispatch-slip upload is a web
// page), but the file turned out to be plain text, so the companion can just
// read the path the operator typed and forward it - no new parsing needed.
router.post("/statements/from-till", tallyAuth, reconciliation.uploadStatement);
router.post("/match", tallyAuth, reconciliation.matchAgainstStatement);
router.post("/manual-matches", tallyAuth, reconciliation.createManualMatch);
router.post("/manual-matches/:id/undo", tallyAuth, reconciliation.deleteManualMatch);

module.exports = router;
