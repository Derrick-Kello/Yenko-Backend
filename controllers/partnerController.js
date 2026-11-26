/**
 * Partner API (/api/partner/v1) — lets an approved partner app (HostelHubb)
 * sell UniGo bus seats natively, while money settles to UniGo through the same
 * Hubtel merchant account and callback URL as the UniGo site.
 *
 * Booking model: UniGo's `bookings` table is one row per seat. A partner
 * checkout can cover several seats, so every row in one checkout shares a
 * `group_ref`, and that group_ref is the Hubtel clientReference. The existing
 * Hubtel callback resolves by id OR group_ref, so both channels share one
 * webhook.
 */
const axios = require("axios");
const fs = require("fs").promises;
const path = require("path");
const crypto = require("crypto");
const { supabase } = require("../utils/supabase");
const { getFrontendBase } = require("../utils/frontendUrl");
const { canonicalizeEndpoint, endpointsMatch } = require("../utils/routeEndpoints");
const { round2 } = require("../utils/partnerCommission");
const { buildTicketPdf, ticketFromBookingRows } = require("../utils/ticketPdf");
const {
  getHeldSeatIds,
  acquireSeatHolds,
  releaseSeatHolds,
  isSeatSellable,
} = require("../utils/seatHolds");
const { logBookingEvent, EVENT } = require("../utils/bookingEvents");
const { expirePendingBookings } = require("../utils/expirePendingBookings");
const { HOLD_TTL_MS, PENDING_TTL_MINUTES } = require("../utils/seatHolds");
const {
  getHubtelAuth,
  getHubtelMerchantAccountNumber,
  getHubtelInitiateUrl,
  formatHubtelErrorBody,
  interpretHubtelInitiateResponse,
  isHubtelCallbackUnreachableFromInternet,
  HUBTEL_401_TROUBLESHOOTING,
} = require("../utils/hubtelConfig");
const {
  maybeSyncPendingBusBookingWithHubtel,
  getPaymentCallbackUrl,
} = require("./paymentController");

/** Same processing fee the UniGo site charges (PaymentStep.jsx). */
const PAYMENT_FEE_RATE = 0.0195;

// ─── Helpers ──────────────────────────────────────────────────────────────────

const isBookedSeat = (seat) => String(seat?.status || "").toLowerCase() === "booked";

/** Short, unambiguous, human-readable — no 0/O/1/I. */
function randomCode(length) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  const bytes = crypto.randomBytes(length);
  for (let i = 0; i < length; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

/**
 * Public shape of a bus. Never leaks the raw `seats` array or who booked what.
 * `heldSeatIds` (seats mid-checkout on any channel) count as unavailable.
 */
function publicTrip(bus, heldSeatIds = new Set()) {
  const seats = Array.isArray(bus.seats) ? bus.seats : [];
  return {
    id: bus.id,
    name: bus.name,
    type: bus.type,
    from: canonicalizeEndpoint(bus.route?.from),
    to: canonicalizeEndpoint(bus.route?.to),
    pickupPoints: Array.isArray(bus.route?.pickup_points)
      ? bus.route.pickup_points.map(canonicalizeEndpoint)
      : [],
    departureTime: bus.departure_time || "",
    pickupDate: bus.pickup_date || "",
    pickupTime: bus.pickup_time || "",
    price: Number(bus.price) || 0,
    totalSeats: bus.total_seats ?? seats.length,
    seatsAvailable: seats.filter((s) => isSeatSellable(s, heldSeatIds)).length,
  };
}

/** Ticket-facing shape of a booking row. */
function publicBooking(row) {
  return {
    id: row.id,
    reference: row.reference,
    partnerRef: row.partner_ref,
    groupRef: row.group_ref,
    status: row.status,
    seatId: row.seat_id,
    seatNumber: row.seat_number,
    amount: Number(row.amount) || 0,
    from: canonicalizeEndpoint(row.from_location),
    to: canonicalizeEndpoint(row.to_location),
    departureTime: row.departure_time || "",
    busId: row.bus_id,
    passenger: { name: row.name, email: row.email, phone: row.phone },
    paidAt: row.paid_at,
    createdAt: row.created_at,
  };
}

/** Every row in a checkout, scoped to the calling partner. */
async function loadGroup(groupRef, partnerId) {
  const { data, error } = await supabase
    .from("bookings")
    .select("*")
    .eq("group_ref", groupRef)
    .eq("partner_id", partnerId)
    .order("seat_number", { ascending: true });

  if (error) {
    console.error("[partner] group lookup failed:", error.message);
    return { error: "Could not load booking." };
  }
  if (!data || data.length === 0) return { notFound: true };
  return { rows: data };
}

/** One status for the whole checkout. */
function groupStatus(rows) {
  const statuses = rows.map((r) => String(r.status || "").toLowerCase());
  if (statuses.every((s) => s === "success")) return "success";
  if (statuses.some((s) => s === "success")) return "partial";
  if (statuses.every((s) => s === "failed")) return "failed";
  if (statuses.every((s) => s === "expired")) return "expired";
  return "pending";
}

/**
 * When an unpaid checkout runs out. The app shows this as a live countdown, so
 * the deadline has to come from the server rather than being guessed on device.
 */
function expiresAt(rows) {
  const createdAt = rows[0]?.created_at;
  if (!createdAt) return null;
  return new Date(new Date(createdAt).getTime() + HOLD_TTL_MS).toISOString();
}

function groupPayload(rows) {
  const total = round2(rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0));
  const first = rows[0];
  const status = groupStatus(rows);
  return {
    groupRef: first.group_ref,
    partnerRef: first.partner_ref,
    status,
    createdAt: first.created_at,
    // Only meaningful while unpaid; null once paid so the app can't show a
    // countdown against a confirmed seat.
    expiresAt: status === "pending" ? expiresAt(rows) : null,
    holdMinutes: PENDING_TTL_MINUTES,
    total,
    seatCount: rows.length,
    seatNumbers: rows.map((r) => r.seat_number).filter((n) => n != null),
    from: canonicalizeEndpoint(first.from_location),
    to: canonicalizeEndpoint(first.to_location),
    departureTime: first.departure_time || "",
    busId: first.bus_id,
    passenger: { name: first.name, email: first.email, phone: first.phone },
    paidAt: first.paid_at,
    bookings: rows.map(publicBooking),
  };
}

