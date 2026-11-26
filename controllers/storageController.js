const axios = require("axios");
const { getFrontendBase } = require("../utils/frontendUrl");
const { supabase } = require("../utils/supabase");
const cloudinary = require("../utils/cloudinary");
const {
  getHubtelAuth,
  getHubtelMerchantAccountNumber,
  getHubtelInitiateUrl,
  formatHubtelErrorBody,
  interpretHubtelInitiateResponse,
  resolveHubtelPaidTransactionRecord,
  readHubtelTransactionAmount,
  hubtelTransactionStatusQueryParams,
  HUBTEL_401_TROUBLESHOOTING,
  logHubtelCallbackPayload,
} = require("../utils/hubtelConfig");
const { normalizeInitiateBody, validateInitiateFields } = require("../utils/initiatePaymentBody");

// ─── Image Upload ─────────────────────────────────────────────────────────────

const uploadImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No image file provided." });
    }

    // Convert buffer to base64 data URI — more reliable than upload_stream
    const b64 = req.file.buffer.toString("base64");
    const dataUri = `data:${req.file.mimetype};base64,${b64}`;

    const result = await cloudinary.uploader.upload(dataUri, {
      folder: "unigo-storage-items",
      resource_type: "image",
      timeout: 60000,
    });

    return res.status(200).json({
      url: result.secure_url,
      publicId: result.public_id,
    });
  } catch (error) {
    console.error("Cloudinary upload error:", error);
    return res.status(500).json({ error: "Failed to upload image.", detail: error.message });
  }
};

// ─── Delete Image ─────────────────────────────────────────────────────────────

const deleteImage = async (req, res) => {
  const { publicId } = req.body;
  if (!publicId) return res.status(400).json({ error: "publicId is required." });

  try {
    await cloudinary.uploader.destroy(publicId);
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error("Cloudinary delete error:", error.message);
    return res.status(500).json({ error: "Failed to delete image." });
  }
};

// ─── Storage windows (strict pickup + delivery dates) ─────────────────────────

// An unfinished checkout holds its spot for this long, then releases it.
const PENDING_HOLD_MS = 30 * 60 * 1000;

const toISODate = (value) => {
  if (!value) return null;
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dt = new Date(s);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString().slice(0, 10);
};

const todayISO = () => new Date().toISOString().slice(0, 10);

/** First and last day we collect for a window. Single-day windows share both. */
const pickupRange = (schedule) => {
  const start = toISODate(schedule?.pickup_date);
  const end = toISODate(schedule?.pickup_end_date) || start;
  return { start, end: end < start ? start : end };
};

/** Add whole days to a YYYY-MM-DD string without tripping over timezones. */
const addDays = (iso, n) => {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
};

/** Every day a student may still be collected on, soonest first. */
const selectablePickupDays = (schedule, today = todayISO()) => {
  const { start, end } = pickupRange(schedule);
  if (!start) return [];
  const days = [];
  for (let day = start; day <= end; day = addDays(day, 1)) {
    if (day >= today) days.push(day);
  }
  return days;
};

/** Bookings currently holding a spot in a window. */
async function countHeldSpots(scheduleId, exceptReference) {
  const { data, error } = await supabase
    .from("storage_bookings")
    .select("id, status, created_at")
    .eq("schedule_id", scheduleId);

  if (error) throw error;

  const cutoff = Date.now() - PENDING_HOLD_MS;
  return (data || []).filter((b) => {
    if (exceptReference && b.id === exceptReference) return false;
    const status = String(b.status || "").toLowerCase();
    if (["confirmed", "active", "completed"].includes(status)) return true;
    if (status !== "pending") return false;
    return new Date(b.created_at).getTime() > cutoff;
  }).length;
}

