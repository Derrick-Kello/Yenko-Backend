/**
 * Offline harness for the partner booking flow.
 * Stubs Supabase + Hubtel so the group_ref / commission / seat-flip logic can be
 * exercised without touching the real project.
 */
const path = require("path");
const Module = require("module");

const BACKEND = path.join(__dirname, "..");

// ─── Fake DB ──────────────────────────────────────────────────────────────────
const db = {
  buses: [
    {
      id: "bus-1",
      name: "Yutong 01",
      type: "VIP",
      route: { from: "KNUST-Gaza/Wilkado", to: "Accra Circle", pickup_points: ["KNUST-Gaza"] },
      departure_time: "06:30",
      pickup_date: "2026-09-12",
      pickup_time: "06:00",
      price: 45,
      total_seats: 6,
      booking_open: true,
      seats: [
        { id: "s1", number: 1, status: "available" },
        { id: "s2", number: 2, status: "available" },
        { id: "s3", number: 3, status: "booked", bookedBy: "Someone Else" },
        { id: "s4", number: 4, status: "available" },
        { id: "s5", number: 5, status: "available" },
        { id: "s6", number: 6, status: "available" },
      ],
    },
  ],
  bookings: [],
  partners: [
    {
      id: "p-1",
      slug: "hostelhubb",
      name: "HostelHubb",
      publishable_key: "pk_live_test",
      commission_type: "percentage",
      commission_value: 10,
      is_active: true,
    },
  ],
  promo_codes: [],
  seat_holds: [],
  booking_events: [],
};

const clone = (v) => JSON.parse(JSON.stringify(v));

function makeQuery(table, mode, payload) {
  const filters = [];
  let orderKey = null;

  const run = () => {
    let rows = db[table] ? clone(db[table]) : [];
    for (const f of filters) {
      if (f.op === "eq") rows = rows.filter((r) => String(r[f.col]) === String(f.val));
      if (f.op === "in") rows = rows.filter((r) => f.val.map(String).includes(String(r[f.col])));
      if (f.op === "gte") rows = rows.filter((r) => String(r[f.col]) >= String(f.val));
      if (f.op === "lte") rows = rows.filter((r) => String(r[f.col]) <= String(f.val));
      if (f.op === "gt") rows = rows.filter((r) => String(r[f.col]) > String(f.val));
      if (f.op === "lt") rows = rows.filter((r) => String(r[f.col]) < String(f.val));
    }
    if (orderKey) rows.sort((a, b) => (a[orderKey] > b[orderKey] ? 1 : -1));
    return rows;
  };

  const applyWrite = () => {
    if (mode === "insert") {
      // Mirrors the partial UNIQUE INDEX `seat_holds_one_active_per_seat`:
      // only one ACTIVE hold may exist per (bus_id, seat_id).
      if (table === "seat_holds") {
        for (const row of payload) {
          const clash = db.seat_holds.find(
            (h) => h.status === "active" && h.bus_id === row.bus_id && h.seat_id === row.seat_id
          );
          if (clash) {
            const err = new Error("duplicate key value violates unique constraint");
            err.code = "23505";
            throw err;
          }
        }
      }
      db[table].push(...clone(payload));
      return clone(payload);
    }
    if (mode === "update") {
      const matches = run();
      const ids = new Set(matches.map((r) => r.id));
      db[table] = db[table].map((r) => (ids.has(r.id) ? { ...r, ...clone(payload) } : r));
      return db[table].filter((r) => ids.has(r.id));
    }
    if (mode === "delete") {
      const matches = run();
      const ids = new Set(matches.map((r) => r.id));
      db[table] = db[table].filter((r) => !ids.has(r.id));
      return matches;
    }
    return run();
  };

  const builder = {
    eq(col, val) { filters.push({ op: "eq", col, val }); return builder; },
    in(col, val) { filters.push({ op: "in", col, val }); return builder; },
    gte(col, val) { filters.push({ op: "gte", col, val }); return builder; },
    lte(col, val) { filters.push({ op: "lte", col, val }); return builder; },
    gt(col, val) { filters.push({ op: "gt", col, val }); return builder; },
    lt(col, val) { filters.push({ op: "lt", col, val }); return builder; },
    order(col) { orderKey = col; return builder; },
    select() { return builder; },
    single() {
      const rows = mode === "select" ? run() : applyWrite();
      return Promise.resolve(
        rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { message: "not one row" } }
      );
    },
    maybeSingle() {
      const rows = mode === "select" ? run() : applyWrite();
      return Promise.resolve({ data: rows[0] || null, error: null });
    },
    then(resolve, reject) {
      try {
        const rows = mode === "select" ? run() : applyWrite();
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      } catch (e) {
        // Supabase reports constraint violations as { error }, not a throw.
        return Promise.resolve({ data: null, error: { message: e.message, code: e.code } }).then(
          resolve,
          reject
        );
      }
    },
  };
  return builder;
}

