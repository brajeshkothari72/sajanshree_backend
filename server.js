require("dotenv").config();
const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
const swaggerUi = require("swagger-ui-express");
const YAML = require("yamljs");
const path = require("path");

const app = express();

// Middleware
// 12mb, not the 100kb default: a dispatch slip photographed on a phone arrives
// base64-encoded inside the invoice payload, and a 5 MB photo inflates to about
// 7 MB. Over the default the request is rejected with a bare 413 that gives no
// hint the photo was the cause.
app.use(express.json({ limit: "12mb" }));
// CORS configuration
const allowedOrigins = [
  "http://localhost:5173",
  "http://localhost:5174",
  "https://admin.sajanshreegarments.in",
];

// Any subdomain of our own domain. The dashboard has already moved hosts twice,
// and each move broke every API call with a CORS error that reads like an auth
// or network fault — this stops the next move needing a backend redeploy.
const ALLOWED_ORIGIN_PATTERN = /^https:\/\/([a-z0-9-]+\.)*sajanshreegarments\.in$/i;

const corsOptions = {
  origin: function (origin, callback) {
    // Allow requests with no origin (like mobile apps, curl, etc.)
    if (!origin) return callback(null, true);
    // Allow all localhost ports
    if (/^http:\/\/localhost:\d+$/.test(origin)) return callback(null, true);
    if (allowedOrigins.indexOf(origin) !== -1 || ALLOWED_ORIGIN_PATTERN.test(origin)) {
      return callback(null, true);
    }
    // Deny by returning false rather than an Error: an Error here becomes a 500
    // from the error handler, which looks like the API is broken instead of
    // saying the origin was refused.
    console.warn(`🚫 CORS: refused origin ${origin}`);
    return callback(null, false);
  },
  credentials: true,
};

app.use(cors(corsOptions)); // Enables CORS for frontend communication
// Explicitly handle preflight OPTIONS requests for all routes
app.options("*", cors(corsOptions));
app.use(morgan("dev")); // Logs requests for debugging

// Swagger UI
const swaggerDocument = YAML.load(path.join(__dirname, "swagger.yaml"));
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerDocument));

// Sample route
app.get("/", (req, res) => {
  res.send("Sajan Shree Order Management API is running...");
});

// Port Configuration
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

const Order = require("./models/orderModel");
const User = require("./models/userModel");

// Test MongoDB connection with a sample query
const testDB = async () => {
  try {
    const orders = await Order.find();
    console.log("Orders in database:", orders.length);
  } catch (error) {
    console.error("Database test failed:", error);
  }
};

testDB();

const orderRoutes = require("./routes/orderRoutes");
const userRoutes = require("./routes/userRoutes");
const productRoutes = require("./routes/productRoutes");
const customerRoutes = require("./routes/customerRoutes");
const tallyRoutes = require("./routes/tallyRoutes");
const counterRoutes = require("./routes/counterRoutes");
const { showClaimPage, confirmClaim } = require("./controllers/counterController");
const reconciliationRoutes = require("./routes/reconciliationRoutes");

// Use Routes
app.use("/api/orders", orderRoutes);
app.use("/api/users", userRoutes);
app.use("/api/products", productRoutes);
app.use("/api/customers", customerRoutes);
// Called by the TallyPrime companion service on the shop PC. Not a browser
// origin, so the CORS allowlist above doesn't apply to it.
app.use("/api/tally", tallyRoutes);

// The dispatch-slip counter. Three audiences behind one prefix, each with its
// own auth: the owner's JWT, a registered phone's cookie, the till's shared key.
app.use("/api/counter", counterRoutes);
app.use("/api/reconciliation", reconciliationRoutes);

// Factory system (docs/factory-erp-implementation-plan.md). Dark by default: not
// mounted at all unless FACTORY_ENABLED=true, and fails closed - rather than
// mounting with a weak or shared token secret - if its own secret is not set up.
const { isFactoryEnabled, factoryConfigProblem } = require("./config/factory");
if (isFactoryEnabled()) {
  const problem = factoryConfigProblem();
  if (problem) {
    console.error(`❌ FACTORY_ENABLED=true but ${problem} — /api/factory is NOT mounted.`);
  } else {
    app.use("/api/factory", require("./routes/factoryRoutes"));
  }
}

// The page itself is served from here rather than the dashboard, so it is the
// same origin as the API it calls. That is what lets the device cookie work at
// all - cross-site it would need CORS credentials and a Secure/None cookie that
// several mobile browsers quietly drop.
// GET shows a page with one button; POST (a real tap, never a crawler)
// actually registers the device. See the comment on showClaimPage.
app.get("/slips/claim/:code", showClaimPage);
app.post("/slips/claim/:code", express.urlencoded({ extended: false }), confirmClaim);
app.get("/slips", (req, res) => res.sendFile(require("path").join(__dirname, "public", "slips.html")));

const mongoose = require("mongoose");

// Keep retrying rather than exiting.
//
// process.exit(1) here used to turn any database problem into a crash loop: the
// server binds its port, the host marks it healthy, then ~50s later the process
// dies and gets restarted, forever. On Render that shows as a deploy stuck "in
// progress" rather than a failure, which is a great deal harder to diagnose than
// a service that stays up and says loudly what is wrong.
//
// A wrong MONGO_URI now surfaces as failing requests plus this log, which is the
// tradeoff: noisier in production, but recoverable without a redeploy once the
// database comes back or a credential is corrected.
const CONNECT_RETRY_MS = 10000;

const connectDB = async () => {
  if (!process.env.MONGO_URI) {
    console.error("❌ MONGO_URI is not set — the API will run but every query will fail.");
    return;
  }
  try {
    await mongoose.connect(process.env.MONGO_URI);
    console.log("✅ MongoDB Connected Successfully");
  } catch (error) {
    console.error(
      `❌ MongoDB Connection Error: ${error.message} — retrying in ${CONNECT_RETRY_MS / 1000}s`
    );
    setTimeout(connectDB, CONNECT_RETRY_MS).unref();
  }
};

connectDB();

const errorHandler = require("./middleware/errorMiddleware");

// Use Routes
app.use("/api/orders", orderRoutes);
app.use("/api/users", userRoutes);

// Error Handling Middleware (should be after routes)
app.use(errorHandler);

require("./utils/cronJobs"); // Import and start cron jobs
