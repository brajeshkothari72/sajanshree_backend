const express = require("express");
const protect = require("../middleware/authMiddleware");
const tallyAuth = require("../middleware/tallyAuthMiddleware");
const ownerOrTill = require("../middleware/ownerOrTillAuth");
const reconciliation = require("../controllers/reconciliationController");

const router = express.Router();

// --- the owner, on a JWT session (the admin panel) ----------------------------
router.post("/statements", protect, reconciliation.uploadStatement);
router.get("/statements", protect, reconciliation.listStatements);
// Reconcile against the snapshot the till last uploaded. Two steps because the
// backend cannot reach Tally: ask the till to read it, then match what it sent.
router.post("/books-sync", protect, reconciliation.requestBooksSync);
router.get("/books-status", protect, reconciliation.booksStatus);
router.get("/result", protect, reconciliation.reconcileFromSnapshot);
// What the matcher has learned from approved matches, and a way to take any of it back.
router.get("/aliases", protect, reconciliation.listAliases);
router.delete("/aliases/:id", protect, reconciliation.deleteAlias);

// --- either: the panel, or the till's own page through the companion ----------
router.post("/manual-matches", ownerOrTill, reconciliation.createManualMatch);
router.post("/manual-matches/:id/undo", ownerOrTill, reconciliation.deleteManualMatch);

// --- the till companion, on the shared key -----------------------------------
// The statement upload reused as-is: the till's page picks a file with a real
// file chooser (TDL cannot show one), but it is still a base64 file arriving at
// an HTTP endpoint either way.
router.post("/statements/from-till", tallyAuth, reconciliation.uploadStatement);
// Matching against what the till has just read, for the till's own page.
router.post("/match", tallyAuth, reconciliation.matchAgainstStatement);
// The snapshot the panel reconciles against.
router.post("/books-snapshot", tallyAuth, reconciliation.putBooksSnapshot);

module.exports = router;