// ─── GET /locations ───────────────────────────────────────────────────────────

const listLocations = async (_req, res) => {
  try {
    const { data: buses, error } = await supabase
      .from("buses")
      .select("route, booking_open")
      .eq("booking_open", true);

    if (error) throw error;

    const origins = new Set();
    const destinations = new Set();
    const pickupPoints = new Set();

    for (const bus of buses || []) {
      const from = canonicalizeEndpoint(bus.route?.from);
      const to = canonicalizeEndpoint(bus.route?.to);
      if (from) origins.add(from);
      if (to) destinations.add(to);
      for (const point of bus.route?.pickup_points || []) {
        const canonical = canonicalizeEndpoint(point);
        if (canonical) pickupPoints.add(canonical);
      }
    }

    const sorted = (set) => [...set].sort((a, b) => a.localeCompare(b));

    return res.status(200).json({
      success: true,
      data: {
        origins: sorted(origins),
        destinations: sorted(destinations),
        pickupPoints: sorted(pickupPoints),
        all: sorted(new Set([...origins, ...destinations])),
      },
    });
  } catch (error) {
    console.error("[partner] listLocations:", error.message);
    return res.status(500).json({ success: false, error: "Could not load locations." });
  }
};

// ─── GET /trips ───────────────────────────────────────────────────────────────

const listTrips = async (req, res) => {
  const { from, to, date } = req.query;

  try {
    const { data: buses, error } = await supabase
      .from("buses")
      .select("*")
      .eq("booking_open", true);

    if (error) throw error;

    // Free up seats from checkouts that timed out before reporting availability.
    await expirePendingBookings();

    // One holds read for the whole list rather than per bus.
    const heldByBus = new Map();
    await Promise.all(
      (buses || []).map(async (bus) => heldByBus.set(bus.id, await getHeldSeatIds(bus.id)))
    );

    let trips = (buses || []).map((bus) => publicTrip(bus, heldByBus.get(bus.id)));

    if (from) trips = trips.filter((t) => endpointsMatch(t.from, from));
    if (to) trips = trips.filter((t) => endpointsMatch(t.to, to));
    if (date) trips = trips.filter((t) => t.pickupDate === String(date));

    // Sold-out buses stay visible but are not bookable; the app greys them out.
    trips.sort((a, b) => String(a.pickupDate).localeCompare(String(b.pickupDate)));

    return res.status(200).json({ success: true, data: trips });
  } catch (error) {
    console.error("[partner] listTrips:", error.message);
    return res.status(500).json({ success: false, error: "Could not load trips." });
  }
};

// ─── GET /trips/:busId/seats ──────────────────────────────────────────────────

