/**
 * The product name the API writes into e-mails, invoices and PDFs, calendar files, notifications and the AI prompt.
 * Mirrors src/lib/brand.js (tests/brand.test.js keeps the two equal). CommonJS so the vendored .cjs modules can require
 * it; ESM code imports ./brand.js. Env overrides (BILLING_BRAND, BILLING_MERCHANT_NAME, RAZORPAY_MERCHANT_NAME) still
 * win where they existed.
 *
 * Internal identifiers keep the old name on purpose (DB "nirantar", /etc/nirantar and /srv/nirantar paths, the
 * _nirantar DNS ownership record, X-Nirantar-Signature / event-id webhook headers, Twilio app names looked up by name, User-Agents).
 */
const BRAND = Object.freeze({
  name: "Inasuitcase",
  supportTeam: "Inasuitcase support",
  productTeam: "Inasuitcase team",
  appUrl: "https://crm.inasuitcase.com",
});

module.exports = { BRAND };
