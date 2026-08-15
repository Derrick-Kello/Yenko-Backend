/**
 * Single source of truth for what a partner earns on a booking.
 *
 * Called once, when a booking flips to paid (see applyBusBookingPaid), so the
 * number is frozen against the partner's terms at the time of sale — changing
 * commission_value later never rewrites history.
 */

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * @param {{commission_type?: string, commission_value?: number}|null} partner
 * @param {number} amount  Amount actually paid for this booking row (GHS).
 * @returns {number} commission in GHS, never negative, never above `amount`.
 */
function computeCommission(partner, amount) {
  const paid = Number(amount);
  if (!partner || !Number.isFinite(paid) || paid <= 0) return 0;

  const value = Number(partner.commission_value);
  if (!Number.isFinite(value) || value <= 0) return 0;

  const raw = partner.commission_type === "fixed" ? value : (paid * value) / 100;

  return round2(Math.min(Math.max(raw, 0), paid));
}

module.exports = { computeCommission, round2 };
