const axios = require("axios");
const { getFrontendBase } = require("../utils/frontendUrl");
const { supabase } = require("../utils/supabase");
const { sendBookingConfirmationEmail } = require("../utils/sendBookingConfirmation");
const {
  getHubtelAuth,
  getHubtelAuthSource,
  getHubtelMerchantAccountNumber,
  getHubtelInitiateUrl,
  formatHubtelErrorBody,
  interpretHubtelInitiateResponse,
  resolveHubtelPaidTransactionRecord,
  readHubtelTransactionAmount,
  hubtelTransactionStatusQueryParams,
  HUBTEL_401_TROUBLESHOOTING,
  isHubtelCallbackUnreachableFromInternet,
  logHubtelCallbackPayload,
} = require("../utils/hubtelConfig");
const { normalizeInitiateBody, validateInitiateFields } = require("../utils/initiatePaymentBody");
const { computeCommission } = require("../utils/partnerCommission");
const {
  getHeldSeatIds,
  acquireSeatHolds,
  releaseSeatHolds,
  consumeSeatHolds,
} = require("../utils/seatHolds");
const { logBookingEvent, EVENT } = require("../utils/bookingEvents");
const { buildTicketPdf, ticketFromBookingRows } = require("../utils/ticketPdf");
const { findActiveAgent, loadAgentById } = require("../utils/agents");

/** Public URL Hubtel POSTs to when payment completes. Must be reachable from the internet (use ngrok locally). */
const getPaymentCallbackUrl = (req) => {
  const explicit = process.env.HUBTEL_CALLBACK_URL;
  if (explicit) return explicit.replace(/\/$/, "");
  return `${req.protocol}://${req.get("host")}/api/payment/callback`;
};

/** Columns added by supabase-migration-agent-referrals.sql. */
const AGENT_COLUMNS = ["referral_code", "agent_id"];

/**
 * Upsert a site booking row. If the agent columns have not been migrated yet,
 * retry without them so payments never break on a missing migration.
 */
async function upsertSiteBooking(row) {
  const first = await supabase.from("bookings").upsert(row);
  const message = first.error?.message || "";
  if (!first.error || !AGENT_COLUMNS.some((col) => message.includes(col))) return first;
  console.warn("bookings agent columns missing; run supabase-migration-agent-referrals.sql. Saving without them.");
  const rest = { ...row };
  for (const col of AGENT_COLUMNS) delete rest[col];
  return supabase.from("bookings").upsert(rest);
}

// ─── Initiate Hubtel Checkout ─────────────────────────────────────────────────

