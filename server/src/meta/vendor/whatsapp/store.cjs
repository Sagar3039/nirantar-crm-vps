/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/whatsapp/store.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Server-only Firestore collections for the WhatsApp Business Platform (Meta Cloud API). firestore.rules denies every
 * browser read and write; the app reads them through the `whatsapp` callable (./api.js), names and status only.
 *
 *   WhatsAppConnection/{subAccountId}   one per sub-account: the provider choice and the connected Cloud API number
 *     { sub_account_id, agency_id, provider: "meta" | "twilio",
 *       waba_id, phone_number_id, display_phone_number, verified_name, quality_rating, business_id,
 *       app_mode: "platform" | "own",  app_id,     whose Meta app the token belongs to (Embedded Signup: the platform's)
 *       token_enc, app_secret_enc,                  AES-256-GCM (lib/tokenCrypto.js), never sent to a browser
 *       connected_via: "embedded_signup" | "manual", status: "connected" | "needs_reconnect" | "error", last_error,
 *       webhook_subscribed, registered, connected_by, connected_by_name, connected_at, updated_at, templates_synced_at }
 *     Webhook routing: where("phone_number_id", "==", id) (a number belongs to one sub-account only) and, for template
 *     events, where("waba_id", "==", id).
 *   WhatsAppTemplate/{subAccountId}_{templateId}   the WABA's message templates (templates.js normalizeTemplate)
 *     + { sub_account_id, agency_id, waba_id, synced_at, updated_at }
 *   WhatsAppThread/{subAccountId}_{waId}   Meta's 24-hour window per customer number
 *     { sub_account_id, agency_id, wa_id, contact_id, phone_number_id, last_inbound_ms, last_inbound_at, updated_at }
 *   PlatformSecret/whatsapp   { embedded_signup_config_id, updated_at, updated_by } (platform admin, Settings)
 *   Inbound message ids are claimed in MetaSeen (shared with Messenger / Instagram, keys prefixed "wa:").
 *
 * Tokens are encrypted with the platform's token key, the MAILBOX_TOKEN_ENCRYPTION_KEY secret that already protects
 * mailbox and calendar tokens (bound to every function that can send WhatsApp).
 */
const { HttpsError } = require("../../../apps/fb/https.cjs") /* VPS: was firebase-functions/v2/https */;
const { db } = require("../../../apps/fb/admin.cjs") /* VPS: was ../../lib/admin */;
const { encryptToken, decryptToken } = require("../../../apps/fb/tokenCrypto.cjs") /* VPS: was ../../lib/tokenCrypto */;
const metaStore = require("../meta/store.cjs") /* VPS: was ../meta/store */;
const { pickProvider } = require("./model.cjs") /* VPS: was ./model */;

const CONNECTIONS = "WhatsAppConnection";
const TEMPLATES = "WhatsAppTemplate";
const THREADS = "WhatsAppThread";
const PLATFORM_DOC = ["PlatformSecret", "whatsapp"];

const safeId = (v) => /^[A-Za-z0-9_-]{1,128}$/.test(String(v || ""));
const numericId = (v) => /^\d{5,30}$/.test(String(v || ""));

/** The platform's token encryption key (MAILBOX_TOKEN_ENCRYPTION_KEY secret, or the env var in tests). */
function tokenKey() {
  try {
    const k = require("../../../apps/fb/mailbox.cjs") /* VPS: was ../../mailbox */.encKey();
    if (k) return k;
  } catch { /* fall through */ }
  return String(process.env.MAILBOX_TOKEN_ENCRYPTION_KEY || "").trim();
}

function keyOrThrow() {
  const key = tokenKey();
  if (!key || key.length < 16) {
    throw new HttpsError("failed-precondition", "WhatsApp can't be connected yet: the platform's token encryption key (MAILBOX_TOKEN_ENCRYPTION_KEY) isn't set up. Ask your platform admin.");
  }
  return key;
}

const encrypt = (plain) => encryptToken(plain, keyOrThrow());

/** The decrypted access token of a connection, or throws failed-precondition. */
function accessToken(conn) {
  if (!conn?.token_enc) throw new HttpsError("failed-precondition", "WhatsApp isn't connected for this sub-account. Connect it in Settings → WhatsApp.");
  try {
    return decryptToken(conn.token_enc, keyOrThrow());
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    throw new HttpsError("failed-precondition", "The saved WhatsApp access token can't be read (the platform's encryption key changed). Reconnect WhatsApp in Settings → WhatsApp.");
  }
}

/** The app secret used for appsecret_proof / webhook signatures of this connection (own app or the platform's). */
function appSecretFor(conn, cfg) {
  if (conn?.app_mode === "own") {
    if (!conn.app_secret_enc) return null;
    try { return decryptToken(conn.app_secret_enc, keyOrThrow()); } catch { return null; }
  }
  return cfg?.app_secret || null;
}

async function loadConnection(accountId) {
  if (!safeId(accountId)) return null;
  const snap = await db.collection(CONNECTIONS).doc(String(accountId)).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

async function connectionByPhoneNumberId(phoneNumberId) {
  if (!numericId(phoneNumberId)) return null;
  const snap = await db.collection(CONNECTIONS).where("phone_number_id", "==", String(phoneNumberId)).limit(1).get();
  return snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
}

async function connectionsByWaba(wabaId) {
  if (!numericId(wabaId)) return [];
  const snap = await db.collection(CONNECTIONS).where("waba_id", "==", String(wabaId)).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** { provider: "meta" | "twilio", conn } for a sub-account. */
async function resolveProvider(accountId) {
  const conn = await loadConnection(accountId);
  return { provider: pickProvider(conn), conn };
}

async function markStatus(accountId, status, lastError = null) {
  if (!safeId(accountId)) return;
  await db.collection(CONNECTIONS).doc(String(accountId)).set({ status, last_error: lastError, updated_at: new Date().toISOString() }, { merge: true });
}

/** What a browser may see: names, ids and status, never a token or secret. */
function publicConnection(c) {
  if (!c || !c.phone_number_id) return null;
  return {
    waba_id: c.waba_id || null,
    phone_number_id: c.phone_number_id,
    display_phone_number: c.display_phone_number || "",
    verified_name: c.verified_name || "",
    quality_rating: c.quality_rating || null,
    app_mode: c.app_mode || "platform",
    connected_via: c.connected_via || null,
    status: c.status || "connected",
    last_error: c.last_error || null,
    webhook_subscribed: c.webhook_subscribed !== false,
    registered: c.registered === true,
    connected_at: c.connected_at || null,
    connected_by_name: c.connected_by_name || null,
    templates_synced_at: c.templates_synced_at || null,
  };
}

async function loadPlatformConfig() {
  const snap = await db.collection(PLATFORM_DOC[0]).doc(PLATFORM_DOC[1]).get();
  const d = snap.exists ? snap.data() : {};
  return { embedded_signup_config_id: String(d.embedded_signup_config_id || ""), updated_at: d.updated_at || null };
}

async function savePlatformConfig(patch) {
  await db.collection(PLATFORM_DOC[0]).doc(PLATFORM_DOC[1]).set(patch, { merge: true });
}

const threadId = (accountId, waId) => `${accountId}_${waId}`;
const threadRef = (accountId, waId) => db.collection(THREADS).doc(threadId(accountId, waId));

/** The window doc for a customer: by number first, then by contact (a number written differently on the contact). */
async function findThread(accountId, waId, contactId = null) {
  if (waId) {
    const snap = await threadRef(accountId, waId).get();
    if (snap.exists) return { id: snap.id, ...snap.data() };
  }
  if (contactId) {
    const q = await db.collection(THREADS).where("sub_account_id", "==", accountId).where("contact_id", "==", String(contactId)).limit(1).get();
    if (!q.empty) return { id: q.docs[0].id, ...q.docs[0].data() };
  }
  return null;
}

const templateDocId = (accountId, templateId) => `${accountId}_${templateId}`;

async function loadTemplate(accountId, templateId) {
  if (!safeId(templateId)) return null;
  const snap = await db.collection(TEMPLATES).doc(templateDocId(accountId, templateId)).get();
  const t = snap.exists ? { id: snap.id, ...snap.data() } : null;
  return t && t.sub_account_id === accountId ? t : null;
}

async function listTemplates(accountId) {
  const snap = await db.collection(TEMPLATES).where("sub_account_id", "==", accountId).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)) || String(a.language).localeCompare(String(b.language)));
}

/** Inbound message id claims (Meta retries a webhook until it gets a 200). */
const seenKey = (wamid) => metaStore.midKey(`wa:${wamid}`);

module.exports = {
  CONNECTIONS, TEMPLATES, THREADS, PLATFORM_DOC,
  safeId, numericId, tokenKey, encrypt, accessToken, appSecretFor,
  loadConnection, connectionByPhoneNumberId, connectionsByWaba, resolveProvider, markStatus, publicConnection,
  loadPlatformConfig, savePlatformConfig,
  threadId, threadRef, findThread, templateDocId, loadTemplate, listTemplates, seenKey,
  SEEN: metaStore.SEEN,
};