const getTripSeats = async (req, res) => {
  const { busId } = req.params;

  try {
    const { data: bus, error } = await supabase
      .from("buses")
      .select("*")
      .eq("id", busId)
      .maybeSingle();

    if (error) throw error;
    if (!bus) return res.status(404).json({ success: false, error: "Trip not found." });
    if (bus.booking_open === false) {
      return res.status(409).json({ success: false, error: "This trip is closed for booking." });
    }

    // A seat held by a checkout on any channel shows as unavailable, so two
    // people are never offered the same seat at the same time.
    const heldSeatIds = await getHeldSeatIds(bus.id);

    const seats = (Array.isArray(bus.seats) ? bus.seats : []).map((seat) => ({
      id: seat.id,
      number: seat.number,
      // `bookedBy` deliberately dropped — passenger names are not partner data.
      status: isBookedSeat(seat) ? "booked" : heldSeatIds.has(seat.id) ? "held" : "available",
    }));

    return res.status(200).json({
      success: true,
      data: { trip: publicTrip(bus, heldSeatIds), seats },
    });
  } catch (error) {
    console.error("[partner] getTripSeats:", error.message);
    return res.status(500).json({ success: false, error: "Could not load seats." });
  }
};

// ─── POST /bookings ───────────────────────────────────────────────────────────

const createBooking = async (req, res) => {
  const partner = req.partner;
  const { busId, seatIds, passenger, partnerUserId } = req.body || {};

  const seats = Array.isArray(seatIds) ? [...new Set(seatIds.filter(Boolean))] : [];
  if (!busId || seats.length === 0) {
    return res.status(400).json({ success: false, error: "busId and at least one seatId are required." });
  }
  if (seats.length > 10) {
    return res.status(400).json({ success: false, error: "A single booking may cover at most 10 seats." });
  }

  const name = String(passenger?.name || "").trim();
  const email = String(passenger?.email || "").trim();
  const phone = String(passenger?.phone || "").trim();
  if (!name || !phone) {
    return res.status(400).json({ success: false, error: "passenger.name and passenger.phone are required." });
  }

  try {
    const { data: bus, error: busErr } = await supabase
      .from("buses")
      .select("*")
      .eq("id", busId)
      .maybeSingle();

    if (busErr) throw busErr;
    if (!bus) return res.status(404).json({ success: false, error: "Trip not found." });
    if (bus.booking_open === false) {
      return res.status(409).json({ success: false, error: "This trip is closed for booking." });
    }

    const busSeats = Array.isArray(bus.seats) ? bus.seats : [];
    const heldSeatIds = await getHeldSeatIds(bus.id);
    const chosen = [];
    for (const seatId of seats) {
      const seat = busSeats.find((s) => String(s.id) === String(seatId));
      if (!seat) {
        return res.status(404).json({ success: false, error: `Seat ${seatId} not found on this trip.` });
      }
      if (isBookedSeat(seat)) {
        return res.status(409).json({
          success: false,
          error: `Seat ${seat.number ?? seatId} is no longer available.`,
          seatId,
        });
      }
      if (heldSeatIds.has(seat.id)) {
        return res.status(409).json({
          success: false,
          error: `Seat ${seat.number ?? seatId} is being booked by someone else right now. Please pick another.`,
          seatId,
        });
      }
      chosen.push(seat);
    }

    const unitPrice = Math.max(0, Number(bus.price)) || 0;
    const subtotal = round2(unitPrice * chosen.length);
    const fee = round2(subtotal * PAYMENT_FEE_RATE);
    const total = round2(subtotal + fee);

    // Split the total across rows in whole pesewas; the first row absorbs the
    // remainder so sum(rows.amount) === total exactly.
    const perSeat = Math.floor((total * 100) / chosen.length) / 100;
    const amounts = chosen.map(() => perSeat);
    amounts[0] = round2(perSeat + (total - round2(perSeat * chosen.length)));

    const groupRef = `${partner.slug.toUpperCase().slice(0, 4)}_${Date.now()}_${randomCode(4)}`;
    const partnerRef = `${partner.slug.slice(0, 2).toUpperCase()}-${randomCode(6)}`;
    const createdAt = new Date().toISOString();

    const rows = chosen.map((seat, index) => ({
      id: `${groupRef}_S${index + 1}`,
      reference: `${groupRef}_S${index + 1}`,
      group_ref: groupRef,
      partner_ref: partnerRef,
      partner_id: partner.id,
      partner_user_id: partnerUserId ? String(partnerUserId) : null,
      source: partner.slug,
      email,
      name,
      phone,
      from_location: bus.route?.from || "",
      to_location: bus.route?.to || "",
      bus_id: bus.id,
      seat_id: seat.id,
      seat_number: seat.number ?? null,
      departure_time: bus.departure_time || "",
      amount: amounts[index],
      status: "pending",
      payment_method: "hubtel",
      created_at: createdAt,
    }));

    // Claim the seats before writing the booking. The database decides the
    // winner, so a simultaneous checkout on the UniGo site cannot also get them.
    const hold = await acquireSeatHolds({
      busId: bus.id,
      seatIds: chosen.map((s) => s.id),
      reference: groupRef,
      channel: partner.slug,
    });

    if (!hold.ok) {
      const lost = chosen.find((s) => s.id === hold.conflictSeatId);
      return res.status(409).json({
        success: false,
        error: `Seat ${lost?.number ?? hold.conflictSeatId} was just taken. Please pick another.`,
        seatId: hold.conflictSeatId,
      });
    }

    const { error: insertErr } = await supabase.from("bookings").insert(rows);
    if (insertErr) {
      console.error("[partner] booking insert failed:", insertErr.message);
      await releaseSeatHolds(groupRef, { reason: "booking-insert-failed", channel: partner.slug });
      return res.status(500).json({
        success: false,
        error: "Could not save the booking.",
        detail: insertErr.message,
      });
    }

    await logBookingEvent({
      reference: groupRef,
      busId: bus.id,
      type: EVENT.BOOKING_CREATED,
      channel: partner.slug,
      actor: partner.slug,
      message: `${chosen.length} seat${chosen.length === 1 ? "" : "s"} reserved for ${name} (${partnerRef}).`,
      meta: {
        partnerRef,
        seatNumbers: chosen.map((s) => s.number),
        total,
        partnerUserId: partnerUserId || null,
      },
    });

    return res.status(201).json({
      success: true,
      data: {
        groupRef,
        partnerRef,
        status: "pending",
        holdExpiresAt: hold.expiresAt || null,
        trip: publicTrip(bus, new Set()),
        seatNumbers: chosen.map((s) => s.number),
        pricing: { unitPrice, seatCount: chosen.length, subtotal, fee, total, currency: "GHS" },
        passenger: { name, email, phone },
        bookings: rows.map(publicBooking),
      },
    });
  } catch (error) {
    console.error("[partner] createBooking:", error.message);
    return res.status(500).json({ success: false, error: "Could not create the booking." });
  }
};