const initiatePayment = async (req, res) => {
  const normalized = normalizeInitiateBody(req);
  const checked = validateInitiateFields(normalized);
  if (!checked.ok) {
    return res.status(400).json(checked.response);
  }
  const { bookingData, totalAmount, clientReference } = checked;

  try {
    const HUBTEL_AUTH = getHubtelAuth();
    const HUBTEL_MERCHANT_ACCOUNT_NUMBER = getHubtelMerchantAccountNumber();
    if (!HUBTEL_AUTH || !HUBTEL_MERCHANT_ACCOUNT_NUMBER) {
      return res.status(500).json({
        error: "Hubtel is not configured on the server.",
        detail: "Set HUBTEL_AUTH (or HUBTEL_CLIENT_ID + HUBTEL_CLIENT_SECRET) and HUBTEL_MERCHANT_ACCOUNT_NUMBER in the backend .env.",
      });
    }

    const { from, to, bus, seat, passengerDetails, promoCode, discount, referralCode } = bookingData;

    // Claim the seat before sending the user to Hubtel. Partner apps sell from
    // the same pool at the same time, so this is what stops a double sale in the
    // window between checkout starting and payment confirming.
    if (bus?.id && seat?.id) {
      const hold = await acquireSeatHolds({
        busId: bus.id,
        seatIds: [seat.id],
        reference: clientReference,
        channel: "unigo",
      });

      if (!hold.ok) {
        return res.status(409).json({
          success: false,
          error: `Seat ${seat.number ?? seat.id} was just taken by another booking. Please choose another seat.`,
        });
      }
    }

    // Unknown or inactive codes are dropped here, so only real agents get credit.
    const agent = await findActiveAgent(referralCode);

    // Persist a pending booking so the callback can finalize it
    const { error: upsertErr } = await upsertSiteBooking({
      id: clientReference,
      reference: clientReference,
      email: passengerDetails?.email || "",
      name: passengerDetails?.name || "",
      phone: passengerDetails?.phone || "",
      from_location: from || "",
      to_location: to || "",
      bus_id: bus?.id || "",
      seat_id: seat?.id || "",
      seat_number: seat?.number || null,
      departure_time: bus?.departureTime || "",
      amount: Number(totalAmount),
      promo_code: promoCode || null,
      discount: discount || null,
      referral_code: agent?.code || null,
      agent_id: agent?.id || null,
      status: "pending",
      created_at: new Date().toISOString(),
    });
    if (upsertErr) {
      console.error("Booking upsert error:", upsertErr);
      await releaseSeatHolds(clientReference, { reason: "booking-upsert-failed" });
      return res.status(500).json({
        error: "Could not save booking before payment.",
        detail: upsertErr.message || String(upsertErr),
      });
    }

    await logBookingEvent({
      reference: clientReference,
      bookingId: clientReference,
      busId: bus?.id,
      type: EVENT.BOOKING_CREATED,
      channel: "unigo",
      actor: "unigo-site",
      message: `Seat ${seat?.number ?? seat?.id ?? "?"} reserved for ${passengerDetails?.name || "passenger"}.`,
      meta: { seatNumber: seat?.number ?? null, total: Number(totalAmount) },
    });

    // Same shape as Hubtel Online Checkout docs (POST …/items/initiate).
    // Docs use placeholder Authorization "Basic endjeOBiZHhza24=" and merchant "11684" — replace with YOUR
    // HTTP REST API Basic token (base64 of clientId:clientSecret) and YOUR merchant account number.
    const callbackUrl = getPaymentCallbackUrl(req);
    console.log("Hubtel callbackUrl (server must be reachable here):", callbackUrl);

    const frontendBase = getFrontendBase();
    if (!frontendBase) {
      return res.status(500).json({
        error: "FRONTEND_URL is not configured.",
        detail:
          "Set FRONTEND_URL in the backend environment to your site origin (e.g. https://your-app.com). " +
          "Local dev defaults to http://localhost:5173 when NODE_ENV is not production.",
      });
    }

    const pd = passengerDetails || {};
    const payload = {
      totalAmount: Number(totalAmount),
      description: `UniGo Bus Ticket - ${from} to ${to}`,
      callbackUrl,
      // Browser lands here first; PaymentReturnPage forwards query string to /booking (same behavior as direct /booking?ref=).
      returnUrl: `${frontendBase}/booking/payment-return?ref=${encodeURIComponent(clientReference)}`,
      merchantAccountNumber: HUBTEL_MERCHANT_ACCOUNT_NUMBER,
      cancellationUrl: `${frontendBase}/booking/payment-return?paymentCancelled=1`,
      clientReference,
    };
    if (from && to) payload.title = `UniGo — ${from} to ${to}`;
    if (pd.name) payload.payeeName = pd.name;
    if (pd.email) payload.payeeEmail = pd.email;
    if (pd.phone) payload.payeeMobileNumber = pd.phone;

    await logBookingEvent({
      reference: clientReference,
      bookingId: clientReference,
      busId: bus?.id,
      type: EVENT.PAYMENT_STARTED,
      channel: "unigo",
      actor: "unigo-site",
      message: `Hubtel checkout opened for GH₵${Number(totalAmount).toFixed(2)}.`,
      meta: { total: Number(totalAmount) },
    });

    const initiateUrl = getHubtelInitiateUrl();
    console.log("Hubtel initiate URL:", initiateUrl);
    console.log("Hubtel request payload:", JSON.stringify(payload));
    console.log("Hubtel credential source:", getHubtelAuthSource());

    const response = await axios.post(initiateUrl, payload, {
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: HUBTEL_AUTH,
      },
      maxRedirects: 5,
    });

    console.log("Hubtel response:", JSON.stringify(response.data));

    const parsed = interpretHubtelInitiateResponse(response.data);
    if (!parsed.ok) {
      return res.status(400).json({
        success: false,
        message: parsed.message,
        detail: parsed.detail,
      });
    }

    const callbackLikelyUnreachable = isHubtelCallbackUnreachableFromInternet(callbackUrl);

    return res.status(200).json({
      success: true,
      checkoutUrl: parsed.checkoutUrl,
      checkoutDirectUrl: parsed.checkoutDirectUrl,
      checkoutId: parsed.checkoutId,
      clientReference: parsed.clientReference || clientReference,
      callbackLikelyUnreachable,
    });
  } catch (error) {
    const hubtelStatus = error.response?.status;
    const hubtelBody = error.response?.data;
    const hubtelMsg = formatHubtelErrorBody(hubtelBody);
    console.error("Hubtel initiate error:", JSON.stringify({ status: hubtelStatus, body: hubtelBody, message: error.message }));

    let hint;
    if (hubtelStatus === 401 || hubtelStatus === 403) {
      hint = HUBTEL_401_TROUBLESHOOTING;
    } else if (hubtelStatus === 400 && hubtelMsg && /url|callback|invalid/i.test(hubtelMsg)) {
      hint = "Hubtel rejected callbackUrl. Use a public HTTPS URL; set HUBTEL_CALLBACK_URL (e.g. ngrok in local dev).";
    }

    return res.status(hubtelStatus && hubtelStatus >= 400 ? hubtelStatus : 500).json({
      error: hubtelMsg ? `Hubtel: ${hubtelMsg}` : "Hubtel API error",
      status: hubtelStatus,
      detail: hubtelBody || error.message,
      hint,
    });
  }
};

