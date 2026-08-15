/**
 * Retire checkouts that were started and never paid for.
 *
 * A student opens Hubtel, gets distracted or loses signal, and the booking sits
 * `pending` forever — cluttering their trips list and (until its hold lapses)
 * blocking a seat. After PENDING_TTL the row is marked `expired` and its seat
 * hold released, on the same clock, so the seat goes back on sale.
 *
 * WHY EXPIRED AND NOT DELETED
 * ---------------------------
 * Deleting the row would be the obvious cleanup, and it is a money-losing bug.
 * Hubtel's webhook can arrive minutes late — this deployment has had it hang
 * entirely — and `handleCallback` resolves the payment by looking the booking up
 * by id or group_ref. With the row deleted it finds nothing, logs "no booking
 * found", returns 200, and a passenger who has genuinely paid is left with no
 * seat, no ticket and no record that they ever booked.
 *
 * Keeping the row means a late payment still resolves: `applyBusBookingPaid`
 * treats anything not already `success` as claimable, so an expired booking is
 * revived rather than lost. See purgeExpiredBookings() for the actual deletion,
 * which is safe to run once a payment can no longer plausibly arrive.
 */
const { supabase } = require("./supabase");
const { releaseSeatHolds, HOLD_TTL_MS, PENDING_TTL_MINUTES } = require("./seatHolds");
const { logBookingEvent, EVENT } = require("./bookingEvents");

/** Debounce: this runs off read paths, which can be chatty. */
const SWEEP_GAP_MS = 20_000;
let lastSweepAt = 0;

/**
 * Mark timed-out pending bookings as expired and free their seats.
 * Safe to call often and from anywhere; failures are swallowed and warned.
 *
 * @param {{force?: boolean}} [options]
 * @returns {Promise<number>} number of bookings expired
 */
async function expirePendingBookings(options = {}) {
  const now = Date.now();
  if (!options.force && now - lastSweepAt < SWEEP_GAP_MS) return 0;
  lastSweepAt = now;

  const cutoff = new Date(now - HOLD_TTL_MS).toISOString();

  try {
    const { data: stale, error } = await supabase
      .from("bookings")
      .select("id, group_ref, reference, bus_id, seat_number, source, partner_ref, name, created_at")
      .eq("status", "pending")
      .lt("created_at", cutoff);

    if (error) throw error;
    if (!stale || stale.length === 0) return 0;

    const ids = stale.map((row) => row.id);
    const { error: updateErr } = await supabase
      .from("bookings")
      .update({ status: "expired", updated_at: new Date().toISOString() })
      .in("id", ids);

    if (updateErr) throw updateErr;

    // Release each checkout's hold once, not once per seat.
    const references = [...new Set(stale.map((row) => row.group_ref || row.id))];
    for (const reference of references) {
      const first = stale.find((row) => (row.group_ref || row.id) === reference);
      await releaseSeatHolds(reference, {
        reason: "checkout-expired",
        channel: first?.source || "unigo",
      });

      await logBookingEvent({
        reference,
        bookingId: first?.id,
        busId: first?.bus_id,
        type: EVENT.BOOKING_EXPIRED,
        channel: first?.source || "unigo",
        actor: "system",
        message: `Checkout not paid within ${PENDING_TTL_MINUTES} minutes — booking expired and seat released.`,
        meta: { partnerRef: first?.partner_ref || null, seats: stale.filter((r) => (r.group_ref || r.id) === reference).length },
      });
    }

    console.log(`[expirePendingBookings] expired ${ids.length} booking row(s)`);
    return ids.length;
  } catch (err) {
    // Never let cleanup break a request it was piggybacking on.
    console.warn("[expirePendingBookings] sweep failed:", err.message);
    return 0;
  }
}

/**
 * Actually delete expired bookings, long after any payment could still land.
 *
 * Not called from request paths — run it from a scheduled job or by hand. The
 * default 7-day floor is deliberately far beyond Hubtel's retry window, so a
 * row is only removed once a late payment is impossible rather than unlikely.
 *
 * @param {{olderThanDays?: number}} [options]
 * @returns {Promise<number>} number of rows deleted
 */
async function purgeExpiredBookings({ olderThanDays = 7 } = {}) {
  const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000).toISOString();

  try {
    const { data, error } = await supabase
      .from("bookings")
      .delete()
      .eq("status", "expired")
      .lt("created_at", cutoff)
      .select("id");

    if (error) throw error;
    const count = data?.length || 0;
    if (count) console.log(`[purgeExpiredBookings] deleted ${count} expired booking row(s)`);
    return count;
  } catch (err) {
    console.warn("[purgeExpiredBookings] purge failed:", err.message);
    return 0;
  }
}

module.exports = { expirePendingBookings, purgeExpiredBookings, PENDING_TTL_MINUTES };
