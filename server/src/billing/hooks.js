/**
 * Thin, failure-tolerant bridge between the sending code and billing: the VPS port of functions/src/billing/hooks.js.
 *
 *   const billing = createBillingHooks(pool)            (or billingHooksFor(pool, env): null when BILLING_METERING=off)
 *   ticket = await billing.checkCanSend(accountId, { service, account, units, originKey })   before a send
 *   await billing.releaseUsage(ticket, reason)                                                 the send failed
 *   await billing.recordSms / recordInboundSms / recordCall / recordCallRecording / recordEmail(...)   after it
 *   await billing.refundFailedMessage(accountId, sid, status)                                   provider said failed
 *   await billing.callGate(accountId, { account })   -> { allowed, message, time_limit_s }      before a dialled call
 *
 * Same rules as Firebase:
 *  - Who pays the provider (whoPays) decides whether the wallet is involved: a send on the customer's own Twilio only
 *    waits on the account locks and is metered with charge 0 (reason own_provider).
 *  - checkCanSend throws a BillingError (user-facing message) when the agency is restricted, the sub-account paused /
 *    being deleted, or - for a platform-paid send - the wallet cannot cover it. With `originKey` a platform-paid send
 *    is PREPAID (authorizeUsage) and a ticket comes back: record* captures it, releaseUsage gives it back.
 *  - Any other failure of a CHECK fails open (logged); a failed PREPAY refuses the send (never send unbilled).
 *  - record* never throw: metering must never break a send that already happened.
 */
import { core, BillingError, whoPaysRules } from "./core.js";
import { assertCanSend, authorizeUsage, meterPremiumAction, recordUsage, refundFailedMessage as refundFailed, usagePolicy, voidUsage } from "./metering.js";

const MAX_CALL_SECONDS = 4 * 3600;
const OK_TTL_MS = 30 * 1000;
const OK_MAX_USES = 20;

/** "platform" when this Twilio credential is platform-managed, else "customer" (whoPays.twilioAccountOf). */
export const twilioAccountOf = (cred) => whoPaysRules.twilioAccountOf(cred);

/** Usage category / units of one outbound message (a text with pictures is an MMS, billed per message). */
export const smsCategory = ({ isWhatsApp, mediaCount = 0 }) => (isWhatsApp ? "whatsapp" : mediaCount > 0 ? "mms_outbound" : "sms_outbound");
export const smsUnits = ({ isWhatsApp, mediaCount = 0, body }) => (isWhatsApp || mediaCount > 0 ? 1 : core.smsSegments(body || ""));

/** null when metering is switched off for this process (BILLING_METERING=off: tests, a broken billing config). */
export function billingHooksFor(pool, env = process.env, opts = {}) {
  if (String(env.BILLING_METERING || "").toLowerCase() === "off") return null;
  return createBillingHooks(pool, opts);
}

