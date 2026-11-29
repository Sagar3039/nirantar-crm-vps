/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/config.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Social Planner platform configuration: which networks the platform admin has set up, and the app credentials.
 *
 *   PlatformSecret/social   (server-only: firestore.rules denies every browser)
 *     { meta:      { enabled }                                  Facebook + Instagram use the existing Meta app
 *                                                               (PlatformSecret/meta, conversations/meta/config.js);
 *                                                               `enabled` = the admin added the publishing permissions
 *       threads:   { app_id, app_secret_enc }                    Threads API (its own app id / secret in the Meta app)
 *       linkedin:  { client_id, client_secret_enc, organizations }   organizations = Community Management API approved
 *       google:    { client_id, client_secret_enc, youtube, gbp } YouTube Data API + Business Profile APIs
 *       pinterest: { client_id, client_secret_enc }
 *       tiktok:    { client_key, client_secret_enc }
 *       updated_at, updated_by }
 *   Secrets are AES-256-GCM encrypted (lib/tokenCrypto.js) with the platform's token key, the
 *   MAILBOX_TOKEN_ENCRYPTION_KEY secret that already protects mailbox, calendar and WhatsApp tokens. Bluesky needs
 *   no platform app (each account signs in with its own app password), only that key.
 *
 * networkStatus(network) -> { configured, reason } is what the landing page cards show: a network that isn't set up
 * says so in plain words instead of offering a Connect button that can't work.
 */
const { db } = require("../../apps/fb/admin.cjs") /* VPS: was ../lib/admin */;
const { encryptToken, decryptToken } = require("../../apps/fb/tokenCrypto.cjs") /* VPS: was ../lib/tokenCrypto */;
const metaConfig = require("../../meta/vendor/meta/config.cjs") /* VPS: was ../conversations/meta/config */;

const DOC = ["PlatformSecret", "social"];
const CACHE_MS = 60 * 1000;
let cache = null;

/** The platform token key (MAILBOX_TOKEN_ENCRYPTION_KEY secret, or the env var in tests). */
function tokenKey() {
  try {
    const k = require("../../apps/fb/mailbox.cjs") /* VPS: was ../mailbox */.encKey();
    if (k) return k;
  } catch { /* fall through */ }
  return String(process.env.MAILBOX_TOKEN_ENCRYPTION_KEY || "").trim();
}

const hasTokenKey = () => tokenKey().length >= 16;

function encrypt(plain) {
  return encryptToken(plain, tokenKey());
}

function decrypt(enc) {
  return enc ? decryptToken(enc, tokenKey()) : null;
}

