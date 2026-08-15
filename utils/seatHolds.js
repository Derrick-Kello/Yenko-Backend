/**
 * Seat holds — the shared lock that keeps the UniGo site and partner apps
 * (HostelHubb) from selling the same seat twice.
 *
 * A seat only flips to `booked` in `buses.seats` when Hubtel confirms payment.
 * Between "user starts checkout" and "Hubtel confirms" there is a window of a
 * few minutes in which nothing marks the seat as spoken for. Every channel
 * takes a hold before sending the user to Hubtel, and every channel treats a
 * live hold as unavailable.
 *
 * The uniqueness guarantee is the partial UNIQUE INDEX
 * `seat_holds_one_active_per_seat` in supabase-migration-seat-holds-activity.sql,
 * not the code here: two simultaneous inserts for the same seat cannot both
 * succeed, whichever process is faster. Code only decides what to do with the
 * rejection.
 */
const { supabase } = require("./supabase");
const { logBookingEvent, EVENT } = require("./bookingEvents");

/**
 * How long an unpaid checkout survives — the seat hold AND the pending booking
 * expire on this same clock, deliberately.
 *
 * They must stay coupled. If the booking outlived its hold, the seat would be
 * resold under a booking the customer still thinks is live; if the hold outlived
 * the booking, a seat would sit blocked with nothing to release it.
 *
 * Long enough for a MoMo prompt, PIN entry and network round trips; short enough
 * that an abandoned checkout frees the seat while the bus is still filling.
 * Override with PENDING_CHECKOUT_TTL_MINUTES if 5 minutes proves too tight for
 * MoMo on a bad network.
 */
const PENDING_TTL_MINUTES = Number(process.env.PENDING_CHECKOUT_TTL_MINUTES) || 5;
const HOLD_TTL_MS = PENDING_TTL_MINUTES * 60 * 1000;

/** Postgres unique-violation. Any other error is a real failure. */
const UNIQUE_VIOLATION = "23505";

const nowIso = () => new Date().toISOString();

/**
 * Expire holds that ran out, so their seats become bookable again.
 * Cheap enough to call on every availability read.
 */
async function expireStaleHolds() {
  try {
    await supabase
      .from("seat_holds")
      .update({ status: "released", released_at: nowIso() })
      .eq("status", "active")
      .lt("expires_at", nowIso());
  } catch (err) {
    console.warn("[seatHolds] could not expire stale holds:", err.message);
  }
}

/**
 * Seat ids currently held on a bus by someone else.
 * @param {string} busId
 * @param {string} [exceptReference] ignore this checkout's own holds
 * @returns {Promise<Set<string>>}
 */
async function getHeldSeatIds(busId, exceptReference) {
  await expireStaleHolds();

  try {
    let query = supabase
      .from("seat_holds")
      .select("seat_id, reference")
      .eq("bus_id", busId)
      .eq("status", "active")
      .gt("expires_at", nowIso());

    const { data, error } = await query;
    if (error) throw error;

    return new Set(
      (data || [])
        .filter((hold) => !exceptReference || hold.reference !== exceptReference)
        .map((hold) => hold.seat_id)
    );
  } catch (err) {
    // If holds are unavailable (migration not run, transient outage), fall back
    // to the pre-hold behaviour rather than blocking every sale.
    console.warn("[seatHolds] could not read holds:", err.message);
    return new Set();
  }
}

/**
 * Take a hold on every seat in a checkout, all-or-nothing.
 *
 * @param {{busId: string, seatIds: string[], reference: string, channel?: string, ttlMs?: number}} input
 * @returns {Promise<{ok: true, expiresAt: string} | {ok: false, conflictSeatId: string|null, reason: string}>}
 */
async function acquireSeatHolds({ busId, seatIds, reference, channel = "unigo", ttlMs = HOLD_TTL_MS }) {
  await expireStaleHolds();

  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  const acquired = [];

  // Inserted one at a time so a conflict tells us exactly which seat lost, and
  // so the seats already won can be released cleanly.
  for (const seatId of seatIds) {
    const { error } = await supabase.from("seat_holds").insert({
      bus_id: busId,
      seat_id: seatId,
      reference,
      channel,
      status: "active",
      expires_at: expiresAt,
      created_at: nowIso(),
    });

    if (error) {
      // Re-running checkout for the same reference should be idempotent.
      if (error.code === UNIQUE_VIOLATION) {
        const { data: existing } = await supabase
          .from("seat_holds")
          .select("reference")
          .eq("bus_id", busId)
          .eq("seat_id", seatId)
          .eq("status", "active")
          .maybeSingle();

        if (existing?.reference === reference) {
          acquired.push(seatId);
          continue;
        }

        await releaseSeatHolds(reference, { seatIds: acquired, reason: "rollback" });
        await logBookingEvent({
          reference,
          busId,
          type: EVENT.SEAT_CONFLICT,
          channel,
          message: `Seat ${seatId} was already held by another checkout.`,
          meta: { seatId },
        });
        return { ok: false, conflictSeatId: seatId, reason: "Seat is being booked by someone else." };
      }

      // Table missing or DB trouble: degrade to the old behaviour (payment-time
      // validation still catches most conflicts) rather than refusing sales.
      console.warn("[seatHolds] could not hold seat:", error.message);
      return { ok: true, expiresAt, degraded: true };
    }

    acquired.push(seatId);
  }

  await logBookingEvent({
    reference,
    busId,
    type: EVENT.SEATS_HELD,
    channel,
    message: `Held ${acquired.length} seat${acquired.length === 1 ? "" : "s"} until ${expiresAt}.`,
    meta: { seatIds: acquired, expiresAt },
  });

  return { ok: true, expiresAt };
}

/**
 * Give the seats back — on payment failure, cancellation, or rollback.
 * @param {string} reference
 * @param {{seatIds?: string[], reason?: string, channel?: string, status?: string}} [options]
 */
async function releaseSeatHolds(reference, options = {}) {
  const { seatIds, reason = "released", channel = "unigo", status = "released" } = options;

  try {
    let query = supabase
      .from("seat_holds")
      .update({ status, released_at: nowIso() })
      .eq("reference", reference)
      .eq("status", "active");

    if (Array.isArray(seatIds) && seatIds.length > 0) query = query.in("seat_id", seatIds);

    const { error } = await query;
    if (error) throw error;

    if (status === "released") {
      await logBookingEvent({
        reference,
        type: EVENT.SEATS_HOLD_RELEASED,
        channel,
        message: `Seat hold released (${reason}).`,
        meta: { reason, seatIds: seatIds || "all" },
      });
    }
  } catch (err) {
    console.warn("[seatHolds] could not release holds:", err.message);
  }
}

/**
 * The seats were paid for and are now `booked` on the bus, so the hold has done
 * its job. Marked `consumed` rather than deleted to keep the audit trail.
 */
async function consumeSeatHolds(reference) {
  return releaseSeatHolds(reference, { status: "consumed", reason: "paid" });
}

/**
 * True when this seat can still be sold.
 * @param {object} seat a seat object from `buses.seats`
 * @param {Set<string>} heldSeatIds from getHeldSeatIds()
 */
function isSeatSellable(seat, heldSeatIds) {
  if (String(seat?.status || "").toLowerCase() === "booked") return false;
  return !heldSeatIds.has(seat.id);
}

module.exports = {
  HOLD_TTL_MS,
  PENDING_TTL_MINUTES,
  expireStaleHolds,
  getHeldSeatIds,
  acquireSeatHolds,
  releaseSeatHolds,
  consumeSeatHolds,
  isSeatSellable,
};
