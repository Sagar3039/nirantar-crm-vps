/**
 * Which backend serves a sub-account's Conversations and Dialer data, and how the Firebase calls / queries the inbox
 * makes become VPS API requests. Pure: no Firebase, no "@/" imports (Node tests load it: tests/conversations-backend.test.js).
 * The HTTP side is src/lib/conversationsApi.js.
 *
 * Feature flag (build-time, Vite env), like the contacts one (src/lib/contactsApiModel.js):
 *   VITE_CONVERSATIONS_BACKEND      "firestore" (default) | "postgres"
 *   VITE_CONVERSATIONS_PG_ACCOUNTS  optional comma list of sub-account ids moved to PostgreSQL; empty = every one
 *   VITE_CRM_API_URL                the VPS API (shared with contacts)
 * A sub-account is switched only together with its Twilio numbers (docs/vps/CONVERSATIONS.md "Cutover").
 */

export const INBOX_MESSAGE_TYPES = ["sms", "whatsapp", "email", "call", "note", "live_chat", "facebook", "instagram"];

/** "postgres" or "firestore" for this sub-account's conversations. */
export function conversationsBackendFor(accountId, env = {}) {
  const mode = String(env.VITE_CONVERSATIONS_BACKEND || "firestore").trim().toLowerCase();
  if (mode !== "postgres" || !env.VITE_CRM_API_URL) return "firestore";
  const only = String(env.VITE_CONVERSATIONS_PG_ACCOUNTS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!only.length) return "postgres";
  return accountId && only.includes(accountId) ? "postgres" : "firestore";
}

/**
 * What the inbox asks for, independent of the backend (useInboxMessages builds Firestore where() clauses from it):
 *   { inbox: true }                               message types of the inbox (INBOX_MESSAGE_TYPES; the API's default)
 *   { contactId }                                 one contact's messages
 *   { direction: "inbound" }                      customer messages
 *   { noContact: true }                           messages saved without a contact
 *   { field: "from_number" | "to_number", numbers }  messages from / to these numbers
 * -> the query of GET /v1/accounts/:a/messages
 */
export function messageQuery(spec = {}, { limit = 200, cursor = null, since = null } = {}) {
  const q = { limit: Math.min(Math.max(Number(limit) || 200, 1), 1500) };
  if (spec.contactId) q.contact_id = String(spec.contactId);
  if (spec.direction) q.direction = String(spec.direction);
  if (spec.noContact) q.unassigned = "1";
  if (Array.isArray(spec.types) && spec.types.length) q.types = spec.types.slice(0, 20).map(String).join(",");
  // The API matches a number on either side (the other party's digits), so from_number and to_number ask the same.
  if (Array.isArray(spec.numbers) && spec.numbers.length) q.numbers = spec.numbers.slice(0, 30).map(String).join(",");
  if (cursor) q.cursor = cursor;
  if (since) q.since = since;
  return q;
}

/**
 * API messages (newest first) -> an object shaped like a Firestore QuerySnapshot for the inbox store
 * (src/lib/inboxWindow.js createInboxStore): docs[] with id and data(), metadata.fromCache false, no docChanges (the
 * store compares the whole list). The last doc carries the API cursor of the next page (`_cursor`), so "load older"
 * can continue from it like startAfter(doc).
 */
export function toSnapshot(messages = [], nextCursor = null) {
  const docs = messages.map((m) => {
    const { id, ...rest } = m;
    return { id, data: () => rest, exists: () => true };
  });
  if (docs.length) docs[docs.length - 1]._cursor = nextCursor || null;
  return { docs, size: docs.length, empty: docs.length === 0, metadata: { fromCache: false, hasPendingWrites: false } };
}

/** The API's key for a conversation: a contact id as it is, a phone number as "n:<last 10 digits>". */
export function conversationKeyFor(id) {
  const s = String(id || "").trim();
  if (/^[A-Za-z0-9_-]{1,128}$/.test(s) && !/^\+?\d{7,}$/.test(s)) return s;
  const d = s.replace(/^whatsapp:/i, "").replace(/\D/g, "");
  return d.length >= 5 ? `n:${d.slice(-10)}` : null;
}

const enc = encodeURIComponent;
const acc = (accountId) => `/v1/accounts/${enc(accountId)}`;
const omit = (obj, keys) => Object.fromEntries(Object.entries(obj || {}).filter(([k, v]) => !keys.includes(k) && v !== undefined));

/**
 * A Cloud Functions callable of the conversations module -> the VPS API request that does the same, or null when it
 * has no PostgreSQL counterpart (the caller then keeps the callable). payload.accountId names the sub-account.
 *   sendSms, scheduleMessage (op create | update | cancel), getTwilioVoiceToken, invoke,
 *   bulkJobs { action: "conversation_delete_job" }
 * -> { method, path, body }
 */
