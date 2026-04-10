const axios = require("axios");
const { supabase } = require("../utils/supabase");
const cloudinary = require("../utils/cloudinary");

// ── Hardcoded for testing — replace with env vars for prod ──────────────────
const HUBTEL_AUTH = "Basic a29KelY2Njo3YjRlY2FlNzQxODc0ZjQ2YTVkMDVlNTEyZTZhOGE2Nw==";
const HUBTEL_MERCHANT_ACCOUNT_NUMBER = "2038533";
const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:5173";

// ─── Image Upload ─────────────────────────────────────────────────────────────

const uploadImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No image file provided." });
    }

    // Convert buffer to base64 data URI — more reliable than upload_stream
    const b64 = req.file.buffer.toString("base64");
    const dataUri = `data:${req.file.mimetype};base64,${b64}`;

    const result = await cloudinary.uploader.upload(dataUri, {
      folder: "unigo-storage-items",
      resource_type: "image",
      timeout: 60000,
    });

    return res.status(200).json({
      url: result.secure_url,
      publicId: result.public_id,
    });
  } catch (error) {
    console.error("Cloudinary upload error:", error);
    return res.status(500).json({ error: "Failed to upload image.", detail: error.message });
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

// ─── Initiate Storage Payment (Hubtel) ────────────────────────────────────────

const initiateStoragePayment = async (req, res) => {
  const { bookingData, totalAmount, clientReference } = req.body;

  if (!bookingData || !totalAmount || !clientReference) {
    return res.status(400).json({ error: "Missing required payment fields." });
  }

  try {
    const { studentName, email, phone, items, startDate, transportRef } = bookingData;

    // Persist a pending storage booking
    await supabase.from("storage_bookings").upsert({
      id: clientReference,
      reference: clientReference,
      student_name: studentName || "",
      email: email || "",
      phone: phone || "",
      items: items || [],
      start_date: startDate || new Date().toISOString(),
      total_amount: totalAmount,
      status: "pending",
      transport_ref: transportRef || null,
      has_transport: !!transportRef,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const payload = {
      totalAmount: Number(totalAmount),
      description: `UniGo Storage Booking – ${(items || []).length} item(s)`,
      callbackUrl: `${req.protocol}://${req.get("host")}/api/storage/payment-callback`,
      returnUrl: `${FRONTEND_URL}/storage/payment-return?ref=${clientReference}`,
      cancellationUrl: `${FRONTEND_URL}/storage/payment-return?ref=${clientReference}&cancelled=true`,
      merchantAccountNumber: HUBTEL_MERCHANT_ACCOUNT_NUMBER,
      clientReference,
    };

    const response = await axios.post(
      "https://payproxyapi.hubtel.com/items/initiate",
      payload,
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: HUBTEL_AUTH,
        },
      }
    );

    const hubtelData = response.data;

    if (hubtelData.responseCode !== "0000" && hubtelData.ResponseCode !== "0000") {
      return res.status(400).json({
        success: false,
        message: "Failed to initiate Hubtel checkout.",
        detail: hubtelData,
      });
    }

    const data = hubtelData.data || hubtelData.Data;

    return res.status(200).json({
      success: true,
      checkoutUrl: data.checkoutUrl || data.CheckoutUrl,
      checkoutDirectUrl: data.checkoutDirectUrl || data.CheckoutDirectUrl,
      checkoutId: data.checkoutId || data.CheckoutId,
      clientReference: data.clientReference || data.ClientReference,
    });
  } catch (error) {
    console.error("Hubtel storage initiate error:", error.response?.data || error.message);
    return res.status(500).json({ error: "Server error initiating storage payment." });
  }
};

// ─── Hubtel Storage Callback (server-to-server) ──────────────────────────────

const handleStorageCallback = async (req, res) => {
  const event = req.body;
  const data = event.Data || event.data;

  if (!data) {
    return res.sendStatus(200);
  }

  const status = data.Status || data.status;
  const clientReference = data.ClientReference || data.clientReference;
  const amount = data.Amount || data.amount;

  if (!clientReference) {
    return res.sendStatus(200);
  }

  const isSuccess =
    (event.ResponseCode === "0000" || event.responseCode === "0000") &&
    (status === "Success" || status === "success");

  try {
    const { data: booking } = await supabase
      .from("storage_bookings")
      .select("*")
      .eq("id", clientReference)
      .single();

    if (!booking || booking.status === "confirmed") {
      return res.sendStatus(200);
    }

    if (isSuccess) {
      await supabase
        .from("storage_bookings")
        .update({
          status: "confirmed",
          total_amount: amount || booking.total_amount,
          updated_at: new Date().toISOString(),
        })
        .eq("id", clientReference);
    } else {
      await supabase
        .from("storage_bookings")
        .update({ status: "failed", updated_at: new Date().toISOString() })
        .eq("id", clientReference);
    }
  } catch (err) {
    console.error("Error handling storage Hubtel callback:", err.message);
  }

  res.sendStatus(200);
};

// ─── Check Storage Payment Status ─────────────────────────────────────────────

const getStoragePaymentStatus = async (req, res) => {
  const { reference } = req.params;

  if (!reference) {
    return res.status(400).json({ error: "Reference is required." });
  }

  try {
    const { data: booking, error } = await supabase
      .from("storage_bookings")
      .select("*")
      .eq("id", reference)
      .single();

    if (error || !booking) {
      return res.status(404).json({ success: false, message: "Storage booking not found." });
    }

    return res.status(200).json({
      success: true,
      data: {
        reference: booking.reference,
        status: booking.status,
        total_amount: booking.total_amount,
        student_name: booking.student_name,
        email: booking.email,
        phone: booking.phone,
        items: booking.items,
        start_date: booking.start_date,
        transport_ref: booking.transport_ref,
      },
    });
  } catch (error) {
    console.error("Storage payment status error:", error.message);
    return res.status(500).json({ error: "Server error checking storage payment status." });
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
    const { error } = await supabase
      .from("storage_bookings")
      .update({ status, updated_at: new Date().toISOString() })
      .eq("id", id);

    if (error) throw error;
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error("Error updating storage booking status:", error.message);
    return res.status(500).json({ error: "Failed to update booking status." });
  }
};

module.exports = {
  uploadImage,
  deleteImage,
  initiateStoragePayment,
  handleStorageCallback,
  getStoragePaymentStatus,
  updateStorageBookingStatus,
};
