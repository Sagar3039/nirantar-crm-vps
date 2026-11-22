/**
 * Outbound message delivery status on the Activity doc, shared by the provider webhooks (Twilio smsStatusCallback,
 * MSG91 msg91Webhook / queue). Pure: no Firestore here.
 *
 *   statusRank(s)                       queued/sending < sent < failed/undelivered < delivered < read (-1 = unknown)
 *   statusTimeField(s)                  "sent_at" | "delivered_at" | "read_at" | "failed_at" | null
 *   statusTimestamps(current, s, iso)   { <s>_at: iso } when that time is not stored yet ({} otherwise), so the first
 *                                       report of a status keeps its time and a repeated webhook changes nothing
 *   twilioStatusPatch(current, report)  the fields one Twilio status callback sets, or null when it changes nothing:
 *                                       status only moves forward (a late "sent" after "delivered" is ignored), the
 *                                       status's time is recorded once, the sender number fills in when missing.
 *
 * The Conversations "Message info" view reads these times (src/lib/messageInfoModel.js). WhatsApp on the Meta Cloud
 * API records the same <status>_at fields itself (conversations/whatsapp/webhook.js).
 */

const STATUS_RANK = Object.freeze({
  accepted: 0, scheduled: 0, queued: 0, sending: 0,
  sent: 1,
  failed: 2, undelivered: 2, canceled: 2,
  delivered: 3,
  read: 4,
});

const STATUS_TIME_FIELD = Object.freeze({
  sent: "sent_at",
  delivered: "delivered_at",
  read: "read_at",
  failed: "failed_at",
  undelivered: "failed_at",
});

const statusRank = (s) => (Object.prototype.hasOwnProperty.call(STATUS_RANK, s) ? STATUS_RANK[s] : -1);
const statusTimeField = (s) => STATUS_TIME_FIELD[s] || null;

/** { <status>_at: atIso } when the message has no time for that status yet; {} otherwise. */
function statusTimestamps(current, status, atIso) {
  const field = statusTimeField(status);
  if (!field || !atIso || (current && current[field])) return {};
  return { [field]: atIso };
}

/** True when `next` moves the message forward from `current` (unknown stored values count as the very start). */
function movesForward(current, next) {
  const n = statusRank(next);
  if (n < 0) return false;
  return n > statusRank(String(current || ""));
}

/**
 * The patch for one Twilio status callback ({ status, errorCode, from }) on the Activity `current`, or null.
 * `atIso` is when the report arrived (Twilio's callbacks carry no event time).
 */
function twilioStatusPatch(current, { status, errorCode = null, from = null } = {}, atIso = new Date().toISOString()) {
  const cur = current || {};
  const patch = {};
  const next = statusRank(status);
  // The send already stores "sent", so Twilio's own "sent" report only adds its time; a backwards report adds nothing.
  if (next >= 0 && next >= statusRank(String(cur.status || ""))) Object.assign(patch, statusTimestamps(cur, status, atIso));
  if (movesForward(cur.status, status)) {
    patch.status = status;
    if (errorCode) patch.error_code = String(errorCode);
  }
  // Our sender number, as Twilio reports it: the send writes only the recipient (to_number).
  if (from && !cur.from_number) patch.from_number = String(from).slice(0, 64);
  if (!Object.keys(patch).length) return null;
  patch.updated_date = atIso;
  return patch;
}

module.exports = { STATUS_RANK, STATUS_TIME_FIELD, statusRank, statusTimeField, statusTimestamps, movesForward, twilioStatusPatch };
