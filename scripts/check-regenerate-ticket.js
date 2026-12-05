/**
 * Offline check for POST /api/payment/ticket/:reference/regenerate.
 * Stubs Supabase, Hubtel (axios) and the PDF builder; touches no real service.
 * Run: node scripts/check-regenerate-ticket.js
 */
const assert = require("assert");
const path = require("path");

const rows = [];
const events = [];
function query(table) {
  const filters = [];
  let patch = null;
  const q = {
    select: () => q, order: () => q, limit: () => q,
    eq: (k, v) => (filters.push((r) => r[k] === v), q),
    in: (k, vs) => (filters.push((r) => vs.includes(r[k])), q),
    gte: () => q,
    update: (p) => ((patch = p), q),
    insert: (r) => (table === "booking_events" && events.push(r), Promise.resolve({ error: null })),
    maybeSingle: () => Promise.resolve({ data: run()[0] || null, error: null }),
    single: () => Promise.resolve({ data: run()[0] || null, error: null }),
    then: (ok, bad) => Promise.resolve({ data: run(), error: null }).then(ok, bad),
  };
  function run() {
    const list = (table === "bookings" ? rows : []).filter((r) => filters.every((f) => f(r)));
    if (patch) list.forEach((r) => Object.assign(r, patch));
    return list;
  }
  return q;
}
const fakeSupabase = {
  from: query,
  auth: { getUser: async (t) => (t === "good" ? { data: { user: { email: "owner@x" } }, error: null } : { data: null, error: { message: "bad" } }) },
};
const stub = (rel, exports) => {
  const id = require.resolve(path.join(__dirname, "..", rel));
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
stub("utils/supabase.js", { supabase: fakeSupabase });
stub("utils/ticketPdf.js", { buildTicketPdf: async () => Buffer.from("%PDF"), ticketFromBookingRows: () => ({}) });
let hubtelSaysPaid = false;
require.cache[require.resolve("axios")] = {
  exports: { get: async () => ({ data: { data: { status: hubtelSaysPaid ? "Paid" : "Unpaid", clientReference: "B1", amount: 100 } } }), post: async () => ({}) },
};
process.env.HUBTEL_AUTH = "Basic x";
process.env.HUBTEL_MERCHANT_ACCOUNT_NUMBER = "1";

const { regenerateTicket } = require("../controllers/paymentController");

function call(ref, token) {
  return new Promise((resolve) => {
    const res = {
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.code = c; return this; },
      json(b) { resolve({ code: this.code, body: b, headers: this.headers }); },
      end(b) { resolve({ code: this.code, body: b, headers: this.headers }); },
    };
    regenerateTicket({ params: { reference: ref }, headers: token ? { authorization: `Bearer ${token}` } : {} }, res);
  });
}

(async () => {
  rows.push({ id: "B1", status: "pending", amount: 100, seat_id: null, bus_id: null, ticket_regenerations: 0 });

  assert.equal((await call("B1")).code, 401, "no token");
  assert.equal((await call("B1", "bad")).code, 401, "bad token");
  assert.equal((await call("NOPE", "good")).code, 404, "unknown booking");
  assert.equal((await call("B1", "good")).code, 409, "unpaid at Hubtel");

  hubtelSaysPaid = true; // a paid booking whose callback never arrived is confirmed on the spot
  const first = await call("B1", "good");
  assert.equal(first.code, 200, "first regeneration");
  assert.equal(rows[0].status, "success");
  assert.equal(first.headers["X-Regenerations-Left"], "1");

  const second = await call("B1", "good");
  assert.equal(second.code, 200, "second regeneration");
  assert.equal(second.headers["X-Regenerations-Left"], "0");

  const third = await call("B1", "good");
  assert.equal(third.code, 429, "third is refused");
  assert.equal(rows[0].ticket_regenerations, 2);
  assert.ok(events.some((e) => e.type === "ticket.regenerated"));
  console.log("regenerate ticket checks pass");
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
