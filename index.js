const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const express = require("express");
const cors = require("cors");
const bodyParser = require("body-parser");
const paymentController = require("./controllers/paymentController");
const storageController = require("./controllers/storageController");
const { lookupAgentHandler } = require("./utils/agents");
const paymentRoutes = require("./routes/paymentRoutes");
const busRoutes = require("./routes/busRoutes");
const storageRoutes = require("./routes/storageRoutes");
// Partner program revoked (kept, not deleted). Re-enable by restoring these two lines:
// const partnerRoutes = require("./routes/partnerRoutes");

const app = express();
app.set("trust proxy", 1);

app.use(
  cors({
    origin: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    exposedHeaders: ["X-Regenerations-Left"],
  })
);

const hubtelRawBodyParser = bodyParser.raw({ type: () => true, limit: "5mb" });

function parseHubtelWebhookPayload(req, res, next) {
  const buf = req.body;
  let event = {};
  if (Buffer.isBuffer(buf) && buf.length) {
    const s = buf.toString("utf8").trim();
    if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
      try {
        event = JSON.parse(s);
      } catch (e) {
        console.warn("Hubtel webhook: JSON parse failed:", e.message);
      }
    } else {
      try {
        event = Object.fromEntries(new URLSearchParams(s));
      } catch {
        try {
          event = require("querystring").parse(s);
        } catch {
          /* ignore */
        }
      }
    }
  } else if (buf && typeof buf === "object" && !Buffer.isBuffer(buf)) {
    event = { ...buf };
  }
  if (req.query && typeof req.query === "object") {
    for (const k of Object.keys(req.query)) {
      if (!(k in event)) event[k] = req.query[k];
    }
  }
  req.body = event;
  next();
}

app.post("/api/payment/callback", hubtelRawBodyParser, parseHubtelWebhookPayload, paymentController.handleCallback);
app.post(
  "/api/storage/payment-callback",
  hubtelRawBodyParser,
  parseHubtelWebhookPayload,
  storageController.handleStorageCallback
);

app.use(bodyParser.json({ limit: "20mb" }));
app.use(bodyParser.urlencoded({ extended: false, limit: "20mb" }));

app.use("/api/payment", paymentRoutes);
app.use("/api/bus", busRoutes);
app.use("/api/storage", storageRoutes);
// Checkout confirms an agent referral code; returns only the agent's public name.
app.get("/api/agents/:code", lookupAgentHandler);
// Partner channels (HostelHubb et al.) revoked: every /api/partner/v1 call now 404s.
// app.use("/api/partner/v1", partnerRoutes);

app.use((err, req, res, _next) => {
  console.error("Unhandled server error:", err.message);
  if (!res.headersSent) {
    res.status(500).json({ error: "Internal server error." });
  }
});

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});

// Every 5 minutes, confirm paid bookings whose Hubtel callback never arrived.
setInterval(paymentController.syncRecentUnpaidBookings, 5 * 60 * 1000);
setTimeout(paymentController.syncRecentUnpaidBookings, 30 * 1000);

const PORT = process.env.PORT || 5001;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