export function createBillingHooks(pool, { log = (m) => console.warn(m), now = () => Date.now() } = {}) {
  const okCache = new Map();
  const cacheHit = (key) => {
    const e = okCache.get(key);
    if (!e || e.until <= now()) return false;
    if (e.uses === Infinity) return true;
    if (e.uses <= 0) return false;
    e.uses -= 1;
    return true;
  };
  const remember = (key, gate) => {
    let uses = Infinity;
    if (gate?.wallet_checked) {
      const affordable = gate.unit_micros > 0 ? Math.floor((gate.available_micros || 0) / gate.unit_micros) : OK_MAX_USES;
      uses = Math.max(Math.min(affordable, OK_MAX_USES) - 1, 0);
    }
    okCache.set(key, { until: now() + OK_TTL_MS, uses });
  };

  async function authorize(accountId, { category, units = 1, originKey, account = null, meta = {} }) {
    try {
      const t = await authorizeUsage(pool, { accountId, category, units, originKey, account, meta });
      return t && !t.skipped ? { ref: originKey, event_id: t.event_id || null } : t?.skipped === "duplicate" ? { ref: originKey, event_id: t.event_id || null } : null;
    } catch (err) {
      if (err instanceof BillingError) throw err;
      log(`[billing] prepay failed, send refused: ${err?.message}`);
      throw new BillingError("unavailable", "Billing is busy right now, so this was not sent. Try again in a moment.");
    }
  }

  async function checkCanSend(accountId, { wallet = true, service = null, account = null, units = 1, originKey = null, meta = {} } = {}) {
    if (!accountId) return undefined;
    if (wallet && service && originKey) {
      let billed = true;
      try {
        billed = whoPaysRules.whoPays(service, { account, policy: await usagePolicy(pool) }).billed;
      } catch {
        billed = true;
      }
      if (billed) {
        // the lock checks first (paused / restricted refuse before any money moves), then the prepay
        await assertCanSend(pool, accountId, { wallet: false });
        return authorize(accountId, { category: service, units, originKey, account, meta });
      }
      wallet = false;
    }
    const key = `${accountId}|${wallet ? "w" : "l"}|${wallet ? service || "-" : "-"}|${wallet ? account || "-" : "-"}|${wallet ? units : 0}`;
    if (cacheHit(key)) return undefined;
    try {
      remember(key, await assertCanSend(pool, accountId, { wallet, service, account, units }));
    } catch (err) {
      okCache.delete(key);
      if (err instanceof BillingError) throw err;
      log(`[billing] checkCanSend skipped: ${err?.message}`);
    }
    return undefined;
  }

  async function releaseUsage(ticket, reason = "send_failed") {
    if (!ticket?.ref) return;
    try {
      await voidUsage(pool, ticket.ref, { reason });
    } catch (err) {
      log(`[billing] prepaid usage ${ticket.ref} not released: ${err?.message}`);
    }
  }

  async function record(accountId, category, units, ref, extra = {}) {
    try {
      if (!accountId || !(units > 0)) return null;
      return await recordUsage(pool, { accountId, category, units, ref, ...extra });
    } catch (err) {
      log(`[billing] usage NOT recorded (${category} x${units}, ref ${ref || "-"}, account ${accountId}): ${err?.message}`);
      return null;
    }
  }

  async function callGate(accountId, { account = null } = {}) {
    if (!accountId) return { allowed: true, time_limit_s: null };
    try {
      const gate = await assertCanSend(pool, accountId, { service: "call_outbound", account, units: 1 });
      if (!gate.billed || !gate.wallet_checked) return { allowed: true, time_limit_s: null };
      if (!(gate.unit_micros > 0) || gate.available_micros === Infinity) return { allowed: true, time_limit_s: MAX_CALL_SECONDS };
      const minutes = Math.floor(gate.available_micros / gate.unit_micros);
      if (minutes < 1) return { allowed: false, message: "The wallet balance is too low for a call. Add funds in Settings → Billing → Wallet.", time_limit_s: null };
      return { allowed: true, time_limit_s: Math.min(minutes * 60, MAX_CALL_SECONDS) };
    } catch (err) {
      if (err instanceof BillingError) return { allowed: false, message: err.message, time_limit_s: null };
      log(`[billing] call gate skipped: ${err?.message}`);
      return { allowed: true, time_limit_s: null };
    }
  }

  /** hooks.chargePremiumAction: a billing refusal fails the step; any other error only logs (the action still runs). */
  async function chargePremiumAction(accountId, ref) {
    try {
      return await meterPremiumAction(pool, accountId, ref, { now: now() });
    } catch (err) {
      if (err instanceof BillingError) throw err;
      log(`[billing] premium action not metered (${accountId}, ${ref}): ${err?.message}`);
      return null;
    }
  }

  return {
    checkCanSend,
    chargePremiumAction,
    checkNotLocked: (accountId) => checkCanSend(accountId, { wallet: false }),
    releaseUsage,
    callGate,
    recordSms: (accountId, { sid, body, isWhatsApp, mediaCount = 0, account = null, ticket = null }) =>
      record(accountId, smsCategory({ isWhatsApp, mediaCount }), smsUnits({ isWhatsApp, mediaCount, body }), ticket?.ref || sid, { account, providerRef: sid || null }),
    recordInboundSms: (accountId, { sid, body, isWhatsApp, mediaCount = 0, account = null }) => (isWhatsApp
      ? record(accountId, "whatsapp", 1, `in:${sid}`, { account, direction: "inbound", providerRef: sid })
      : mediaCount > 0
        ? record(accountId, "mms_inbound", 1, `in:${sid}`, { account, direction: "inbound", providerRef: sid })
        : record(accountId, "sms_inbound", core.smsSegments(body || ""), `in:${sid}`, { account, direction: "inbound", providerRef: sid })),
    recordCall: (accountId, { callSid, seconds, direction, account = null }) =>
      record(accountId, direction === "inbound" ? "call_inbound" : "call_outbound", core.callMinutes(seconds), callSid, { account, direction: direction === "inbound" ? "inbound" : "outbound", providerRef: callSid }),
    recordCallRecording: (accountId, { recordingSid, seconds, account = null }) =>
      record(accountId, "call_recording", core.callMinutes(seconds), `rec:${recordingSid}`, { account, direction: "inbound", providerRef: recordingSid }),
    recordEmail: (accountId, count = 1, ref = null, { account = null, ticket = null } = {}) =>
      record(accountId, "email", count, ticket?.ref || ref, { account, providerRef: ref || null }),
    recordAiMessage: (accountId, ref) => record(accountId, "ai_agent", 1, ref ? `ai:${ref}` : null, { account: "platform" }),
    authorizeAi: (accountId, ref, meta = {}) => checkCanSend(accountId, { service: "ai_agent", units: 1, originKey: `ai:${ref}`, account: "platform", meta }),
    releaseAi: (_accountId, ref, reason = "no_reply") => releaseUsage({ ref: `ai:${ref}` }, reason),
    // Media Storage AI images (src/files/mediaLibrary.js): prepay ai_image, capture when the image is stored, else release
    authorizeAiImage: (accountId, ref, meta = {}) => checkCanSend(accountId, { service: "ai_image", units: 1, originKey: ref, account: "platform", meta }),
    recordAiImage: (accountId, ref) => record(accountId, "ai_image", 1, ref, { account: "platform" }),
    releaseAiImage: (_accountId, ref, reason = "no_image") => releaseUsage({ ref }, reason),
    async refundFailedMessage(accountId, sid, status = "failed") {
      if (!accountId || !sid) return;
      try {
        await refundFailed(pool, accountId, sid, status);
      } catch (err) {
        log(`[billing] failed message ${sid} not refunded: ${err?.message}`);
      }
    },
  };
}
