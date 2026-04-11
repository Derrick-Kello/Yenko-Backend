#!/usr/bin/env node
/**
 * Quick check: loads .env from backend root and POSTs a minimal initiate to Hubtel.
 * Run: npm run hubtel:probe  (from backend/unigo-backend)
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const axios = require("axios");
const {
  getHubtelAuth,
  getHubtelAuthSource,
  getHubtelMerchantAccountNumber,
  getHubtelInitiateUrl,
  interpretHubtelInitiateResponse,
  HUBTEL_401_TROUBLESHOOTING,
} = require(path.join(__dirname, "..", "utils", "hubtelConfig"));

const auth = getHubtelAuth();
const merchant = getHubtelMerchantAccountNumber();
const url = getHubtelInitiateUrl();
const id = process.env.HUBTEL_CLIENT_ID || "";

console.log("Initiate URL:", url);
console.log("Credential source:", getHubtelAuthSource());
console.log("Merchant account number:", merchant || "(missing)");
console.log("Client ID prefix:", id ? `${id.slice(0, 4)}…` : "(none — using HUBTEL_AUTH only)");

if (!auth || !merchant) {
  console.error("\nMissing auth or HUBTEL_MERCHANT_ACCOUNT_NUMBER. Fix .env and retry.");
  process.exit(1);
}

axios
  .post(
    url,
    {
      totalAmount: 1,
      description: "UniGo hubtel-probe (safe to ignore)",
      title: "Probe",
      callbackUrl: "https://example.com/hubtel-probe-cb",
      returnUrl: "https://example.com/hubtel-probe-ok",
      cancellationUrl: "https://example.com/hubtel-probe-cancel",
      merchantAccountNumber: merchant,
      clientReference: `PROBE_${Date.now()}`,
      payeeName: "Probe",
      payeeEmail: "probe@example.com",
      payeeMobileNumber: "0240000000",
    },
    {
      headers: { Authorization: auth, "Content-Type": "application/json", Accept: "application/json" },
      validateStatus: () => true,
    }
  )
  .then((r) => {
    console.log("\nHTTP status:", r.status);
    const body = r.data;
    if (body && typeof body === "object" && Object.keys(body).length) {
      console.log("Response:", JSON.stringify(body).slice(0, 800));
    } else if (typeof body === "string" && body.length) {
      console.log("Response (text):", body.slice(0, 400));
    }
    if (r.status === 401 || r.status === 403) {
      console.log("\n---\n" + HUBTEL_401_TROUBLESHOOTING + "\n---");
    }
    const parsed = interpretHubtelInitiateResponse(body);
    if (parsed.ok) {
      console.log("\nParsed OK — open in browser:", parsed.checkoutUrl);
      if (parsed.checkoutDirectUrl) console.log("Direct URL:", parsed.checkoutDirectUrl);
    } else if (r.status >= 200 && r.status < 300) {
      console.log("\nInitiate parse:", parsed.message || "failed");
    }
    const ok = r.status >= 200 && r.status < 300 && parsed.ok;
    process.exit(ok ? 0 : 1);
  })
  .catch((e) => {
    console.error("Request error:", e.message);
    process.exit(1);
  });
