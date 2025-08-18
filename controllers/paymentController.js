const axios = require("axios");
const crypto = require("crypto");
const { db } = require("../utils/firebase");
const { sendBookingConfirmationEmail } = require("../utils/sendBookingConfirmation");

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
  try {
    // Verify webhook signature for security
    const hash = crypto.createHmac('sha512', PAYSTACK_SECRET_KEY).update(JSON.stringify(req.body)).digest('hex');
    if (hash !== req.headers['x-paystack-signature']) {
      console.log('Invalid webhook signature');
      return res.sendStatus(400);
    }

    const event = req.body;
    console.log('Webhook event received:', event.event);

    if (event.event === "charge.success") {
      const data = event.data;
      console.log('Payment data:', data);
      
      // Extract metadata with proper fallbacks
      const metadata = data.metadata || {};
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
      } = metadata;

      // Validate required fields
      if (!busId || !seatId || !name || !email) {
        console.error('Missing required metadata:', metadata);
        return res.status(400).json({ error: 'Missing required booking data' });
      }

      console.log('Processing booking for:', { name, email, busId, seatId });

      const bookingDetails = {
        email: data.customer?.email || email, // Use customer email or fallback to metadata
        name,
        phone,
        seatNumber,
        amount: data.amount / 100, // Convert from kobo to GHS
        reference: data.reference,
        status: data.status,
        paid_at: data.paid_at,
        from,
        to,
        departureTime,
        busId,
        seatId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      console.log('Saving booking details:', bookingDetails);

      // Save booking to Firestore
      await db.collection("bookings").doc(data.reference).set(bookingDetails);
      console.log('Booking saved to Firestore');

      // Update seat status in bus document
      try {
        const busRef = db.collection("buses").doc(busId);
        const busDoc = await busRef.get();

        if (busDoc.exists) {
          const busData = busDoc.data();
          const updatedSeats = busData.seats.map((seat) => {
            if (seat.id === seatId) {
              return {
                ...seat,
                status: "booked",
                bookedBy: name,
                bookedAt: new Date().toISOString(),
                reference: data.reference,
              };
            }
            return seat;
          });

          await busRef.update({ 
            seats: updatedSeats,
            updatedAt: new Date().toISOString()
          });
          console.log('Seat status updated');
        } else {
          console.error('Bus document not found:', busId);
        }
      } catch (seatUpdateError) {
        console.error('Error updating seat status:', seatUpdateError.message);
        // Continue with email sending even if seat update fails
      }

      // Send confirmation email
      try {
        await sendBookingConfirmationEmail(
          bookingDetails.email,
          "Your NextGenTransport Booking Confirmation",
          {
            name,
            email: bookingDetails.email,
            phone,
            from,
            to,
            departureTime,
            seatNumber,
            seatId,
            reference: data.reference,
            amount: data.amount / 100,
            paid_at: data.paid_at,
          }
        );
        console.log('Confirmation email sent');
      } catch (emailError) {
        console.error('Error sending confirmation email:', emailError.message);
        // Don't fail the webhook if email fails
      }

      console.log('Webhook processing completed successfully');
    } else {
      console.log('Webhook event not handled:', event.event);
    }

    res.sendStatus(200);
  } catch (error) {
    console.error("Error handling webhook:", error.message);
    console.error("Full error:", error);
    res.sendStatus(500); // Return 500 so Paystack will retry
  }
};

module.exports = { verifyPaystack, handleWebhook };