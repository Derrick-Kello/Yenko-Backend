const nodemailer = require("nodemailer");
const PDFDocument = require("pdfkit");
const fs = require("fs");
const path = require("path");
const { getGroupLink } = require("./whatsappGroups");

// Color scheme - Updated for Yenko Transport branding
const colors = {
    darkBlue: "#1e40af",      // Yenko primary blue
    lightBlue: "#3b82f6",     // Yenko secondary blue
    yellow: "#fbbf24",        // Yenko accent yellow
    white: "#ffffff",
    gray: "#6b7280",
    lightGray: "#e5e7eb",
    black: "#000000"
};

async function generatePDFBuffer(booking) {
    return new Promise((resolve) => {
        const doc = new PDFDocument({
            margins: { top: 50, bottom: 50, left: 50, right: 50 },
            size: "A4"
        });

        const buffers = [];
        doc.on("data", buffers.push.bind(buffers));
        doc.on("end", () => resolve(Buffer.concat(buffers)));

        // Helper function to draw text with proper wrapping
        function drawField(label, value, x, y, labelWidth, fieldWidth) {
            doc.fontSize(12).fillColor(colors.gray).text(label, x, y, { width: labelWidth, align: 'left' });

            // Calculate the y position for the value - on the same line as label
            const textY = y;

            // Draw the value with proper wrapping
            doc.fontSize(12)
                .fillColor(colors.black)
                .text(value, x + labelWidth, textY, {
                    width: fieldWidth,
                    align: 'left'
                });

            // Return height of content for proper spacing
            return Math.max(
                doc.heightOfString(label, { width: labelWidth }),
                doc.heightOfString(value, { width: fieldWidth })
            );
        }

        // Header with Yenko Transport branding
        doc.rect(0, 0, doc.page.width, 120)
            .fill(colors.darkBlue);

        doc.fontSize(24)
            .fillColor(colors.yellow)
            .text("YENKO TRANSPORT", 50, 45, { align: "center" });

        doc.fontSize(14)
            .fillColor(colors.white)
            .text("Safe & Reliable Student Transport", 50, 72, { align: "center" });

        doc.fontSize(16)
            .fillColor(colors.white)
            .text("Booking Receipt", 50, 95, { align: "center" });

        // Booking Reference - Highlighted Box with Yenko colors
        doc.rect(50, 140, doc.page.width - 100, 50)
            .fillAndStroke(colors.lightGray, colors.darkBlue);

        doc.fillColor(colors.darkBlue)
            .fontSize(14)
            .text("Booking Reference:", 70, 155);

        doc.fontSize(16)
            .fillColor(colors.darkBlue)
            .text(booking.reference, 220, 155, { bold: true });

        // Booking Details
        doc.fontSize(16)
            .fillColor(colors.darkBlue)
            .text("Booking Details", 50, 210);

        doc.moveTo(50, 235)
            .lineTo(doc.page.width - 50, 235)
            .stroke(colors.lightBlue);

        // Customer Information Section
        let startY = 250;
        const lineHeightBase = 25;
        const padding = 10;

        // Define columns with proper widths for better layout
        const leftColX = 50;
        const leftLabelWidth = 120;
        const leftValueWidth = 180;

        const rightColX = 360;
        const rightLabelWidth = 80;
        const rightValueWidth = 105;

        // Left column - customer information
        let currentY = startY;

        // Customer name
        let fieldHeight = drawField("Student Name:", booking.name, leftColX, currentY,
            leftLabelWidth, leftValueWidth);
        currentY += fieldHeight + padding;

        // Email - potentially long field that needs wrapping
        fieldHeight = drawField("Email:", booking.email, leftColX, currentY,
            leftLabelWidth, leftValueWidth);
        currentY += fieldHeight + padding;

        // Phone
        fieldHeight = drawField("Phone:", booking.phone, leftColX, currentY,
            leftLabelWidth, leftValueWidth);
        currentY += fieldHeight + padding;

        // Amount Paid
        fieldHeight = drawField("Amount Paid:", `GHC ${booking.amount}`, leftColX, currentY,
            leftLabelWidth, leftValueWidth);
        currentY += fieldHeight + padding;

        // Right column - journey details
        currentY = startY;

        // From
        fieldHeight = drawField("From:", booking.from, rightColX, currentY,
            rightLabelWidth, rightValueWidth);
        currentY += fieldHeight + padding;

        // To
        fieldHeight = drawField("To:", booking.to, rightColX, currentY,
            rightLabelWidth, rightValueWidth);
        currentY += fieldHeight + padding;

        // Departure
        fieldHeight = drawField("Departure:", booking.departureTime, rightColX, currentY,
            rightLabelWidth, rightValueWidth);
        currentY += fieldHeight + padding;

        // Seat
        fieldHeight = drawField("Seat:", booking.seatId, rightColX, currentY,
            rightLabelWidth, rightValueWidth);
        currentY += fieldHeight + padding;


        // Payment Date
        fieldHeight = drawField("Payment Date:", booking.paid_at, rightColX, currentY,
            rightLabelWidth, rightValueWidth);

        // Footer with Yenko branding
        const footerY = doc.page.height - 100;

        doc.rect(0, footerY, doc.page.width, 50)
            .fill(colors.darkBlue);

        doc.fillColor(colors.yellow)
            .fontSize(10)
            .text("Thank you for choosing Yenko Transport for your journey!", 50, footerY + 15, { align: "center" });

        doc.fillColor(colors.white)
            .fontSize(10)
            .text("Please present this receipt when boarding.", 50, footerY + 30, { align: "center" });

        doc.end();
    });
}

