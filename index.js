require("dotenv").config();
const express = require("express");
const cors = require("cors");
const bodyParser = require("body-parser");
const paymentRoutes = require("./routes/paymentRoutes");
const busRoutes = require("./routes/busRoutes");
const storageRoutes = require("./routes/storageRoutes");

const app = express();

app.use(cors());
app.use(bodyParser.json({ limit: "20mb" }));
app.use(bodyParser.urlencoded({ extended: false, limit: "20mb" }));

app.use("/api/payment", paymentRoutes);
app.use("/api/bus", busRoutes);
app.use("/api/storage", storageRoutes);

app.use((err, req, res, _next) => {
  console.error("Unhandled server error:", err.message);
  if (!res.headersSent) {
    res.status(500).json({ error: "Internal server error." });
  }
});

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
