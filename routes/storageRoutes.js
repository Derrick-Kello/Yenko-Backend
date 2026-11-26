const express = require("express");
const multer = require("multer");
const {
  uploadImage,
  deleteImage,
  initiateStoragePayment,
  getStoragePaymentStatus,
  updateStorageBookingStatus,
  updateStorageBookingDates,
} = require("../controllers/storageController");

const router = express.Router();

// multer — store in memory buffer (no disk writes needed before Cloudinary upload)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB max
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith("image/")) {
      return cb(new Error("Only image files are allowed."), false);
    }
    cb(null, true);
  },
});

router.post("/upload-image", upload.single("image"), uploadImage);
router.post("/delete-image", deleteImage);
router.post("/initiate-payment", initiateStoragePayment);
// POST /api/storage/payment-callback is registered in index.js with raw body parser.
router.get("/payment-status/:reference", getStoragePaymentStatus);
router.patch("/bookings/:id/status", updateStorageBookingStatus);
router.patch("/bookings/:id/dates", updateStorageBookingDates);

module.exports = router;
