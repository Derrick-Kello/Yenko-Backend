const path = require("path");
const { createClient } = require("@supabase/supabase-js");

// Ensure .env is loaded even if this module is required before index.js runs dotenv
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const supabaseUrl = (
  process.env.SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  ""
).trim();

const supabaseKey = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  ""
).trim();

if (!supabaseUrl || !supabaseKey) {
  const msg =
    "Supabase config missing in backend/.env. Set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY, " +
    "or for local dev you can reuse VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY (same names as the frontend .env).";
  console.error("[supabase]", msg);
  throw new Error(msg);
}

const supabase = createClient(supabaseUrl, supabaseKey);

module.exports = { supabase };
