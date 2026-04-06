const axios = require("axios");
const { db } = require("../utils/firebase");
const cloudinary = require("../utils/cloudinary");

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;

// ─── Image Upload ────────────────────────────────────────────────────────────

const uploadImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No image file provided." });
    }

    // Upload buffer to Cloudinary
    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder: "unigo-storage-items", resource_type: "image" },
        (error, result) => {
          if (error) return reject(error);
          resolve(result);
        }
      );
      stream.end(req.file.buffer);
    });

    return res.status(200).json({
      url: result.secure_url,
      publicId: result.public_id,
    });
  } catch (error) {
    console.error("Cloudinary upload error:", error.message);
    return res.status(500).json({ error: "Failed to upload image." });
  }
};

// ─── Delete Image ─────────────────────────────────────────────────────────────

const deleteImage = async (req, res) => {
  const { publicId } = req.body;
  if (!publicId) return res.status(400).json({ error: "publicId is required." });

  try {
    await cloudinary.uploader.destroy(publicId);
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error("Cloudinary delete error:", error.message);
    return res.status(500).json({ error: "Failed to delete image." });
  }
};

// ─── Verify Storage Payment ───────────────────────────────────────────────────

const verifyStoragePayment = async (req, res) => {
  const { reference, bookingData } = req.body;

  if (!reference) {
    return res.status(400).json({ error: "Payment reference is required." });
  }

  try {
    const response = await axios.get(
      `https://api.paystack.co/transaction/verify/${reference}`,
      {
        headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}` },
      }
    );

    const data = response.data.data;

    if (data.status !== "success") {
      return res.status(400).json({ success: false, message: "Payment not successful." });
    }

    if (bookingData) {
      try {
        const {
          studentName,
          email,
          phone,
          items,
          startDate,
          totalAmount,
          transportRef,
        } = bookingData;

        await db.collection("storageBookings").doc(reference).set(
          {
            reference,
            studentName: studentName || "",
            email: email || data.customer?.email || "",
            phone: phone || "",
            items: items || [],
            startDate: startDate || new Date().toISOString(),
            totalAmount: data.amount / 100,
            status: "confirmed",
            transportRef: transportRef || null,
            hasTransport: !!transportRef,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      } catch (dbErr) {
        console.error("Error saving storage booking:", dbErr.message);
      }
    }

    return res.status(200).json({
      success: true,
      message: "Storage payment verified successfully.",
      data: {
        reference: data.reference,
        amount: data.amount / 100,
        status: data.status,
        paid_at: data.paid_at,
      },
    });
  } catch (error) {
    console.error("Storage payment verification error:", error.response?.data || error.message);
    return res.status(500).json({ error: "Server error verifying payment." });
  }
};

// ─── Update Storage Booking Status (Admin) ────────────────────────────────────

const updateStorageBookingStatus = async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  const validStatuses = ["confirmed", "active", "completed", "cancelled"];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ error: "Invalid status." });
  }

  try {
    await db.collection("storageBookings").doc(id).update({
      status,
      updatedAt: new Date().toISOString(),
    });
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error("Error updating storage booking status:", error.message);
    return res.status(500).json({ error: "Failed to update booking status." });
  }
};

module.exports = {
  uploadImage,
  deleteImage,
  verifyStoragePayment,
  updateStorageBookingStatus,
};
