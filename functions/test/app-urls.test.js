// Run with: cd functions && node --test test/app-urls.test.js
// lib/appUrls.js and lib/functionUrl.js: with no env config every URL is exactly today's production URL (the OAuth
// redirect URIs registered with Google, Microsoft, Stripe and Meta above all); env config moves them.
const test = require("node:test");
const assert = require("node:assert");
const twilio = require("twilio");

const URL_ENV = [
  "GCLOUD_PROJECT", "GCP_PROJECT", "GOOGLE_CLOUD_PROJECT", "PROJECT_ID", "FIREBASE_CONFIG", "FUNCTION_REGION",
  "APP_ORIGIN", "APP_BASE_URL", "APP_ALLOWED_ORIGINS", "FUNCTIONS_ORIGIN", "TWILIO_WEBHOOK_HOSTS",
  "MAILBOX_OAUTH_REDIRECT_URI", "CALENDAR_OAUTH_REDIRECT_URI", "STRIPE_CONNECT_REDIRECT_URI", "META_OAUTH_REDIRECT_URI",
];
const production = () => {
  for (const k of URL_ENV) delete process.env[k];
  process.env.GCLOUD_PROJECT = "nirantarcrm"; // what Firebase sets on every deployed function
};
production();
test.afterEach(production);

const appUrls = require("../src/lib/appUrls");
const { directFunctionUrl, oauthRedirectUri, OAUTH_CALLBACKS } = require("../src/lib/functionUrl");
const mailbox = require("../src/mailbox");
const metaConfig = require("../src/conversations/meta/config");
const { candidateUrls } = require("../src/lib/twilioSignature");

// ---- today's literal production URLs -------------------------------------------------------------------------

test("defaults: the app origin and hosting origins are today's production ones", () => {
  assert.strictEqual(appUrls.projectId(), "nirantarcrm");
  assert.strictEqual(appUrls.appOrigin(), "https://nirantarcrm.web.app");
  assert.strictEqual(appUrls.appUrl("/pay/invoice/abc"), "https://nirantarcrm.web.app/pay/invoice/abc");
  assert.deepStrictEqual(appUrls.hostingOrigins(), ["https://nirantarcrm.web.app", "https://nirantarcrm.firebaseapp.com"]);
  assert.deepStrictEqual(appUrls.ownWebOrigins(), ["https://nirantarcrm.web.app", "https://nirantarcrm.firebaseapp.com"]);
  assert.deepStrictEqual(appUrls.configuredAppOrigins(), []);
});

test("defaults: with no project env at all (unit tests, scripts) it is still production", () => {
  for (const k of URL_ENV) delete process.env[k];
  assert.strictEqual(appUrls.projectId(), "nirantarcrm");
  assert.strictEqual(appUrls.appOrigin(), "https://nirantarcrm.web.app");
  assert.strictEqual(appUrls.functionsOrigin("us-central1"), "https://us-central1-nirantarcrm.cloudfunctions.net");
  assert.strictEqual(appUrls.projectId({ FIREBASE_CONFIG: JSON.stringify({ projectId: "nirantarcrm" }) }), "nirantarcrm");
  assert.strictEqual(appUrls.projectId({ FIREBASE_CONFIG: "/workspace/firebase-config.json" }), "nirantarcrm");
});

test("defaults: functions base URL per region is today's cloudfunctions.net host", () => {
  assert.strictEqual(appUrls.functionsOrigin(), "https://us-central1-nirantarcrm.cloudfunctions.net");
  assert.strictEqual(appUrls.functionsOrigin("us-central1"), "https://us-central1-nirantarcrm.cloudfunctions.net");
  assert.strictEqual(appUrls.functionsOrigin("us-east1"), "https://us-east1-nirantarcrm.cloudfunctions.net");
  assert.strictEqual(appUrls.functionsOrigin("us-west1"), "https://us-west1-nirantarcrm.cloudfunctions.net");
  assert.strictEqual(directFunctionUrl("healthz"), "https://us-central1-nirantarcrm.cloudfunctions.net/healthz");
  assert.strictEqual(directFunctionUrl("chatWidgetApi"), "https://us-east1-nirantarcrm.cloudfunctions.net/chatWidgetApi");
  assert.strictEqual(directFunctionUrl("documentsPublic"), "https://us-west1-nirantarcrm.cloudfunctions.net/documentsPublic");
  assert.strictEqual(directFunctionUrl("trackLink", { c: "c1" }), "https://us-central1-nirantarcrm.cloudfunctions.net/trackLink?c=c1");
});

test("defaults: Twilio webhook URLs (configured on numbers and the TwiML app) are unchanged", () => {
  for (const fn of ["voiceInbound", "voiceOutbound", "smsInbound", "smsStatusCallback", "recordingStatus"]) {
    assert.strictEqual(directFunctionUrl(fn), `https://us-central1-nirantarcrm.cloudfunctions.net/${fn}`);
  }
});