// ─── POST /bookings/:groupRef/pay ─────────────────────────────────────────────

const startPayment = async (req, res) => {
  const partner = req.partner;
  const { groupRef } = req.params;

  try {
    const group = await loadGroup(groupRef, partner.id);
    if (group.error) return res.status(500).json({ success: false, error: group.error });
    if (group.notFound) return res.status(404).json({ success: false, error: "Booking not found." });

    const rows = group.rows;
    const status = groupStatus(rows);
    if (status === "success") {
      return res.status(409).json({ success: false, error: "This booking is already paid.", status });
    }

    // Resuming a checkout the customer abandoned or that timed out. The seats
    // were released, so this only works if nobody else has taken them — which
    // the hold acquisition below decides.
    const resuming = status === "expired" || status === "failed";

    // A seat can be taken by another channel between create and pay.
    const { data: bus } = await supabase.from("buses").select("*").eq("id", rows[0].bus_id).maybeSingle();
    const busSeats = Array.isArray(bus?.seats) ? bus.seats : [];
    for (const row of rows) {
      const seat = busSeats.find((s) => String(s.id) === String(row.seat_id));
      if (seat && isBookedSeat(seat)) {
        await releaseSeatHolds(groupRef, { reason: "seat-sold-elsewhere", channel: partner.slug });
        return res.status(409).json({
          success: false,
          error: `Seat ${row.seat_number ?? row.seat_id} was taken while you were booking. Please pick another.`,
        });
      }
    }

    // Re-assert the hold and push its expiry out: the user may have sat on the
    // payment screen long enough for the original hold to lapse.
    const hold = await acquireSeatHolds({
      busId: rows[0].bus_id,
      seatIds: rows.map((r) => r.seat_id),
      reference: groupRef,
      channel: partner.slug,
    });

    if (!hold.ok) {
      return res.status(409).json({
        success: false,
        error: "One of your seats was just taken. Please go back and choose again.",
        seatId: hold.conflictSeatId,
      });
    }

    // Seats reclaimed — put the booking back in play and restart its clock, so
    // the customer gets a fresh window rather than one that is already spent.
    if (resuming) {
      const revivedAt = new Date().toISOString();
      await supabase
        .from("bookings")
        .update({ status: "pending", created_at: revivedAt, updated_at: revivedAt })
        .in("id", rows.map((r) => r.id));

      await logBookingEvent({
        reference: groupRef,
        busId: rows[0].bus_id,
        type: EVENT.BOOKING_RESUMED,
        channel: partner.slug,
        actor: partner.slug,
        message: `Customer resumed an ${status} checkout — seats reclaimed and the ${PENDING_TTL_MINUTES}-minute hold restarted.`,
        meta: { partnerRef: rows[0].partner_ref, previousStatus: status },
      });
    }

    const HUBTEL_AUTH = getHubtelAuth();
    const merchantAccountNumber = getHubtelMerchantAccountNumber();
    if (!HUBTEL_AUTH || !merchantAccountNumber) {
      return res.status(500).json({ success: false, error: "Payments are not configured on the server." });
    }

    const frontendBase = getFrontendBase();
    if (!frontendBase) {
      return res.status(500).json({ success: false, error: "FRONTEND_URL is not configured on the server." });
    }

    const total = round2(rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0));
    const callbackUrl = getPaymentCallbackUrl(req);
    const from = rows[0].from_location;
    const to = rows[0].to_location;

    // Hubtel requires an https returnUrl, so the browser lands on a UniGo bridge
    // page that immediately redirects into the partner app's custom scheme.
    const returnUrl =
      `${frontendBase}/pay/return?ref=${encodeURIComponent(groupRef)}` +
      `&channel=${encodeURIComponent(partner.slug)}`;

    const payload = {
      totalAmount: total,
      description: `UniGo Bus Ticket - ${from} to ${to}`,
      callbackUrl,
      returnUrl,
      cancellationUrl: `${returnUrl}&cancelled=1`,
      merchantAccountNumber,
      clientReference: groupRef,
      title: `UniGo — ${from} to ${to}`,
      payeeName: rows[0].name || undefined,
      payeeEmail: rows[0].email || undefined,
      payeeMobileNumber: rows[0].phone || undefined,
    };

    const response = await axios.post(getHubtelInitiateUrl(), payload, {
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: HUBTEL_AUTH,
      },
      maxRedirects: 5,
    });

    const parsed = interpretHubtelInitiateResponse(response.data);
    if (!parsed.ok) {
      return res.status(400).json({ success: false, error: parsed.message, detail: parsed.detail });
    }

    await logBookingEvent({
      reference: groupRef,
      busId: rows[0].bus_id,
      type: EVENT.PAYMENT_STARTED,
      channel: partner.slug,
      actor: partner.slug,
      message: `Hubtel checkout opened for GH₵${total.toFixed(2)}.`,
      meta: { total, checkoutId: parsed.checkoutId, holdExpiresAt: hold.expiresAt || null },
    });

    return res.status(200).json({
      success: true,
      data: {
        groupRef,
        partnerRef: rows[0].partner_ref,
        holdExpiresAt: hold.expiresAt || null,
        checkoutUrl: parsed.checkoutUrl,
        checkoutDirectUrl: parsed.checkoutDirectUrl,
        checkoutId: parsed.checkoutId,
        returnUrl,
        total,
        callbackLikelyUnreachable: isHubtelCallbackUnreachableFromInternet(callbackUrl),
      },
    });
  } catch (error) {
    const hubtelStatus = error.response?.status;
    const hubtelMsg = formatHubtelErrorBody(error.response?.data);
    console.error("[partner] startPayment:", hubtelStatus, hubtelMsg || error.message);

    return res.status(hubtelStatus && hubtelStatus >= 400 ? hubtelStatus : 500).json({
      success: false,
      error: hubtelMsg ? `Payment provider: ${hubtelMsg}` : "Could not start payment.",
      hint: hubtelStatus === 401 || hubtelStatus === 403 ? HUBTEL_401_TROUBLESHOOTING : undefined,
    });
  }
};