async function sendBookingConfirmationEmail(email, subject, booking) {
    const transporter = nodemailer.createTransporter({
        service: "Gmail",
        auth: {
            user: process.env.EMAIL_USER,
            pass: process.env.EMAIL_PASS,
        },
    });

    const groupLink = getGroupLink(booking.from, booking.to);

    // Format route names for display
    const fromCity = booking.from.split(" - ")[0];
    const toCity = booking.to.split(" - ")[0];

    const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Yenko Transport - Booking Confirmation</title>
      <style>
        body {
          font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
          line-height: 1.6;
          color: #333333;
          margin: 0;
          padding: 0;
          background-color: #f8fafc;
        }
        .email-container {
          max-width: 600px;
          margin: 0 auto;
          background-color: white;
          border-radius: 12px;
          overflow: hidden;
          box-shadow: 0 10px 25px rgba(0, 0, 0, 0.1);
        }
        .header {
          background: linear-gradient(135deg, #1e40af 0%, #3b82f6 100%);
          color: white;
          padding: 40px 20px;
          text-align: center;
        }
        .header h1 {
          margin: 0;
          font-size: 32px;
          font-weight: bold;
          color: #fbbf24;
          text-shadow: 2px 2px 4px rgba(0,0,0,0.3);
        }
        .header .tagline {
          margin: 8px 0 0;
          font-size: 14px;
          color: #e0f2fe;
        }
        .header p {
          margin: 15px 0 0;
          font-size: 18px;
          color: white;
        }
        .booking-id {
          background: linear-gradient(90deg, #fbbf24 0%, #f59e0b 100%);
          color: #1e40af;
          border-left: 5px solid #1e40af;
          padding: 20px;
          margin: 0;
          font-size: 18px;
          font-weight: bold;
          text-align: center;
        }
        .content {
          padding: 30px 20px;
        }
        .greeting {
          color: #1e40af;
          font-size: 20px;
          font-weight: 600;
          margin-bottom: 15px;
        }
        .booking-details {
          border: 2px solid #e5e7eb;
          border-radius: 12px;
          margin: 25px 0;
          overflow: hidden;
          box-shadow: 0 4px 6px rgba(0, 0, 0, 0.05);
        }
        .booking-details table {
          width: 100%;
          border-collapse: collapse;
        }
        .booking-details th {
          text-align: left;
          padding: 15px 20px;
          background: linear-gradient(90deg, #1e40af 0%, #3b82f6 100%);
          color: #fbbf24;
          font-weight: 700;
          font-size: 16px;
        }
        .booking-details td {
          padding: 15px 20px;
          border-bottom: 1px solid #e5e7eb;
        }
        .booking-details td:first-child {
          font-weight: 600;
          color: #374151;
          background-color: #f9fafb;
          width: 40%;
        }
        .booking-details tr:last-child td {
          border-bottom: none;
        }
        .booking-details tr:hover {
          background-color: #f8fafc;
        }
        .whatsapp-button {
          display: inline-block;
          background: linear-gradient(135deg, #25D366 0%, #20b358 100%);
          color: white;
          text-decoration: none;
          padding: 15px 25px;
          border-radius: 25px;
          font-weight: 600;
          margin: 20px 0;
          text-align: center;
          box-shadow: 0 4px 15px rgba(37, 211, 102, 0.3);
          transition: transform 0.2s ease;
        }
        .whatsapp-button:hover {
          transform: translateY(-2px);
          box-shadow: 0 6px 20px rgba(37, 211, 102, 0.4);
        }
        .important-note {
          background-color: #fef3c7;
          border-left: 4px solid #f59e0b;
          padding: 15px;
          margin: 20px 0;
          border-radius: 6px;
        }
        .contact-info {
          background-color: #f0f9ff;
          border: 1px solid #0ea5e9;
          padding: 20px;
          border-radius: 8px;
          margin: 20px 0;
        }
        .footer {
          background: linear-gradient(135deg, #1e40af 0%, #3b82f6 100%);
          color: white;
          text-align: center;
          padding: 25px 20px;
          font-size: 14px;
        }
        .footer .company-name {
          color: #fbbf24;
          font-weight: bold;
        }
        .route-badge {
          background: linear-gradient(90deg, #fbbf24 0%, #f59e0b 100%);
          color: #1e40af;
          padding: 4px 12px;
          border-radius: 20px;
          font-weight: bold;
          display: inline-block;
        }
      </style>
    </head>
    <body>
      <div class="email-container">
        <div class="header">
          <h1>YENKO TRANSPORT</h1>
          <p class="tagline">Safe & Reliable Student Transport</p>
          <p>🎟️ Booking Confirmation</p>
        </div>
        
        <div class="booking-id">
          🎫 Booking Reference: ${booking.reference}
        </div>
        
        <div class="content">
          <h2 class="greeting">Dear ${booking.name},</h2>
          <p>Thank you for choosing Yenko Transport! Your journey from <span class="route-badge">${fromCity} → ${toCity}</span> has been successfully confirmed.</p>
          
          <div class="booking-details">
            <table>
              <tr>
                <th colspan="2">🚌 Journey Details</th>
              </tr>
              <tr>
                <td>📍 <strong>From:</strong></td>
                <td>${booking.from}</td>
              </tr>
              <tr>
                <td>🎯 <strong>To:</strong></td>
                <td>${booking.to}</td>
              </tr>
              <tr>
                <td>🕐 <strong>Departure Time:</strong></td>
                <td>${booking.departureTime}</td>
              </tr>
              <tr>
                <td>💺 <strong>Seat Number:</strong></td>
                <td>${booking.seatId}</td>
              </tr>
              <tr>
                <td>💰 <strong>Amount Paid:</strong></td>
                <td>₵${booking.amount}</td>
              </tr>
              <tr>
                <td>📅 <strong>Booking Date:</strong></td>
                <td>${booking.paid_at}</td>
              </tr>
            </table>
          </div>
          
          <div class="important-note">
            <strong>📋 Important:</strong> Please find your official booking receipt attached. We recommend arriving at your pickup point at least 30 minutes before departure time.
          </div>
          
          ${
        groupLink
            ? `<div style="text-align: center;">
                   <a href="${groupLink}" class="whatsapp-button">
                     📱 Join ${fromCity} ↔ ${toCity} WhatsApp Group
                   </a>
                   <p style="font-size: 14px; color: #6b7280;">Stay updated with real-time departure notifications and connect with fellow passengers!</p>
                 </div>`
            : ""
    }
          
          <div class="contact-info">
            <strong>📞 Need Help?</strong><br>
            If you have any questions about your trip, our customer support team is here to help:<br>
            <strong>Email:</strong> <a href="mailto:support@yenkotransport.com" style="color: #1e40af;">support@yenkotransport.com</a><br>
            <strong>Phone:</strong> <a href="tel:+233533965429" style="color: #1e40af;">+233 53 396 5429</a>
          </div>
          
          <p style="margin-top: 25px;">We're committed to providing you with a safe, comfortable, and reliable journey. Thank you for trusting Yenko Transport with your travel needs!</p>
          
          <p style="color: #1e40af; font-weight: 600;">Safe travels,<br>The Yenko Transport Team 🚌</p>
        </div>
        
        <div class="footer">
          <p>&copy; ${new Date().getFullYear()} <span class="company-name">Yenko Transport</span>. All rights reserved.</p>
          <p style="font-size: 12px; margin-top: 5px;">Your trusted partner for student transportation</p>
        </div>
      </div>
    </body>
    </html>
  `;

    const pdfBuffer = await generatePDFBuffer(booking);

    await transporter.sendMail({
        from: `"Yenko Transport" <${process.env.EMAIL_USER}>`,
        to: email,
        subject,
        html: htmlContent,
        attachments: [
            {
                filename: "yenko-transport-receipt.pdf",
                content: pdfBuffer,
                contentType: "application/pdf",
            },
        ],
    });
}

module.exports = { sendBookingConfirmationEmail };