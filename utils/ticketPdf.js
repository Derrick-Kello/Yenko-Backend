/**
 * The one UniGo ticket document.
 *
 * Used by both the confirmation email (utils/sendBookingConfirmation.js) and
 * the partner ticket download (GET /api/partner/v1/bookings/:groupRef/ticket.pdf),
 * so a passenger's emailed ticket and their in-app download are the same artifact.
 *
 * A ticket covers one payment, which may span several seats.
 */
const PDFDocument = require("pdfkit");
const QRCode = require("qrcode");

const colors = {
  darkBlue: "#1e40af",
  lightBlue: "#3b82f6",
  yellow: "#fbbf24",
  white: "#ffffff",
  gray: "#6b7280",
  lightGray: "#e5e7eb",
  black: "#000000",
};

/** ISO timestamps are unreadable on a printed ticket. Non-ISO input passes through. */
function formatTimestamp(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Africa/Accra",
  });
}

/** Boarding staff scan this; keep it short and unambiguous. */
async function qrPngBuffer(text) {
  try {
    return await QRCode.toBuffer(String(text), {
      type: "png",
      errorCorrectionLevel: "M",
      margin: 1,
      width: 220,
      color: { dark: "#000000ff", light: "#ffffffff" },
    });
  } catch (err) {
    console.warn("[ticketPdf] QR generation failed, ticket will render without it:", err.message);
    return null;
  }
}

/**
 * Normalize the DB rows of one payment into a ticket.
 * @param {Array<object>} rows  `bookings` rows sharing a group_ref (or a single row)
 * @param {{channelName?: string}} [options]
 */
function ticketFromBookingRows(rows, options = {}) {
  const first = rows[0];
  return {
    reference: first.partner_ref || first.reference || first.id,
    scanCode: first.group_ref || first.id,
    passengerName: first.name,
    email: first.email,
    phone: first.phone,
    from: first.from_location,
    to: first.to_location,
    departureTime: first.departure_time,
    seatLabel: rows.map((r) => r.seat_number ?? r.seat_id).join(", "),
    seatCount: rows.length,
    amount: rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0),
    paidAt: first.paid_at,
    channelName: options.channelName || null,
  };
}

/**
 * @param {{
 *   reference: string, scanCode?: string, passengerName?: string, email?: string,
 *   phone?: string, from?: string, to?: string, departureTime?: string,
 *   seatLabel?: string, seatCount?: number, amount?: number|string,
 *   paidAt?: string, channelName?: string|null
 * }} ticket
 * @returns {Promise<Buffer>}
 */