test("OAuth redirect URIs: defaults are byte-identical to the URIs registered today", () => {
  assert.strictEqual(mailbox.getRedirectUri(), "https://us-central1-nirantarcrm.cloudfunctions.net/mailboxOAuthCallback");
  assert.strictEqual(oauthRedirectUri("mailbox"), "https://us-central1-nirantarcrm.cloudfunctions.net/mailboxOAuthCallback");
  assert.strictEqual(oauthRedirectUri("calendar"), "https://us-central1-nirantarcrm.cloudfunctions.net/calendarOAuthCallback");
  assert.strictEqual(oauthRedirectUri("stripeConnect"), "https://us-central1-nirantarcrm.cloudfunctions.net/paymentsStripeOAuthCallback");
  assert.strictEqual(metaConfig.oauthRedirectUri(), "https://us-east1-nirantarcrm.cloudfunctions.net/metaOAuthCallback");
  assert.strictEqual(oauthRedirectUri("meta"), "https://us-east1-nirantarcrm.cloudfunctions.net/metaOAuthCallback");
  assert.strictEqual(oauthRedirectUri("social"), "https://us-east1-nirantarcrm.cloudfunctions.net/socialOAuthCallback");
  assert.deepStrictEqual(Object.keys(OAUTH_CALLBACKS).sort(), ["calendar", "mailbox", "meta", "social", "stripeConnect"]);
  assert.throws(() => oauthRedirectUri("nope"), /Unknown OAuth callback/);
});

test("OAuth redirect URIs: the Stripe Connect URI ignores the caller's FUNCTION_REGION (the callback lives in us-central1)", () => {
  process.env.FUNCTION_REGION = "us-east1"; // the region of paymentsHub, which builds the Connect URL
  assert.strictEqual(oauthRedirectUri("stripeConnect"), "https://us-central1-nirantarcrm.cloudfunctions.net/paymentsStripeOAuthCallback");
});

test("OAuth redirect URIs: each env var pins its URI (trimmed), whatever else is configured", () => {
  process.env.APP_ORIGIN = "https://app.example.com";
  process.env.FUNCTIONS_ORIGIN = "https://{region}-api.example.com";
  process.env.MAILBOX_OAUTH_REDIRECT_URI = " https://app.example.com/oauth/mailbox/callback ";
  process.env.CALENDAR_OAUTH_REDIRECT_URI = "https://app.example.com/oauth/calendar/callback";
  process.env.STRIPE_CONNECT_REDIRECT_URI = "https://app.example.com/oauth/stripe/callback";
  process.env.META_OAUTH_REDIRECT_URI = "https://app.example.com/oauth/meta/callback";
  assert.strictEqual(mailbox.getRedirectUri(), "https://app.example.com/oauth/mailbox/callback");
  assert.strictEqual(oauthRedirectUri("calendar"), "https://app.example.com/oauth/calendar/callback");
  assert.strictEqual(oauthRedirectUri("stripeConnect"), "https://app.example.com/oauth/stripe/callback");
  assert.strictEqual(metaConfig.oauthRedirectUri(), "https://app.example.com/oauth/meta/callback");
});

test("OAuth redirect URIs: only an explicit FUNCTIONS_ORIGIN moves them (APP_ORIGIN alone does not)", () => {
  process.env.APP_ORIGIN = "https://app.example.com";
  process.env.APP_BASE_URL = "https://app.example.com";
  assert.strictEqual(mailbox.getRedirectUri(), "https://us-central1-nirantarcrm.cloudfunctions.net/mailboxOAuthCallback");
  assert.strictEqual(oauthRedirectUri("stripeConnect"), "https://us-central1-nirantarcrm.cloudfunctions.net/paymentsStripeOAuthCallback");
  process.env.FUNCTIONS_ORIGIN = "https://{region}-api.example.com/";
  assert.strictEqual(mailbox.getRedirectUri(), "https://us-central1-api.example.com/mailboxOAuthCallback");
  assert.strictEqual(metaConfig.oauthRedirectUri(), "https://us-east1-api.example.com/metaOAuthCallback");
});

test("mailbox: the OAuth return allow-list is today's exact list by default", () => {
  assert.deepStrictEqual([...mailbox.allowedOrigins()].sort(), [
    "http://127.0.0.1:5000",
    "http://127.0.0.1:5173",
    "http://localhost:5000",
    "http://localhost:5173",
    "https://nirantarcrm.firebaseapp.com",
    "https://nirantarcrm.web.app",
  ]);
});

test("mailbox: a custom domain in APP_ORIGIN is allowed back without APP_ALLOWED_ORIGINS; others are not", () => {
  process.env.APP_ORIGIN = "https://app.example.com/";
  assert.strictEqual(mailbox.validateReturnUrl("https://app.example.com/settings#x"), "https://app.example.com/settings");
  assert.throws(() => mailbox.validateReturnUrl("https://evil.example.org/settings"), /not allowed/);
  process.env.APP_ALLOWED_ORIGINS = "https://other.example.com";
  assert.ok(mailbox.allowedOrigins().has("https://other.example.com"));
});

