/**
 * Reads POST /initiate bodies from our frontend (camelCase) and tolerates snake_case.
 */
function normalizeInitiateBody(req) {
  const raw = req.body;
  const b =
    raw && typeof raw === "object" && !Buffer.isBuffer(raw) && !Array.isArray(raw) ? raw : {};
  return {
    clientReference: b.clientReference ?? b.client_reference,
    totalAmount: b.totalAmount ?? b.total_amount,
    bookingData: b.bookingData ?? b.booking_data,
  };
}

/**
 * Validates fields for bus or storage Hubtel initiate. Does not treat 0 as "missing".
 */
function validateInitiateFields({ clientReference, totalAmount, bookingData }) {
  const ref = clientReference != null ? String(clientReference).trim() : "";
  if (!ref) {
    return {
      ok: false,
      response: {
        error: "Missing required payment fields.",
        detail: "clientReference is required.",
      },
    };
  }

  if (bookingData == null || typeof bookingData !== "object" || Array.isArray(bookingData)) {
    return {
      ok: false,
      response: {
        error: "Missing required payment fields.",
        detail: "bookingData must be a JSON object.",
      },
    };
  }

  const amt =
    totalAmount === null || totalAmount === undefined || totalAmount === ""
      ? NaN
      : Number(totalAmount);

  if (!Number.isFinite(amt)) {
    return {
      ok: false,
      response: {
        error: "Missing required payment fields.",
        detail: "totalAmount must be a valid number (check cart / fare values).",
      },
    };
  }

  if (amt <= 0) {
    return {
      ok: false,
      response: {
        error: "Invalid payment amount.",
        detail: "totalAmount must be greater than zero after discounts and fees.",
      },
    };
  }

  return { ok: true, clientReference: ref, totalAmount: amt, bookingData };
}

module.exports = { normalizeInitiateBody, validateInitiateFields };
