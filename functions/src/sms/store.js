/**
 * India SMS (MSG91 + DLT): where things are stored. Every collection here is server-only (firestore.rules: deny all);
 * the browser reads and changes them through the smsSettings callable (sms/api.js).
 *
 *   SmsProviderConfig/{subAccountId}  which provider sends this sub-account's SMS ("twilio" default | "msg91"), the
 *                                     MSG91 auth key (secret) and the delivery-report webhook token (secret)
 *   DltRegistry/{subAccountId}        DLT entity (PE) ID and the registered sender headers
 *   DltTemplate/{subAccountId}_{dltTemplateId}  one approved content template (text with {#var#}, category, headers,
 *                                     the MSG91 template it is linked to)
 *   SmsQueue/{id}                     promotional messages waiting for 10:00 IST (sms/queue.js sends them)
 *   SmsMessageLog/msg91_{requestId}   one per message sent through MSG91: template used, latest delivery status
 *
 * Sends read the provider choice and the templates through a short per-instance cache, so a 5,000-recipient bulk send
 * does not re-read every template for each message. Changes made in Settings apply within CACHE_MS on other instances.
 */
const { db } = require("../lib/admin");

const COLL = Object.freeze({
  config: "SmsProviderConfig",
  registry: "DltRegistry",
  templates: "DltTemplate",
  queue: "SmsQueue",
  log: "SmsMessageLog",
});
const PROVIDERS = Object.freeze(["twilio", "msg91"]);
const MAX_TEMPLATES = 2000;
const CACHE_MS = 30 * 1000;

const templateDocId = (accountId, dltTemplateId) => `${accountId}_${dltTemplateId}`;
const logDocId = (requestId) => `msg91_${String(requestId).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120)}`;

const cache = new Map(); // key -> { until, value }
async function cached(key, load) {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = await load();
  cache.set(key, { until: Date.now() + CACHE_MS, value });
  return value;
}
/** Forget what this instance remembers about a sub-account (after a settings change), or everything. */
function invalidate(accountId) {
  if (!accountId) { cache.clear(); return; }
  for (const k of cache.keys()) if (k.endsWith(`|${accountId}`)) cache.delete(k);
}

async function getProviderConfig(accountId) {
  const snap = await db.collection(COLL.config).doc(accountId).get();
  return snap.exists ? snap.data() : null;
}

/** { provider: "twilio" } (default, also when nothing is saved) or { provider: "msg91", config }. Cached. */
async function providerFor(accountId) {
  if (!accountId) return { provider: "twilio", config: null };
  return cached(`provider|${accountId}`, async () => {
    const config = await getProviderConfig(accountId);
    return { provider: config?.provider === "msg91" ? "msg91" : "twilio", config };
  });
}

async function getRegistry(accountId) {
  const snap = await db.collection(COLL.registry).doc(accountId).get();
  return snap.exists ? snap.data() : null;
}
const registryForSend = (accountId) => cached(`registry|${accountId}`, () => getRegistry(accountId));

/** Every saved template of the sub-account (active or not), sorted by name. */
async function listTemplates(accountId) {
  const snap = await db.collection(COLL.templates).where("sub_account_id", "==", accountId).limit(MAX_TEMPLATES + 1).get();
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")) || String(a.template_id).localeCompare(String(b.template_id)));
}
const templatesForSend = (accountId) => cached(`templates|${accountId}`, () => listTemplates(accountId));

module.exports = {
  COLL, PROVIDERS, MAX_TEMPLATES, CACHE_MS, templateDocId, logDocId, invalidate,
  getProviderConfig, providerFor, getRegistry, registryForSend, listTemplates, templatesForSend,
};
