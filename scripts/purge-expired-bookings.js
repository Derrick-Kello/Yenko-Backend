/**
 * Delete expired (never-paid) bookings that are old enough that a late payment
 * can no longer arrive.
 *
 *   node scripts/purge-expired-bookings.js            # 7 days and older
 *   node scripts/purge-expired-bookings.js --days 30
 *
 * Expiry itself is automatic and happens within minutes (utils/expirePendingBookings.js);
 * this is the separate, deliberately-lagging deletion step. The lag exists because
 * Hubtel's webhook can be late — deleting a pending row too early loses a real
 * payment, which is why nothing is removed on the 5-minute clock.
 */
const { purgeExpiredBookings } = require("../utils/expirePendingBookings");

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
};

(async () => {
  const olderThanDays = Number(arg("days", 7));
  if (!Number.isFinite(olderThanDays) || olderThanDays < 1) {
    console.error("--days must be a number >= 1");
    process.exit(1);
  }

  console.log(`Purging expired bookings older than ${olderThanDays} day(s)…`);
  const count = await purgeExpiredBookings({ olderThanDays });
  console.log(count === 0 ? "Nothing to purge." : `Deleted ${count} row(s).`);
  process.exit(0);
})();