/**
 * Students may only book a published window, and only while it is open.
 * The site enforces this too, but the site is not the authority — a stale tab
 * or a hand-rolled request must not get an out-of-band date.
 *
 * When the window publishes a range of pickup days the student picks one, so
 * that choice is validated here too and returned as `pickupDate`.
 *
 * Resolves to { ok: true, window, pickupDate } or { ok: false, status, response }.
 */
async function resolveStorageWindow(bookingData, clientReference) {
  const scheduleId = bookingData.scheduleId ?? bookingData.schedule_id;

  if (!scheduleId) {
    return {
      ok: false,
      status: 400,
      response: {
        error: "Please choose a pickup and delivery window.",
        detail: "bookingData.scheduleId is required.",
      },
    };
  }

  const { data: schedule, error } = await supabase
    .from("storage_schedules")
    .select("*")
    .eq("id", scheduleId)
    .single();

  if (error || !schedule) {
    return {
      ok: false,
      status: 400,
      response: {
        error: "That storage window no longer exists. Please choose another one.",
        detail: error?.message || `No storage_schedules row for id ${scheduleId}.`,
      },
    };
  }

  if (!schedule.is_active) {
    return {
      ok: false,
      status: 409,
      response: {
        error: "That storage window is no longer available. Please choose another one.",
        detail: "Schedule is inactive.",
      },
    };
  }

  // With no explicit deadline, bookings stay open while the van is still
  // running — that is the last day of the pickup range, not the first.
  const deadline = toISODate(schedule.booking_deadline) || pickupRange(schedule).end;
  if (deadline && deadline < todayISO()) {
    return {
      ok: false,
      status: 409,
      response: {
        error: "Bookings for that storage window have closed. Please choose another one.",
        detail: `Booking deadline was ${deadline}.`,
      },
    };
  }

  if (schedule.capacity != null) {
    let held;
    try {
      held = await countHeldSpots(schedule.id, clientReference);
    } catch (e) {
      return {
        ok: false,
        status: 500,
        response: {
          error: "Could not check availability for that storage window.",
          detail: e.message || String(e),
        },
      };
    }
    if (held >= Number(schedule.capacity)) {
      return {
        ok: false,
        status: 409,
        response: {
          error: "That storage window is full. Please choose another one.",
          detail: `${held} of ${schedule.capacity} spots taken.`,
        },
      };
    }
  }

  // Which day inside the window's pickup range this student gets collected on.
  const { start, end } = pickupRange(schedule);
  const openDays = selectablePickupDays(schedule);

  if (openDays.length === 0) {
    return {
      ok: false,
      status: 409,
      response: {
        error: "That storage window's pickup days have passed. Please choose another one.",
        detail: `Pickup range ${start}..${end} is entirely in the past.`,
      },
    };
  }

  // A single-day window has nothing to choose — take its own date.
  if (start === end) {
    return { ok: true, window: schedule, pickupDate: start };
  }

  const chosen = toISODate(bookingData.pickupDate ?? bookingData.pickup_date);
  if (!chosen) {
    return {
      ok: false,
      status: 400,
      response: {
        error: "Please choose the day you want to be collected.",
        detail: `bookingData.pickupDate is required for windows with a pickup range (${start}..${end}).`,
      },
    };
  }
  if (!openDays.includes(chosen)) {
    return {
      ok: false,
      status: 409,
      response: {
        error: "That pickup day is no longer available. Please choose another one.",
        detail: `${chosen} is outside the open pickup days (${openDays[0]}..${openDays[openDays.length - 1]}).`,
      },
    };
  }

  return { ok: true, window: schedule, pickupDate: chosen };
}

// ─── Initiate Storage Payment (Hubtel) ────────────────────────────────────────