// ─── Shared: mark bus booking paid (webhook + transaction-status sync) ─────────

const lastHubtelStatusPoll = new Map();
/** Keep small: return-page polling spaces requests; we also support ?fresh=1 to bypass this when confirming. */
const HUBTEL_STATUS_POLL_GAP_MS = 800;

/**
 * Rows a Hubtel clientReference refers to.
 *
 * UniGo's own checkout books one seat per payment, so the reference IS the
 * booking id. A partner channel (HostelHubb) can sell several seats in one
 * payment; those rows share a `group_ref` and that group_ref is the reference.
 * Both shapes come through the same webhook, so resolve either way.
 */
async function resolveBookingRows(clientReference) {
  const { data: byId } = await supabase
    .from("bookings")
    .select("*")
    .eq("id", clientReference)
    .maybeSingle();
  if (byId) return [byId];

  const { data: byGroup } = await supabase
    .from("bookings")
    .select("*")
    .eq("group_ref", clientReference)
    .order("seat_number", { ascending: true });

  return byGroup || [];
}

/** Total actually paid across the rows in one checkout. */
function totalPaidSoFar(rows, useReportedAmount, reported) {
  if (useReportedAmount && reported != null) return reported;
  return rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
}

/** Partner terms for the commission ledger. Null for direct UniGo bookings. */
async function loadPartnerForBooking(partnerId) {
  if (!partnerId) return null;
  try {
    const { data, error } = await supabase.from("partners").select("*").eq("id", partnerId).maybeSingle();
    if (error) {
      console.warn("Partner lookup failed (commission not recorded):", error.message);
      return null;
    }
    return data || null;
  } catch (err) {
    console.warn("Partner lookup threw (commission not recorded):", err.message);
    return null;
  }
}

