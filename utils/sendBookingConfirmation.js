const nodemailer = require("nodemailer");
const PDFDocument = require("pdfkit");
const fs = require("fs");
const path = require("path");
const { getGroupLink } = require("./whatsappGroups");

// Color scheme
const colors = {
  darkBlue: "#1a365d",
  lightBlue: "#3182ce",
  white: "#ffffff",
  gray: "#718096",
  lightGray: "#e2e8f0",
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
    
    // Header
    doc.rect(0, 0, doc.page.width, 120)
       .fill(colors.darkBlue);
    
    doc.fontSize(24)
       .fillColor(colors.white)
       .text("NextGenTransport", 50, 50, { align: "center" });
    
    doc.fontSize(16)
       .fillColor(colors.white)
       .text("Booking Receipt", 50, 80, { align: "center" });
    
    // Booking Reference - Highlighted Box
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
    let fieldHeight = drawField("Customer Name:", booking.name, leftColX, currentY, 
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
    fieldHeight = drawField("Amount Paid:", `₵${booking.amount}`, leftColX, currentY, 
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
    
    // Pickup Date (fixed typo from original code)
    fieldHeight = drawField("Pickup Date:", booking.pickupDate, rightColX, currentY, 
                            rightLabelWidth, rightValueWidth);
    currentY += fieldHeight + padding;
    
    // Payment Date
    fieldHeight = drawField("Payment Date:", booking.paid_at, rightColX, currentY, 
                            rightLabelWidth, rightValueWidth);
    
    // Footer
    const footerY = doc.page.height - 100;
    
    doc.rect(0, footerY, doc.page.width, 50)
       .fill(colors.darkBlue);
    
    doc.fillColor(colors.white)
       .fontSize(10)
       .text("Thank you for choosing NextGenTransport for your journey!", 50, footerY + 15, { align: "center" });
    
    doc.fillColor(colors.white)
       .fontSize(10)
       .text("Please present this receipt when boarding.", 50, footerY + 30, { align: "center" });

    doc.end();
  });
}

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
      <title>NextGenTransport - Booking Confirmation</title>
      <style>
        body {
          font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
          line-height: 1.6;
          color: #333333;
          margin: 0;
          padding: 0;
          background-color: #f5f7fa;
        }
        .email-container {
          max-width: 600px;
          margin: 0 auto;
          background-color: white;
          border-radius: 8px;
          overflow: hidden;
          box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
        }
        .header {
          background-color: #1a365d;
          color: white;
          padding: 30px 20px;
          text-align: center;
        }
        .header h1 {
          margin: 0;
          font-size: 28px;
        }
        .header p {
          margin: 10px 0 0;
          font-size: 16px;
        }
        .booking-id {
          background-color: #e2e8f0;
          border-left: 5px solid #3182ce;
          padding: 15px 20px;
          margin: 0;
          font-size: 16px;
        }
        .content {
          padding: 20px;
        }
        .booking-details {
          border: 1px solid #e2e8f0;
          border-radius: 6px;
          margin-bottom: 20px;
        }
        .booking-details table {
          width: 100%;
          border-collapse: collapse;
        }
        .booking-details th {
          text-align: left;
          padding: 12px 15px;
          background-color: #f1f5f9;
          border-bottom: 1px solid #e2e8f0;
          color: #475569;
          font-weight: 600;
        }
        .booking-details td {
          padding: 12px 15px;
          border-bottom: 1px solid #e2e8f0;
        }
        .booking-details tr:last-child td {
          border-bottom: none;
        }
        .whatsapp-button {
          display: inline-block;
          background-color: #25D366;
          color: white;
          text-decoration: none;
          padding: 12px 20px;
          border-radius: 6px;
          font-weight: 600;
          margin-top: 15px;
        }
        .footer {
          background-color: #1a365d;
          color: white;
          text-align: center;
          padding: 15px 20px;
          font-size: 14px;
        }
      </style>
    </head>
    <body>
      <div class="email-container">
        <div class="header">
          <h1>NextGenTransport</h1>
          <p>🎟️ Booking Confirmation</p>
        </div>
        
        <p class="booking-id">Booking Reference: <strong>${booking.reference}</strong></p>
        
        <div class="content">
          <h2>Dear ${booking.name},</h2>
          <p>Thank you for booking with NextGenTransport. Your trip from <strong>${fromCity}</strong> to <strong>${toCity}</strong> has been successfully confirmed.</p>
          
          <div class="booking-details">
            <table>
              <tr>
                <th colspan="2">Journey Details</th>
              </tr>
              <tr>
                <td><strong>From:</strong></td>
                <td>${booking.from}</td>
              </tr>
              <tr>
                <td><strong>To:</strong></td>
                <td>${booking.to}</td>
              </tr>
              <tr>
                <td><strong>Departure Date:</strong></td>
                <td>${booking.pickupDate}</td>
              </tr>
              <tr>
                <td><strong>Departure Time:</strong></td>
                <td>${booking.departureTime}</td>
              </tr>
              <tr>
                <td><strong>Seat:</strong></td>
                <td>${booking.seatId}</td>
              </tr>
              <tr>
                <td><strong>Amount Paid:</strong></td>
                <td>₵${booking.amount}</td>
              </tr>
              <tr>
                <td><strong>Date:</strong></td>
                <td>${booking.paid_at}</td>
              </tr>
            </table>
          </div>
          
          <p>Please find your booking receipt attached. We recommend arriving at least 30 minutes before departure.</p>
          
          ${
            groupLink
              ? `<p><a href="${groupLink}" class="whatsapp-button">Join the ${fromCity} ↔ ${toCity} WhatsApp Group</a></p>`
              : ""
          }
          
          <p>If you have any questions regarding your trip, please contact our customer service at <a href="mailto:support@nextgentransport.com">support@nextgentransport.com</a> or call us at +233-XX-XXX-XXXX.</p>
          
          <p>We look forward to welcoming you aboard!</p>
          
          <p>Best regards,<br>NextGenTransport Team</p>
        </div>
        
        <div class="footer">
          <p>&copy; ${new Date().getFullYear()} NextGenTransport. All rights reserved.</p>
        </div>
      </div>
    </body>
    </html>
  `;
  
  const pdfBuffer = await generatePDFBuffer(booking);
  
  await transporter.sendMail({
    from: `"NextGenTransport" <${process.env.EMAIL_USER}>`,
    to: email,
    subject,
    html: htmlContent,
    attachments: [
      {
        filename: "booking-receipt.pdf",
        content: pdfBuffer,
        contentType: "application/pdf",
      },
    ],
  });
}

module.exports = { sendBookingConfirmationEmail };