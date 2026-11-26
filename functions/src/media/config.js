/**
 * Media Storage integrations: which outside keys are set. Everything here fails CLOSED: a missing key makes the
 * feature report `configured: false` (the page shows a "not set up" explanation) and every call refuse with
 * failed-precondition. Nothing is ever sent to the browser except non-secret identifiers (OAuth client id, the
 * Google Picker browser key, which Google requires in the browser and which is locked to the app's domains).
 *
 *   Stock images     Pexels       PEXELS_API_KEY        secret
 *   AI images        OpenAI       OPENAI_API_KEY        secret; MEDIA_AI_IMAGE_MODEL (default gpt-image-1) optional env
 *   Google Drive     Google OAuth GOOGLE_OAUTH_CLIENT_ID / _SECRET + MAILBOX_TOKEN_ENCRYPTION_KEY (the existing Gmail /
 *                                 calendar OAuth client, already deployed), GOOGLE_PICKER_API_KEY (browser key)
 *   Canva            Canva Connect CANVA_CLIENT_ID (env) + CANVA_CLIENT_SECRET (secret)
 *
 * The Canva app and the Picker key can ALSO be saved by the platform admin in Platform Settings -> Media Storage apps
 * (PlatformSecret/media, server-only; the Canva secret AES-256-GCM encrypted with MAILBOX_TOKEN_ENCRYPTION_KEY). An env
 * var / bound secret wins over the saved value; api.js reloads the saved values (cached a minute) before each call.
 *
 * Secrets are bound with defineSecret ONLY when their names are listed in MEDIA_SECRETS in the deploy-time dotenv
 * (functions/.env.<project>, read by lib/deployEnv.js): firebase-tools fails a non-interactive deploy when a declared
 * secret does not exist, so declaring them unconditionally would break deploys before the owner has created them.
 * A bound secret is an environment variable at run time; a plain env var of the same name works too (emulator, .env).
 */
const { deployEnv } = require("../lib/deployEnv");

const SECRET_NAMES = ["PEXELS_API_KEY", "OPENAI_API_KEY", "CANVA_CLIENT_SECRET", "GOOGLE_PICKER_API_KEY"];

function declaredSecretNames(raw = deployEnv("MEDIA_SECRETS")) {
  return String(raw || "")
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter((n, i, a) => SECRET_NAMES.includes(n) && a.indexOf(n) === i);
}

let params = null;
/** defineSecret params for the names listed in MEDIA_SECRETS (empty list when none). */
function mediaSecretParams() {
  if (!params) {
    const names = declaredSecretNames();
    if (!names.length) params = [];
    else {
      const { defineSecret } = require("firebase-functions/params");
      params = names.map((n) => defineSecret(n));
    }
  }
  return params;
}

const read = (env, name) => String(env[name] ?? "").trim();

// ------------------------------------------------------------------------- Platform Settings (PlatformSecret/media) --

const PLATFORM_DOC = ["PlatformSecret", "media"];
const PLATFORM_CACHE_MS = 60 * 1000;
let platformCache = { at: 0, value: {} };

const CANVA_ID_RE = /^OC-[A-Za-z0-9_-]{6,80}$/;
const PICKER_KEY_RE = /^AIza[\w-]{30,60}$/;

/** The saved Media Storage apps as plain values ({ canvaClientId, canvaClientSecret, pickerKey }), "" when unset. */
function platformValues(doc, decrypt) {
  const canva = doc?.canva || {};
  const drive = doc?.drive || {};
  let canvaClientSecret = "";
  if (canva.client_secret_enc) {
    try {
      canvaClientSecret = String(decrypt(canva.client_secret_enc) || "");
    } catch {
      canvaClientSecret = ""; // wrong key / damaged value: treated as not set up
    }
  }
  return { canvaClientId: String(canva.client_id || ""), canvaClientSecret, pickerKey: String(drive.picker_api_key || "") };
}

