/**
 * Create (or rotate keys for) a partner channel.
 *
 *   node scripts/create-partner.js --slug hostelhubb --name "HostelHubb" --commission 10
 *   node scripts/create-partner.js --slug hostelhubb --rotate
 *
 * The secret key is printed ONCE and only its sha256 is stored, so copy it
 * straight into the partner's server env. The publishable key ships inside the
 * partner's app and can be read back from the DB at any time.
 */
const crypto = require("crypto");
const { supabase } = require("../utils/supabase");

function arg(name, fallback = undefined) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  if (next == null || next.startsWith("--")) return true; // bare flag
  return next;
}

const randomKey = (prefix, slug) =>
  `${prefix}_${slug.replace(/[^a-z0-9]/gi, "").slice(0, 8)}_${crypto.randomBytes(18).toString("hex")}`;

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

/**
 * `partners` holds API keys, so it has RLS enabled with no anon policy on
 * purpose — the anon key is public (it ships in the website bundle). Only the
 * service role can touch it, and that is also what the running backend needs to
 * authenticate partner requests.
 */
function explainRlsFailure(error) {
  const message = String(error?.message || "");
  const isRls = /row-level security|permission denied/i.test(message);
  if (!isRls) return false;

  console.error("");
  console.error("  Supabase rejected the write: row-level security on `partners`.");
  console.error("");
  console.error("  This backend is connected as the ANON role. `partners` stores API keys, so");
  console.error("  it deliberately has no anon policy — the anon key is public (it ships inside");
  console.error("  the website bundle), and anyone holding it could read every partner secret.");
  console.error("");
  console.error("  Fix: use the service role key. One line — the URL is already picked up");
  console.error("  from VITE_SUPABASE_URL.");
  console.error("");
  console.error("    1. Supabase dashboard → Project Settings → API Keys → `service_role`");
  console.error("    2. Append to backend/unigo-backend/.env:");
  console.error("");
  console.error("         SUPABASE_SERVICE_ROLE_KEY=<the service_role secret>");
  console.error("");
  console.error("    3. Re-run this command.");
  console.error("");
  console.error("  This is required for the partner API to work at all, not just for this");
  console.error("  script: authenticating a partner key reads `partners` on every request.");
  console.error("");
  return true;
}

async function main() {
  const slug = String(arg("slug", "") || "").trim().toLowerCase();
  if (!slug) {
    console.error("Missing --slug (e.g. --slug hostelhubb)");
    process.exit(1);
  }

  const rotate = arg("rotate", false) === true;
  const name = String(arg("name", slug));
  const commissionType = String(arg("commission-type", "percentage"));
  const commissionValue = Number(arg("commission", 0));
  const webhookUrl = arg("webhook-url", null);

  if (!["percentage", "fixed"].includes(commissionType)) {
    console.error("--commission-type must be 'percentage' or 'fixed'");
    process.exit(1);
  }
  if (!Number.isFinite(commissionValue) || commissionValue < 0) {
    console.error("--commission must be a non-negative number");
    process.exit(1);
  }

  const { data: existing, error: readErr } = await supabase
    .from("partners")
    .select("*")
    .eq("slug", slug)
    .maybeSingle();

  if (readErr) {
    if (!explainRlsFailure(readErr)) {
      console.error("Could not read partners table:", readErr.message);
      console.error("Did you run supabase-migration-partners.sql?");
    }
    process.exit(1);
  }

  const publishableKey = existing && !rotate ? existing.publishable_key : randomKey("pk_live", slug);
  const secretKey = existing && !rotate ? null : randomKey("sk_live", slug);

  const row = {
    slug,
    name,
    publishable_key: publishableKey,
    commission_type: commissionType,
    commission_value: commissionValue,
    is_active: true,
    updated_at: new Date().toISOString(),
  };
  if (secretKey) {
    row.secret_key_hash = sha256(secretKey);
    row.webhook_secret = crypto.randomBytes(24).toString("hex");
  }
  if (webhookUrl && webhookUrl !== true) row.webhook_url = webhookUrl;

  const query = existing
    ? supabase.from("partners").update(row).eq("slug", slug).select().single()
    : supabase.from("partners").insert(row).select().single();

  const { data, error } = await query;
  if (error) {
    if (!explainRlsFailure(error)) {
      console.error("Could not save partner:", error.message);
    }
    process.exit(1);
  }

  console.log("");
  console.log(existing ? (rotate ? "Rotated keys for partner:" : "Updated partner:") : "Created partner:");
  console.log("  id               ", data.id);
  console.log("  slug             ", data.slug);
  console.log("  name             ", data.name);
  console.log("  commission       ", `${data.commission_value}${data.commission_type === "percentage" ? "%" : " GHS"}`);
  console.log("  publishable key  ", data.publishable_key, "  → partner app (X-Partner-Key)");
  if (secretKey) {
    console.log("  secret key       ", secretKey, "  → partner SERVER only (X-Partner-Secret)");
    console.log("  webhook secret   ", data.webhook_secret);
    console.log("");
    console.log("  The secret key is shown once and cannot be recovered. Store it now.");
  }
  console.log("");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