async function applyBusBookingPaid(clientReference, amount) {
  const rows = await resolveBookingRows(clientReference);
  if (rows.length === 0) return;

  const unpaid = rows.filter((row) => row.status !== "success");
  if (unpaid.length === 0) return;

  const paidAt = new Date().toISOString();
  const reported = amount != null && Number.isFinite(Number(amount)) ? Number(amount) : null;
  // Hubtel reports one amount for the whole checkout. With a single row that IS
  // the row's amount; across a group each row keeps the share it was created with.
  const useReportedAmount = rows.length === 1 && reported != null;

  const partner = await loadPartnerForBooking(rows[0].partner_id);
  // Frozen at sale time like partner commission: changing an agent's rate later never rewrites history.
  const agent = await loadAgentById(rows[0].agent_id);

  // ── Mark every seat in this payment paid ───────────────────────────────────
  for (const booking of unpaid) {
    const finalAmount = useReportedAmount ? reported : booking.amount;
    const update = { status: "success", paid_at: paidAt, amount: finalAmount };

    if (partner) {
      update.partner_commission = computeCommission(partner, finalAmount);
      update.commission_status = "unpaid";
    }
    if (agent) {
      update.agent_commission = computeCommission(agent, finalAmount);
      update.agent_commission_status = "unpaid";
    }

    await supabase.from("bookings").update(update).eq("id", booking.id);
    booking.amount = finalAmount; // keep the in-memory copy in step for the email
  }

  // ── Flip the seats, one read-modify-write per bus ──────────────────────────
  const seatsByBus = new Map();
  for (const booking of unpaid) {
    if (!booking.bus_id || !booking.seat_id) continue;
    if (!seatsByBus.has(booking.bus_id)) seatsByBus.set(booking.bus_id, []);
    seatsByBus.get(booking.bus_id).push(booking);
  }

  const lostSeats = [];

  for (const [busId, bookings] of seatsByBus) {
    const { data: busRow } = await supabase.from("buses").select("seats").eq("id", busId).single();
    if (!busRow?.seats) continue;

    const claimed = new Map(bookings.map((b) => [b.seat_id, b.name || ""]));
    let changed = false;
    const updatedSeats = busRow.seats.map((seat) => {
      if (!claimed.has(seat.id)) return seat;

      // Already booked by someone else. Happens when a payment lands after this
      // checkout expired and the seat went back on sale — rare, but it means we
      // have taken money for a seat we cannot give.
      if (seat.status === "booked") {
        const owner = bookings.find((b) => b.seat_id === seat.id);
        if (owner && seat.bookedBy && seat.bookedBy !== (owner.name || "")) {
          lostSeats.push({ booking: owner, seat });
        }
        return seat;
      }

      changed = true;
      return { ...seat, status: "booked", bookedBy: claimed.get(seat.id) };
    });

    if (changed) {
      await supabase.from("buses").update({ seats: updatedSeats }).eq("id", busId);
    }
  }

  // Surface it loudly rather than letting a paid passenger discover it at the bus.
  if (lostSeats.length > 0) {
    console.error(
      `[applyBusBookingPaid] PAID BUT SEAT UNAVAILABLE for ${clientReference}:`,
      lostSeats.map((l) => l.seat.number ?? l.seat.id).join(", ")
    );
    await logBookingEvent({
      reference: clientReference,
      bookingId: lostSeats[0].booking.id,
      busId: lostSeats[0].booking.bus_id,
      type: EVENT.NEEDS_REFUND,
      channel: lostSeats[0].booking.source || "unigo",
      actor: "system",
      message:
        `Payment landed after the seat was resold — seat ${lostSeats
          .map((l) => l.seat.number ?? l.seat.id)
          .join(", ")} is taken. Refund or rebook this passenger.`,
      meta: {
        seatNumbers: lostSeats.map((l) => l.seat.number ?? l.seat.id),
        passenger: lostSeats[0].booking.name,
        phone: lostSeats[0].booking.phone,
        amount: totalPaidSoFar(unpaid, useReportedAmount, reported),
      },
    });
  }

  // ── The hold has done its job; the seats are `booked` now ──────────────────
  await consumeSeatHolds(clientReference);

  // ── One confirmation email per payment, not per seat ───────────────────────
  const first = unpaid[0];
  const seatLabel = unpaid.map((b) => b.seat_number ?? b.seat_id).join(", ");
  const totalPaid =
    useReportedAmount ? reported : unpaid.reduce((sum, b) => sum + (Number(b.amount) || 0), 0);

  // Logged BEFORE the email, and awaited: this is the record that the money
  // landed, so it must not depend on SMTP being reachable.
  await logBookingEvent({
    reference: clientReference,
    bookingId: first.id,
    busId: first.bus_id,
    type: EVENT.BOOKING_PAID,
    channel: first.source || "unigo",
    actor: "hubtel",
    message: `Paid GH₵${Number(totalPaid || 0).toFixed(2)} — seat${unpaid.length === 1 ? "" : "s"} ${seatLabel} confirmed for ${first.name || "passenger"}.`,
    meta: {
      seatNumbers: unpaid.map((b) => b.seat_number),
      amount: totalPaid,
      partnerRef: first.partner_ref || null,
      commission: partner ? unpaid.reduce((sum, b) => sum + computeCommission(partner, b.amount), 0) : null,
    },
  });

  // Fire and forget. This runs inside Hubtel's webhook request, and an SMTP
  // connection can take seconds or hang entirely — awaiting it delays the 200,
  // which makes Hubtel time out and retry a payment we have already applied.
  // The booking is complete without the email; the passenger can always pull
  // the ticket from the app or the site.
  sendBookingConfirmationEmail(first.email, "Your UniGo Transport Booking Confirmation", {
    name: first.name,
    email: first.email,
    phone: first.phone,
    from: first.from_location,
    to: first.to_location,
    departureTime: first.departure_time,
    seatId: seatLabel,
    reference: first.partner_ref || clientReference,
    scanCode: clientReference,
    amount: totalPaid,
    paid_at: paidAt,
    channelName: partner?.name || null,
  })
    .then(() =>
      logBookingEvent({
        reference: clientReference,
        bookingId: first.id,
        busId: first.bus_id,
        type: EVENT.TICKET_EMAILED,
        channel: first.source || "unigo",
        actor: "system",
        message: `Ticket emailed to ${first.email}.`,
      })
    )
    .catch((emailErr) => {
      console.error("Confirmation email error:", emailErr.message);
      logBookingEvent({
        reference: clientReference,
        bookingId: first.id,
        busId: first.bus_id,
        type: EVENT.TICKET_EMAIL_FAILED,
        channel: first.source || "unigo",
        actor: "system",
        message: `Could not email the ticket to ${first.email || "(no address)"}: ${emailErr.message}`,
      });
    });
}

/**
 * When a return page polls while still pending, ask Hubtel if the client
 * reference is paid (the webhook may be late or blocked).
 * @param {{force?: boolean}} [options] bypass the poll throttle
 */
