/**
 * VPS stand-in for functions/src/lib/lastActivity.js: the constants the vendored modules read and touchLastActivity,
 * which moves contacts.last_activity_at / _type forward (only ever forward, like the Firebase helper).
 * Only communication types move it (lib/lastActivityRule.cjs): a document or payment event is logged by its caller but
 * is not the contact's last activity, so touchLastActivity answers "ignored" and lastActivityPatch {} for those.
 */
"use strict";
const rule = require("../../lib/lastActivityRule.cjs");
const PAYMENT_EVENT_TYPES = new Set(["payment_received", "invoice_paid", "order_submitted"]);
const DOCUMENT_EVENT_TYPES = new Set(["document_sent", "document_viewed", "document_signed", "document_completed", "document_declined"]);
const FUTURE_SKEW_MS = 5 * 60 * 1000;

function effectiveTime(at, now = Date.now()) {
  const t = typeof at === "number" ? at : Date.parse(at || "");
  if (!Number.isFinite(t)) return now;
  return Math.min(t, now + FUTURE_SKEW_MS);
}

/** db: the docStore proxy (its pool) or a pg pool / client. */
async function touchLastActivity(db, { contactId, subAccountId = null, type, at = null, now = Date.now() } = {}) {
  if (!contactId || typeof contactId !== "string" || contactId.includes("/") || !type) return "invalid";
  if (!rule.isLastActivityType(type)) return "ignored";
  const q = db && typeof db.query === "function" ? db : db?.pool;
  if (!q) return "invalid";
  const t = new Date(effectiveTime(at, now)).toISOString();
  const { rowCount } = await q.query(
    `UPDATE contacts SET last_activity_at = $3::timestamptz, last_activity_type = $4
      WHERE id = $1 AND ($2::text IS NULL OR sub_account_id = $2) AND deleted_at IS NULL
        AND (last_activity_at IS NULL OR last_activity_at < $3::timestamptz)`,
    [contactId, subAccountId, t, String(type).slice(0, 40)],
  );
  return rowCount ? "updated" : "unchanged";
}

const LAST_ACTIVITY_TYPES = rule.LAST_ACTIVITY_TYPES;
const toMs = (v) => { const t = typeof v === "number" ? v : Date.parse(v || ""); return Number.isFinite(t) ? t : null; };

/** lastActivityPatch(existing, at, type): { last_activity_at, last_activity_type } when it moves forward, else {}. */
function lastActivityPatch(existing, at, type) {
  const t = toMs(at);
  if (t === null || !type || !rule.isLastActivityType(type)) return {};
  const cur = toMs(existing?.last_activity_at);
  if (cur !== null && cur >= t) return {};
  return { last_activity_at: new Date(t).toISOString(), last_activity_type: type };
}

module.exports = { LAST_ACTIVITY_TYPES, toMs, PAYMENT_EVENT_TYPES, DOCUMENT_EVENT_TYPES, FUTURE_SKEW_MS, effectiveTime, touchLastActivity, lastActivityPatch };