const initiateStoragePayment = async (req, res) => {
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
        detail: "Set HUBTEL_AUTH (or HUBTEL_CLIENT_ID + HUBTEL_CLIENT_SECRET) and HUBTEL_MERCHANT_ACCOUNT_NUMBER.",
      });
    }

    const {
      studentName,
      email,
      phone,
      items,
      transportRef,
      promoCode,
      discount,
    } = bookingData;

    const hallName = bookingData.hallName ?? bookingData.hall_name;
    const roomNumber = bookingData.roomNumber ?? bookingData.room_number;
    const hall = (hallName != null ? String(hallName) : "").trim();
    const room = (roomNumber != null ? String(roomNumber) : "").trim();

    if (!hall) {
      return res.status(400).json({
        error: "Hall or hostel is required.",
        detail: "bookingData.hallName must be a non-empty string after trimming.",
      });
    }
    if (!room) {
      return res.status(400).json({
        error: "Room number is required.",
        detail: "bookingData.roomNumber must be a non-empty string after trimming.",
      });
    }

    // Delivery comes from the chosen window, never from the client. The pickup
    // day is the student's pick, but only from the days that window publishes.
    const resolved = await resolveStorageWindow(bookingData, clientReference);
    if (!resolved.ok) {
      return res.status(resolved.status).json(resolved.response);
    }
    const storageWindow = resolved.window;
    const pickupDay = resolved.pickupDate;

    // Persist a pending storage booking
    const { error: upsertErr } = await supabase.from("storage_bookings").upsert({
      id: clientReference,
      reference: clientReference,
      student_name: studentName || "",
      email: email || "",
      phone: phone || "",
      items: items || [],
      schedule_id: storageWindow.id,
      schedule_name: storageWindow.name,
      pickup_date: pickupDay,
      delivery_date: toISODate(storageWindow.delivery_date),
      dates_overridden: false,
      // Legacy column, kept in step with the pickup date for old reports.
      start_date: pickupDay,
      total_amount: totalAmount,
      promo_code: promoCode || null,
      discount: discount != null && discount !== "" ? Number(discount) : null,
      status: "pending",
      transport_ref: transportRef || null,
      has_transport: !!transportRef,
      hall_name: hall,
      room_number: room,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    if (upsertErr) {
      console.error("Storage booking upsert error:", upsertErr);
      return res.status(500).json({
        error: "Could not save storage booking before payment.",
        detail: upsertErr.message || String(upsertErr),
      });
    }

    const frontendBase = getFrontendBase();
    if (!frontendBase) {
      return res.status(500).json({
        error: "FRONTEND_URL is not configured.",
        detail:
          "Set FRONTEND_URL in the backend environment to your site origin. " +
          "Local dev defaults to http://localhost:5173 when NODE_ENV is not production.",
      });
    }

    // Minimal fields match Hubtel docs sample; optional payee* only when set.
    const payload = {
      totalAmount: Number(totalAmount),
      description: `UniGo Storage Booking – ${(items || []).length} item(s)`,
      callbackUrl: `${req.protocol}://${req.get("host")}/api/storage/payment-callback`,
      returnUrl: `${frontendBase}/storage/payment-return?ref=${clientReference}`,
      cancellationUrl: `${frontendBase}/storage/payment-return?ref=${clientReference}&cancelled=true`,
      merchantAccountNumber: HUBTEL_MERCHANT_ACCOUNT_NUMBER,
      clientReference,
    };
    payload.title = "UniGo Storage";
    if (studentName) payload.payeeName = studentName;
    if (email) payload.payeeEmail = email;
    if (phone) payload.payeeMobileNumber = phone;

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
      return res.status(400).json({
        success: false,
        message: parsed.message,
        detail: parsed.detail,
      });
    }

    return res.status(200).json({
      success: true,
      checkoutUrl: parsed.checkoutUrl,
      checkoutDirectUrl: parsed.checkoutDirectUrl,
      checkoutId: parsed.checkoutId,
      clientReference: parsed.clientReference || clientReference,
    });
  } catch (error) {
    const hubtelStatus = error.response?.status;
    const hubtelBody = error.response?.data;
    const hubtelMsg = formatHubtelErrorBody(hubtelBody);
    console.error("Hubtel storage initiate error:", error.response?.data || error.message);
    let hint;
    if (hubtelStatus === 401 || hubtelStatus === 403) {
      hint = HUBTEL_401_TROUBLESHOOTING;
    }
    return res.status(hubtelStatus && hubtelStatus >= 400 ? hubtelStatus : 500).json({
      error: hubtelMsg ? `Hubtel: ${hubtelMsg}` : "Hubtel API error",
      status: hubtelStatus,
      detail: hubtelBody || error.message,
      hint,
    });
  }
};

