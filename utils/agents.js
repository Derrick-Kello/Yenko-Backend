/**
 * UniGo sales agents: people who share a referral code and earn commission.
 * Table + columns: supabase-migration-agent-referrals.sql.
 */
const { supabase } = require("./supabase");

/** Codes arrive as free text from a share link or the checkout form. */
function cleanReferralCode(raw) {
  const code = raw == null ? "" : String(raw).trim().toUpperCase();
  return /^[A-Z0-9_-]{2,32}$/.test(code) ? code : null;
}

/**
 * The active agent behind a code, or null. Never throws: a missing table or a
 * Supabase hiccup must not block a passenger's payment.
 */
async function findActiveAgent(rawCode) {
  const code = cleanReferralCode(rawCode);
  if (!code) return null;
  try {
    const { data, error } = await supabase
      .from("agents")
      .select("id, code, name, commission_type, commission_value, is_active")
      .eq("code", code)
      .maybeSingle();
    if (error) {
      console.warn("Agent lookup failed (referral not recorded):", error.message);
      return null;
    }
    return data?.is_active ? data : null;
  } catch (err) {
    console.warn("Agent lookup threw (referral not recorded):", err.message);
    return null;
  }
}

async function loadAgentById(agentId) {
  if (!agentId) return null;
  try {
    const { data } = await supabase
      .from("agents")
      .select("id, code, name, commission_type, commission_value")
      .eq("id", agentId)
      .maybeSingle();
    return data || null;
  } catch {
    return null;
  }
}

/** GET /api/agents/:code — lets checkout confirm a code. Only the public name leaves the server. */
async function lookupAgentHandler(req, res) {
  const agent = await findActiveAgent(req.params.code);
  if (!agent) {
    return res.status(404).json({ success: false, error: "We don't recognise that agent code." });
  }
  return res.status(200).json({ success: true, agent: { code: agent.code, name: agent.name } });
}

module.exports = { cleanReferralCode, findActiveAgent, loadAgentById, lookupAgentHandler };
