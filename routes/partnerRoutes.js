const express = require("express");
const router = express.Router();
const {
  requirePartnerKey,
  requirePartnerSecret,
  requirePortalToken,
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

// ─── Portal link (opened by a human in a browser; read-only) ──────────────────
// The token in the path is the credential — no header, so the link works when
// pasted straight into a browser. Rate limited because it is a bare URL.
router.get("/portal/:token", rateLimit(60), requirePortalToken, partnerController.getPortal);
// Docs the partner reads in their portal, and can download as .md (?download=1).
router.get("/portal/:token/docs/integration-guide.md", rateLimit(60), requirePortalToken, partnerController.getPartnerDoc("integration-guide"));
router.get("/portal/:token/docs/agent-prompt.md", rateLimit(60), requirePortalToken, partnerController.getPartnerDoc("agent-prompt"));
// Tight limit: reissuing invalidates the partner's current secret immediately.
router.post("/portal/:token/rotate-secret", rateLimit(5), requirePortalToken, partnerController.rotatePortalSecret);

module.exports = router;
