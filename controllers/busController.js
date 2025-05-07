// controllers/busController.js
const { db } = require("../utils/firebase");

const checkSeatAvailability = async (req, res) => {
  const { busId, seatId } = req.body;

  try {
    const busDoc = await db.collection("buses").doc(busId).get();

    if (!busDoc.exists) {
      return res.status(404).json({ success: false, message: "Bus not found." });
    }

    const busData = busDoc.data();
    const seat = busData.seats.find(seat => seat.id === seatId);

    if (!seat) {
      return res.status(404).json({ success: false, message: "Seat not found." });
    }

    if (seat.status === "booked") {
      return res.status(409).json({ success: false, message: "Seat already booked." });
    }

    return res.status(200).json({ success: true, message: "Seat is available." });

  } catch (error) {
    console.error("Error checking seat availability:", error.message);
    return res.status(500).json({ success: false, message: "Server error." });
  }
};

module.exports = { checkSeatAvailability };
