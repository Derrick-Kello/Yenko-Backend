/**
 * Hubtel credentials from env.
 *
 * Resolution order (important for Render etc.):
 * 1) HUBTEL_CLIENT_ID + HUBTEL_CLIENT_SECRET → Basic base64(id:secret)
 * 2) HUBTEL_AUTH → full "Basic …" header value
 *
 * Client id+secret win first so a stale/wrong HUBTEL_AUTH on the host cannot override them.
 */
function stripQuotes(s) {
  if (s == null || typeof s !== "string") return "";
  const t = s.replace(/\r/g, "").trim();
  if (t.length >= 2 && ((t[0] === '"' && t[t.length - 1] === '"') || (t[0] === "'" && t[t.length - 1] === "'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function getHubtelAuth() {
  const id = stripQuotes(process.env.HUBTEL_CLIENT_ID || "");
  const secret = stripQuotes(process.env.HUBTEL_CLIENT_SECRET || "");
  if (id && secret) {
    return `Basic ${Buffer.from(`${id}:${secret}`, "utf8").toString("base64")}`;
  }

  let auth = stripQuotes(process.env.HUBTEL_AUTH || "");
  if (auth) {
    if (!/^basic\s+/i.test(auth)) auth = `Basic ${auth}`;
    return auth;
  }
  return "";
}

/** For logs only — no secrets */
function getHubtelAuthSource() {
  const id = stripQuotes(process.env.HUBTEL_CLIENT_ID || "");
  const secret = stripQuotes(process.env.HUBTEL_CLIENT_SECRET || "");
  if (id && secret) return "CLIENT_ID+SECRET";
  if (stripQuotes(process.env.HUBTEL_AUTH || "")) return "HUBTEL_AUTH";
  return "none";
}

function getHubtelMerchantAccountNumber() {
  return stripQuotes(process.env.HUBTEL_MERCHANT_ACCOUNT_NUMBER || "");
}

/** Full URL for Online Checkout initiate (override if Hubtel gives you a different base). */
function getHubtelInitiateUrl() {
  return stripQuotes(process.env.HUBTEL_INITIATE_URL || "") || "https://payproxyapi.hubtel.com/items/initiate";
}

function formatHubtelErrorBody(body) {
  if (body == null) return "";
  if (typeof body === "string") return body.length > 500 ? `${body.slice(0, 500)}…` : body;
  const msg =
    body.message ||
    body.Message ||
    body.error ||
    body.Error ||
    body.responseMessage ||
    body.ResponseMessage;
  if (msg) return String(msg);
  try {
    return JSON.stringify(body);
  } catch {
    return String(body);
  }
}

const HUBTEL_401_TROUBLESHOOTING =
  "HTTP 401 with no body means Hubtel rejected the Authorization header before the payment API runs. " +
  "Fix: (1) In unity.hubtel.com create an HTTP REST API application and copy the new Client ID + Client Secret exactly (no spaces). " +
  "(2) HUBTEL_MERCHANT_ACCOUNT_NUMBER must be the merchant account that belongs to the SAME Hubtel business as those API keys — " +
  "if keys are from Merchant A but the number is from Merchant B, you get auth failures (Hubtel also documents mismatch as response code 4105 on some APIs). " +
  "(3) On Render, delete env var HUBTEL_AUTH unless you set the full correct Basic value. " +
  "(4) Run: npm run hubtel:probe from backend folder to verify .env is loaded.";

/**
 * Hubtel Online Checkout `POST …/items/initiate` returns camelCase or PascalCase.
 * Docs sample: responseCode/status + data.checkoutUrl, checkoutDirectUrl, checkoutId, clientReference.
 */
function parseHubtelInitiateResponseBody(raw) {
  if (raw == null) return null;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (typeof raw === "object" && !Buffer.isBuffer(raw)) return raw;
  return null;
}

function interpretHubtelInitiateResponse(raw) {
  const hubtelData = parseHubtelInitiateResponseBody(raw);
  if (!hubtelData) {
    return { ok: false, message: "Invalid or empty Hubtel response.", detail: raw };
  }

  const rc = String(hubtelData.responseCode ?? hubtelData.ResponseCode ?? "").trim();
  const statusLower = String(hubtelData.status ?? hubtelData.Status ?? "").toLowerCase();
  const data = hubtelData.data ?? hubtelData.Data;

  const checkoutUrl = data?.checkoutUrl ?? data?.CheckoutUrl ?? "";
  const checkoutDirectUrl = data?.checkoutDirectUrl ?? data?.CheckoutDirectUrl ?? "";
  const redirectUrl = (checkoutUrl || checkoutDirectUrl || "").trim();

  const codeFail = rc !== "" && rc !== "0000" && rc !== "0";
  const statusFail = ["failed", "error", "failure"].includes(statusLower);

  if (codeFail || statusFail) {
    return {
      ok: false,
      message: "Failed to initiate Hubtel checkout.",
      detail: hubtelData,
    };
  }

  if (!redirectUrl) {
    return {
      ok: false,
      message: "Hubtel did not return a checkout URL.",
      detail: hubtelData,
    };
  }

  const checkoutId = data?.checkoutId ?? data?.CheckoutId;
  const clientRef = data?.clientReference ?? data?.ClientReference;

  return {
    ok: true,
    checkoutUrl: checkoutUrl || checkoutDirectUrl,
    checkoutDirectUrl: checkoutDirectUrl || undefined,
    checkoutId,
    clientReference: clientRef,
    raw: hubtelData,
  };
}

function tryHubtelTxnStatusLeaf(obj) {
  if (!obj || typeof obj !== "object") return null;
  const has =
    obj.ClientReference != null ||
    obj.clientReference != null ||
    obj.Status != null ||
    obj.status != null ||
    obj.Amount != null ||
    obj.amount != null ||
    obj.SalesInvoiceId != null ||
    obj.salesInvoiceId != null;
  return has ? obj : null;
}

/**
 * Hubtel GET …/transactions/{merchant}/status returns nested / array `Data` shapes
 * (same family as callback payloads). Dashboard mirrors this in TransactionStatus.jsx.
 */
function extractHubtelTransactionStatusRecord(root, expectedClientReference) {
  if (root == null || typeof root !== "object") return null;

  const refOk = (leaf) => {
    if (!leaf || !expectedClientReference) return true;
    const ref = leaf.clientReference ?? leaf.ClientReference;
    if (ref == null) return true;
    return String(ref) === String(expectedClientReference);
  };

  let txn = root.data ?? root.Data;
  if (txn == null && tryHubtelTxnStatusLeaf(root)) {
    const leaf = root;
    return refOk(leaf) ? leaf : null;
  }

  if (Array.isArray(txn)) {
    const leaves = [];
    for (const item of txn) {
      const inner = item?.Data ?? item?.data ?? item;
      const leaf = tryHubtelTxnStatusLeaf(inner) || tryHubtelTxnStatusLeaf(item);
      if (leaf) leaves.push(leaf);
    }
    if (leaves.length === 0) return null;
    if (expectedClientReference) {
      const exact = leaves.find((l) => {
        const ref = l.clientReference ?? l.ClientReference;
        return ref != null && String(ref) === String(expectedClientReference);
      });
      if (exact) return exact;
    }
    return leaves[0];
  }

  if (txn && typeof txn === "object") {
    const inner = txn.Data ?? txn.data ?? txn;
    const leaf = tryHubtelTxnStatusLeaf(inner) || tryHubtelTxnStatusLeaf(txn);
    if (leaf && refOk(leaf)) return leaf;
  }

  const rootLeaf = tryHubtelTxnStatusLeaf(root);
  return rootLeaf && refOk(rootLeaf) ? rootLeaf : null;
}

function hubtelTransactionRecordLooksPaid(record) {
  if (!record || typeof record !== "object") return false;
  const st = String(record.status ?? record.Status ?? "")
    .toLowerCase()
    .trim();
  if (["failed", "fail", "cancelled", "canceled", "declined", "reversed"].includes(st)) return false;
  if (st === "pending") return false;
  if (["paid", "success", "completed", "complete", "successful", "approved"].includes(st)) return true;

  const ps = String(record.paymentStatus ?? record.PaymentStatus ?? "")
    .toLowerCase()
    .trim();
  if (["failed", "pending", "cancelled", "canceled"].includes(ps)) return false;
  if (["paid", "success", "completed", "complete"].includes(ps)) return true;

  const desc = String(record.description ?? record.Description ?? "").toLowerCase();
  if (desc.includes("approved") && desc.includes("successfully")) return true;

  const invoice = record.SalesInvoiceId ?? record.salesInvoiceId;
  const amt = record.Amount ?? record.amount;
  if (invoice && amt != null && Number(amt) > 0) return true;

  return false;
}

/** Walk JSON tree — Hubtel status payloads sometimes nest `Data` deeper than one level. */
function deepFindPaidHubtelTransactionRecord(root, expectedClientReference) {
  if (!expectedClientReference || root == null || typeof root !== "object") return null;
  const want = String(expectedClientReference);
  let found = null;
  function visit(node, depth) {
    if (found || depth > 20 || node == null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) visit(node[i], depth + 1);
      return;
    }
    const r = node.clientReference ?? node.ClientReference;
    if (r != null && String(r) === want && hubtelTransactionRecordLooksPaid(node)) {
      found = node;
      return;
    }
    const keys = Object.keys(node);
    for (let i = 0; i < keys.length; i++) visit(node[keys[i]], depth + 1);
  }
  visit(root, 0);
  return found;
}

function resolveHubtelPaidTransactionRecord(root, expectedClientReference) {
  const rec = extractHubtelTransactionStatusRecord(root, expectedClientReference);
  if (rec && hubtelTransactionRecordLooksPaid(rec)) return rec;
  return deepFindPaidHubtelTransactionRecord(root, expectedClientReference);
}

/** Query string keys Hubtel has used across APIs (camelCase and PascalCase). */
function hubtelTransactionStatusQueryParams(clientReference) {
  return {
    clientReference,
    ClientReference: clientReference,
  };
}

/** Hubtel’s servers must POST the webhook to callbackUrl — localhost/private hosts are never reachable from their cloud. */
function isHubtelCallbackUnreachableFromInternet(callbackUrl) {
  if (!callbackUrl || typeof callbackUrl !== "string") return true;
  try {
    const u = new URL(callbackUrl);
    const h = u.hostname.toLowerCase();
    if (h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h === "[::1]" || h === "::1") return true;
    if (h.endsWith(".local")) return true;
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return true;
    return false;
  } catch {
    return true;
  }
}

function readHubtelTransactionAmount(record) {
  if (!record) return null;
  const a = record.amount ?? record.Amount;
  return a != null ? Number(a) : null;
}

function shouldLogFullHubtelCallback() {
  const v = stripQuotes(process.env.HUBTEL_LOG_CALLBACK_PAYLOAD || "").toLowerCase();
  if (v === "0" || v === "false" || v === "off" || v === "no") return false;
  if (v === "1" || v === "true" || v === "on" || v === "yes") return true;
  return process.env.NODE_ENV === "production";
}

function hubtelCallbackLogMaxChars() {
  const n = Number(stripQuotes(process.env.HUBTEL_CALLBACK_LOG_MAX_CHARS || ""));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 500000) : 100000;
}

function logHubtelCallbackPayload(label, payload) {
  if (!shouldLogFullHubtelCallback()) return;
  const max = hubtelCallbackLogMaxChars();
  try {
    const s = typeof payload === "string" ? payload : JSON.stringify(payload);
    const truncated = s.length > max ? `${s.slice(0, max)}…[truncated ${s.length - max} chars]` : s;
    console.log(`[Hubtel callback ${label}] full JSON:`, truncated);
  } catch (e) {
    console.log(`[Hubtel callback ${label}] full JSON: (stringify failed)`, e.message);
  }
}

module.exports = {
  stripQuotes,
  getHubtelAuth,
  getHubtelAuthSource,
  getHubtelMerchantAccountNumber,
  getHubtelInitiateUrl,
  formatHubtelErrorBody,
  HUBTEL_401_TROUBLESHOOTING,
  parseHubtelInitiateResponseBody,
  interpretHubtelInitiateResponse,
  extractHubtelTransactionStatusRecord,
  hubtelTransactionRecordLooksPaid,
  readHubtelTransactionAmount,
  deepFindPaidHubtelTransactionRecord,
  resolveHubtelPaidTransactionRecord,
  hubtelTransactionStatusQueryParams,
  isHubtelCallbackUnreachableFromInternet,
  shouldLogFullHubtelCallback,
  logHubtelCallbackPayload,
};
