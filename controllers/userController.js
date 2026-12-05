const User = require("../models/userModel");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { publicUser, resolveNewUserRole } = require("../utils/userAccess");

// Register a new user. Route is protect + requireAdmin: before, anyone on the
// internet could POST here with role "Admin" and get an account that reaches every
// protected endpoint (there are no other role checks).
exports.registerUser = async (req, res) => {
  try {
    const { name, email, password, role } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ message: "All fields are required" });
    }

    const resolvedRole = resolveNewUserRole(role);
    if (!resolvedRole) {
      return res.status(400).json({ message: "Role must be Admin or Staff" });
    }

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ message: "User already exists" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const newUser = new User({ name, email, password: hashedPassword, role: resolvedRole });

    await newUser.save();
    res.status(201).json({ message: "User registered successfully" });
  } catch (error) {
    // Log for us; never send the error object (it can carry internals) to the caller.
    console.error("registerUser failed:", error);
    res.status(500).json({ message: "Server Error" });
  }
};

// Login user
exports.loginUser = async (req, res) => {
  try {
    const { email, password } = req.body;

    // The hash is excluded from queries by default; login is the one place that needs it.
    const user = await User.findOne({ email }).select("+password");
    if (!user) {
      return res.status(400).json({ message: "Invalid email or password" });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: "Invalid email or password" });
    }

    const token = jwt.sign(
      { id: user._id, role: user.role },
      process.env.JWT_SECRET,
      {
        expiresIn: "1d",
      }
    );

    res.status(200).json({ message: "Login successful", token, user: publicUser(user) });
  } catch (error) {
    console.error("loginUser failed:", error);
    res.status(500).json({ message: "Server Error" });
  }
};