// ─── Storage: confirm payment (webhook + txn status sync) ───────────────────

const lastHubtelStorageStatusPoll = new Map();
const HUBTEL_STORAGE_POLL_GAP_MS = 3500;

async function applyStorageBookingConfirmed(clientReference, amount) {
  const { data: booking } = await supabase.from("storage_bookings").select("*").eq("id", clientReference).single();
  if (!booking || booking.status === "confirmed") return;

  await supabase
    .from("storage_bookings")
    .update({
      status: "confirmed",
      total_amount: amount != null ? amount : booking.total_amount,
      updated_at: new Date().toISOString(),
    })
    .eq("id", clientReference);
}

async function maybeSyncPendingStorageBookingWithHubtel(reference) {
  const now = Date.now();
  if (now - (lastHubtelStorageStatusPoll.get(reference) || 0) < HUBTEL_STORAGE_POLL_GAP_MS) return;
  lastHubtelStorageStatusPoll.set(reference, now);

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
      await applyStorageBookingConfirmed(reference, readHubtelTransactionAmount(record));
    }
  } catch (e) {
    const sc = e.response?.status;
    if (sc !== 401 && sc !== 403) {
      console.warn("Hubtel txn status sync (storage):", sc || e.message);
    }
  }
}

function normalizeStorageCallbackData(event) {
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

// ─── Hubtel Storage Callback (server-to-server) ──────────────────────────────

const handleStorageCallback = async (req, res) => {
  const event = req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body) ? req.body : {};
  console.log("Hubtel storage callback keys:", Object.keys(event));
  console.log("[Hubtel callback storage] received", { keyCount: Object.keys(event).length });
  logHubtelCallbackPayload("storage", event);

  const data = normalizeStorageCallbackData(event);
  if (!data) {
    return res.sendStatus(200);
  }

  const status = String(data.Status ?? data.status ?? "").toLowerCase();
  const clientReference = data.ClientReference || data.clientReference;
  const amount = data.Amount ?? data.amount;

  if (!clientReference) {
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
    const { data: booking } = await supabase.from("storage_bookings").select("*").eq("id", clientReference).single();

    if (!booking || booking.status === "confirmed") {
      return res.sendStatus(200);
    }

    if (isSuccess) {
      await applyStorageBookingConfirmed(clientReference, amount);
    } else if (explicitFail) {
      await supabase
        .from("storage_bookings")
        .update({ status: "failed", updated_at: new Date().toISOString() })
        .eq("id", clientReference);
    }
  } catch (err) {
    console.error("Error handling storage Hubtel callback:", err.message);
  }

  res.sendStatus(200);
};

// ─── Check Storage Payment Status ─────────────────────────────────────────────

