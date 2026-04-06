const axios = require("axios");
const { db } = require("../utils/firebase");
const { sendBookingConfirmationEmail } = require("../utils/sendBookingConfirmation");

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;

const verifyPaystack = async (req, res) => {
  const { reference, bookingData } = req.body;

  try {
    const response = await axios.get(`https://api.paystack.co/transaction/verify/${reference}`, {
      headers: {
        Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
      },
    });

    const data = response.data.data;

    if (data.status === "success") {
      // Save booking to Firestore immediately on verify (merge so webhook doesn't overwrite)
      // This ensures the dashboard sees the booking even if the webhook is delayed or fails
      if (bookingData) {
        try {
          const { from, to, bus, seat, passengerDetails } = bookingData;

          // Save booking document
          await db.collection("bookings").doc(reference).set({
            reference,
            email: passengerDetails?.email || data.customer?.email || "",
            name: passengerDetails?.name || "",
            phone: passengerDetails?.phone || "",
            from: from || "",
            to: to || "",
            busId: bus?.id || "",
            seatId: seat?.id || "",
            seatNumber: seat?.number || null,
            departureTime: bus?.departureTime || "",
            amount: data.amount / 100,
            status: data.status,
            paid_at: data.paid_at,
            createdAt: new Date().toISOString(),
          }, { merge: true });

          // Mark seat as booked on the bus document immediately
          if (bus?.id && seat?.id) {
            const busRef = db.collection("buses").doc(bus.id);
            const busDoc = await busRef.get();
            if (busDoc.exists) {
              const updatedSeats = busDoc.data().seats.map((s) =>
                s.id === seat.id
                  ? { ...s, status: "booked", bookedBy: passengerDetails?.name || "" }
                  : s
              );
              await busRef.update({ seats: updatedSeats });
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
    const {
      busId,
      seatId,
      seatNumber,
      name,
      email,
      phone,
      from,
      to,
      departureTime
    } = data.metadata;

    try {
      const bookingDetails = {
        email: data.customer.email,
        name,
        phone,
        amount: data.amount / 100,
        reference: data.reference,
        status: data.status,
        paid_at: data.paid_at,
        from,
        to,
        departureTime,
        busId,
        seatId,
        seatNumber: seatNumber || null,
        createdAt: new Date().toISOString(),
      };

      await db.collection("bookings").doc(data.reference).set(bookingDetails, { merge: true });

      // Update seat status
      const busRef = db.collection("buses").doc(busId);
      const busDoc = await busRef.get();

      if (busDoc.exists) {
        const updatedSeats = busDoc.data().seats.map((seat) => {
          if (seat.id === seatId) {
            return {
              ...seat,
              status: "booked",
              bookedBy: name,
            };
          }
          return seat;
        });

        await busRef.update({ seats: updatedSeats });
      }

      // Send confirmation email (with PDF + WhatsApp link)
      await sendBookingConfirmationEmail(
        email,
        "Your NextGenTransport Booking Confirmation",
        {
        name,
        email,
        phone,
        from,
        to,
        departureTime,
        seatId,
        reference: data.reference,
        amount: data.amount / 100,
        paid_at: data.paid_at,
      });

    } catch (err) {
      console.error("Error handling webhook:", err.message);
    }
  }

  res.sendStatus(200);
};

module.exports = { verifyPaystack, handleWebhook };
