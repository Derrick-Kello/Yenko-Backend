const express = require("express");
const router = express.Router();
const {
  requirePartnerKey,
  requirePartnerSecret,
  rateLimit,
} = require("../middleware/partnerAuth");
const partnerController = require("../controllers/partnerController");

// ─── Publishable key (the partner's app calls these directly) ─────────────────
// Reads are cheap and chatty; writes are tighter because the publishable key is
// extractable from a shipped app binary.
router.get("/locations", requirePartnerKey, rateLimit(60), partnerController.listLocations);
router.get("/trips", requirePartnerKey, rateLimit(120), partnerController.listTrips);
router.get("/trips/:busId/seats", requirePartnerKey, rateLimit(120), partnerController.getTripSeats);

router.post("/bookings", requirePartnerKey, rateLimit(20), partnerController.createBooking);
router.post("/bookings/:groupRef/pay", requirePartnerKey, rateLimit(20), partnerController.startPayment);
router.post("/bookings/:groupRef/cancel", requirePartnerKey, rateLimit(30), partnerController.cancelBooking);

router.get("/bookings", requirePartnerKey, rateLimit(60), partnerController.listBookings);
router.get("/bookings/:groupRef", requirePartnerKey, rateLimit(120), partnerController.getBooking);
router.get("/bookings/:groupRef/ticket.pdf", requirePartnerKey, rateLimit(30), partnerController.getTicketPdf);

// ─── Secret key (server-to-server only) ───────────────────────────────────────
router.get("/earnings", requirePartnerSecret, rateLimit(60), partnerController.getEarnings);

module.exports = router;
