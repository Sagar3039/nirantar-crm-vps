/**
 * Thin, failure-tolerant bridge between the messaging/voice code and billing.
 *
 * Rules:
 *  - Metering must NEVER break a send that already succeeded -> record* swallow errors.
 *  - checkCanSend throws when the agency / SaaS client is locked, or when a wallet that pauses
 *    sending (on by default, GHL) is empty or below half its auto-recharge threshold.
 *  - Everything is lazy-required so unit tests that stub other modules are unaffected.
 */
const core = require("./core");

let _svc = null;
function billingService() {
  if (!_svc) {
    const { admin, db } = require("../lib/admin");
    const { getPaymentProvider } = require("./providers/registry");
    const { createBillingService } = require("./service");
    const { createLifecycle } = require("./lifecycle");
    const lifecycle = createLifecycle({
      db,
      deleteAuthUser: (uid) => admin.auth().deleteUser(uid),
      purgeFiles: (prefix) => admin.storage().bucket().deleteFiles({ prefix, force: true }),
    });
    // Platform billing provider (Razorpay / legacy Stripe / mock), fail-closed rules in providers/registry.js.
    _svc = createBillingService({ db, provider: getPaymentProvider(), lifecycle });
  }
  return _svc;
}

// A passing check is remembered briefly so a 5,000-recipient campaign doesn't re-read the wallet per email.
const OK_TTL_MS = 30 * 1000;
const okUntil = new Map();
async function checkCanSend(accountId, { wallet = true } = {}) {
  const key = `${accountId}|${wallet ? "w" : "l"}`;
  if (accountId && (okUntil.get(key) || 0) > Date.now()) return;
  try {
    await billingService().assertCanSend(accountId, { wallet });
    if (accountId) okUntil.set(key, Date.now() + OK_TTL_MS);
  } catch (err) {
    okUntil.delete(key);
    rethrow(err, "checkCanSend");
  }
}
/** Lock-only check for sends that never use the wallet (a connected Gmail / Outlook mailbox). */
const checkNotLocked = (accountId) => checkCanSend(accountId, { wallet: false });

/** BillingError (plan/limit/status) becomes a user-facing HttpsError; any other failure fails open. */
function rethrow(err, where) {
  if (err && err.name === "BillingError") {
    const { HttpsError } = require("firebase-functions/v2/https");
    throw new HttpsError(err.code, err.message);
  }
  console.warn(`[billing] ${where} skipped:`, err && err.message);
}

/** Throws when the sub-account's plan doesn't include `module` (or the account is locked). Other errors fail open. */
async function checkModule(accountId, module, label) {
  if (!accountId) return;
  try {
    await billingService().assertSubAccountModule(accountId, module, label);
  } catch (err) {
    rethrow(err, "checkModule");
  }
}

/** Throws when adding one more `key` (sub_accounts | users) would exceed the agency's plan. */
async function checkLimit(agencyId, key) {
  if (!agencyId) return;
  try {
    await billingService().assertWithinLimit(agencyId, key);
  } catch (err) {
    rethrow(err, "checkLimit");
  }
}

async function record(accountId, category, units, ref) {
  try {
    if (!accountId || !(units > 0)) return;
    await billingService().recordUsage({ accountId, category, units, ref });
  } catch (err) {
    console.warn("[billing] usage not recorded:", err && err.message);
  }
}

// A text with pictures is an MMS, billed per message at the MMS rate (GHL / Twilio), not per SMS segment.
const recordSms = (accountId, { sid, body, isWhatsApp, mediaCount = 0 }) =>
  isWhatsApp ? record(accountId, "whatsapp", 1, sid)
    : mediaCount > 0 ? record(accountId, "mms_outbound", 1, sid)
      : record(accountId, "sms_outbound", core.smsSegments(body), sid);
const recordInboundSms = (accountId, { sid, body, isWhatsApp, mediaCount = 0 }) =>
  isWhatsApp ? record(accountId, "whatsapp", 1, `in:${sid}`)
    : mediaCount > 0 ? record(accountId, "mms_inbound", 1, `in:${sid}`)
      : record(accountId, "sms_inbound", core.smsSegments(body), `in:${sid}`);
/** One AI agent reply (Conversation AI rate). */
const recordAiMessage = (accountId, ref) => record(accountId, "ai_agent", 1, ref ? `ai:${ref}` : null);
const recordCallRecording = (accountId, { recordingSid, seconds }) => record(accountId, "call_recording", core.callMinutes(seconds), `rec:${recordingSid}`);

/** Premium workflow action: blocks (BillingError -> HttpsError message) when the add-on is missing, else meters $0.01. */
async function chargePremiumAction(accountId, ref) {
  try {
    await billingService().meterPremiumAction(accountId, ref);
  } catch (err) {
    if (err && err.name === "BillingError") throw new Error(err.message);
    console.warn("[billing] premium action not metered:", err && err.message);
  }
}
const recordEmail = (accountId, count = 1, ref = null) => record(accountId, "email", count, ref);
const recordCall = (accountId, { callSid, seconds, direction }) =>
  record(accountId, direction === "inbound" ? "call_inbound" : "call_outbound", core.callMinutes(seconds), callSid);

module.exports = { billingService, checkCanSend, checkNotLocked, checkModule, checkLimit, recordCallRecording, chargePremiumAction, recordSms, recordInboundSms, recordAiMessage, recordEmail, recordCall };
