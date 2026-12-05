const express = require("express");
const router = express.Router();
const {
  initiatePayment,
  complimentaryBooking,
  getPaymentStatus,
  getTransactionStatus,
  getTicketPdf,
  regenerateTicket,
} = require("../controllers/paymentController");

router.post("/initiate", initiatePayment);
router.post("/complimentary", complimentaryBooking);
// POST /api/payment/callback is registered in index.js with raw body parser (Hubtel may not use JSON-only bodies).
router.get("/status/:reference", getPaymentStatus);
router.get("/transaction-status/:reference", getTransactionStatus);
// The official ticket. Email has never delivered on this deployment, so this is
// the actual delivery mechanism — the site pulls it as soon as payment confirms.
router.get("/ticket/:reference", getTicketPdf);
// Dashboard only (signed-in owner), capped at two per booking.
router.post("/ticket/:reference/regenerate", regenerateTicket);

module.exports = router;
