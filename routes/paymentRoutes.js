const express = require("express");
const router = express.Router();
const {
  initiatePayment,
  handleCallback,
  getPaymentStatus,
  getTransactionStatus,
} = require("../controllers/paymentController");

router.post("/initiate", initiatePayment);
router.post("/callback", handleCallback);
router.get("/status/:reference", getPaymentStatus);
router.get("/transaction-status/:reference", getTransactionStatus);

module.exports = router;
