/**
 * Platform Settings -> Media Storage apps: the Canva Connect app and the Google Picker browser key, saved by the
 * platform admin through mediaLibrary (actions platform_apps / platform_apps_save) into PlatformSecret/media.
 *
 *   PlatformSecret/media   (server-only: firestore.rules has no match for it, so every browser is denied)
 *     { canva: { client_id, client_secret_enc, updated_at },
 *       drive: { picker_api_key, updated_at },        a browser key: Google requires it in the page, restricted to the
 *                                                      Picker API and this app's addresses, so it is stored as is
 *       updated_at, updated_by }
 *
 * The admin view never returns a secret: ids, "has a secret", where the key comes from (env or saved) and the
 * redirect address to register with Google and Canva.
 */
const { PLATFORM_DOC, CANVA_ID_RE, PICKER_KEY_RE, clearPlatformCache } = require("./config");

const read = (env, name) => String(env[name] ?? "").trim();

/** What Platform Settings shows. `doc` = PlatformSecret/media as stored, `env` = process.env. */
function adminView(doc, { env = process.env, redirectUri = "", tokenKey = false } = {}) {
  const canva = doc?.canva || {};
  const drive = doc?.drive || {};
  const envCanva = Boolean(read(env, "CANVA_CLIENT_ID") || read(env, "CANVA_CLIENT_SECRET"));
  return {
    token_key: Boolean(tokenKey),
    redirect_uri: redirectUri,
    canva: {
      client_id: envCanva ? read(env, "CANVA_CLIENT_ID") : String(canva.client_id || ""),
      has_secret: envCanva ? Boolean(read(env, "CANVA_CLIENT_SECRET")) : Boolean(canva.client_secret_enc),
      source: envCanva ? "env" : canva.client_id ? "saved" : null,
    },
    drive: {
      has_picker_key: Boolean(read(env, "GOOGLE_PICKER_API_KEY") || drive.picker_api_key),
      source: read(env, "GOOGLE_PICKER_API_KEY") ? "env" : drive.picker_api_key ? "saved" : null,
    },
    updated_at: doc?.updated_at || null,
  };
}

/**
 * The patch to store for one save. input = { app: "canva", client_id, client_secret (blank = keep) }
 * | { app: "drive", picker_api_key } | { app: "remove", target: "canva" | "drive" }. Throws Error with a sentence.
 */
function buildPatch(input, existing, { encrypt, hasTokenKey, uid, now = new Date().toISOString() }) {
  const app = String(input?.app || "");
  const stamp = { updated_at: now, updated_by: uid || null };
  if (app === "canva") {
    if (!hasTokenKey) throw new Error("Set the MAILBOX_TOKEN_ENCRYPTION_KEY secret first (see DEPLOY.md): the Canva secret is stored encrypted with it.");
    const id = String(input?.client_id || "").trim();
    if (!CANVA_ID_RE.test(id)) throw new Error("The Canva Client ID starts with OC- (Canva developer portal > Your integrations > Configuration).");
    const secret = String(input?.client_secret || "").trim();
    const old = existing?.canva || {};
    if (!secret && !(old.client_secret_enc && old.client_id === id)) throw new Error("Enter the Canva Client secret (Generate secret in the Canva developer portal).");
    if (secret && (secret.length < 8 || secret.length > 300 || /\s/.test(secret))) throw new Error("That secret doesn't look right. Copy it again from the Canva developer portal.");
    return { canva: { client_id: id, client_secret_enc: secret ? encrypt(secret) : old.client_secret_enc, updated_at: now }, ...stamp };
  }
  if (app === "drive") {
    const key = String(input?.picker_api_key || "").trim();
    if (!PICKER_KEY_RE.test(key)) throw new Error("A Google API key starts with AIza (Google Cloud > APIs & Services > Credentials).");
    return { drive: { picker_api_key: key, updated_at: now }, ...stamp };
  }
  if (app === "remove" && ["canva", "drive"].includes(input?.target)) return { [input.target]: null, ...stamp };
  throw new Error("Unknown app.");
}

/** Reads, saves, and returns the admin view. `db` etc. injected by api.js (and the tests). */
async function savePlatformApps(input, { db, encrypt, hasTokenKey, uid, env, redirectUri }) {
  const ref = db.collection(PLATFORM_DOC[0]).doc(PLATFORM_DOC[1]);
  const existing = (await ref.get()).data() || {};
  const patch = buildPatch(input, existing, { encrypt, hasTokenKey, uid });
  await ref.set(patch, { merge: true });
  clearPlatformCache();
  const after = (await ref.get()).data() || {};
  return adminView(after, { env, redirectUri, tokenKey: hasTokenKey });
}

async function platformAppsView({ db, env, redirectUri, hasTokenKey }) {
  const snap = await db.collection(PLATFORM_DOC[0]).doc(PLATFORM_DOC[1]).get();
  return adminView(snap.exists ? snap.data() : {}, { env, redirectUri, tokenKey: hasTokenKey });
}

module.exports = { adminView, buildPatch, savePlatformApps, platformAppsView };
