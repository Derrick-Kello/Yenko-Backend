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
  // UniGo royal blue and orange (matches frontend/unigo-site/src/index.css)
  darkBlue: "#102A5E",
  lightBlue: "#FF8A3D",
  yellow: "#FF8A3D", // accent on blue; kept the old key so every call site stays put
  white: "#ffffff",
  gray: "#4A67A6",
  lightGray: "#E3EAF6",
  black: "#000000",
};

/** "2026-12-18" → "Fri, 18 Dec 2026"; anything else passes through. */
function formatTravelDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ""));
  if (!m) return value || null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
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
 * @param {{channelName?: string, bus?: object|null}} [options]  `bus` is the `buses` row, for name and travel date
 */
function ticketFromBookingRows(rows, options = {}) {
  const first = rows[0];
  const bus = options.bus || null;
  return {
    reference: first.partner_ref || first.reference || first.id,
    scanCode: first.group_ref || first.id,
    passengerName: first.name,
    busName: [bus?.name, bus?.type].filter(Boolean).join(" · ") || null,
    travelDate: formatTravelDate(bus?.pickup_date),
    from: first.from_location,
    to: first.to_location,
    departureTime: first.departure_time,
    seatLabel: rows.map((r) => r.seat_number ?? r.seat_id).join(", "),
    seatCount: rows.length,
    amount: rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0),
    channelName: options.channelName || null,
  };
}

/**
 * @param {{
 *   reference: string, scanCode?: string, passengerName?: string,
 *   busName?: string|null, travelDate?: string|null, from?: string, to?: string,
 *   departureTime?: string, seatLabel?: string, seatCount?: number,
 *   amount?: number|string, channelName?: string|null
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

    const seatLabelText = Number(ticket.seatCount) > 1 ? "Seats:" : "Seat:";
    const amount = Number(ticket.amount);
    const amountText = Number.isFinite(amount) ? `GHC ${amount.toFixed(2)}` : `GHC ${text(ticket.amount)}`;

    // The ticket carries only the passenger, the bus and what was paid.
    const leftFields = [
      ["Passenger:", ticket.passengerName],
      ["Amount Paid:", amountText],
      [seatLabelText, ticket.seatLabel],
    ];
    const rightFields = [
      ["From:", ticket.from],
      ["To:", ticket.to],
      ["Bus:", ticket.busName],
      ["Date:", ticket.travelDate],
      ["Departure:", ticket.departureTime],
    ].filter(([label, value]) => (label !== "Bus:" && label !== "Date:") || value);

    const drawColumn = (fields, x, labelWidth, valueWidth) => {
      let y = startY;
      for (const [label, value] of fields) {
        y += drawField(label, value, x, y, labelWidth, valueWidth) + padding;
      }
      return y;
    };

    const leftBottom = drawColumn(leftFields, leftColX, leftLabelWidth, leftValueWidth);
    const rightBottom = drawColumn(rightFields, rightColX, rightLabelWidth, rightValueWidth);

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
