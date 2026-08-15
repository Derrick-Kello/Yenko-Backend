// controllers/busController.js
const { supabase } = require("../utils/supabase");
const { getHeldSeatIds } = require("../utils/seatHolds");

/**
 * Pre-checkout guard used by the UniGo site.
 *
 * A seat is unavailable if it is already `booked`, or if another checkout — on
 * the site or on a partner app — is currently holding it. `reference` lets a
 * checkout re-check its own seat without tripping over its own hold.
 */
const checkSeatAvailability = async (req, res) => {
  const { busId, seatId, reference } = req.body;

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

    const heldSeatIds = await getHeldSeatIds(busId, reference);
    if (heldSeatIds.has(seatId)) {
      return res.status(409).json({
        success: false,
        message: "Someone is paying for this seat right now. Please choose another.",
      });
    }

    return res.status(200).json({ success: true, message: "Seat is available." });
  } catch (error) {
    console.error("Error checking seat availability:", error.message);
    return res.status(500).json({ success: false, message: "Server error." });
  }
};

/**
 * Live availability for a bus: which seats are booked, which are mid-checkout.
 * The site reads buses straight from Supabase, which cannot see holds, so this
 * endpoint is how it learns about seats another channel is currently selling.
 */
const getBusAvailability = async (req, res) => {
  const { busId } = req.params;

  try {
    const { data: bus, error } = await supabase
      .from("buses")
      .select("id, seats, total_seats, booking_open")
      .eq("id", busId)
      .maybeSingle();

    if (error) throw error;
    if (!bus) return res.status(404).json({ success: false, message: "Bus not found." });

    const heldSeatIds = await getHeldSeatIds(busId);
    const seats = (Array.isArray(bus.seats) ? bus.seats : []).map((seat) => ({
      id: seat.id,
      number: seat.number,
      status:
        String(seat.status || "").toLowerCase() === "booked"
          ? "booked"
          : heldSeatIds.has(seat.id)
          ? "held"
          : "available",
    }));

    return res.status(200).json({
      success: true,
      data: {
        busId: bus.id,
        bookingOpen: bus.booking_open !== false,
        totalSeats: bus.total_seats ?? seats.length,
        seatsAvailable: seats.filter((s) => s.status === "available").length,
        heldSeatIds: [...heldSeatIds],
        seats,
      },
    });
  } catch (error) {
    console.error("Error loading bus availability:", error.message);
    return res.status(500).json({ success: false, message: "Server error." });
  }
};

module.exports = { checkSeatAvailability, getBusAvailability };