// ─── GET /bookings?partnerUserId= ─────────────────────────────────────────────

/**
 * A partner user's own trips, for their "My bookings" screen.
 *
 * Scoped to the calling partner AND an exact partnerUserId match. The id is the
 * partner's own opaque user identifier (HostelHubb sends the Firebase uid, which
 * is a 28-character random string), so it is not enumerable — but it is the only
 * thing standing between two users, hence the exact match and the rate limit.
 */
const listBookings = async (req, res) => {
  const partner = req.partner;
  const partnerUserId = String(req.query.partnerUserId || "").trim();

  if (!partnerUserId) {
    return res.status(400).json({ success: false, error: "partnerUserId is required." });
  }

  try {
    // Retire anything that ran out of time before listing, so the user never
    // sees a checkout they can no longer complete.
    await expirePendingBookings();

    const { data, error } = await supabase
      .from("bookings")
      .select("*")
      .eq("partner_id", partner.id)
      .eq("partner_user_id", partnerUserId)
      .order("created_at", { ascending: false });

    if (error) throw error;

    // Collapse seats back into the checkouts they were bought in.
    const groups = new Map();
    for (const row of data || []) {
      const key = row.group_ref || row.id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }

    const DEAD = new Set(["failed", "expired"]);
    const bookings = [...groups.values()]
      // Abandoned and timed-out checkouts are noise in a trips list.
      .filter((rows) => !DEAD.has(groupStatus(rows)))
      .map(groupPayload);

    return res.status(200).json({ success: true, data: bookings });
  } catch (error) {
    console.error("[partner] listBookings:", error.message);
    return res.status(500).json({ success: false, error: "Could not load bookings." });
  }
};

