/**
 * WHO PAYS THE PROVIDER for one usage event - the one rule that decides whether the wallet is charged.
 * Owner decision D3 (2026-11-20, docs/billing/README.md section 5): agencies keep their OWN Twilio and SendGrid
 * accounts for now, so usage that runs on the customer's own provider account is NOT billed from the wallet (the
 * customer already pays that provider). The wallet pays only for what the PLATFORM pays for.
 *
 *   whoPays(category, { account, policy }) -> { payer: "platform" | "customer", billed, reason }
 *
 *   category  a usage category of core.RATE_CARD (sms_outbound, call_inbound, email, ai_agent, ...)
 *   account   whose provider account carried the event, when the caller knows it:
 *               "platform"  the platform's own key / account (SENDGRID_API_KEY fallback, platform-managed Twilio)
 *               "customer"  the agency's or sub-account's own credentials (BYO)
 *               null        unknown -> treated as the customer's (nothing is billed without positive knowledge)
 *   policy    BillingConfig/usage_policy merged over DEFAULT_POLICY (server-only, owner-editable):
 *               { platform_telephony: { sms_outbound: true, call_outbound: true, ... } }
 *
 * The rule, per kind of service:
 *   1. Platform services (AI on the platform's Anthropic key, premium workflow actions): always the platform.
 *   2. Email: the platform only when the message went out with the platform's SendGrid key.
 *   3. Telephony (SMS, MMS, WhatsApp, calls, recordings, transcription): the platform only when platform telephony is
 *      switched on for that service in the policy AND the event ran on platform-managed credentials
 *      (TwilioCredentials.platform_managed === true -> account "platform"). Today no service is switched on.
 * Events the customer paid for are still metered (units, for reporting) with charge 0, `billed: false` and
 * `reason: "own_provider"`.
 */

/** Services that only exist on the platform's own accounts. */
const PLATFORM_SERVICES = new Set(["ai_agent", "workflow_premium", "ai_image"]);
/** Services sent through an email provider (SendGrid). */
const EMAIL_SERVICES = new Set(["email"]);
/** Services that run on a phone provider (Twilio). */
const TELEPHONY_SERVICES = new Set([
  "sms_outbound", "sms_inbound", "mms_outbound", "mms_inbound", "whatsapp",
  "call_outbound", "call_inbound", "call_recording", "call_transcription",
]);

/** Owner decision D3: no platform-owned telephony yet. Switch a service on in BillingConfig/usage_policy. */
const DEFAULT_POLICY = Object.freeze({ platform_telephony: Object.freeze({}) });

/** Usage that cannot be refused (it already happened when we hear of it): may take a wallet below zero. */
const INBOUND_SERVICES = new Set(["sms_inbound", "mms_inbound", "call_inbound", "call_recording", "call_transcription"]);

function mergePolicy(stored) {
  const s = stored && typeof stored === "object" ? stored : {};
  const tel = s.platform_telephony && typeof s.platform_telephony === "object" ? s.platform_telephony : {};
  const platformTelephony = {};
  for (const k of TELEPHONY_SERVICES) if (tel[k] === true) platformTelephony[k] = true;
  return { platform_telephony: platformTelephony };
}

function whoPays(category, { account = null, policy = DEFAULT_POLICY } = {}) {
  const platform = (reason) => ({ payer: "platform", billed: true, reason });
  const customer = (reason) => ({ payer: "customer", billed: false, reason });
  if (PLATFORM_SERVICES.has(category)) return platform("platform_service");
  if (EMAIL_SERVICES.has(category)) return account === "platform" ? platform("platform_email_key") : customer("own_provider");
  if (TELEPHONY_SERVICES.has(category)) {
    const on = Boolean(policy?.platform_telephony?.[category]);
    if (!on) return customer("own_provider");
    return account === "platform" ? platform("platform_telephony") : customer("own_provider");
  }
  return customer("unknown_service");
}

/** "platform" when this TwilioCredentials doc is platform-managed (future LC-Phone-style numbers), else "customer". */
const twilioAccountOf = (cred) => (cred ? (cred.platform_managed === true ? "platform" : "customer") : null);

/**
 * Whose SendGrid account an email used. `usedEnvKey`: the SENDGRID_API_KEY fallback (the platform's). An Email Settings
 * record is the platform's only when it is the unowned legacy platform default ("agency_default" with no agency_id);
 * an inherited key is judged by the record it came from (credentialsStore.getEmailSettingsDoc: api_key_source).
 */
function emailAccountOf(settings, { usedEnvKey = false } = {}) {
  if (usedEnvKey) return "platform";
  if (!settings) return null;
  // If provider is AWS SES: platform-managed uses platform wallet; custom keys are paid directly by customer
  if (settings.provider === "ses") {
    return settings.ses?.access_key_id ? "customer" : "platform";
  }
  const sourceId = settings.api_key_inherited ? settings.api_key_source : settings.sub_account_id;
  const sourceAgency = settings.api_key_inherited ? settings.api_key_agency_id : settings.agency_id;
  return sourceId === "agency_default" && !sourceAgency ? "platform" : "customer";
}

/** "outbound" (avoidable: gated, never below the wallet floor) or "inbound" (always recorded). */
function directionOf(category, ref = null) {
  if (INBOUND_SERVICES.has(category)) return "inbound";
  if (category === "whatsapp" && String(ref || "").startsWith("in:")) return "inbound";
  return "outbound";
}

/** For the catalog: who pays for each category today (drives "billed by your own provider" notes in the UI). */
function describePolicy(categories, policy = DEFAULT_POLICY) {
  const out = {};
  for (const c of categories) {
    if (PLATFORM_SERVICES.has(c)) out[c] = "wallet";
    else if (EMAIL_SERVICES.has(c)) out[c] = "wallet_when_platform_email";
    else if (TELEPHONY_SERVICES.has(c)) out[c] = policy?.platform_telephony?.[c] ? "wallet_when_platform_numbers" : "own_provider";
    else out[c] = "own_provider";
  }
  return out;
}

module.exports = {
  whoPays, mergePolicy, twilioAccountOf, emailAccountOf, directionOf, describePolicy,
  DEFAULT_POLICY, PLATFORM_SERVICES, EMAIL_SERVICES, TELEPHONY_SERVICES, INBOUND_SERVICES,
};