const fakeSupabase = {
  from(table) {
    return {
      select: () => makeQuery(table, "select"),
      insert: (payload) => makeQuery(table, "insert", Array.isArray(payload) ? payload : [payload]),
      update: (payload) => makeQuery(table, "update", payload),
      upsert: (payload) => makeQuery(table, "insert", Array.isArray(payload) ? payload : [payload]),
      delete: () => makeQuery(table, "delete"),
    };
  },
};

// ─── Inject stubs before the controllers load ─────────────────────────────────
const origResolve = Module._resolveFilename;
const supabasePath = path.join(BACKEND, "utils", "supabase.js");
require.cache[supabasePath] = { id: supabasePath, filename: supabasePath, loaded: true, exports: { supabase: fakeSupabase } };

// Hubtel + email must not make network calls.
const axiosPath = require.resolve("axios", { paths: [BACKEND] });
require.cache[axiosPath] = {
  id: axiosPath, filename: axiosPath, loaded: true,
  exports: {
    post: async () => ({ data: { status: "Success", data: { checkoutUrl: "https://checkout.hubtel.test/abc", checkoutDirectUrl: "https://checkout.hubtel.test/abc/direct", checkoutId: "co_1", clientReference: "x" } } }),
    get: async () => ({ data: {} }),
  },
};
const mailPath = path.join(BACKEND, "utils", "sendBookingConfirmation.js");
let emailsSent = [];
require.cache[mailPath] = {
  id: mailPath, filename: mailPath, loaded: true,
  exports: { sendBookingConfirmationEmail: async (to, subject, booking) => { emailsSent.push({ to, booking }); } },
};

process.env.FRONTEND_URL = "https://unigo.test";
process.env.HUBTEL_AUTH = "Basic test";
process.env.HUBTEL_MERCHANT_ACCOUNT_NUMBER = "2038533";

const partner = require(path.join(BACKEND, "controllers", "partnerController.js"));
const payment = require(path.join(BACKEND, "controllers", "paymentController.js"));
Module._resolveFilename = origResolve;

