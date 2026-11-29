/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/meta/config.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Meta app configuration (platform level) + the signed OAuth `state`.
 *
 * PlatformSecret/meta (server-only: no Firestore rule = denied to every client)
 *   { app_id, app_secret, verify_token, graph_version, updated_at, updated_by }
 * Only platform admins change it (metaSaveAppConfig); the secret is never returned to a browser.
 *
 * OAuth state = base64url(JSON payload) "." base64url(HMAC-SHA256(payload, app_secret))
 *   payload { a: accountId, u: uid, n: nonce, o: app origin to return to, e: expiry ms }
 * Signed with the app secret so the unauthenticated callback can trust the account / user / return origin, and it
 * expires after 15 minutes.
 */
const crypto = require("node:crypto");
const { db } = require("../../../apps/fb/admin.cjs") /* VPS: was ../../lib/admin */;
const { directFunctionUrl, oauthRedirectUri: redirectUriFor } = require("../../../apps/fb/functionUrl.cjs") /* VPS: was ../../lib/functionUrl */;
const appUrls = require("../../../apps/fb/appUrls.cjs") /* VPS: was ../../lib/appUrls */;

const CONFIG_DOC = ["PlatformSecret", "meta"];
const DEFAULT_GRAPH_VERSION = "v21.0";
const STATE_TTL_MS = 15 * 60 * 1000;
const CACHE_MS = 60 * 1000;

const SCOPES = [
  "pages_show_list",
  "pages_messaging",
  "pages_manage_metadata",
  "instagram_basic",
  "instagram_manage_messages",
  "business_management",
];

let cache = null; // { at, value }

function normalizeConfig(d) {
  if (!d) return null;
  return {
    app_id: String(d.app_id || ""),
    app_secret: String(d.app_secret || ""),
    verify_token: String(d.verify_token || ""),
    graph_version: /^v\d{1,2}\.\d{1,2}$/.test(String(d.graph_version || "")) ? d.graph_version : DEFAULT_GRAPH_VERSION,
    updated_at: d.updated_at || null,
    // Facebook Lead Ads (functions/src/leadAds): turned on by the platform admin once the Meta app has the lead permissions.
    lead_ads_enabled: d.lead_ads_enabled === true,
    lead_ads_updated_at: d.lead_ads_updated_at || null,
  };
}

/** Facebook Login scopes for this app config: SCOPES, plus the Lead Ads permissions when Lead Ads are on. */
function scopesFor(cfg) {
  return require("../leadAdsMeta.cjs") /* VPS: was ../../leadAds/meta */.connectScopes(cfg, SCOPES);
}

/** The platform Meta app config, or null when nothing is saved. Cached for a minute per instance. */
async function loadAppConfig({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const snap = await db.collection(CONFIG_DOC[0]).doc(CONFIG_DOC[1]).get();
  const value = snap.exists ? normalizeConfig(snap.data()) : null;
  cache = { at: Date.now(), value };
  return value;
}

function isConfigured(cfg) {
  return Boolean(cfg && cfg.app_id && cfg.app_secret && cfg.verify_token);
}

function clearConfigCache() {
  cache = null;
}

async function writeAppConfig(doc) {
  await db.collection(CONFIG_DOC[0]).doc(CONFIG_DOC[1]).set(doc, { merge: true });
  clearConfigCache();
}

function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function webhookUrl() {
  return (process.env.META_WEBHOOK_URL || "").trim() || directFunctionUrl("metaWebhook");
}

function oauthRedirectUri() {
  return redirectUriFor("meta");
}

// ---- signed state -------------------------------------------------------------------------------

function hmac(secret, data) {
  return crypto.createHmac("sha256", String(secret)).update(String(data)).digest("base64url");
}

function signState({ accountId, uid, nonce, origin, now = Date.now(), ttlMs = STATE_TTL_MS }, secret) {
  if (!secret) throw new Error("Meta app secret is not configured.");
  const payload = Buffer.from(JSON.stringify({ a: accountId, u: uid, n: nonce, o: origin, e: now + ttlMs }), "utf8").toString("base64url");
  return `${payload}.${hmac(secret, payload)}`;
}

/** Returns { accountId, uid, nonce, origin, expiresAt } or throws Error with a user-facing message. */
function verifyState(state, secret, now = Date.now()) {
  const parts = String(state || "").split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1] || !secret) throw new Error("This connection link is not valid. Go back and click Connect again.");
  const expected = Buffer.from(hmac(secret, parts[0]));
  const got = Buffer.from(parts[1]);
  if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) {
    throw new Error("This connection link is not valid. Go back and click Connect again.");
  }
  let p;
  try {
    p = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  } catch {
    throw new Error("This connection link is not valid. Go back and click Connect again.");
  }
  if (!p || typeof p !== "object" || !p.a || !p.u || !p.n) throw new Error("This connection link is not valid. Go back and click Connect again.");
  if (!Number.isFinite(p.e) || p.e < now) throw new Error("This connection link expired. Go back and click Connect again.");
  return { accountId: String(p.a), uid: String(p.u), nonce: String(p.n), origin: String(p.o || ""), expiresAt: p.e };
}

// ---- app origin (where the OAuth callback sends the browser back) ------------------------------

function isAllowedOrigin(origin) {
  const o = String(origin || "").replace(/\/+$/, "");
  if (!o) return false;
  return appUrls.ownWebOrigins().includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
}

/** The caller's own web origin when it is ours (APP_ORIGIN / APP_BASE_URL, hosting domains, localhost), else the app's origin. */
function appOrigin(request) {
  const fallback = appUrls.appOrigin();
  const origin = String(request?.rawRequest?.headers?.origin || "").replace(/\/+$/, "");
  return isAllowedOrigin(origin) ? origin : fallback;
}

module.exports = {
  DEFAULT_GRAPH_VERSION,
  SCOPES,
  scopesFor,
  STATE_TTL_MS,
  loadAppConfig,
  isConfigured,
  writeAppConfig,
  clearConfigCache,
  randomToken,
  webhookUrl,
  oauthRedirectUri,
  signState,
  verifyState,
  appOrigin,
  isAllowedOrigin,
};