async function maybeSyncPendingBusBookingWithHubtel(reference, options = {}) {
  if (options.force) lastHubtelStatusPoll.delete(reference);

  const now = Date.now();
  if (now - (lastHubtelStatusPoll.get(reference) || 0) < HUBTEL_STATUS_POLL_GAP_MS) return;
  lastHubtelStatusPoll.set(reference, now);

  const auth = getHubtelAuth();
  const merchant = getHubtelMerchantAccountNumber();
  if (!auth || !merchant) return;

  try {
    const response = await axios.get(`https://api-txnstatus.hubtel.com/transactions/${merchant}/status`, {
      params: hubtelTransactionStatusQueryParams(reference),
      headers: { Authorization: auth, Accept: "application/json" },
      timeout: 15000,
    });

    const root = response.data || {};
    const record = resolveHubtelPaidTransactionRecord(root, reference);
    if (record) {
      await applyBusBookingPaid(reference, readHubtelTransactionAmount(record));
    } else if (process.env.HUBTEL_DEBUG_SYNC === "1") {
      const snippet = (() => {
        try {
          return JSON.stringify(root).slice(0, 900);
        } catch {
          return String(root);
        }
      })();
      console.warn("Hubtel txn status (bus): no paid record for", reference, snippet);
    }
  } catch (e) {
    const sc = e.response?.status;
    if (sc !== 401 && sc !== 403) {
      console.warn("Hubtel txn status sync (bus):", sc || e.message);
    }
  }
}

function normalizeHubtelCallbackData(event) {
  let data = event.Data ?? event.data;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      data = null;
    }
  }
  if (!data && (event.ClientReference || event.clientReference)) data = event;
  return data;
}

// ─── Hubtel Callback (server-to-server) ───────────────────────────────────────

const handleCallback = async (req, res) => {
  const event = req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body) ? req.body : {};
  console.log("Hubtel callback content-type:", req.get("content-type"), "keys:", Object.keys(event));
  logHubtelCallbackPayload("bus", event);

  const data = normalizeHubtelCallbackData(event);
  if (!data) {
    console.warn("Hubtel callback: no payload data object");
    return res.sendStatus(200);
  }

  const statusRaw = data.Status ?? data.status ?? "";
  const status = String(statusRaw).toLowerCase();
  const clientReference = data.ClientReference || data.clientReference;
  const amount = data.Amount ?? data.amount;

  if (!clientReference) {
    console.warn("Hubtel callback: missing clientReference");
    return res.sendStatus(200);
  }

  const rc = String(
    event.ResponseCode ?? event.responseCode ?? data.ResponseCode ?? data.responseCode ?? ""
  ).trim();
  const rcOk = rc === "0000" || rc === "0";
  const explicitFail = ["failed", "fail", "cancelled", "canceled", "declined", "reversed"].includes(status);
  const explicitSuccess = ["success", "paid", "complete", "completed"].includes(status);

  const isSuccess = !explicitFail && (explicitSuccess || rcOk);

  try {
    // Resolves a UniGo single-seat booking by id, or every seat of a partner
    // checkout by group_ref — one webhook serves both channels.
    const rows = await resolveBookingRows(clientReference);

    if (rows.length === 0) {
      console.error("Callback: no booking found for", clientReference);
      return res.sendStatus(200);
    }

    if (rows.every((row) => row.status === "success")) {
      return res.sendStatus(200);
    }

    if (isSuccess) {
      await applyBusBookingPaid(clientReference, amount);
    } else if (explicitFail) {
      const failing = rows.filter((row) => row.status !== "success");
      const ids = failing.map((row) => row.id);
      if (ids.length) {
        await supabase.from("bookings").update({ status: "failed" }).in("id", ids);
      }

      // Put the seats straight back on sale rather than waiting for the hold
      // to time out — the customer explicitly failed or cancelled.
      await releaseSeatHolds(clientReference, {
        reason: `payment-${status || "failed"}`,
        channel: failing[0]?.source || "unigo",
      });

      await logBookingEvent({
        reference: clientReference,
        bookingId: failing[0]?.id,
        busId: failing[0]?.bus_id,
        type: EVENT.BOOKING_FAILED,
        channel: failing[0]?.source || "unigo",
        actor: "hubtel",
        message: `Payment ${status || "failed"} — seats released.`,
        meta: { status: statusRaw, responseCode: rc },
      });
    }
  } catch (err) {
    console.error("Error handling Hubtel callback:", err.message);
  }

  res.sendStatus(200);
};

// ─── Check Payment / Booking Status ───────────────────────────────────────────