async function loadSocialConfig({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const snap = await db.collection(DOC[0]).doc(DOC[1]).get();
  const value = snap.exists ? snap.data() || {} : {};
  cache = { at: Date.now(), value };
  return value;
}

function clearCache() {
  cache = null;
}

async function writeSocialConfig(patch) {
  await db.collection(DOC[0]).doc(DOC[1]).set(patch, { merge: true });
  clearCache();
}

/** Decrypted app credentials of one network's platform app, or null when not set up. */
function appCredentials(network, social, meta) {
  const safe = (enc) => {
    try {
      return decrypt(enc);
    } catch {
      return null;
    }
  };
  if (network === "facebook" || network === "instagram") {
    if (!metaConfig.isConfigured(meta) || social?.meta?.enabled !== true) return null;
    return { client_id: meta.app_id, client_secret: meta.app_secret, graph_version: meta.graph_version };
  }
  if (network === "threads") {
    const c = social?.threads;
    const secret = c?.app_secret_enc ? safe(c.app_secret_enc) : null;
    return c?.app_id && secret ? { client_id: c.app_id, client_secret: secret } : null;
  }
  if (network === "youtube" || network === "gbp") {
    const c = social?.google;
    if (!c?.client_id || !c?.client_secret_enc || c[network] !== true) return null;
    const secret = safe(c.client_secret_enc);
    return secret ? { client_id: c.client_id, client_secret: secret } : null;
  }
  if (network === "linkedin" || network === "pinterest") {
    const c = social?.[network];
    const secret = c?.client_secret_enc ? safe(c.client_secret_enc) : null;
    if (!c?.client_id || !secret) return null;
    return network === "linkedin" ? { client_id: c.client_id, client_secret: secret, organizations: c.organizations === true } : { client_id: c.client_id, client_secret: secret };
  }
  if (network === "tiktok") {
    const c = social?.tiktok;
    const secret = c?.client_secret_enc ? safe(c.client_secret_enc) : null;
    return c?.client_key && secret ? { client_id: c.client_key, client_secret: secret } : null;
  }
  if (network === "bluesky") return {}; // no platform app: each account signs in with its own app password
  return null;
}

const NOT_SET_UP = {
  facebook: "Facebook isn't set up by the platform admin yet (Platform Settings → Social Planner apps).",
  instagram: "Instagram isn't set up by the platform admin yet (Platform Settings → Social Planner apps).",
  threads: "Threads isn't set up by the platform admin yet (Platform Settings → Social Planner apps).",
  linkedin: "LinkedIn isn't set up by the platform admin yet (Platform Settings → Social Planner apps).",
  youtube: "YouTube isn't set up by the platform admin yet (Platform Settings → Social Planner apps).",
  gbp: "Google Business Profile isn't set up by the platform admin yet (Platform Settings → Social Planner apps).",
  pinterest: "Pinterest isn't set up by the platform admin yet (Platform Settings → Social Planner apps).",
  tiktok: "TikTok isn't set up by the platform admin yet (Platform Settings → Social Planner apps).",
};

/** { configured, reason } for one network. */
function statusFrom(network, social, meta) {
  if (!hasTokenKey()) {
    return { configured: false, reason: "Not set up by the platform admin: the token encryption key (MAILBOX_TOKEN_ENCRYPTION_KEY) is missing." };
  }
  if (network === "bluesky") return { configured: true, reason: null };
  return appCredentials(network, social, meta) ? { configured: true, reason: null } : { configured: false, reason: NOT_SET_UP[network] || "Not set up by the platform admin." };
}

async function loadAll({ fresh = false } = {}) {
  const [social, meta] = await Promise.all([loadSocialConfig({ fresh }), metaConfig.loadAppConfig({ fresh }).catch(() => null)]);
  return { social, meta };
}

async function networkStatuses(networks) {
  const { social, meta } = await loadAll();
  const out = {};
  for (const n of networks) out[n] = statusFrom(n, social, meta);
  return out;
}

/** App credentials for a network, or throws Error with the "not set up" sentence. */
async function requireApp(network) {
  const { social, meta } = await loadAll();
  const st = statusFrom(network, social, meta);
  if (!st.configured) {
    const e = new Error(st.reason);
    e.notConfigured = true;
    throw e;
  }
  return appCredentials(network, social, meta);
}

/** Platform Settings view: ids and on/off only, never a secret. */
function adminView(social, meta) {
  const has = (o, k) => Boolean(o && o[k]);
  return {
    token_key: hasTokenKey(),
    meta: { app_configured: metaConfig.isConfigured(meta), enabled: social?.meta?.enabled === true, app_id: meta?.app_id || "" },
    threads: { app_id: social?.threads?.app_id || "", has_secret: has(social?.threads, "app_secret_enc") },
    linkedin: { client_id: social?.linkedin?.client_id || "", has_secret: has(social?.linkedin, "client_secret_enc"), organizations: social?.linkedin?.organizations === true },
    google: { client_id: social?.google?.client_id || "", has_secret: has(social?.google, "client_secret_enc"), youtube: social?.google?.youtube === true, gbp: social?.google?.gbp === true },
    pinterest: { client_id: social?.pinterest?.client_id || "", has_secret: has(social?.pinterest, "client_secret_enc") },
    tiktok: { client_key: social?.tiktok?.client_key || "", has_secret: has(social?.tiktok, "client_secret_enc") },
    updated_at: social?.updated_at || null,
  };
}

const APP_KEYS = {
  threads: { id: "app_id", secret: "app_secret_enc", idRe: /^\d{5,25}$/, idHint: "The Threads App ID is a number (Meta app > Use cases > Threads API > Settings)." },
  linkedin: { id: "client_id", secret: "client_secret_enc", idRe: /^[A-Za-z0-9]{8,40}$/, idHint: "The LinkedIn Client ID is on your app's Auth tab." },
  google: { id: "client_id", secret: "client_secret_enc", idRe: /^[\w.-]{10,200}\.apps\.googleusercontent\.com$/, idHint: "The Google Client ID ends in .apps.googleusercontent.com." },
  pinterest: { id: "client_id", secret: "client_secret_enc", idRe: /^\d{5,25}$/, idHint: "The Pinterest App ID is a number (developers.pinterest.com > My apps)." },
  tiktok: { id: "client_key", secret: "client_secret_enc", idRe: /^[A-Za-z0-9]{8,40}$/, idHint: "The TikTok Client key is on your app's page in the TikTok developer portal." },
};

/**
 * Saves one network's platform app (platform admin). `input` = { app: "linkedin" | "google" | ..., client_id,
 * client_secret (blank = keep), youtube, gbp } or { app: "meta", enabled }. Returns the admin view.
 */
async function saveAppConfig(input, uid) {
  const app = String(input?.app || "");
  const now = new Date().toISOString();
  const social = await loadSocialConfig({ fresh: true });
  if (app === "meta") {
    await writeSocialConfig({ meta: { enabled: input?.enabled === true }, updated_at: now, updated_by: uid || null });
  } else if (APP_KEYS[app]) {
    if (!hasTokenKey()) throw new Error("Set the MAILBOX_TOKEN_ENCRYPTION_KEY secret first (see DEPLOY.md): app secrets are stored encrypted with it.");
    const k = APP_KEYS[app];
    const id = String(input?.client_id || "").trim();
    if (!k.idRe.test(id)) throw new Error(k.idHint);
    const secretIn = String(input?.client_secret || "").trim();
    const existing = social?.[app] || {};
    if (!secretIn && !existing[k.secret]) throw new Error("Enter the app secret.");
    if (secretIn && (secretIn.length < 8 || secretIn.length > 300 || /\s/.test(secretIn))) throw new Error("That secret doesn't look right. Copy it again from the developer portal.");
    const entry = { ...existing, [k.id]: id, [k.secret]: secretIn ? encrypt(secretIn) : existing[k.secret], updated_at: now };
    if (app === "linkedin") entry.organizations = input?.organizations === true;
    if (app === "google") {
      entry.youtube = input?.youtube === true;
      entry.gbp = input?.gbp === true;
    }
    await writeSocialConfig({ [app]: entry, updated_at: now, updated_by: uid || null });
  } else if (app === "remove" && APP_KEYS[input?.target]) {
    await writeSocialConfig({ [input.target]: null, updated_at: now, updated_by: uid || null });
  } else {
    throw new Error("Unknown app.");
  }
  const { social: s, meta } = await loadAll({ fresh: true });
  return adminView(s, meta);
}

module.exports = {
  DOC,
  tokenKey,
  hasTokenKey,
  encrypt,
  decrypt,
  loadSocialConfig,
  loadAll,
  writeSocialConfig,
  clearCache,
  appCredentials,
  statusFrom,
  networkStatuses,
  requireApp,
  adminView,
  saveAppConfig,
};
