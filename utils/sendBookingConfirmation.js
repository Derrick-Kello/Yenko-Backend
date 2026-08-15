const nodemailer = require("nodemailer");
const { getGroupLink } = require("./whatsappGroups");
const { buildTicketPdf } = require("./ticketPdf");

async function sendBookingConfirmationEmail(email, subject, booking) {
    const transporter = nodemailer.createTransport({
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

    // Same document the partner apps let the passenger download.
    const pdfBuffer = await buildTicketPdf({
        reference: booking.reference,
        scanCode: booking.scanCode || booking.reference,
        passengerName: booking.name,
        email: booking.email,
        phone: booking.phone,
        from: booking.from,
        to: booking.to,
        departureTime: booking.departureTime,
        seatLabel: booking.seatId,
        seatCount: String(booking.seatId || "").split(",").length,
        amount: booking.amount,
        paidAt: booking.paid_at,
        channelName: booking.channelName || null,
    });

    await transporter.sendMail({
        from: `"Yenko Transport" <${process.env.EMAIL_USER}>`,
        to: email,
        subject,
        html: htmlContent,
        attachments: [
            {
                filename: "unigo-transport-ticket.pdf",
                content: pdfBuffer,
                contentType: "application/pdf",
            },
        ],
    });
}

module.exports = { sendBookingConfirmationEmail };