/**
 * Thin, failure-tolerant bridge between the messaging/voice code and billing.
 *
 * Rules:
 *  - Who pays the provider decides whether the wallet is involved at all (whoPays.js, owner decision D3): a send on
 *    the customer's own Twilio / SendGrid only waits on the account locks, and is metered with charge 0.
 *  - checkCanSend throws when the agency / SaaS client is locked, the sub-account is paused or being deleted, or - for
 *    a send the platform pays for - a wallet that pauses sending (on by default, GHL) cannot cover it.
 *    With `originKey`, a platform-paid send is PREPAID: the charge is taken now and a ticket comes back. Pass the
 *    ticket to the matching record* after the send, or to releaseUsage() when the send failed.
 *  - Metering must NEVER break a send that already succeeded -> record* swallow errors (and log them loudly; the
 *    posting itself retries and queues for billingUsageSweep, so a busy wallet never leaves usage unbilled).
 *  - Everything is lazy-required so unit tests that stub other modules are unaffected.
 */
const core = require("./core");
const { whoPays } = require("./whoPays");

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

/**
 * A passing check is remembered briefly so a 5,000-recipient campaign doesn't re-read everything per email. A lock-only
 * pass (no wallet involved) is reused for OK_TTL_MS; a pass that checked a wallet is reused at most as many times as
 * that wallet could pay for at that moment (and never more than OK_MAX_USES), so a cached "OK" cannot overspend.
 */
const OK_TTL_MS = 30 * 1000;
const OK_MAX_USES = 20;
const okCache = new Map();
function cacheHit(key) {
  const e = okCache.get(key);
  if (!e || e.until <= Date.now()) return false;
  if (e.uses === Infinity) return true;
  if (e.uses <= 0) return false;
  e.uses -= 1;
  return true;
}
function remember(key, gate) {
  let uses = Infinity;
  if (gate?.wallet_checked) {
    const affordable = gate.unit_micros > 0 ? Math.floor((gate.available_micros || 0) / gate.unit_micros) : OK_MAX_USES;
    uses = Math.max(Math.min(affordable, OK_MAX_USES) - 1, 0); // this check itself was one use
  }
  okCache.set(key, { until: Date.now() + OK_TTL_MS, uses });
}

/**
 * opts: { wallet = true, service, account, units = 1, originKey, meta }
 *   service    usage category about to be sent (sms_outbound, email, ai_agent, call_outbound, ...)
 *   account    "platform" | "customer" | null - whose provider account carries it (whoPays.js)
 *   originKey  the send's own idempotency key: prepay a platform-paid send now and return a ticket
 * Returns a ticket { ref } (prepaid) or undefined.
 */
async function checkCanSend(accountId, { wallet = true, service = null, account = null, units = 1, originKey = null, meta = {} } = {}) {
  if (accountId && wallet && service && originKey) {
    // Prepay only what the platform pays for; a send on the customer's own provider needs the (cached) lock check only.
    let billed = true;
    try {
      billed = whoPays(service, { account, policy: await billingService().usagePolicy() }).billed;
    } catch {
      billed = true; // unsure: take the full path
    }
    if (billed) return authorizeUsage(accountId, { category: service, units, originKey, account, meta });
    wallet = false;
  }
  const key = `${accountId}|${wallet ? "w" : "l"}|${wallet ? service || "-" : "-"}|${wallet ? account || "-" : "-"}|${wallet ? units : 0}`;
  if (accountId && cacheHit(key)) return undefined;
  try {
    const gate = await billingService().assertCanSend(accountId, { wallet, service, account, units });
    if (accountId) remember(key, gate);
  } catch (err) {
    okCache.delete(key);
    rethrow(err, "checkCanSend");
  }
  return undefined;
}
/** Lock-only check for sends that never use the wallet (a connected Gmail / Outlook mailbox). */
const checkNotLocked = (accountId) => checkCanSend(accountId, { wallet: false });

/**
 * Prepays one platform-paid send (see service.authorizeUsage). Returns { ref } or null (the customer pays the provider:
 * record the send afterwards). A billing refusal becomes a user-facing HttpsError; a failure to post even into the
 * sweep queue refuses the send too (never send unbilled).
 */
async function authorizeUsage(accountId, { category, units = 1, originKey, account = null, meta = {} }) {
  if (!accountId) return null;
  try {
    const t = await billingService().authorizeUsage({ accountId, category, units, originKey, account, meta });
    return t ? { ref: originKey, event_id: t.event_id || null } : null;
  } catch (err) {
    if (err && err.name === "BillingError") rethrow(err, "authorizeUsage");
    console.error("[billing] prepay failed, send refused:", err && err.message);
    const { HttpsError } = require("firebase-functions/v2/https");
    throw new HttpsError("unavailable", "Billing is busy right now, so this was not sent. Try again in a moment.");
  }
}

/** The send a ticket prepaid did not go out: give the money back. Never throws. */
async function releaseUsage(ticket, reason = "send_failed") {
  if (!ticket?.ref) return;
  try {
    await billingService().voidUsage(ticket.ref, { reason });
  } catch (err) {
    console.error(`[billing] prepaid usage ${ticket.ref} not released:`, err && err.message);
  }
}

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

/**
 * Records usage after the send / from a webhook. extra: { account, direction, providerRef }. A ticket's ref (the
 * prepaid send) is captured instead of being charged again.
 */
async function record(accountId, category, units, ref, extra = {}) {
  try {
    if (!accountId || !(units > 0)) return;
    await billingService().recordUsage({ accountId, category, units, ref, ...extra });
  } catch (err) {
    console.error(`[billing] usage NOT recorded (${category} x${units}, ref ${ref || "-"}, account ${accountId}):`, err && err.message);
  }
}