export function callableRoute(name, payload = {}) {
  const a = payload.accountId;
  if (!a) return null;
  switch (name) {
    case "sendSms":
      return { method: "POST", path: `${acc(a)}/messages/sms`, body: omit(payload, ["accountId", "scheduledMessageId"]) };
    case "scheduleMessage": {
      const op = String(payload.op || "create");
      if (op === "create") return { method: "POST", path: `${acc(a)}/scheduled-messages`, body: omit(payload, ["accountId", "op"]) };
      if (!payload.id) return null;
      if (op === "update") return { method: "PATCH", path: `${acc(a)}/scheduled-messages/${enc(payload.id)}`, body: omit(payload, ["accountId", "op", "id"]) };
      if (op === "cancel") return { method: "POST", path: `${acc(a)}/scheduled-messages/${enc(payload.id)}/cancel`, body: {} };
      return null;
    }
    case "getTwilioVoiceToken":
      return { method: "POST", path: `${acc(a)}/voice/token`, body: {} };
    case "invoke":
      return { method: "POST", path: `${acc(a)}/voice/invoke`, body: omit(payload, ["accountId"]) };
    case "bulkJobs":
      return payload.action === "conversation_delete_job"
        ? { method: "POST", path: `${acc(a)}/jobs/conversations-delete`, body: { conversations: payload.conversations || [] } }
        : null;
    default:
      return phoneCallableRoute(name, payload);
  }
}

/**
 * Phone System callables (functions/src/twilioCredentials.js, twilioNumbers.js) and the VPS-only ones (number search /
 * purchase / release, Twilio subaccount, call handling) -> server/src/phone/routes.js. null = no VPS counterpart.
 */
export function phoneCallableRoute(name, payload = {}) {
  const a = payload.accountId;
  if (!a || a === "validate" || String(a).startsWith("agency_default")) return null;
  const p = `${acc(a)}/phone`;
  const num = { phoneNumber: payload.phoneNumber };
  switch (name) {
    case "getTwilioStatus": return { method: "GET", path: `${p}/status` };
    case "getTwilioNumbers": return { method: "GET", path: `${p}/numbers` };
    case "assignTwilioNumber": return { method: "POST", path: `${p}/numbers/assign`, body: num };
    case "unassignTwilioNumber": return { method: "POST", path: `${p}/numbers/unassign`, body: num };
    case "setDefaultTwilioNumber": return { method: "POST", path: `${p}/numbers/default`, body: num };
    case "setDefaultCountryCode": return { method: "POST", path: `${p}/country`, body: { countryCode: payload.countryCode } };
    case "syncTwilioNumberWebhooks": return { method: "POST", path: `${p}/webhooks/repair`, body: {} };
    case "saveTwilioCredentials": return { method: "POST", path: `${p}/credentials`, body: omit(payload, ["accountId", "accountName"]) };
    case "deleteTwilioCredentials": return { method: "DELETE", path: `${p}/credentials` };
    case "reprovisionTwilioVoice": return { method: "POST", path: `${p}/voice-app`, body: { regenerate_key: true } };
    case "validateTwilioCredentials": return { method: "POST", path: `${p}/validate`, body: { account_sid: payload.account_sid, auth_token: payload.auth_token } };
    case "searchTwilioNumbers": {
      const q = omit(payload, ["accountId"]);
      return { method: "GET", path: `${p}/available`, query: Object.fromEntries(Object.entries(q).map(([k, v]) => [k, typeof v === "boolean" ? (v ? "1" : "") : String(v ?? "")]).filter(([, v]) => v !== "")) };
    }
    case "buyTwilioNumber": return { method: "POST", path: `${p}/numbers/buy`, body: omit(payload, ["accountId"]) };
    case "releaseTwilioNumber": return { method: "POST", path: `${p}/numbers/release`, body: { phoneNumber: payload.phoneNumber, confirm: payload.confirm } };
    case "createTwilioSubaccount": return { method: "POST", path: `${p}/twilio-subaccount`, body: omit(payload, ["accountId"]) };
    case "getCallSettings": return { method: "GET", path: `${p}/call-settings` };
    case "saveCallSettings": return { method: "PATCH", path: `${p}/call-settings`, body: omit(payload, ["accountId"]) };
    default: return null;
  }
}

/** Live-update events that change what a watcher shows (the stream sends ids only; the watcher reads again). */
export const refreshesOn = (kind) => (ev) => ev?.type === "resync" || ev?.entity_type === kind;

/** The after-call save of the dialer -> POST .../calls/log body. */
export function callLogBody({ callSid = null, patch = null, activity = null } = {}) {
  return { ...(callSid ? { callSid } : {}), ...(patch ? { patch } : {}), ...(activity ? { activity } : {}) };
}