// ─── Tiny express-response double ─────────────────────────────────────────────
function mockRes() {
  const res = { statusCode: null, body: null, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.end = (b) => { res.body = b; return res; };
  res.sendStatus = (c) => { res.statusCode = c; return res; };
  res.get = () => undefined;
  return res;
}
const req = (overrides = {}) => ({
  partner: db.partners[0], params: {}, query: {}, body: {},
  protocol: "https", ip: "1.2.3.4",
  get: (h) => (h === "host" ? "api.unigo.test" : undefined),
  ...overrides,
});

// ─── Assertions ───────────────────────────────────────────────────────────────
let failures = 0;
function check(label, condition, detail) {
  if (condition) { console.log(`  PASS  ${label}`); }
  else { failures += 1; console.log(`  FAIL  ${label}${detail ? ` → ${detail}` : ""}`); }
}

/**
 * `[].every()` is true, so "every row is X" against an empty result reports PASS
 * when nothing was written at all. Require rows explicitly.
 */
function checkAll(label, rows, predicate, detail) {
  const list = Array.isArray(rows) ? rows : [];
  check(label, list.length > 0 && list.every(predicate), detail ?? `${list.length} rows`);
}

(async () => {
  console.log("\n── trips & seats ──");
  let res = mockRes();
  await partner.listTrips(req({ query: {} }), res);
  check("lists open trips", res.body.data.length === 1, JSON.stringify(res.body));
  // Derived from the fixture so adding seats later cannot silently break this.
  const freeSeats = db.buses[0].seats.filter((s) => s.status !== "booked").length;
  check(`reports ${freeSeats} seats available`, res.body.data[0].seatsAvailable === freeSeats, String(res.body.data[0].seatsAvailable));
  check("never exposes raw seats", !("seats" in res.body.data[0]));

  res = mockRes();
  await partner.listTrips(req({ query: { from: "KNUST-Gaza" } }), res);
  check("matches a retired endpoint label", res.body.data.length === 1, JSON.stringify(res.body.data));

  res = mockRes();
  await partner.getTripSeats(req({ params: { busId: "bus-1" } }), res);
  check("seat map strips bookedBy", res.body.data.seats.every((s) => !("bookedBy" in s)));

  console.log("\n── create booking (2 seats) ──");
  res = mockRes();
  await partner.createBooking(req({ body: {
    busId: "bus-1", seatIds: ["s1", "s2"],
    passenger: { name: "Ama Boateng", email: "ama@example.com", phone: "0244000000" },
    partnerUserId: "firebase-uid-1",
  } }), res);
  check("returns 201", res.statusCode === 201, JSON.stringify(res.body));
  const groupRef = res.body.data.groupRef;
  const pricing = res.body.data.pricing;
  check("subtotal 90", pricing.subtotal === 90, String(pricing.subtotal));
  check("fee 1.76 (1.95%)", pricing.fee === 1.76, String(pricing.fee));
  check("total 91.76", pricing.total === 91.76, String(pricing.total));

  const rows = db.bookings.filter((b) => b.group_ref === groupRef);
  check("2 rows created", rows.length === 2, String(rows.length));
  check("rows share group_ref", new Set(rows.map((r) => r.group_ref)).size === 1);
  check("rows labelled hostelhubb", rows.every((r) => r.source === "hostelhubb"));
  check("rows carry partner_id", rows.every((r) => r.partner_id === "p-1"));
  check("rows carry partner_user_id", rows.every((r) => r.partner_user_id === "firebase-uid-1"));
  check("rows pending", rows.every((r) => r.status === "pending"));
  const summed = Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100;
  check("row amounts sum to total exactly", summed === 91.76, String(summed));

  console.log("\n── seats are HELD, not booked, before payment ──");
  const busNow = db.buses[0];
  check("s1 not yet booked on the bus", busNow.seats.find((s) => s.id === "s1").status === "available");
  const activeHolds = db.seat_holds.filter((h) => h.status === "active" && h.reference === groupRef);
  check("2 active holds taken", activeHolds.length === 2, String(activeHolds.length));
  check("holds tagged with the channel", activeHolds.every((h) => h.channel === "hostelhubb"));
  check("holds have an expiry", activeHolds.every((h) => h.expires_at));

  console.log("\n── SEAT SYNC: the UniGo site cannot take a held seat ──");
  let webRes = mockRes();
  await payment.initiatePayment(
    req({
      body: {
        clientReference: "NGT_RACE",
        totalAmount: 45.88,
        bookingData: {
          from: "KNUST-Gaza/Wilkado", to: "Accra Circle",
          bus: { id: "bus-1", price: 45, departureTime: "06:30" },
          seat: { id: "s1", number: 1 },
          passengerDetails: { name: "Kofi", email: "k@e.com", phone: "0200000000" },
        },
      },
    }),
    webRes
  );
  check("web checkout on a held seat → 409", webRes.statusCode === 409, JSON.stringify(webRes.body));
  check("no booking row created for the loser",
    !db.bookings.some((b) => b.id === "NGT_RACE"),
    "row was created");

  console.log("\n── SEAT SYNC: HostelHubb cannot take a seat the site is holding ──");
  webRes = mockRes();
  await payment.initiatePayment(
    req({
      body: {
        clientReference: "NGT_WEB1",
        totalAmount: 45.88,
        bookingData: {
          from: "KNUST-Gaza/Wilkado", to: "Accra Circle",
          bus: { id: "bus-1", price: 45, departureTime: "06:30" },
          seat: { id: "s4", number: 4 },
          passengerDetails: { name: "Kofi", email: "k@e.com", phone: "0200000000" },
        },
      },
    }),
    webRes
  );
  check("web checkout on a free seat succeeds", webRes.statusCode === 200, JSON.stringify(webRes.body));
  check("web hold recorded as channel unigo",
    db.seat_holds.some((h) => h.reference === "NGT_WEB1" && h.status === "active" && h.channel === "unigo"));

  res = mockRes();
  await partner.createBooking(req({ body: {
    busId: "bus-1", seatIds: ["s4"], passenger: { name: "Ama", phone: "0244000000" },
  } }), res);
  check("partner booking on a site-held seat → 409", res.statusCode === 409, JSON.stringify(res.body));

  console.log("\n── held seats are hidden from the seat map ──");
  res = mockRes();
  await partner.getTripSeats(req({ params: { busId: "bus-1" } }), res);
  const seatStates = Object.fromEntries(res.body.data.seats.map((s) => [s.id, s.status]));
  check("s1 shows as held", seatStates.s1 === "held", JSON.stringify(seatStates));
  check("s4 shows as held (site checkout)", seatStates.s4 === "held", JSON.stringify(seatStates));
  check("s3 still shows as booked", seatStates.s3 === "booked");
  const expectedFree = res.body.data.seats.filter((x) => x.status === "available").length;
  check("seatsAvailable excludes booked and held seats",
    res.body.data.trip.seatsAvailable === expectedFree,
    `trip says ${res.body.data.trip.seatsAvailable}, seat map says ${expectedFree}`);

  console.log("\n── check-seat respects holds ──");
  const busCtrl = require(path.join(BACKEND, "controllers", "busController.js"));
  let seatRes = mockRes();
  await busCtrl.checkSeatAvailability({ body: { busId: "bus-1", seatId: "s1" } }, seatRes);
  check("check-seat rejects a held seat", seatRes.statusCode === 409, JSON.stringify(seatRes.body));

  seatRes = mockRes();
  await busCtrl.checkSeatAvailability(
    { body: { busId: "bus-1", seatId: "s1", reference: groupRef } },
    seatRes
  );
  check("check-seat allows the holder's own re-check", seatRes.statusCode === 200, JSON.stringify(seatRes.body));

  console.log("\n── expired holds free the seat again ──");
  db.seat_holds
    .filter((h) => h.reference === "NGT_WEB1")
    .forEach((h) => { h.expires_at = new Date(Date.now() - 60000).toISOString(); });
  res = mockRes();
  await partner.createBooking(req({ body: {
    busId: "bus-1", seatIds: ["s4"], passenger: { name: "Ama", phone: "0244000000" },
  } }), res);
  check("expired hold releases the seat", res.statusCode === 201, JSON.stringify(res.body));
  const reclaimedRef = res.body?.data?.groupRef;
  await partner.cancelBooking(req({ params: { groupRef: reclaimedRef } }), mockRes());

  console.log("\n── cancelling frees the seat immediately ──");
  check("cancel released the hold",
    !db.seat_holds.some((h) => h.reference === reclaimedRef && h.status === "active"));
  check("cancel marked the row failed",
    db.bookings.filter((b) => b.group_ref === reclaimedRef).every((b) => b.status === "failed"));

  console.log("\n── booking a taken seat ──");
  res = mockRes();
  await partner.createBooking(req({ body: {
    busId: "bus-1", seatIds: ["s3"], passenger: { name: "X", phone: "0200000000" },
  } }), res);
  check("409 on taken seat", res.statusCode === 409, JSON.stringify(res.body));

  console.log("\n── start payment ──");
  res = mockRes();
  await partner.startPayment(req({ params: { groupRef } }), res);
  check("returns checkout url", res.body?.data?.checkoutUrl === "https://checkout.hubtel.test/abc", JSON.stringify(res.body));
  check("returnUrl is the bridge page",
    res.body.data.returnUrl === `https://unigo.test/pay/return?ref=${encodeURIComponent(groupRef)}&channel=hostelhubb`,
    res.body.data.returnUrl);

  console.log("\n── hubtel callback marks the whole group paid ──");
  emailsSent = [];
  let cbRes = mockRes();
  await payment.handleCallback({
    body: { ResponseCode: "0000", Data: { ClientReference: groupRef, Status: "Success", Amount: 91.76 } },
    get: () => "application/json",
  }, cbRes);

  const paid = db.bookings.filter((b) => b.group_ref === groupRef);
  check("both rows success", paid.every((r) => r.status === "success"), JSON.stringify(paid.map((r) => r.status)));
  check("both rows have paid_at", paid.every((r) => r.paid_at));
  check("commission 10% written on each", paid.every((r) => r.partner_commission === Math.round(r.amount * 10) / 100),
    JSON.stringify(paid.map((r) => [r.amount, r.partner_commission])));
  check("commission_status unpaid", paid.every((r) => r.commission_status === "unpaid"));
  const totalCommission = Math.round(paid.reduce((s, r) => s + r.partner_commission, 0) * 100) / 100;
  check("total commission ≈ 9.18", totalCommission === 9.18, String(totalCommission));

  const busAfter = db.buses[0];
  check("s1 now booked", busAfter.seats.find((s) => s.id === "s1").status === "booked");
  check("s2 now booked", busAfter.seats.find((s) => s.id === "s2").status === "booked");
  check("s4 untouched", busAfter.seats.find((s) => s.id === "s4").status === "available");
  check("holds consumed once paid",
    db.seat_holds.filter((h) => h.reference === groupRef).every((h) => h.status === "consumed"),
    JSON.stringify(db.seat_holds.filter((h) => h.reference === groupRef).map((h) => h.status)));
  check("exactly ONE email for the group", emailsSent.length === 1, String(emailsSent.length));
  check("email lists both seats", emailsSent[0]?.booking.seatId === "1, 2", emailsSent[0]?.booking.seatId);
  check("email uses partner ref", String(emailsSent[0]?.booking.reference).startsWith("HO-"), emailsSent[0]?.booking.reference);
  check("email carries channel name", emailsSent[0]?.booking.channelName === "HostelHubb");

  console.log("\n── callback replay is idempotent ──");
  emailsSent = [];
  cbRes = mockRes();
  await payment.handleCallback({
    body: { ResponseCode: "0000", Data: { ClientReference: groupRef, Status: "Success", Amount: 91.76 } },
    get: () => "application/json",
  }, cbRes);
  check("replay sends no second email", emailsSent.length === 0, String(emailsSent.length));
  check("replay returns 200", cbRes.statusCode === 200);

  console.log("\n── UniGo single-seat booking still behaves as before ──");
  db.bookings.push({
    id: "NGT_999", reference: "NGT_999", source: "unigo", partner_id: null, group_ref: null,
    bus_id: "bus-1", seat_id: "s4", seat_number: 4, name: "Kofi", email: "k@e.com", phone: "0200",
    from_location: "KNUST-Gaza/Wilkado", to_location: "Accra Circle", departure_time: "06:30",
    amount: 45.88, status: "pending",
  });
  emailsSent = [];
  cbRes = mockRes();
  await payment.handleCallback({
    body: { ResponseCode: "0000", Data: { ClientReference: "NGT_999", Status: "Success", Amount: 45.88 } },
    get: () => "application/json",
  }, cbRes);
  const web = db.bookings.find((b) => b.id === "NGT_999");
  check("web booking paid", web.status === "success");
  check("web booking has NO commission", web.partner_commission === undefined || web.partner_commission === null,
    String(web.partner_commission));
  check("web seat booked", db.buses[0].seats.find((s) => s.id === "s4").status === "booked");
  check("web email uses its own reference", emailsSent[0]?.booking.reference === "NGT_999", emailsSent[0]?.booking.reference);
  check("web email seat label is the seat number", emailsSent[0]?.booking.seatId === "4", emailsSent[0]?.booking.seatId);

  console.log("\n── failed callback ──");
  db.bookings.push(
    { id: "F_S1", group_ref: "F", partner_id: "p-1", source: "hostelhubb", status: "pending", bus_id: "bus-1", seat_id: "s9", amount: 10 },
    { id: "F_S2", group_ref: "F", partner_id: "p-1", source: "hostelhubb", status: "pending", bus_id: "bus-1", seat_id: "s10", amount: 10 }
  );
  cbRes = mockRes();
  await payment.handleCallback({
    body: { ResponseCode: "0001", Data: { ClientReference: "F", Status: "failed" } },
    get: () => "application/json",
  }, cbRes);
  check("both group rows marked failed",
    db.bookings.filter((b) => b.group_ref === "F").every((b) => b.status === "failed"),
    JSON.stringify(db.bookings.filter((b) => b.group_ref === "F").map((b) => b.status)));

  console.log("\n── partner scoping ──");
  res = mockRes();
  await partner.getBooking(req({ partner: { ...db.partners[0], id: "p-OTHER" }, params: { groupRef } }), res);
  check("other partner gets 404", res.statusCode === 404, JSON.stringify(res.body));

  console.log("\n── ticket pdf ──");
  res = mockRes();
  await partner.getTicketPdf(req({ params: { groupRef } }), res);
  check("pdf served", Buffer.isBuffer(res.body) && res.body.length > 1000, String(res.body && res.body.length));
  check("pdf content-type", res.headers["Content-Type"] === "application/pdf");

  res = mockRes();
  await partner.getTicketPdf(req({ params: { groupRef: "F" } }), res);
  check("409 for unpaid ticket", res.statusCode === 409, JSON.stringify(res.body));

  console.log("\n── earnings ──");
  res = mockRes();
  await partner.getEarnings(req({ query: {} }), res);
  check("earnings counts 1 order", res.body.data.bookings === 1, JSON.stringify(res.body.data));
  check("earnings commission 9.18", res.body.data.commission === 9.18, String(res.body.data.commission));
  check("all owed is unpaid", res.body.data.commissionByStatus.unpaid === 9.18, JSON.stringify(res.body.data.commissionByStatus));

  console.log("\n── unpaid checkout expires, and can be resumed ──");
  const { expirePendingBookings, purgeExpiredBookings } = require(path.join(BACKEND, "utils", "expirePendingBookings.js"));

  res = mockRes();
  await partner.createBooking(req({ body: {
    busId: "bus-1", seatIds: ["s5"], passenger: { name: "Abandoner", phone: "0244111111" },
  } }), res);
  const abandonedRef = res.body?.data?.groupRef;
  check("pending booking created", res.statusCode === 201, JSON.stringify(res.body));
  check("expiry deadline returned to the app", !!res.body?.data?.holdExpiresAt);

  // Not yet due — the sweep must leave a live checkout alone.
  await expirePendingBookings({ force: true });
  check("a fresh checkout is NOT expired",
    db.bookings.filter((b) => b.group_ref === abandonedRef).every((b) => b.status === "pending"));

  // Age it past the TTL.
  const longAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  db.bookings.filter((b) => b.group_ref === abandonedRef).forEach((b) => { b.created_at = longAgo; });

  await expirePendingBookings({ force: true });
  checkAll("timed-out checkout marked expired",
    db.bookings.filter((b) => b.group_ref === abandonedRef), (b) => b.status === "expired",
    JSON.stringify(db.bookings.filter((b) => b.group_ref === abandonedRef).map((b) => b.status)));
  check("its seat hold was released",
    !db.seat_holds.some((h) => h.reference === abandonedRef && h.status === "active"));
  check("expiry logged",
    db.booking_events.some((e) => e.reference === abandonedRef && e.type === "booking.expired"));

  console.log("\n── the row is NOT deleted, so a late payment still resolves ──");
  check("booking row still present",
    db.bookings.some((b) => b.group_ref === abandonedRef), "row was deleted");

  res = mockRes();
  await partner.listBookings(req({ query: { partnerUserId: "smoke-none" } }), res);
  check("expired checkouts hidden from the user's trips",
    !(res.body?.data || []).some((b) => b.groupRef === abandonedRef));

  console.log("\n── resume payment on an expired checkout ──");
  res = mockRes();
  await partner.startPayment(req({ params: { groupRef: abandonedRef } }), res);
  check("resume returns a checkout url", res.status === 200 || res.statusCode === 200,
    JSON.stringify(res.body));
  checkAll("booking revived to pending",
    db.bookings.filter((b) => b.group_ref === abandonedRef), (b) => b.status === "pending",
    JSON.stringify(db.bookings.filter((b) => b.group_ref === abandonedRef).map((b) => b.status)));
  check("hold re-acquired",
    db.seat_holds.some((h) => h.reference === abandonedRef && h.status === "active"));
  check("resume logged",
    db.booking_events.some((e) => e.reference === abandonedRef && e.type === "booking.resumed"));
  check("clock restarted (not still expired)",
    new Date(db.bookings.find((b) => b.group_ref === abandonedRef).created_at).getTime() > Date.now() - 60000);

  console.log("\n── resume fails cleanly when the seat is gone ──");
  db.bookings.filter((b) => b.group_ref === abandonedRef).forEach((b) => { b.status = "expired"; });
  await require(path.join(BACKEND, "utils", "seatHolds.js")).releaseSeatHolds(abandonedRef, { reason: "test" });
  db.buses[0].seats.find((s) => s.id === "s5").status = "booked";
  res = mockRes();
  await partner.startPayment(req({ params: { groupRef: abandonedRef } }), res);
  check("409 when the seat was resold", res.statusCode === 409, JSON.stringify(res.body));

  console.log("\n── purge only removes long-expired rows ──");
  const before = db.bookings.length;
  await purgeExpiredBookings({ olderThanDays: 7 });
  check("recently-expired rows survive the purge", db.bookings.length === before, `${before} -> ${db.bookings.length}`);
  db.bookings.filter((b) => b.group_ref === abandonedRef)
    .forEach((b) => { b.created_at = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString(); });
  await purgeExpiredBookings({ olderThanDays: 7 });
  check("month-old expired rows are purged",
    !db.bookings.some((b) => b.group_ref === abandonedRef));

  console.log("\n── activity log ──");
  const events = db.booking_events.filter((e) => e.reference === groupRef);
  const types = events.map((e) => e.type);
  check("logged booking.created", types.includes("booking.created"), JSON.stringify(types));
  check("logged seats.held", types.includes("seats.held"), JSON.stringify(types));
  check("logged payment.started", types.includes("payment.started"), JSON.stringify(types));
  check("logged booking.paid", types.includes("booking.paid"), JSON.stringify(types));
  check("events carry the channel", events.every((e) => e.channel === "hostelhubb"),
    JSON.stringify(events.map((e) => e.channel)));

  const webEvents = db.booking_events.filter((e) => e.reference === "NGT_WEB1");
  check("site activity logged too", webEvents.some((e) => e.type === "booking.created"),
    JSON.stringify(webEvents.map((e) => e.type)));
  check("site events tagged unigo", webEvents.every((e) => e.channel === "unigo"));

  const conflictEvents = db.booking_events.filter((e) => e.type === "seat.conflict");
  check("seat conflicts are recorded", conflictEvents.length > 0, String(conflictEvents.length));

  console.log(failures === 0 ? "\nALL CHECKS PASSED\n" : `\n${failures} CHECK(S) FAILED\n`);
  process.exit(failures === 0 ? 0 : 1);
})();