// ─── GET /bookings/:groupRef ──────────────────────────────────────────────────

const getBooking = async (req, res) => {
  const partner = req.partner;
  const { groupRef } = req.params;

  try {
    // Reflect a timed-out checkout accurately rather than showing a live
    // countdown against a hold that has already lapsed.
    await expirePendingBookings();

    let group = await loadGroup(groupRef, partner.id);
    if (group.error) return res.status(500).json({ success: false, error: group.error });
    if (group.notFound) return res.status(404).json({ success: false, error: "Booking not found." });

    // The Hubtel callback can be late or blocked; reconcile against Hubtel the
    // same way the UniGo return page does, so the app never hangs on `pending`.
    if (groupStatus(group.rows) === "pending") {
      const forceFresh = req.query.fresh === "1" || req.query.fresh === "true";
      await maybeSyncPendingBusBookingWithHubtel(groupRef, { force: forceFresh });
      const again = await loadGroup(groupRef, partner.id);
      if (again.rows) group = again;
    }

    return res.status(200).json({ success: true, data: groupPayload(group.rows) });
  } catch (error) {
    console.error("[partner] getBooking:", error.message);
    return res.status(500).json({ success: false, error: "Could not load the booking." });
  }
};

// ─── POST /bookings/:groupRef/cancel ──────────────────────────────────────────

/**
 * The user backed out of checkout. Frees the seats immediately instead of
 * waiting ~15 minutes for the hold to lapse — on a filling bus that matters.
 * Paid bookings are never cancelled here; refunds are an admin action.
 */
const cancelBooking = async (req, res) => {
  const partner = req.partner;
  const { groupRef } = req.params;

  try {
    const group = await loadGroup(groupRef, partner.id);
    if (group.error) return res.status(500).json({ success: false, error: group.error });
    if (group.notFound) return res.status(404).json({ success: false, error: "Booking not found." });

    if (groupStatus(group.rows) === "success") {
      return res.status(409).json({
        success: false,
        error: "This booking is already paid and cannot be cancelled here.",
      });
    }

    const ids = group.rows.filter((r) => r.status === "pending").map((r) => r.id);
    if (ids.length) {
      await supabase.from("bookings").update({ status: "failed" }).in("id", ids);
    }

    await releaseSeatHolds(groupRef, { reason: "user-cancelled", channel: partner.slug });

    await logBookingEvent({
      reference: groupRef,
      busId: group.rows[0].bus_id,
      type: EVENT.BOOKING_CANCELLED,
      channel: partner.slug,
      actor: partner.slug,
      message: "Customer abandoned checkout — seats released.",
      meta: { partnerRef: group.rows[0].partner_ref },
    });

    return res.status(200).json({ success: true, data: { groupRef, status: "cancelled" } });
  } catch (error) {
    console.error("[partner] cancelBooking:", error.message);
    return res.status(500).json({ success: false, error: "Could not cancel the booking." });
  }
};

// ─── GET /bookings/:groupRef/ticket.pdf ───────────────────────────────────────

const getTicketPdf = async (req, res) => {
  const partner = req.partner;
  const { groupRef } = req.params;

  try {
    const group = await loadGroup(groupRef, partner.id);
    if (group.error) return res.status(500).json({ success: false, error: group.error });
    if (group.notFound) return res.status(404).json({ success: false, error: "Booking not found." });

    const paidRows = group.rows.filter((r) => String(r.status).toLowerCase() === "success");
    if (paidRows.length === 0) {
      return res.status(409).json({
        success: false,
        error: "This booking has not been paid for yet, so there is no ticket to download.",
      });
    }

    const { data: bus } = await supabase
      .from("buses")
      .select("name, type, pickup_date")
      .eq("id", paidRows[0].bus_id)
      .maybeSingle();
    const pdf = await buildTicketPdf(ticketFromBookingRows(paidRows, { channelName: partner.name, bus }));

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Length", pdf.length);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="unigo-ticket-${paidRows[0].partner_ref || groupRef}.pdf"`
    );
    return res.status(200).end(pdf);
  } catch (error) {
    console.error("[partner] getTicketPdf:", error.message);
    return res.status(500).json({ success: false, error: "Could not generate the ticket." });
  }
};

// ─── GET /earnings (secret key) ───────────────────────────────────────────────

