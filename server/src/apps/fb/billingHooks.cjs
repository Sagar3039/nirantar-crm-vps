/**
 * VPS stand-in for functions/src/billing/hooks.js: the calls the vendored WhatsApp / AI code makes, answered by the
 * VPS billing (src/billing/metering.js, wired in src/meta/index.js). Same rules as Firebase: checkCanSend throws an
 * HttpsError when sending must pause; the record* calls never throw (a lost usage row is logged).
 */
"use strict";
const { HttpsError } = require("./https.cjs");
const { rt } = require("./runtime.cjs");

const impl = () => {
  if (!rt.impl.billing) throw new Error("Billing is not set up on the VPS (src/meta/index.js).");
  return rt.impl.billing;
};
const rethrow = (err) => (err?.name === "BillingError" ? new HttpsError(err.code || "failed-precondition", err.message) : err);

async function checkCanSend(accountId, opts = {}) {
  try {
    return await impl().checkCanSend(accountId, opts);
  } catch (err) {
    throw rethrow(err);
  }
}

async function quiet(what, fn) {
  try {
    return await fn();
  } catch (err) {
    console.error(`[billing] ${what} NOT recorded:`, err?.message);
    return null;
  }
}

const smsCategory = ({ isWhatsApp, mediaCount = 0 }) => (isWhatsApp ? "whatsapp" : mediaCount > 0 ? "mms_outbound" : "sms_outbound");
const recordSms = (accountId, m) => quiet("usage", () => impl().recordSms(accountId, m));
const recordInboundSms = (accountId, m) => quiet("inbound usage", () => impl().recordInboundSms(accountId, m));
const refundFailedMessage = (accountId, sid, status = "failed") => (accountId && sid ? quiet("refund", () => impl().refundFailedMessage(accountId, sid, status)) : null);

module.exports = { checkCanSend, recordSms, recordInboundSms, refundFailedMessage, smsCategory };
