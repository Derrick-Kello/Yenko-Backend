const path = require("path");

require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const DEV_DEFAULT = "http://localhost:5173";

/**
 * Public site origin (no trailing slash), for Hubtel returnUrl / cancellationUrl.
 */
function getFrontendBase() {
  const fromEnv = String(process.env.FRONTEND_URL || "").trim().replace(/\/+$/, "");
  if (fromEnv) return fromEnv;
  if (process.env.NODE_ENV === "production") return "";
  return DEV_DEFAULT;
}

module.exports = { getFrontendBase, DEV_DEFAULT };
