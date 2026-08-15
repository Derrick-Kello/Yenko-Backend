/**
 * Partner API authentication.
 *
 * Two key types:
 *   X-Partner-Key     publishable (pk_live_…) — ships inside the partner's app.
 *                     Read open trips, create PENDING bookings, start payment,
 *                     read its own bookings. It cannot see other partners' data
 *                     and it cannot lock a seat: seats only flip to `booked`
 *                     when Hubtel confirms payment (see applyBusBookingPaid).
 *   X-Partner-Secret  secret (sk_live_…) — server-to-server only. Required for
 *                     anything commercial (earnings ledger).
 *
 * Because the publishable key is extractable from a shipped APK, every route
 * behind it is rate limited per key + IP.
 */
const crypto = require("crypto");
const { supabase } = require("../utils/supabase");

const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");

// ─── Partner lookup cache ─────────────────────────────────────────────────────
// Partner rows change rarely (key rotation, deactivation). A short TTL keeps a
// hot path off Supabase without making a deactivation take effect slowly.
const PARTNER_CACHE_TTL_MS = 60_000;
const partnerCache = new Map(); // key → { partner, at }

function cacheGet(key) {
  const hit = partnerCache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > PARTNER_CACHE_TTL_MS) {
    partnerCache.delete(key);
    return undefined;
  }
  return hit.partner;
}

function cacheSet(key, partner) {
  partnerCache.set(key, { partner, at: Date.now() });
}

/** Exported so key rotation / deactivation can take effect immediately. */
function clearPartnerCache() {
  partnerCache.clear();
}

// ─── Rate limiting ────────────────────────────────────────────────────────────
// Fixed window per bucket. Same Map-based approach as the Hubtel status-poll
// throttle in paymentController.js — no extra dependency, single process.
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map(); // bucketKey → { count, windowStart }

function tooManyRequests(bucketKey, limit) {
  const now = Date.now();
  const bucket = rateBuckets.get(bucketKey);

  if (!bucket || now - bucket.windowStart >= RATE_WINDOW_MS) {
    rateBuckets.set(bucketKey, { count: 1, windowStart: now });
    return false;
  }

  bucket.count += 1;
  return bucket.count > limit;
}

// Buckets grow with unique IPs; sweep expired entries occasionally.
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets) {
    if (now - bucket.windowStart >= RATE_WINDOW_MS * 2) rateBuckets.delete(key);
  }
}, RATE_WINDOW_MS).unref?.();

/**
 * Per-minute limit for the routes it guards. Apply the tighter limit to writes.
 * @param {number} limit requests per minute per (partner key + IP)
 */
function rateLimit(limit) {
  return (req, res, next) => {
    const key = req.get("X-Partner-Key") || req.get("X-Partner-Secret") || "anon";
    const bucketKey = `${req.baseUrl}${req.path}:${sha256(key).slice(0, 12)}:${req.ip}`;
    if (tooManyRequests(bucketKey, limit)) {
      res.set("Retry-After", "60");
      return res.status(429).json({ success: false, error: "Too many requests. Slow down." });
    }
    next();
  };
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

async function findPartner(column, value) {
  const cacheKey = `${column}:${value}`;
  const cached = cacheGet(cacheKey);
  if (cached !== undefined) return cached;

  const { data, error } = await supabase
    .from("partners")
    .select("*")
    .eq(column, value)
    .eq("is_active", true)
    .maybeSingle();

  if (error) {
    console.error("[partnerAuth] partner lookup failed:", error.message);
    return null; // do not cache infrastructure failures
  }

  cacheSet(cacheKey, data || null);
  return data || null;
}

/** Publishable key — for anything the partner's app calls directly. */
async function requirePartnerKey(req, res, next) {
  const key = String(req.get("X-Partner-Key") || "").trim();
  if (!key) {
    return res.status(401).json({ success: false, error: "Missing X-Partner-Key header." });
  }

  try {
    const partner = await findPartner("publishable_key", key);
    if (!partner) {
      return res.status(401).json({ success: false, error: "Invalid or inactive partner key." });
    }
    req.partner = partner;
    next();
  } catch (err) {
    console.error("[partnerAuth] error:", err.message);
    return res.status(500).json({ success: false, error: "Could not verify partner key." });
  }
}

/**
 * Secret key — server-to-server only. Compared against the stored sha256 with a
 * timing-safe comparison so the hash can't be probed byte by byte.
 */
async function requirePartnerSecret(req, res, next) {
  const secret = String(req.get("X-Partner-Secret") || "").trim();
  if (!secret) {
    return res.status(401).json({ success: false, error: "Missing X-Partner-Secret header." });
  }

  try {
    const hash = sha256(secret);
    const { data, error } = await supabase
      .from("partners")
      .select("*")
      .eq("secret_key_hash", hash)
      .eq("is_active", true)
      .maybeSingle();

    if (error) {
      console.error("[partnerAuth] secret lookup failed:", error.message);
      return res.status(500).json({ success: false, error: "Could not verify partner secret." });
    }
    if (!data || !data.secret_key_hash) {
      return res.status(401).json({ success: false, error: "Invalid or inactive partner secret." });
    }

    const a = Buffer.from(hash);
    const b = Buffer.from(String(data.secret_key_hash));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ success: false, error: "Invalid or inactive partner secret." });
    }

    req.partner = data;
    next();
  } catch (err) {
    console.error("[partnerAuth] error:", err.message);
    return res.status(500).json({ success: false, error: "Could not verify partner secret." });
  }
}

/**
 * Portal token — the credential embedded in the link UniGo sends a partner.
 *
 * Read-only by construction: the routes behind it only ever SELECT, scoped to
 * the partner the token resolves to. Unlike the API keys this is meant to be
 * opened by a human in a browser, so it is deliberately not usable against the
 * booking or payment endpoints.
 */
async function requirePortalToken(req, res, next) {
  const token = String(req.params.token || "").trim();
  if (!token || token.length < 20) {
    return res.status(404).json({ success: false, error: "This link is not valid." });
  }

  try {
    const { data, error } = await supabase
      .from("partners")
      .select("*")
      .eq("portal_token", token)
      .maybeSingle();

    if (error) {
      console.error("[partnerAuth] portal lookup failed:", error.message);

      // The column only arrives with supabase-migration-partner-portal.sql, and
      // "could not open this link" would send an operator hunting in the wrong place.
      if (/portal_token.*does not exist/i.test(error.message)) {
        return res.status(503).json({
          success: false,
          error:
            "Partner portals are not set up on this server yet. Run supabase-migration-partner-portal.sql.",
        });
      }

      return res.status(500).json({ success: false, error: "Could not open this link." });
    }

    // 404 rather than 401: a revoked link should look indistinguishable from one
    // that never existed, so a stale link cannot be used to probe for partners.
    if (!data) {
      return res.status(404).json({ success: false, error: "This link is no longer valid." });
    }
    if (!data.is_active) {
      return res.status(403).json({
        success: false,
        error: "This partner account is inactive. Please contact UniGo.",
      });
    }

    req.partner = data;
    next();
  } catch (err) {
    console.error("[partnerAuth] portal error:", err.message);
    return res.status(500).json({ success: false, error: "Could not open this link." });
  }
}

module.exports = {
  requirePartnerKey,
  requirePartnerSecret,
  requirePortalToken,
  rateLimit,
  clearPartnerCache,
  sha256,
};