/** Reads PlatformSecret/media (cached a minute). `db` and `decrypt` are swappable for tests. */
async function loadPlatformApps({ db, decrypt, fresh = false, now = Date.now() } = {}) {
  if (!fresh && platformCache.at && now - platformCache.at < PLATFORM_CACHE_MS) return platformCache.value;
  const database = db || require("../lib/admin").db;
  const dec = decrypt || ((enc) => require("../lib/tokenCrypto").decryptToken(enc, encryptionKey()));
  let value = {};
  try {
    const snap = await database.collection(PLATFORM_DOC[0]).doc(PLATFORM_DOC[1]).get();
    value = platformValues(snap.exists ? snap.data() : {}, dec);
  } catch (err) {
    console.warn("[media] could not read PlatformSecret/media:", err?.message);
    value = platformCache.value || {};
  }
  platformCache = { at: now, value };
  return value;
}

const cachedPlatformApps = () => platformCache.value || {};
function clearPlatformCache() {
  platformCache = { at: 0, value: {} };
}

/** Google OAuth client of the Gmail / calendar connection (mailbox.js), read lazily so tests need no secrets. */
function googleClient() {
  try {
    const g = require("../mailbox").PROVIDERS.google;
    return { clientId: g.clientId(), clientSecret: g.clientSecret() };
  } catch {
    return { clientId: "", clientSecret: "" };
  }
}

function encryptionKey() {
  try {
    return require("../mailbox").encKey();
  } catch {
    return String(process.env.MAILBOX_TOKEN_ENCRYPTION_KEY || "").trim();
  }
}

/** The configuration as the service sees it. `env` and `google` are swappable for tests. */
function mediaConfig({ env = process.env, google = googleClient(), encKey = encryptionKey(), platform = cachedPlatformApps() } = {}) {
  const stockKey = read(env, "PEXELS_API_KEY");
  const aiKey = read(env, "OPENAI_API_KEY");
  // Env / bound secret first; else what the platform admin saved in Platform Settings. The Canva id and secret are a
  // pair: both come from the same place, so an env id never meets a saved secret of another app.
  const envCanva = Boolean(read(env, "CANVA_CLIENT_ID") || read(env, "CANVA_CLIENT_SECRET"));
  const canvaId = envCanva ? read(env, "CANVA_CLIENT_ID") : String(platform?.canvaClientId || "").trim();
  const canvaSecret = envCanva ? read(env, "CANVA_CLIENT_SECRET") : String(platform?.canvaClientSecret || "").trim();
  const pickerKey = read(env, "GOOGLE_PICKER_API_KEY") || String(platform?.pickerKey || "").trim();
  return {
    stock: { provider: "pexels", key: stockKey, configured: Boolean(stockKey) },
    ai: { provider: "openai", key: aiKey, model: read(env, "MEDIA_AI_IMAGE_MODEL") || "gpt-image-1", configured: Boolean(aiKey) },
    canva: { clientId: canvaId, clientSecret: canvaSecret, encKey, configured: Boolean(canvaId && canvaSecret && encKey) },
    drive: {
      clientId: google.clientId,
      clientSecret: google.clientSecret,
      pickerKey,
      encKey,
      // Google OAuth client ids start with the Cloud project number, which the Picker needs as its app id.
      appId: (/^(\d+)-/.exec(google.clientId || "") || [])[1] || "",
      configured: Boolean(google.clientId && google.clientSecret && pickerKey && encKey),
    },
  };
}

/** What is missing, in words, for the "not set up" panels (no values, only names). */
function missingSetup(cfg) {
  return {
    stock: cfg.stock.configured ? [] : ["PEXELS_API_KEY"],
    ai: cfg.ai.configured ? [] : ["OPENAI_API_KEY"],
    canva: [!cfg.canva.clientId && "CANVA_CLIENT_ID", !cfg.canva.clientSecret && "CANVA_CLIENT_SECRET", !cfg.canva.encKey && "MAILBOX_TOKEN_ENCRYPTION_KEY"].filter(Boolean),
    drive: [
      !cfg.drive.clientId && "GOOGLE_OAUTH_CLIENT_ID", !cfg.drive.clientSecret && "GOOGLE_OAUTH_CLIENT_SECRET",
      !cfg.drive.pickerKey && "GOOGLE_PICKER_API_KEY", !cfg.drive.encKey && "MAILBOX_TOKEN_ENCRYPTION_KEY",
    ].filter(Boolean),
  };
}

module.exports = {
  SECRET_NAMES, declaredSecretNames, mediaSecretParams, mediaConfig, missingSetup,
  PLATFORM_DOC, CANVA_ID_RE, PICKER_KEY_RE, platformValues, loadPlatformApps, cachedPlatformApps, clearPlatformCache,
};
