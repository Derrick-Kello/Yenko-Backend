/**
 * Append-only activity log for bookings.
 *
 * Every state change from every channel lands here so the dashboard can show a
 * single timeline: what the UniGo site did, what a partner app did, what Hubtel
 * said, and what an admin changed.
 *
 * Logging must never break a booking — all failures are swallowed and warned.
 */
const { supabase } = require("./supabase");

const EVENT = {
  BOOKING_CREATED: "booking.created",
  SEATS_HELD: "seats.held",
  SEATS_HOLD_RELEASED: "seats.hold_released",
  SEAT_CONFLICT: "seat.conflict",
  PAYMENT_STARTED: "payment.started",
  BOOKING_PAID: "booking.paid",
  BOOKING_FAILED: "booking.failed",
  BOOKING_CANCELLED: "booking.cancelled",
  BOOKING_EXPIRED: "booking.expired",
  BOOKING_RESUMED: "booking.resumed",
  // Paid, but the seat was gone by the time the money landed — needs a human.
  NEEDS_REFUND: "booking.needs_refund",
  COMMISSION_SETTLED: "commission.settled",
  // Partner reissued their own secret key from the portal.
  PARTNER_SECRET_ROTATED: "partner.secret_rotated",
  // Emailing happens after the webhook has already returned, so its outcome is
  // recorded separately — a failed email never means a failed booking.
  TICKET_EMAILED: "ticket.emailed",
  TICKET_REGENERATED: "ticket.regenerated",
  TICKET_EMAIL_FAILED: "ticket.email_failed",
};

/**
 * @param {{
 *   reference: string, type: string, channel?: string, actor?: string,
 *   bookingId?: string, busId?: string, message?: string, meta?: object
 * }} event
 */
async function logBookingEvent(event) {
  if (!event?.reference || !event?.type) return;

  try {
    await supabase.from("booking_events").insert({
      reference: String(event.reference),
      booking_id: event.bookingId || null,
      bus_id: event.busId || null,
      type: event.type,
      channel: event.channel || "unigo",
      actor: event.actor || "system",
      message: event.message || null,
      meta: event.meta || null,
      created_at: new Date().toISOString(),
    });
  } catch (err) {
    // A missing table (migration not yet run) or a transient failure must not
    // take a paying customer down with it.
    console.warn("[bookingEvents] could not log", event.type, "-", err.message);
  }
}

module.exports = { logBookingEvent, EVENT };
