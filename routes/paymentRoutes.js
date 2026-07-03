const express = require("express");
const router = express.Router();
const {
  initiatePayment,
  complimentaryBooking,
  getPaymentStatus,
  getTransactionStatus,
} = require("../controllers/paymentController");

router.post("/initiate", initiatePayment);
router.post("/complimentary", complimentaryBooking);
// POST /api/payment/callback is registered in index.js with raw body parser (Hubtel may not use JSON-only bodies).
router.get("/status/:reference", getPaymentStatus);
router.get("/transaction-status/:reference", getTransactionStatus);

module.exports = router;
