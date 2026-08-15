const express = require("express");
const router = express.Router();
const { checkSeatAvailability, getBusAvailability } = require("../controllers/busController");

router.post("/check-seat", checkSeatAvailability);
// Live seat state including holds taken by other channels (partner apps).
router.get("/:busId/availability", getBusAvailability);

module.exports = router;
