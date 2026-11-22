/**
 * Direct Cloud Functions URL for a Twilio callback.
 *
 * Firebase Hosting rewrites drop the POST body when they proxy to v2
 * functions, so anything Twilio POSTs to us (recording status, whisper
 * TwiML, ...) must hit the function URL itself - see voiceWebhooks.js.
 */
const { functionsOrigin } = require("./appUrls");

// The region a function is deployed to (functionRegions.json): the TARGET's region, not the caller's.
let REGION_OF = null;
function regionOf(funcName) {
  if (!REGION_OF) {
    REGION_OF = new Map();
    try {
      for (const [region, names] of Object.entries(require("../functionRegions.json"))) {
        if (!region.startsWith("_") && Array.isArray(names)) for (const n of names) REGION_OF.set(n, region);
      }
    } catch { /* default region only */ }
  }
  return REGION_OF.get(funcName) || "us-central1";
}

/** https://<region>-<project>.cloudfunctions.net/<funcName> (FUNCTIONS_ORIGIN overrides the base, see appUrls.js). */
function directFunctionUrl(funcName, query) {
  const base = `${functionsOrigin(regionOf(funcName))}/${funcName}`;
  if (!query) return base;
  const qs =
    typeof query === "string"
      ? query
      : Object.entries(query)
          .filter(([, v]) => v !== undefined && v !== null && v !== "")
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join("&");
  return qs ? `${base}?${qs}` : base;
}

/**
 * OAuth redirect URIs, exactly as registered with each provider. The env var pins one; otherwise it is the callback
 * function's direct URL, e.g. https://us-central1-nirantarcrm.cloudfunctions.net/mailboxOAuthCallback (changing
 * FUNCTIONS_ORIGIN changes it: register the new URI first). functions/test/app-urls.test.js pins the defaults.
 */
const OAUTH_CALLBACKS = Object.freeze({
  mailbox: ["MAILBOX_OAUTH_REDIRECT_URI", "mailboxOAuthCallback"], // Gmail (Google) and Outlook (Microsoft)
  calendar: ["CALENDAR_OAUTH_REDIRECT_URI", "calendarOAuthCallback"], // Google and Microsoft calendars
  stripeConnect: ["STRIPE_CONNECT_REDIRECT_URI", "paymentsStripeOAuthCallback"], // Stripe Connect (Standard)
  meta: ["META_OAUTH_REDIRECT_URI", "metaOAuthCallback"], // Facebook / Instagram
  social: ["SOCIAL_OAUTH_REDIRECT_URI", "socialOAuthCallback"], // Social Planner: every network's sign-in (functions/src/social)
});

function oauthRedirectUri(kind) {
  const entry = OAUTH_CALLBACKS[kind];
  if (!entry) throw new Error(`Unknown OAuth callback "${kind}"`);
  return String(process.env[entry[0]] || "").trim() || directFunctionUrl(entry[1]);
}

module.exports = { directFunctionUrl, regionOf, oauthRedirectUri, OAUTH_CALLBACKS };
