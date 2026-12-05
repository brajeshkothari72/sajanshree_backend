const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    // select:false so no query returns the hash by accident (login opts in with
    // .select("+password")). Every other reader already used .select("-password").
    password: { type: String, required: true, select: false },
    role: { type: String, enum: ["Admin", "Staff"], default: "Staff" },
    // Factory access, separate from `role` (whose enum must not change). Admin
    // counts as owner; a Staff user without this has no factory access.
    factoryRole: { type: String, enum: ["owner", "manager"] },
  },
  { timestamps: true }
);

const User = mongoose.model("User", userSchema);
module.exports = User;