async function buildTicketPdf(ticket) {
  const qr = await qrPngBuffer(ticket.scanCode || ticket.reference);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      margins: { top: 50, bottom: 50, left: 50, right: 50 },
      size: "A4",
    });

    const buffers = [];
    doc.on("data", buffers.push.bind(buffers));
    doc.on("end", () => resolve(Buffer.concat(buffers)));
    doc.on("error", reject);

    const text = (value) => (value == null || value === "" ? "—" : String(value));

    /** Label + value on one line; returns the height consumed. */
    function drawField(label, value, x, y, labelWidth, fieldWidth) {
      doc.fontSize(12).fillColor(colors.gray).text(label, x, y, { width: labelWidth, align: "left" });
      doc
        .fontSize(12)
        .fillColor(colors.black)
        .text(text(value), x + labelWidth, y, { width: fieldWidth, align: "left" });

      return Math.max(
        doc.heightOfString(label, { width: labelWidth }),
        doc.heightOfString(text(value), { width: fieldWidth })
      );
    }

    // ── Header ───────────────────────────────────────────────────────────────
    doc.rect(0, 0, doc.page.width, 120).fill(colors.darkBlue);

    doc.fontSize(24).fillColor(colors.yellow).text("UNIGO TRANSPORT", 50, 45, { align: "center" });
    doc.fontSize(14).fillColor(colors.white).text("Safe & Reliable Student Transport", 50, 72, { align: "center" });
    doc.fontSize(16).fillColor(colors.white).text("Bus Ticket", 50, 95, { align: "center" });

    // ── Reference ────────────────────────────────────────────────────────────
    doc.rect(50, 140, doc.page.width - 100, 50).fillAndStroke(colors.lightGray, colors.darkBlue);
    doc.fillColor(colors.darkBlue).fontSize(14).text("Booking Reference:", 70, 155);
    doc.fontSize(16).fillColor(colors.darkBlue).text(text(ticket.reference), 220, 155);

    // ── Details ──────────────────────────────────────────────────────────────
    doc.fontSize(16).fillColor(colors.darkBlue).text("Booking Details", 50, 210);
    doc.moveTo(50, 235).lineTo(doc.page.width - 50, 235).stroke(colors.lightBlue);

    const startY = 250;
    const padding = 10;

    const leftColX = 50;
    const leftLabelWidth = 120;
    const leftValueWidth = 180;

    const rightColX = 360;
    const rightLabelWidth = 80;
    const rightValueWidth = 105;

    let currentY = startY;
    currentY += drawField("Student Name:", ticket.passengerName, leftColX, currentY, leftLabelWidth, leftValueWidth) + padding;
    currentY += drawField("Email:", ticket.email, leftColX, currentY, leftLabelWidth, leftValueWidth) + padding;
    currentY += drawField("Phone:", ticket.phone, leftColX, currentY, leftLabelWidth, leftValueWidth) + padding;
    currentY += drawField("Amount Paid:", `GHC ${text(ticket.amount)}`, leftColX, currentY, leftLabelWidth, leftValueWidth) + padding;
    const leftBottom = currentY;

    const seatLabelText = Number(ticket.seatCount) > 1 ? "Seats:" : "Seat:";

    currentY = startY;
    currentY += drawField("From:", ticket.from, rightColX, currentY, rightLabelWidth, rightValueWidth) + padding;
    currentY += drawField("To:", ticket.to, rightColX, currentY, rightLabelWidth, rightValueWidth) + padding;
    currentY += drawField("Departure:", ticket.departureTime, rightColX, currentY, rightLabelWidth, rightValueWidth) + padding;
    currentY += drawField(seatLabelText, ticket.seatLabel, rightColX, currentY, rightLabelWidth, rightValueWidth) + padding;
    currentY += drawField("Paid:", formatTimestamp(ticket.paidAt), rightColX, currentY, rightLabelWidth, rightValueWidth);
    const rightBottom = currentY;

    // ── QR ───────────────────────────────────────────────────────────────────
    if (qr) {
      const qrY = Math.max(leftBottom, rightBottom) + 30;
      const qrSize = 120;
      const qrX = (doc.page.width - qrSize) / 2;
      doc.image(qr, qrX, qrY, { width: qrSize, height: qrSize });
      doc
        .fontSize(9)
        .fillColor(colors.gray)
        .text("Present this code when boarding", 50, qrY + qrSize + 8, { align: "center" });
    }

    // ── Footer ───────────────────────────────────────────────────────────────
    const footerY = doc.page.height - 100;
    doc.rect(0, footerY, doc.page.width, 50).fill(colors.darkBlue);

    doc
      .fillColor(colors.yellow)
      .fontSize(10)
      .text("Thank you for choosing UniGo Transport for your journey!", 50, footerY + 15, { align: "center" });

    // The channel label travels onto the printed ticket, so terminal staff can
    // see which partner sold the seat.
    doc
      .fillColor(colors.white)
      .fontSize(10)
      .text(
        ticket.channelName
          ? `Booked via ${ticket.channelName} · Please present this ticket when boarding.`
          : "Please present this ticket when boarding.",
        50,
        footerY + 30,
        { align: "center" }
      );

    doc.end();
  });
}

module.exports = { buildTicketPdf, ticketFromBookingRows };
