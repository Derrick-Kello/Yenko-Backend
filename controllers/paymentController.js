const axios = require("axios");
const { db } = require("../utils/firebase");
const { sendReceiptEmail } = require("../utils/mailer");

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;

const verifyPaystack = async (req, res) => {
  const { reference } = req.body;

  try {
    const response = await axios.get(`https://api.paystack.co/transaction/verify/${reference}`, {
      headers: {
        Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
      },
    });

    const data = response.data.data;

    if (data.status === "success") {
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
        createdAt: new Date().toISOString(),
      };

      await db.collection("bookings").doc(data.reference).set(bookingDetails);

      // Update seat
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

      const htmlContent = `
        <h2>🎟️ Booking Confirmed</h2>
        <p><strong>Name:</strong> ${name}</p>
        <p><strong>Email:</strong> ${email}</p>
        <p><strong>Phone:</strong> ${phone}</p>
        <p><strong>From:</strong> ${from}</p>
        <p><strong>To:</strong> ${to}</p>
        <p><strong>Departure:</strong> ${departureTime}</p>
        <p><strong>Seat:</strong> ${seatId}</p>
        <p><strong>Amount Paid:</strong> ₵${data.amount / 100}</p>
        <p><strong>Reference:</strong> ${data.reference}</p>
        <p><strong>Date:</strong> ${data.paid_at}</p>
      `;

      await sendReceiptEmail(email, "🎉 Booking Receipt - NextGenTransport", htmlContent);
    } catch (err) {
      console.error("Error handling webhook:", err.message);
    }
  }

  res.sendStatus(200);
};


module.exports = { verifyPaystack, handleWebhook };
