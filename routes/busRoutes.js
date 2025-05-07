const express = require("express");
const router = express.Router();
const { checkSeatAvailability } = require("../controllers/busController");

router.post("/check-seat", checkSeatAvailability);

module.exports = router;