const getEarnings = async (req, res) => {
  const partner = req.partner;
  const { from, to } = req.query;

  try {
    let query = supabase
      .from("bookings")
      .select("group_ref, partner_ref, amount, partner_commission, commission_status, paid_at, created_at, status")
      .eq("partner_id", partner.id)
      .eq("status", "success");

    if (from) query = query.gte("created_at", String(from));
    if (to) query = query.lte("created_at", String(to));

    const { data, error } = await query;
    if (error) throw error;

    const rows = data || [];
    const byStatus = { unpaid: 0, invoiced: 0, settled: 0 };
    let gross = 0;
    let commission = 0;

    for (const row of rows) {
      gross += Number(row.amount) || 0;
      const earned = Number(row.partner_commission) || 0;
      commission += earned;
      const bucket = String(row.commission_status || "unpaid").toLowerCase();
      if (bucket in byStatus) byStatus[bucket] += earned;
    }

    const groups = new Set(rows.map((r) => r.group_ref).filter(Boolean));

    return res.status(200).json({
      success: true,
      data: {
        partner: { slug: partner.slug, name: partner.name },
        period: { from: from || null, to: to || null },
        currency: "GHS",
        seatsSold: rows.length,
        bookings: groups.size,
        gross: round2(gross),
        commission: round2(commission),
        commissionByStatus: {
          unpaid: round2(byStatus.unpaid),
          invoiced: round2(byStatus.invoiced),
          settled: round2(byStatus.settled),
        },
      },
    });
  } catch (error) {
    console.error("[partner] getEarnings:", error.message);
    return res.status(500).json({ success: false, error: "Could not load earnings." });
  }
};

// ─── GET /portal/:token ───────────────────────────────────────────────────────

/**
 * Everything a partner sees about themselves, behind one link.
 *
 * Scoping happens here, on the server, and cannot be widened from the browser.
 * That matters more than usual: `bookings` is readable by the Supabase anon key
 * (see supabase-schema.sql), so a client-side portal would leak every partner's
 * bookings to every other partner.
 *
 * The publishable key is included because it is meant to live in their app. The
 * secret key is NOT — only its hash exists, and it is unrecoverable by design.
 */
const getPortal = async (req, res) => {
  const partner = req.partner;
  const { from, to } = req.query;

  try {
    await expirePendingBookings();

    let query = supabase
      .from("bookings")
      .select("*")
      .eq("partner_id", partner.id)
      .order("created_at", { ascending: false });

    if (from) query = query.gte("created_at", String(from));
    if (to) query = query.lte("created_at", String(to));

    const { data, error } = await query;
    if (error) throw error;

    const rows = data || [];

    // Collapse seats into the checkouts they were sold in.
    const groups = new Map();
    for (const row of rows) {
      const key = row.group_ref || row.id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }

    const orders = [...groups.values()].map((groupRows) => {
      const first = groupRows[0];
      const status = groupStatus(groupRows);
      return {
        reference: first.partner_ref || first.group_ref || first.id,
        status,
        createdAt: first.created_at,
        paidAt: first.paid_at,
        passenger: first.name,
        from: canonicalizeEndpoint(first.from_location),
        to: canonicalizeEndpoint(first.to_location),
        departureTime: first.departure_time || "",
        seatCount: groupRows.length,
        seatNumbers: groupRows.map((r) => r.seat_number).filter((n) => n != null),
        gross: round2(groupRows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0)),
        commission: round2(
          groupRows.reduce((sum, r) => sum + (Number(r.partner_commission) || 0), 0)
        ),
        commissionStatus: first.commission_status || null,
      };
    });

    const paid = orders.filter((o) => o.status === "success");
    const commissionByStatus = { unpaid: 0, invoiced: 0, settled: 0 };
    for (const order of paid) {
      const bucket = String(order.commissionStatus || "unpaid").toLowerCase();
      if (bucket in commissionByStatus) commissionByStatus[bucket] += order.commission;
    }

    return res.status(200).json({
      success: true,
      data: {
        partner: {
          name: partner.name,
          slug: partner.slug,
          publishableKey: partner.publishable_key,
          commission: {
            type: partner.commission_type,
            value: Number(partner.commission_value) || 0,
          },
          keyReissues: {
            used: Number(partner.key_rotations_used) || 0,
            limit: Number(partner.key_rotation_limit) || 3,
            remaining: Math.max(0, (Number(partner.key_rotation_limit) || 3) - (Number(partner.key_rotations_used) || 0)),
          },
        },
        stats: {
          currency: "GHS",
          orders: paid.length,
          seatsSold: paid.reduce((sum, o) => sum + o.seatCount, 0),
          gross: round2(paid.reduce((sum, o) => sum + o.gross, 0)),
          commission: round2(paid.reduce((sum, o) => sum + o.commission, 0)),
          commissionByStatus: {
            unpaid: round2(commissionByStatus.unpaid),
            invoiced: round2(commissionByStatus.invoiced),
            settled: round2(commissionByStatus.settled),
          },
          // Abandoned checkouts are the partner's own funnel problem to see.
          abandoned: orders.filter((o) => o.status === "expired" || o.status === "failed").length,
        },
        orders,
      },
    });
  } catch (error) {
    console.error("[partner] getPortal:", error.message);
    return res.status(500).json({ success: false, error: "Could not load your dashboard." });
  }
};

