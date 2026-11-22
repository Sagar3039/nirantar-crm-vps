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
function mediaConfig({ env = process.env, google = googleClient(), encKey = encryptionKey() } = {}) {
  const stockKey = read(env, "PEXELS_API_KEY");
  const aiKey = read(env, "OPENAI_API_KEY");
  const canvaId = read(env, "CANVA_CLIENT_ID");
  const canvaSecret = read(env, "CANVA_CLIENT_SECRET");
  const pickerKey = read(env, "GOOGLE_PICKER_API_KEY");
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

module.exports = { SECRET_NAMES, declaredSecretNames, mediaSecretParams, mediaConfig, missingSetup };
