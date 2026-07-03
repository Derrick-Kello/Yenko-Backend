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

/** Public URL Hubtel POSTs to when payment completes. Must be reachable from the internet (use ngrok locally). */
const getPaymentCallbackUrl = (req) => {
  const explicit = process.env.HUBTEL_CALLBACK_URL;
  if (explicit) return explicit.replace(/\/$/, "");
  return `${req.protocol}://${req.get("host")}/api/payment/callback`;
};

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

    const { from, to, bus, seat, passengerDetails, promoCode, discount } = bookingData;

    // Persist a pending booking so the callback can finalize it
    const { error: upsertErr } = await supabase.from("bookings").upsert({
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
      status: "pending",
      created_at: new Date().toISOString(),
    });
    if (upsertErr) {
      console.error("Booking upsert error:", upsertErr);
      return res.status(500).json({
        error: "Could not save booking before payment.",
        detail: upsertErr.message || String(upsertErr),
      });
    }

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

async function applyBusBookingPaid(clientReference, amount) {
  const { data: booking } = await supabase.from("bookings").select("*").eq("id", clientReference).single();
  if (!booking || booking.status === "success") return;

  await supabase
    .from("bookings")
    .update({
      status: "success",
      paid_at: new Date().toISOString(),
      amount: amount != null ? amount : booking.amount,
    })
    .eq("id", clientReference);

  if (booking.bus_id && booking.seat_id) {
    const { data: busRow } = await supabase.from("buses").select("seats").eq("id", booking.bus_id).single();
    if (busRow?.seats) {
      const targetSeat = busRow.seats.find((s) => s.id === booking.seat_id);
      if (targetSeat && targetSeat.status !== "booked") {
        const updatedSeats = busRow.seats.map((s) =>
          s.id === booking.seat_id ? { ...s, status: "booked", bookedBy: booking.name || "" } : s
        );
        await supabase.from("buses").update({ seats: updatedSeats }).eq("id", booking.bus_id);
      }
    }
  }

  try {
    await sendBookingConfirmationEmail(booking.email, "Your UniGo Transport Booking Confirmation", {
      name: booking.name,
      email: booking.email,
      phone: booking.phone,
      from: booking.from_location,
      to: booking.to_location,
      departureTime: booking.departure_time,
      seatId: booking.seat_id,
      reference: clientReference,
      amount: amount != null ? amount : booking.amount,
      paid_at: new Date().toISOString(),
    });
  } catch (emailErr) {
    console.error("Confirmation email error:", emailErr.message);
  }
}

/** When return page polls while still pending, ask Hubtel if the client reference is paid (webhook may be late). */
async function maybeSyncPendingBusBookingWithHubtel(reference) {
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
    const { data: booking } = await supabase.from("bookings").select("*").eq("id", clientReference).single();

    if (!booking) {
      console.error("Callback: no booking found for", clientReference);
      return res.sendStatus(200);
    }

    if (booking.status === "success") {
      return res.sendStatus(200);
    }

    if (isSuccess) {
      await applyBusBookingPaid(clientReference, amount);
    } else if (explicitFail) {
      await supabase.from("bookings").update({ status: "failed" }).eq("id", clientReference);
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

    if (booking.status === "pending") {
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

  const { from, to, bus, seat, passengerDetails, promoCode, discount } = bookingData;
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

    const { error: upsertErr } = await supabase.from("bookings").upsert({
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
};
