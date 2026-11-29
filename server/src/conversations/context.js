/**
 * What the conversations routes, webhooks and worker share: the pool, the secret box for Twilio credentials, the
 * public base URL Twilio calls (webhook signatures are checked against it), the Twilio REST client factory and a
 * per-sub-account send rate limit.
 *
 * config (src/config.js): credentialsKey, credentialsKeyOld, publicBaseUrl (e.g. https://srv2214325.hstgr.cloud),
 * fileOrigins; tests pass twilioFetch (a fake fetch) so nothing ever reaches Twilio.
 */
import { createSecretBox } from "../lib/secretBox.js";
import { createTwilioClient } from "./twilio.js";
import { billingHooksFor } from "../billing/hooks.js";
import { createSmsProvider } from "../sms/index.js";

export const SMS_RATE_LIMIT_PER_MINUTE = 60;

export function createRateLimiter({ now = () => Date.now() } = {}) {
  const hits = new Map(); // key -> [timestamps]
  return {
    /** true when allowed (and counted). */
    take(key, perMinute) {
      const t = now();
      const list = (hits.get(key) || []).filter((x) => t - x < 60000);
      if (list.length >= perMinute) {
        hits.set(key, list);
        return false;
      }
      list.push(t);
      hits.set(key, list);
      if (hits.size > 10000) hits.delete(hits.keys().next().value);
      return true;
    },
  };
}

export function createConversationsContext({ pool, config = {} }) {
  const box = config.secretBox || createSecretBox(config.credentialsKey, { oldKeys: [config.credentialsKeyOld].filter(Boolean) });
  const publicBase = String(config.publicBaseUrl || "").replace(/\/+$/, "");
  const fetchImpl = config.twilioFetch || fetch;
  // Usage metering + wallet / lock checks (src/billing/hooks.js); null with BILLING_METERING=off. Tests pass `billing`.
  const billing = config.billing !== undefined ? config.billing : billingHooksFor(pool);
  return {
    pool,
    box,
    // SMS through MSG91 / India DLT for sub-accounts that chose it (src/sms). Tests pass msg91Fetch (never MSG91 itself).
    smsProvider: createSmsProvider({ pool, box, billing, fetchImpl: config.msg91Fetch || ((...a) => globalThis.fetch(...a)), publicApiUrl: config.publicApiUrl || process.env.PUBLIC_API_URL || "", now: config.now || (() => new Date()) }),
    publicBase,
    fileOrigins: config.fileOrigins || [],
    fetchImpl,
    // Phone System write gate (src/phone/provisioning.js writeBlock): config.twilioWrites (TWILIO_WRITES=on, not staging).
    twilioWrites: config.twilioWrites === true,
    rateLimit: config.rateLimiter || createRateLimiter(),
    billing,
    /** Our webhook URL for `path` ("/webhooks/sms-status"), with query parameters. Null without a public base. */
    webhookUrl(path, query = null) {
      if (!publicBase) return null;
      const q = query ? new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString() : "";
      return `${publicBase}${path}${q ? `?${q}` : ""}`;
    },
    twilioFor(cred) {
      return createTwilioClient({
        accountSid: cred?.account_sid,
        authToken: cred?.auth_token,
        apiKeySid: cred?.api_key_sid && cred?.api_secret ? cred.api_key_sid : null,
        apiSecret: cred?.api_key_sid && cred?.api_secret ? cred.api_secret : null,
        fetchImpl,
      });
    },
  };
}