const getPaymentStatus = async (req, res) => {
  const { reference } = req.params;

  if (!reference) {
    return res.status(400).json({ error: "Reference is required." });
  }

  try {
    let { data: booking, error } = await supabase.from("bookings").select("*").eq("id", reference).single();

    if (error || !booking) {
      return res.status(404).json({ success: false, message: "Booking not found." });
    }

    // Expired rows are revived by a late payment, so they get the same Hubtel check.
    if (booking.status === "pending" || booking.status === "expired") {
      const forceFresh =
        req.query.fresh === "1" || req.query.fresh === "true" || req.query.sync === "1" || req.query.sync === "true";
      if (forceFresh) lastHubtelStatusPoll.delete(reference);
      await maybeSyncPendingBusBookingWithHubtel(reference);
      const again = await supabase.from("bookings").select("*").eq("id", reference).single();
      if (!again.error && again.data) booking = again.data;
    }

    return res.status(200).json({
      success: true,
      data: {
        reference: booking.reference,
        status: booking.status,
        amount: booking.amount,
        paid_at: booking.paid_at,
        name: booking.name,
        email: booking.email,
        phone: booking.phone,
        from_location: booking.from_location,
        to_location: booking.to_location,
        bus_id: booking.bus_id,
        seat_id: booking.seat_id,
        seat_number: booking.seat_number,
        departure_time: booking.departure_time,
      },
    });
  } catch (error) {
    console.error("Payment status check error:", error.message);
    return res.status(500).json({ error: "Server error checking payment status." });
  }
};

// ─── Hubtel Transaction Status (proxy for dashboard) ─────────────────────────

const getTransactionStatus = async (req, res) => {
  const { reference } = req.params;

  if (!reference) {
    return res.status(400).json({ error: "Client reference is required." });
  }

  try {
    const auth = getHubtelAuth();
    const merchant = getHubtelMerchantAccountNumber();
    if (!auth || !merchant) {
      return res.status(500).json({
        success: false,
        error: "Hubtel is not configured on the server.",
      });
    }
    const response = await axios.get(`https://api-txnstatus.hubtel.com/transactions/${merchant}/status`, {
      params: hubtelTransactionStatusQueryParams(reference),
      headers: { Authorization: auth },
    });

    return res.status(200).json({ success: true, data: response.data });
  } catch (error) {
    const hubtelStatus = error.response?.status || 500;
    const rawDetail = error.response?.data;

    // Hubtel sometimes returns HTML error pages — strip them to a safe string
    let detail = error.message;
    if (typeof rawDetail === "string" && rawDetail.includes("<html")) {
      detail = `Hubtel returned HTTP ${hubtelStatus}. Verify your API credentials and merchant account number.`;
    } else if (rawDetail) {
      detail = rawDetail;
    }

    console.error("Hubtel transaction status error:", hubtelStatus, detail);

    if (hubtelStatus === 401 || hubtelStatus === 403) {
      return res.status(hubtelStatus).json({
        success: false,
        error: "Hubtel authentication/authorization failed. Check HUBTEL_AUTH and HUBTEL_MERCHANT_ACCOUNT_NUMBER in your .env file.",
      });
    }

    return res.status(500).json({ success: false, error: "Failed to fetch transaction status.", detail });
  }
};

// ─── Ticket PDF (UniGo site) ──────────────────────────────────────────────────

/**
 * The official ticket for any paid booking, by reference.
 *
 * Email delivery has never worked on this deployment, so the ticket has to be
 * something the passenger can always pull rather than something we push. The
 * site downloads this automatically the moment payment confirms, and again from
 * My Tickets.
 *
 * The reference is the bearer token here — the same assumption the site already
 * makes, since `/booking?ref=…` shows the full booking to anyone with the link.
 */
/** Build the PDF for paid rows and send it as a download. */
async function sendTicketPdf(res, paidRows, reference, extraHeaders = {}) {
  const partner = await loadPartnerForBooking(paidRows[0].partner_id);
  const { data: bus } = await supabase
    .from("buses")
    .select("name, type, pickup_date")
    .eq("id", paidRows[0].bus_id)
    .maybeSingle();
  const pdf = await buildTicketPdf(ticketFromBookingRows(paidRows, { channelName: partner?.name || null, bus }));

  const filename = `unigo-ticket-${paidRows[0].partner_ref || reference}.pdf`;
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Length", pdf.length);
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  return res.status(200).end(pdf);
}

const isPaidRow = (row) => String(row.status).toLowerCase() === "success";

