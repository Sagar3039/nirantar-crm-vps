/**
 * What counts as a contact's "Last activity" (contacts.last_activity_at / last_activity_type): real communication with
 * the contact, either direction, and nothing else.
 *
 *   counts      SMS / MMS, e-mail, WhatsApp, calls (inbound, outbound, missed, voicemail), and the other conversation
 *               channels: Facebook, Instagram, Google Business Messages and website live chat. A workflow or bulk
 *               send is still a message the contact got, so it counts too.
 *   never       creating or importing a contact, edits, tags, notes, tasks, payments, invoices, documents,
 *               opportunities, appointments, forms / lead ads, workflow bookkeeping, opt-in / opt-out logs, system
 *               notes, an outbound message that failed outright. These still write their timeline / audit entries.
 *
 * One rule for every writer: the outbox handler (events/handlers.js), the vendored helpers (apps/fb/lastActivity.cjs:
 * live chat, documents, apps contact writes) and the SQL function crm_last_activity_kind (migration
 * 999v_last_activity_communication_only.sql) that the backfill uses. server/test/lastActivity.test.js keeps the JS and
 * the SQL versions in step.
 */
"use strict";

/** Activity type -> channel of last_activity_type. */
const MESSAGE_CHANNELS = Object.freeze({
  sms: "sms",
  mms: "sms",
  whatsapp: "whatsapp",
  email: "email",
  live_chat: "chat",
  chat: "chat",
  facebook: "facebook",
  instagram: "instagram",
  gmb: "gmb",
  google_business: "gmb",
});
const CALL_TYPES = new Set(["call", "voicemail", "missed_call"]);
const FAILED = new Set(["failed", "undelivered", "bounced", "error", "rejected", "canceled", "cancelled"]);
const MISSED = new Set(["missed", "no-answer", "no_answer", "busy"]);

/** Every last_activity_type this rule produces (the browser labels them, src/lib/lastActivity.js). */
const LAST_ACTIVITY_TYPES = Object.freeze([...new Set(Object.values(MESSAGE_CHANNELS))]
  .flatMap((ch) => [`${ch}_inbound`, `${ch}_outbound`])
  .concat(["call_inbound", "call_outbound", "call_missed", "voicemail"]));

const lower = (v) => String(v ?? "").trim().toLowerCase();

/**
 * The last_activity_type an Activity row sets ("sms_inbound", "email_outbound", "call_missed", "voicemail", ...), or
 * null when the row is not communication. `a`: { type, direction, status, data, contact_id? } (data may hold
 * direction / status for rows written by vendored code).
 */
function lastActivityKind(a) {
  if (!a || typeof a !== "object") return null;
  const data = a.data && typeof a.data === "object" ? a.data : {};
  if (data.system === true || data.dnd_event || data.visibility === "system") return null;
  const type = lower(a.type);
  const direction = lower(a.direction || data.direction);
  const status = lower(a.status || data.status);
  if (direction === "outbound" && FAILED.has(status)) return null;
  if (CALL_TYPES.has(type)) {
    if (type === "voicemail" || status === "voicemail") return "voicemail";
    if (type === "missed_call" || (direction !== "outbound" && MISSED.has(status))) return "call_missed";
    if (direction === "inbound" || direction === "outbound") return `call_${direction}`;
    return null;
  }
  const channel = MESSAGE_CHANNELS[type];
  if (!channel) return null;
  if (direction !== "inbound" && direction !== "outbound") return null; // "internal": a note filed under the channel
  return `${channel}_${direction}`;
}

/** Does this Activity row move its contact's last activity? (A row without a contact never does.) */
function countsAsLastActivity(a) {
  return Boolean(a && a.contact_id) && lastActivityKind(a) !== null;
}

/** For callers that pass a ready-made type (touchLastActivity, lastActivityPatch): is it communication? */
function isLastActivityType(type) {
  return LAST_ACTIVITY_TYPES.includes(String(type || ""));
}

module.exports = { MESSAGE_CHANNELS, CALL_TYPES, LAST_ACTIVITY_TYPES, lastActivityKind, countsAsLastActivity, isLastActivityType };
