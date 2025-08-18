const express = require("express");
const router = express.Router();
const { verifyPaystack, handleWebhook } = require("../controllers/paymentController");

// Regular JSON parsing for verify endpoint
router.post("/verify", express.json(), verifyPaystack);

// Raw body parsing for webhook (required for signature verification)
router.post("/webhook", express.raw({ type: 'application/json' }), (req, res, next) => {
  // Convert raw body back to JSON for processing
  try {
    req.body = JSON.parse(req.body);
    next();
  } catch (error) {
    console.error('Error parsing webhook body:', error);
    res.sendStatus(400);
  }
}, handleWebhook);

module.exports = router;