const getTicketPdf = async (req, res) => {
  const { reference } = req.params;
  if (!reference) {
    return res.status(400).json({ success: false, error: "Reference is required." });
  }

  try {
    const rows = await resolveBookingRows(reference);
    if (rows.length === 0) {
      return res.status(404).json({ success: false, error: "Booking not found." });
    }

    const paidRows = rows.filter(isPaidRow);
    if (paidRows.length === 0) {
      return res.status(409).json({
        success: false,
        error: "This booking has not been paid for yet, so there is no ticket to download.",
      });
    }

    return await sendTicketPdf(res, paidRows, reference);
  } catch (error) {
    console.error("Ticket PDF error:", error.message);
    return res.status(500).json({ success: false, error: "Could not generate the ticket." });
  }
};

// ─── Regenerate ticket (dashboard only) ──────────────────────────────────────

const MAX_TICKET_REGENERATIONS = 2;

/**
 * POST /api/payment/ticket/:reference/regenerate
 *
 * For the owner to reissue a ticket a passenger never received. Needs a signed-in
 * dashboard session (Supabase access token as Bearer). Checks Hubtel first, so a
 * payment that never got confirmed is confirmed here, then hands back the PDF.
 * Capped at MAX_TICKET_REGENERATIONS per booking.
 */
const regenerateTicket = async (req, res) => {
  const { reference } = req.params;
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) {
    return res.status(401).json({ success: false, error: "Sign in to the dashboard to regenerate tickets." });
  }

  try {
    const { data: auth, error: authErr } = await supabase.auth.getUser(token);
    if (authErr || !auth?.user) {
      return res.status(401).json({ success: false, error: "Your dashboard session has expired. Sign in again." });
    }

    let rows = await resolveBookingRows(reference);
    if (rows.length === 0) {
      return res.status(404).json({ success: false, error: "Booking not found." });
    }

    if (!rows.some(isPaidRow)) {
      await maybeSyncPendingBusBookingWithHubtel(rows[0].group_ref || rows[0].id, { force: true });
      rows = await resolveBookingRows(reference);
    }
    const paidRows = rows.filter(isPaidRow);
    if (paidRows.length === 0) {
      return res.status(409).json({
        success: false,
        error: "Hubtel has not confirmed payment for this booking, so there is no ticket to issue.",
      });
    }

    // The count lives on the first row of the payment; the conditional update
    // stops two quick clicks from both getting through on the last allowance.
    const first = paidRows[0];
    const used = Number(first.ticket_regenerations) || 0;
    if (used >= MAX_TICKET_REGENERATIONS) {
      return res.status(429).json({
        success: false,
        error: `This ticket has already been regenerated ${MAX_TICKET_REGENERATIONS} times.`,
        regenerationsLeft: 0,
      });
    }

    const { data: claimed, error: claimErr } = await supabase
      .from("bookings")
      .update({ ticket_regenerations: used + 1 })
      .eq("id", first.id)
      .eq("ticket_regenerations", used)
      .select("id");
    if (claimErr) {
      console.error("Ticket regeneration count error:", claimErr.message);
      return res.status(500).json({
        success: false,
        error: /ticket_regenerations/.test(claimErr.message)
          ? "Run supabase-migration-ticket-regenerations.sql in Supabase first."
          : "Could not record the regeneration.",
      });
    }
    if (!claimed || claimed.length === 0) {
      return res.status(409).json({ success: false, error: "Someone just regenerated this ticket. Refresh and try again." });
    }

    const left = MAX_TICKET_REGENERATIONS - (used + 1);
    await logBookingEvent({
      reference: first.group_ref || first.id,
      bookingId: first.id,
      busId: first.bus_id,
      type: EVENT.TICKET_REGENERATED,
      channel: first.source || "unigo",
      actor: auth.user.email || "dashboard",
      message: `Ticket regenerated from the dashboard (${used + 1} of ${MAX_TICKET_REGENERATIONS}).`,
      meta: { regenerationsLeft: left },
    });

    return await sendTicketPdf(res, paidRows, reference, { "X-Regenerations-Left": String(left) });
  } catch (error) {
    console.error("Ticket regeneration error:", error.message);
    return res.status(500).json({ success: false, error: "Could not regenerate the ticket." });
  }
};

// ─── Safety net: confirm paid bookings Hubtel never told us about ────────────

/**
 * Hubtel's webhook can fail to arrive (a wrong callback URL after a redeploy,
 * an outage). Re-check every unconfirmed booking from the last day so a
 * passenger who paid gets their seat and ticket without anyone noticing.
 */
async function syncRecentUnpaidBookings() {
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabase
      .from("bookings")
      .select("id, group_ref")
      .in("status", ["pending", "expired"])
      .gte("created_at", since)
      .limit(200);
    if (error) throw error;
    const refs = [...new Set((data || []).map((r) => r.group_ref || r.id))];
    for (const ref of refs) {
      await maybeSyncPendingBusBookingWithHubtel(ref, { force: true });
    }
  } catch (err) {
    console.warn("Unpaid booking sweep failed:", err.message);
  }
}

