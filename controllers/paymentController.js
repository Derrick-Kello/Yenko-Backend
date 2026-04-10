const axios = require("axios");
const { supabase } = require("../utils/supabase");
const { sendBookingConfirmationEmail } = require("../utils/sendBookingConfirmation");

// ── Hardcoded for testing — replace with your real Hubtel credentials ────────
const HUBTEL_AUTH = "Basic a29KelY2Njo3YjRlY2FlNzQxODc0ZjQ2YTVkMDVlNTEyZTZhOGE2Nw==";
const HUBTEL_MERCHANT_ACCOUNT_NUMBER = "2038533";
const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:5173";

// ─── Initiate Hubtel Checkout ─────────────────────────────────────────────────

const initiatePayment = async (req, res) => {
  const { bookingData, totalAmount, clientReference } = req.body;

  if (!bookingData || !totalAmount || !clientReference) {
    return res.status(400).json({ error: "Missing required payment fields." });
  }

  try {
    const { from, to, bus, seat, passengerDetails, promoCode, discount } = bookingData;

    // Persist a pending booking so the callback can finalize it
    await supabase.from("bookings").upsert({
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
      amount: totalAmount,
      promo_code: promoCode || null,
      discount: discount || null,
      status: "pending",
      created_at: new Date().toISOString(),
    });

    // Payload exactly matching Hubtel docs
    const payload = {
      totalAmount: Number(totalAmount),
      description: `UniGo Bus Ticket - ${from} to ${to}`,
      callbackUrl: "https://webhook.site/8b4bbd0a-5f98-4b3d-abbe-b9b49767f7d5",
      returnUrl: `${FRONTEND_URL}/booking/payment-return?ref=${clientReference}`,
      merchantAccountNumber: HUBTEL_MERCHANT_ACCOUNT_NUMBER,
      cancellationUrl: `${FRONTEND_URL}/booking/payment-return?ref=${clientReference}&cancelled=true`,
      clientReference,
    };

    console.log("Hubtel request payload:", JSON.stringify(payload));
    console.log("Hubtel auth header:", HUBTEL_AUTH);

    const response = await axios.post(
      "https://payproxyapi.hubtel.com/items/initiate",
      payload,
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: HUBTEL_AUTH,
        },
      }
    );

    console.log("Hubtel response:", JSON.stringify(response.data));

    const hubtelData = response.data;

    if (hubtelData.responseCode !== "0000" && hubtelData.ResponseCode !== "0000") {
      return res.status(400).json({
        success: false,
        message: "Failed to initiate Hubtel checkout.",
        detail: hubtelData,
      });
    }

    const data = hubtelData.data || hubtelData.Data;

    return res.status(200).json({
      success: true,
      checkoutUrl: data.checkoutUrl || data.CheckoutUrl,
      checkoutDirectUrl: data.checkoutDirectUrl || data.CheckoutDirectUrl,
      checkoutId: data.checkoutId || data.CheckoutId,
      clientReference: data.clientReference || data.ClientReference,
    });
  } catch (error) {
    const hubtelStatus = error.response?.status;
    const hubtelBody = error.response?.data;
    console.error("Hubtel initiate error:", JSON.stringify({ status: hubtelStatus, body: hubtelBody, message: error.message }));

    return res.status(hubtelStatus || 500).json({
      error: "Hubtel API error",
      status: hubtelStatus,
      detail: hubtelBody || error.message,
    });
  }
};

// ─── Hubtel Callback (server-to-server) ───────────────────────────────────────

const handleCallback = async (req, res) => {
  const event = req.body;
  const data = event.Data || event.data;

  if (!data) {
    return res.sendStatus(200);
  }

  const status = data.Status || data.status;
  const clientReference = data.ClientReference || data.clientReference;
  const amount = data.Amount || data.amount;

  if (!clientReference) {
    return res.sendStatus(200);
  }

  const isSuccess =
    (event.ResponseCode === "0000" || event.responseCode === "0000") &&
    (status === "Success" || status === "success");

  try {
    // Fetch the pending booking
    const { data: booking } = await supabase
      .from("bookings")
      .select("*")
      .eq("id", clientReference)
      .single();

    if (!booking) {
      console.error("Callback: no pending booking found for", clientReference);
      return res.sendStatus(200);
    }

    if (booking.status === "success") {
      // Already processed — idempotent
      return res.sendStatus(200);
    }

    if (isSuccess) {
      await supabase
        .from("bookings")
        .update({
          status: "success",
          paid_at: new Date().toISOString(),
          amount: amount || booking.amount,
        })
        .eq("id", clientReference);

      // Mark seat as booked
      if (booking.bus_id && booking.seat_id) {
        const { data: busRow } = await supabase
          .from("buses")
          .select("seats")
          .eq("id", booking.bus_id)
          .single();

        if (busRow) {
          const targetSeat = busRow.seats.find((s) => s.id === booking.seat_id);
          if (targetSeat && targetSeat.status !== "booked") {
            const updatedSeats = busRow.seats.map((s) =>
              s.id === booking.seat_id
                ? { ...s, status: "booked", bookedBy: booking.name || "" }
                : s
            );
            await supabase.from("buses").update({ seats: updatedSeats }).eq("id", booking.bus_id);
          }
        }
      }

      // Send confirmation email
      try {
        await sendBookingConfirmationEmail(
          booking.email,
          "Your UniGo Transport Booking Confirmation",
          {
            name: booking.name,
            email: booking.email,
            phone: booking.phone,
            from: booking.from_location,
            to: booking.to_location,
            departureTime: booking.departure_time,
            seatId: booking.seat_id,
            reference: clientReference,
            amount: amount || booking.amount,
            paid_at: new Date().toISOString(),
          }
        );
      } catch (emailErr) {
        console.error("Confirmation email error:", emailErr.message);
      }
    } else {
      await supabase
        .from("bookings")
        .update({ status: "failed" })
        .eq("id", clientReference);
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
    const { data: booking, error } = await supabase
      .from("bookings")
      .select("*")
      .eq("id", reference)
      .single();

    if (error || !booking) {
      return res.status(404).json({ success: false, message: "Booking not found." });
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
    const response = await axios.get(
      `https://api-txnstatus.hubtel.com/transactions/${HUBTEL_MERCHANT_ACCOUNT_NUMBER}/status`,
      {
        params: { clientReference: reference },
        headers: { Authorization: HUBTEL_AUTH },
      }
    );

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

module.exports = { initiatePayment, handleCallback, getPaymentStatus, getTransactionStatus };
