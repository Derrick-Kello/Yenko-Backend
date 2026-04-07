// controllers/busController.js
const { supabase } = require("../utils/supabase");

const checkSeatAvailability = async (req, res) => {
  const { busId, seatId } = req.body;

  try {
    const { data: bus, error } = await supabase
      .from("buses")
      .select("seats")
      .eq("id", busId)
      .single();

    if (error || !bus) {
      return res.status(404).json({ success: false, message: "Bus not found." });
    }

    const seat = bus.seats.find((s) => s.id === seatId);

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
