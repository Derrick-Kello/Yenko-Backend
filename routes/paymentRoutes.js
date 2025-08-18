const express = require("express");
const router = express.Router();
const { verifyPaystack, handleWebhook } = require("../controllers/paymentController");

router.post("/verify", verifyPaystack);
router.post("/webhook", handleWebhook);

module.exports = router;