test("meta: the OAuth return falls back to the app origin and accepts our own origins only", () => {
  const req = (origin) => ({ rawRequest: { headers: { origin } } });
  assert.strictEqual(metaConfig.appOrigin(req("")), "https://nirantarcrm.web.app");
  assert.strictEqual(metaConfig.appOrigin(req("https://nirantarcrm.firebaseapp.com")), "https://nirantarcrm.firebaseapp.com");
  assert.strictEqual(metaConfig.appOrigin(req("https://evil.example.org")), "https://nirantarcrm.web.app");
  assert.strictEqual(metaConfig.appOrigin(req("http://localhost:5173")), "http://localhost:5173");
  process.env.APP_ORIGIN = "https://app.example.com";
  assert.strictEqual(metaConfig.appOrigin(req("")), "https://app.example.com");
  assert.ok(metaConfig.isAllowedOrigin("https://app.example.com"));
  assert.ok(metaConfig.isAllowedOrigin("https://nirantarcrm.web.app"));
});

// ---- env config -------------------------------------------------------------------------------------------

test("a staging project gets its own URLs with no config", () => {
  process.env.GCLOUD_PROJECT = "nirantarcrm-staging";
  assert.strictEqual(appUrls.appOrigin(), "https://nirantarcrm-staging.web.app");
  assert.deepStrictEqual(appUrls.ownWebOrigins(), ["https://nirantarcrm-staging.web.app", "https://nirantarcrm-staging.firebaseapp.com"]);
  assert.strictEqual(oauthRedirectUri("stripeConnect"), "https://us-central1-nirantarcrm-staging.cloudfunctions.net/paymentsStripeOAuthCallback");
  assert.ok(!mailbox.allowedOrigins().has("https://nirantarcrm.web.app"), "staging no longer trusts production's origin");
  assert.strictEqual(appUrls.projectId({ FIREBASE_CONFIG: JSON.stringify({ projectId: "nirantarcrm-staging" }) }), "nirantarcrm-staging");
});

test("APP_ORIGIN, else APP_BASE_URL's first entry, is the app origin; every configured origin is ours", () => {
  process.env.APP_BASE_URL = " https://crm.example.com/ , https://www.example.com";
  assert.strictEqual(appUrls.appOrigin(), "https://crm.example.com");
  process.env.APP_ORIGIN = "https://app.example.com//";
  assert.strictEqual(appUrls.appOrigin(), "https://app.example.com");
  assert.strictEqual(appUrls.appUrl("portal/acc1"), "https://app.example.com/portal/acc1");
  assert.deepStrictEqual(appUrls.ownWebOrigins(), [
    "https://app.example.com",
    "https://crm.example.com",
    "https://www.example.com",
    "https://nirantarcrm.web.app",
    "https://nirantarcrm.firebaseapp.com",
  ]);
});

test("FUNCTIONS_ORIGIN replaces the functions base, with or without a {region} placeholder", () => {
  process.env.FUNCTIONS_ORIGIN = "https://{region}.fn.example.com/";
  assert.strictEqual(appUrls.functionsOrigin("us-west1"), "https://us-west1.fn.example.com");
  assert.strictEqual(directFunctionUrl("documentsPublic"), "https://us-west1.fn.example.com/documentsPublic");
  process.env.FUNCTIONS_ORIGIN = "https://api.example.com";
  assert.strictEqual(directFunctionUrl("trackLink"), "https://api.example.com/trackLink");
  assert.strictEqual(directFunctionUrl("chatWidgetApi"), "https://api.example.com/chatWidgetApi");
});

test("Twilio signatures: the default URLs are accepted, and a FUNCTIONS_ORIGIN URL once it is configured", () => {
  const TOKEN = "secret-token";
  const BODY = { AccountSid: "AC" + "0".repeat(32), CallSid: "CA" + "1".repeat(32) };
  const req = (signedUrl, host) => {
    const h = { host, "x-twilio-signature": twilio.getExpectedTwilioSignature(TOKEN, signedUrl, BODY) };
    return { method: "POST", body: BODY, headers: h, originalUrl: "/", url: "/", get: (k) => h[k.toLowerCase()] };
  };
  const fnUrls = (r) => candidateUrls(r, "voiceInbound");
  const plain = req("https://us-central1-nirantarcrm.cloudfunctions.net/voiceInbound", "us-central1-nirantarcrm.cloudfunctions.net");
  assert.ok(fnUrls(plain).includes("https://us-central1-nirantarcrm.cloudfunctions.net/voiceInbound"));
  assert.ok(!fnUrls(plain).some((u) => u.includes("example.com")));
  process.env.FUNCTIONS_ORIGIN = "https://hooks.example.com/fn";
  const urls = fnUrls(plain);
  assert.ok(urls.includes("https://hooks.example.com/fn/voiceInbound"));
  assert.ok(urls.includes("https://us-central1-nirantarcrm.cloudfunctions.net/voiceInbound"), "numbers configured earlier keep working");
  process.env.APP_ORIGIN = "https://app.example.com";
  assert.ok(candidateUrls(plain, "voiceInbound").includes("https://app.example.com/webhooks/voice-inbound"));
});