/** Usage category of one outbound message. A text with pictures is an MMS, billed per message (GHL / Twilio). */
const smsCategory = ({ isWhatsApp, mediaCount = 0 }) => (isWhatsApp ? "whatsapp" : mediaCount > 0 ? "mms_outbound" : "sms_outbound");
const smsUnits = ({ isWhatsApp, mediaCount = 0, body }) => (isWhatsApp || mediaCount > 0 ? 1 : core.smsSegments(body));

const recordSms = (accountId, { sid, body, isWhatsApp, mediaCount = 0, account = null, ticket = null }) =>
  record(accountId, smsCategory({ isWhatsApp, mediaCount }), smsUnits({ isWhatsApp, mediaCount, body }), ticket?.ref || sid, { account, providerRef: sid || null });
const recordInboundSms = (accountId, { sid, body, isWhatsApp, mediaCount = 0, account = null }) =>
  isWhatsApp ? record(accountId, "whatsapp", 1, `in:${sid}`, { account, direction: "inbound", providerRef: sid })
    : mediaCount > 0 ? record(accountId, "mms_inbound", 1, `in:${sid}`, { account, direction: "inbound", providerRef: sid })
      : record(accountId, "sms_inbound", core.smsSegments(body), `in:${sid}`, { account, direction: "inbound", providerRef: sid });
/** One AI reply (Conversation AI rate). Captures the prepaid authorizeAi(accountId, ref) of the same ref. */
const recordAiMessage = (accountId, ref) => record(accountId, "ai_agent", 1, ref ? `ai:${ref}` : null, { account: "platform" });
/** Prepays one AI reply before the model is called (the platform pays Anthropic). Throws HttpsError when refused. */
const authorizeAi = (accountId, ref, meta = {}) => authorizeUsage(accountId, { category: "ai_agent", units: 1, originKey: `ai:${ref}`, account: "platform", meta });
/** The model call failed or returned nothing: no charge. */
const releaseAi = (accountId, ref, reason = "no_reply") => releaseUsage({ ref: `ai:${ref}` }, reason);
/** Media Storage AI image (media/service.js aiGenerate): prepaid before the image model is called, like authorizeAi. */
const authorizeAiImage = (accountId, ref, meta = {}) => authorizeUsage(accountId, { category: "ai_image", units: 1, originKey: ref, account: "platform", meta });
/** The image was stored: capture the prepaid charge (or record it when nothing was prepaid). Never throws. */
const recordAiImage = (accountId, ref) => record(accountId, "ai_image", 1, ref, { account: "platform" });
/** No image came back (or it could not be stored): the prepaid charge goes back. Never throws. */
const releaseAiImage = (_accountId, ref, reason = "no_image") => releaseUsage({ ref }, reason);
const recordCallRecording = (accountId, { recordingSid, seconds, account = null }) =>
  record(accountId, "call_recording", core.callMinutes(seconds), `rec:${recordingSid}`, { account, direction: "inbound", providerRef: recordingSid });

/** Premium workflow action: blocks (BillingError -> HttpsError message) when the add-on is missing or the wallet is empty, else prepays $0.01. */
async function chargePremiumAction(accountId, ref) {
  try {
    await billingService().meterPremiumAction(accountId, ref);
  } catch (err) {
    if (err && err.name === "BillingError") throw new Error(err.message);
    console.warn("[billing] premium action not metered:", err && err.message);
  }
}
const recordEmail = (accountId, count = 1, ref = null, { account = null, ticket = null } = {}) =>
  record(accountId, "email", count, ticket?.ref || ref, { account, providerRef: ref || null });
const recordCall = (accountId, { callSid, seconds, direction, account = null }) =>
  record(accountId, direction === "inbound" ? "call_inbound" : "call_outbound", core.callMinutes(seconds), callSid, { account, direction: direction === "inbound" ? "inbound" : "outbound", providerRef: callSid });

/**
 * Outbound call gate for the voice webhook: { allowed, message, time_limit_s }. Locked / paused accounts and (when the
 * platform pays for calls) wallets that cannot afford a minute are refused; a platform-paid call gets Twilio's
 * timeLimit from the balance. Any other failure lets the call through (it is still billed afterwards).
 */
async function callGate(accountId, { account = null } = {}) {
  if (!accountId) return { allowed: true, time_limit_s: null };
  try {
    const g = await billingService().callGate(accountId, { account });
    return { allowed: true, time_limit_s: g.time_limit_s || null };
  } catch (err) {
    if (err && err.name === "BillingError") return { allowed: false, message: err.message, time_limit_s: null };
    console.warn("[billing] call gate skipped:", err && err.message);
    return { allowed: true, time_limit_s: null };
  }
}

/** Twilio reported a message failed / undelivered: its charge goes back (when the platform paid). Never throws. */
async function refundFailedMessage(accountId, sid, status = "failed") {
  if (!accountId || !sid) return;
  try {
    await billingService().refundFailedMessage(accountId, sid, status);
  } catch (err) {
    console.error(`[billing] failed message ${sid} not refunded:`, err && err.message);
  }
}

module.exports = {
  billingService, checkCanSend, checkNotLocked, checkModule, checkLimit, authorizeUsage, releaseUsage, callGate, refundFailedMessage,
  recordCallRecording, chargePremiumAction, recordSms, recordInboundSms, recordAiMessage, authorizeAi, releaseAi, recordEmail, recordCall,
  authorizeAiImage, recordAiImage, releaseAiImage,
  smsCategory, smsUnits,
};
