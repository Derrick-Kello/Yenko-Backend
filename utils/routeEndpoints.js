/**
 * Canonical route endpoint labels.
 *
 * Mirrors frontend/unigo-site/src/constants/routeLocations.js (and the alias
 * table in utils/whatsappGroups.js). Buses and bookings saved under retired
 * labels must still match a search made with the current label, so every
 * comparison in the partner API goes through canonicalizeEndpoint().
 */

/** Retired endpoint labels → the current label they mean. */
const RENAMED_ENDPOINTS = new Map([
  ["KNUST-Gaza", "KNUST-Gaza/Wilkado"],
  ["Accra - Circle", "Accra Circle"],
  ["Accra - Madina/Adenta", "Adenta/Madina"],
  ["Kasoa", "Kasoa/Ablekuma"],
  ["Tema/Ashaiman", "Tema/Ashiaman"],
]);

/** Current label for any stored endpoint value. */
function canonicalizeEndpoint(value) {
  if (value == null) return value;
  const trimmed = String(value).trim();
  return RENAMED_ENDPOINTS.get(trimmed) ?? trimmed;
}

/** Case-insensitive equality on canonical labels. */
function endpointsMatch(a, b) {
  const ca = canonicalizeEndpoint(a);
  const cb = canonicalizeEndpoint(b);
  if (ca == null || cb == null) return false;
  return String(ca).toLowerCase() === String(cb).toLowerCase();
}

module.exports = { canonicalizeEndpoint, endpointsMatch, RENAMED_ENDPOINTS };