async function validate100PercentPromo(promoCode) {
  const code = promoCode != null ? String(promoCode).trim().toUpperCase() : "";
  if (!code) {
    return { ok: false, message: "A 100% promo code is required for a free booking." };
  }

  const { data: promo, error } = await supabase
    .from("promo_codes")
    .select("*")
    .eq("code", code)
    .single();

  if (error || !promo) {
    return { ok: false, message: "Invalid promo code." };
  }
  if (!promo.is_active) {
    return { ok: false, message: "This promo code is not active." };
  }
  if (promo.expires_at && new Date(promo.expires_at) < new Date()) {
    return { ok: false, message: "This promo code has expired." };
  }
  if (promo.max_uses != null && promo.used_count >= promo.max_uses) {
    return { ok: false, message: "This promo code has reached its usage limit." };
  }
  if (promo.discount_type !== "percentage" || Number(promo.discount_value) < 100) {
    return { ok: false, message: "Complimentary booking requires a 100% discount promo code." };
  }

  return { ok: true, promo };
}

/** 100% promo — confirm ticket without Hubtel checkout. */
const complimentaryBooking = async (req, res) => {
  const normalized = normalizeInitiateBody(req);
  const ref = normalized.clientReference != null ? String(normalized.clientReference).trim() : "";
  const { bookingData } = normalized;

  if (!ref) {
    return res.status(400).json({ success: false, error: "clientReference is required." });
  }
  if (bookingData == null || typeof bookingData !== "object" || Array.isArray(bookingData)) {
    return res.status(400).json({ success: false, error: "bookingData must be a JSON object." });
  }

  const { from, to, bus, seat, passengerDetails, promoCode, discount, referralCode } = bookingData;
  const promoCheck = await validate100PercentPromo(promoCode);
  if (!promoCheck.ok) {
    return res.status(400).json({ success: false, error: promoCheck.message });
  }

  if (!bus?.id || !seat?.id) {
    return res.status(400).json({ success: false, error: "Bus and seat are required." });
  }

  try {
    const { data: busRow, error: busErr } = await supabase
      .from("buses")
      .select("seats")
      .eq("id", bus.id)
      .single();

    if (busErr || !busRow) {
      return res.status(404).json({ success: false, error: "Bus not found." });
    }

    const seatRow = busRow.seats?.find((s) => s.id === seat.id);
    if (!seatRow) {
      return res.status(404).json({ success: false, error: "Seat not found." });
    }
    if (seatRow.status === "booked") {
      return res.status(409).json({ success: false, error: "Seat is no longer available." });
    }

    const basePrice = Math.max(0, Number(bus.price)) || 0;
    const savedDiscount =
      discount != null && Number.isFinite(Number(discount)) ? Number(discount) : basePrice;

    const agent = await findActiveAgent(referralCode);

    const { error: upsertErr } = await upsertSiteBooking({
      id: ref,
      reference: ref,
      email: passengerDetails?.email || "",
      name: passengerDetails?.name || "",
      phone: passengerDetails?.phone || "",
      from_location: from || "",
      to_location: to || "",
      bus_id: bus.id,
      seat_id: seat.id,
      seat_number: seat.number ?? null,
      departure_time: bus.departureTime || "",
      amount: 0,
      promo_code: promoCheck.promo.code,
      discount: savedDiscount > 0 ? savedDiscount : null,
      referral_code: agent?.code || null,
      agent_id: agent?.id || null,
      status: "pending",
      created_at: new Date().toISOString(),
    });

    if (upsertErr) {
      console.error("Complimentary booking upsert error:", upsertErr);
      return res.status(500).json({
        success: false,
        error: "Could not save booking.",
        detail: upsertErr.message || String(upsertErr),
      });
    }

    await applyBusBookingPaid(ref, 0);

    await supabase
      .from("promo_codes")
      .update({ used_count: (promoCheck.promo.used_count || 0) + 1 })
      .eq("code", promoCheck.promo.code);

    return res.status(200).json({ success: true, clientReference: ref });
  } catch (error) {
    console.error("Complimentary booking error:", error.message);
    return res.status(500).json({
      success: false,
      error: "Could not complete complimentary booking.",
      detail: error.message,
    });
  }
};

module.exports = {
  initiatePayment,
  complimentaryBooking,
  handleCallback,
  getPaymentStatus,
  getTransactionStatus,
  getTicketPdf,
  regenerateTicket,
  syncRecentUnpaidBookings,
  // Shared with the partner API so both channels use one Hubtel integration.
  applyBusBookingPaid,
  maybeSyncPendingBusBookingWithHubtel,
  resolveBookingRows,
  getPaymentCallbackUrl,
};
