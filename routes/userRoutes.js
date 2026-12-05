const express = require("express");
const { registerUser, loginUser } = require("../controllers/userController");
const protect = require("../middleware/authMiddleware");
const requireAdmin = require("../middleware/adminMiddleware");

const router = express.Router();

// User Authentication Routes
// Registration is Admin-only: it used to be open to anyone, with a caller-chosen role.
router.post("/register", protect, requireAdmin, registerUser);
router.post("/login", loginUser);

module.exports = router;
