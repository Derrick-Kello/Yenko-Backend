const axios = require("axios");
const { supabase } = require("../utils/supabase");
const { sendBookingConfirmationEmail } = require("../utils/sendBookingConfirmation");

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;

const verifyPaystack = async (req, res) => {
  const { reference, bookingData } = req.body;

  try {
    const response = await axios.get(
      `https://api.paystack.co/transaction/verify/${reference}`,
      { headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}` } }
    );

    const data = response.data.data;

    if (data.status === "success") {
      if (bookingData) {
        try {
          const { from, to, bus, seat, passengerDetails, promoCode, discount } = bookingData;

          // Upsert booking row
          await supabase.from("bookings").upsert({
            id: reference,
            reference,
            email: passengerDetails?.email || data.customer?.email || "",
            name: passengerDetails?.name || "",
            phone: passengerDetails?.phone || "",
            from_location: from || "",
            to_location: to || "",
            bus_id: bus?.id || "",
            seat_id: seat?.id || "",
            seat_number: seat?.number || null,
            departure_time: bus?.departureTime || "",
            amount: data.amount / 100,
            promo_code: promoCode || null,
            discount: discount || null,
            status: data.status,
            paid_at: data.paid_at,
            created_at: new Date().toISOString(),
          });

          // Mark seat as booked
          if (bus?.id && seat?.id) {
            const { data: busRow } = await supabase
              .from("buses")
              .select("seats")
              .eq("id", bus.id)
              .single();

            if (busRow) {
              const updatedSeats = busRow.seats.map((s) =>
                s.id === seat.id
                  ? { ...s, status: "booked", bookedBy: passengerDetails?.name || "" }
                  : s
              );
              await supabase.from("buses").update({ seats: updatedSeats }).eq("id", bus.id);
            }
          }
        } catch (dbErr) {
          console.error("Error saving booking on verify:", dbErr.message);
        }
      }

      return res.status(200).json({
        success: true,
        message: "Payment verified successfully.",
        data: {
          reference: data.reference,
          amount: data.amount / 100,
          status: data.status,
          paid_at: data.paid_at,
        },
      });
    }

    return res.status(400).json({ success: false, message: "Payment not successful." });
  } catch (error) {
    console.error("Paystack verification error:", error.response?.data || error.message);
    return res.status(500).json({ error: "Server error verifying payment." });
  }
};

const handleWebhook = async (req, res) => {
  const event = req.body;

  if (event.event === "charge.success") {
    const data = event.data;
    const { busId, seatId, seatNumber, name, email, phone, from, to, departureTime } =
      data.metadata;

    try {
      // Upsert booking — safe to run even if verifyPaystack already wrote it
      await supabase.from("bookings").upsert({
        id: data.reference,
        reference: data.reference,
        email: data.customer.email,
        name,
        phone,
        amount: data.amount / 100,
        from_location: from,
        to_location: to,
        departure_time: departureTime,
        bus_id: busId,
        seat_id: seatId,
        seat_number: seatNumber || null,
        status: data.status,
        paid_at: data.paid_at,
        created_at: new Date().toISOString(),
      });

      // Only update the seat if it hasn't been marked booked yet
      // (verifyPaystack may have already done this — avoid double realtime trigger)
      const { data: busRow } = await supabase
        .from("buses")
        .select("seats")
        .eq("id", busId)
        .single();

      if (busRow) {
        const targetSeat = busRow.seats.find((s) => s.id === seatId);
        if (targetSeat && targetSeat.status !== "booked") {
          const updatedSeats = busRow.seats.map((seat) =>
            seat.id === seatId ? { ...seat, status: "booked", bookedBy: name } : seat
          );
          await supabase.from("buses").update({ seats: updatedSeats }).eq("id", busId);
        }
      }

      // Send confirmation email
      await sendBookingConfirmationEmail(
        email,
        "Your NextGenTransport Booking Confirmation",
        { name, email, phone, from, to, departureTime, seatId, reference: data.reference, amount: data.amount / 100, paid_at: data.paid_at }
      );
    } catch (err) {
      console.error("Error handling webhook:", err.message);
    }
  }

  res.sendStatus(200);
};

module.exports = { verifyPaystack, handleWebhook };