const getStoragePaymentStatus = async (req, res) => {
  const { reference } = req.params;

  if (!reference) {
    return res.status(400).json({ error: "Reference is required." });
  }

  try {
    let { data: booking, error } = await supabase.from("storage_bookings").select("*").eq("id", reference).single();

    if (error || !booking) {
      return res.status(404).json({ success: false, message: "Storage booking not found." });
    }

    if (booking.status === "pending") {
      await maybeSyncPendingStorageBookingWithHubtel(reference);
      const again = await supabase.from("storage_bookings").select("*").eq("id", reference).single();
      if (!again.error && again.data) booking = again.data;
    }

    return res.status(200).json({
      success: true,
      data: {
        reference: booking.reference,
        status: booking.status,
        total_amount: booking.total_amount,
        student_name: booking.student_name,
        email: booking.email,
        phone: booking.phone,
        items: booking.items,
        start_date: booking.start_date,
        schedule_id: booking.schedule_id,
        schedule_name: booking.schedule_name,
        pickup_date: booking.pickup_date,
        delivery_date: booking.delivery_date,
        transport_ref: booking.transport_ref,
        hall_name: booking.hall_name,
        room_number: booking.room_number,
      },
    });
  } catch (error) {
    console.error("Storage payment status error:", error.message);
    return res.status(500).json({ error: "Server error checking storage payment status." });
  }
};

// ─── Update Storage Booking Status (Admin) ────────────────────────────────────

const updateStorageBookingStatus = async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  const validStatuses = ["confirmed", "active", "completed", "cancelled"];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ error: "Invalid status." });
  }

  try {
    const { error } = await supabase
      .from("storage_bookings")
      .update({ status, updated_at: new Date().toISOString() })
      .eq("id", id);

    if (error) throw error;
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error("Error updating storage booking status:", error.message);
    return res.status(500).json({ error: "Failed to update booking status." });
  }
};

// ─── Update Storage Booking Dates (Admin override) ────────────────────────────

/**
 * Ops escape hatch: move one booking off its window's dates — a student who
 * missed collection, a van that ran late. The window itself is untouched.
 * Pass resetToSchedule to snap the booking back to its window instead.
 */
const updateStorageBookingDates = async (req, res) => {
  const { id } = req.params;
  const { pickupDate, deliveryDate, resetToSchedule } = req.body || {};

  try {
    const { data: booking, error: readErr } = await supabase
      .from("storage_bookings")
      .select("*")
      .eq("id", id)
      .single();

    if (readErr || !booking) {
      return res.status(404).json({ error: "Storage booking not found." });
    }

    let pickup;
    let delivery;
    let overridden;

    if (resetToSchedule) {
      if (!booking.schedule_id) {
        return res.status(400).json({
          error: "This booking is not linked to a storage window.",
        });
      }
      const { data: schedule, error: schedErr } = await supabase
        .from("storage_schedules")
        .select("*")
        .eq("id", booking.schedule_id)
        .single();

      if (schedErr || !schedule) {
        return res.status(404).json({ error: "That storage window no longer exists." });
      }
      // Snapping back to the window must not throw away the day the student
      // picked, so keep it whenever it still falls inside the pickup range.
      const { start, end } = pickupRange(schedule);
      const current = toISODate(booking.pickup_date);
      pickup = current && current >= start && current <= end ? current : start;
      delivery = toISODate(schedule.delivery_date);
      overridden = false;
    } else {
      pickup = toISODate(pickupDate);
      delivery = toISODate(deliveryDate);

      if (!pickup) {
        return res.status(400).json({ error: "A valid pickup date is required." });
      }
      if (delivery && delivery <= pickup) {
        return res.status(400).json({
          error: "Delivery date must be after the pickup date.",
        });
      }
      overridden = true;
    }

    const { error } = await supabase
      .from("storage_bookings")
      .update({
        pickup_date: pickup,
        delivery_date: delivery || null,
        dates_overridden: overridden,
        start_date: pickup,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id);

    if (error) throw error;

    return res.status(200).json({
      success: true,
      data: { pickup_date: pickup, delivery_date: delivery, dates_overridden: overridden },
    });
  } catch (error) {
    console.error("Error updating storage booking dates:", error.message);
    return res.status(500).json({ error: "Failed to update booking dates." });
  }
};

module.exports = {
  uploadImage,
  deleteImage,
  initiateStoragePayment,
  handleStorageCallback,
  getStoragePaymentStatus,
  updateStorageBookingStatus,
  updateStorageBookingDates,
};