// ─── GET /portal/:token/agent-prompt.md ───────────────────────────────────────

/**
 * A self-contained brief a partner can hand to a coding agent.
 *
 * Served rather than linked so it always matches the API this server actually
 * exposes — a stale copy pasted into someone's repo is worse than none.
 */
/**
 * Serve one of the partner-facing markdown documents.
 *
 * Served by the API rather than hosted separately so the docs a partner reads
 * always describe the API actually running — a copy that drifts is worse than
 * no copy. `?download=1` forces a file save instead of inline rendering.
 */
const PARTNER_DOCS = {
  "integration-guide": {
    file: "integration-guide.md",
    filename: "unigo-integration-guide.md",
  },
  "agent-prompt": {
    file: "agent-prompt.md",
    filename: "unigo-integration-prompt.md",
  },
};

const getPartnerDoc = (docKey) => async (req, res) => {
  const doc = PARTNER_DOCS[docKey];
  if (!doc) return res.status(404).json({ success: false, error: "Unknown document." });

  try {
    const markdown = await fs.readFile(
      path.join(__dirname, "..", "partner-assets", doc.file),
      "utf8"
    );

    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    if (req.query.download === "1") {
      res.setHeader("Content-Disposition", `attachment; filename="${doc.filename}"`);
    }
    return res.status(200).send(markdown);
  } catch (error) {
    console.error(`[partner] getPartnerDoc(${docKey}):`, error.message);
    return res.status(500).json({ success: false, error: "Could not load this document." });
  }
};

// ─── POST /portal/:token/rotate-secret ────────────────────────────────────────

/**
 * Reissue the partner's secret key, from their own portal.
 *
 * Only the sha256 is stored, so a lost secret is genuinely unrecoverable — this
 * is the only way to get a working one back without a human at UniGo.
 *
 * Capped (default 3). Rotating invalidates the previous secret immediately, so
 * an integration rotating repeatedly is a bug worth surfacing rather than a
 * workflow to support silently.
 *
 * The PUBLISHABLE key is intentionally not rotatable here: it is displayed in
 * the portal so it cannot be lost, and rotating it breaks the partner's shipped
 * app until they release a new build.
 */
const rotatePortalSecret = async (req, res) => {
  const partner = req.partner;

  const used = Number(partner.key_rotations_used) || 0;
  const limit = Number(partner.key_rotation_limit) || 3;

  if (used >= limit) {
    return res.status(429).json({
      success: false,
      error: `You've used all ${limit} secret key reissues. Contact UniGo to have your keys reset.`,
      data: { used, limit, remaining: 0 },
    });
  }

  try {
    const secretKey = `sk_live_${String(partner.slug).replace(/[^a-z0-9]/gi, "").slice(0, 8)}_${crypto
      .randomBytes(18)
      .toString("hex")}`;
    const secretKeyHash = crypto.createHash("sha256").update(secretKey).digest("hex");
    const now = new Date().toISOString();

    const { error } = await supabase
      .from("partners")
      .update({
        secret_key_hash: secretKeyHash,
        key_rotations_used: used + 1,
        secret_key_rotated_at: now,
        updated_at: now,
      })
      .eq("id", partner.id);

    if (error) {
      if (/key_rotations_used.*does not exist/i.test(error.message)) {
        return res.status(503).json({
          success: false,
          error: "Self-serve key reissue is not set up on this server yet. Contact UniGo.",
        });
      }
      throw error;
    }

    await logBookingEvent({
      reference: `partner:${partner.slug}`,
      type: EVENT.PARTNER_SECRET_ROTATED,
      channel: partner.slug,
      actor: "partner-portal",
      message: `${partner.name} reissued their secret key from the partner portal (${used + 1} of ${limit}).`,
      meta: { used: used + 1, limit },
    });

    return res.status(200).json({
      success: true,
      data: {
        // Shown once. Only the hash is stored, so this cannot be retrieved again.
        secretKey,
        used: used + 1,
        limit,
        remaining: limit - (used + 1),
      },
    });
  } catch (error) {
    console.error("[partner] rotatePortalSecret:", error.message);
    return res.status(500).json({ success: false, error: "Could not reissue your secret key." });
  }
};

module.exports = {
  getPortal,
  getPartnerDoc,
  rotatePortalSecret,
  listLocations,
  listTrips,
  getTripSeats,
  createBooking,
  startPayment,
  listBookings,
  getBooking,
  cancelBooking,
  getTicketPdf,
  getEarnings,
};
