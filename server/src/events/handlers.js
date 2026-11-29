/**
 * Outbox handlers: what the Firestore-triggered Cloud Functions did for contacts / companies, done on the VPS.
 *   audit         every contact / company change -> audit_log            (functions/src/wave/audit.js auditContactWrite)
 *   lastActivity  activity.created -> contacts.last_activity_at / _type  (functions/src/lib/lastActivity.js: only moves forward)
 *   forward       optional: POST the event to a URL (signed), e.g. the workflow engine while it still runs elsewhere
 * Workflow triggers, counters, the tag list and recycle-bin bookkeeping are listed in docs/vps/DESIGN.md (tag list is
 * already kept in the write transaction, see repo/contacts.js rememberTags).
 */
import { createHmac } from "node:crypto";
import { opportunityEventHandlers } from "./opportunityHandlers.js";

const ACTIONS = { created: "create", updated: "update", deleted: "delete", restored: "restore", purged: "purge" };

export const auditHandler = {
  name: "audit",
  topics: ["contact.*", "company.*"],
  async handle(ev, tx) {
    const action = ACTIONS[ev.topic.split(".")[1]] || ev.topic;
    await tx.query(
      `INSERT INTO audit_log (event_id, sub_account_id, entity_type, entity_id, action, changed, actor, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (event_id) DO NOTHING`,
      [ev.id, ev.sub_account_id, ev.entity_type, ev.entity_id, action, ev.changed, ev.actor, ev.created_at],
    );
  },
};

const FAILED = new Set(["failed", "undelivered", "bounced", "error", "rejected", "canceled", "cancelled"]);

/**
 * Does a new Activity row count as the contact's "last activity" (functions/src/lib/lastActivity.js, simplified)?
 * Messages either way (workflow sends included) but not an outbound one that failed outright; calls; notes and tasks
 * a person adds; form / lead-ad entries. Not: opt-in / opt-out logs, notes and tasks a workflow made, system notes.
 */
export function countsAsLastActivity(a) {
  if (!a || !a.contact_id) return false;
  const data = a.data && typeof a.data === "object" ? a.data : {};
  if (data.system === true || data.dnd_event || data.visibility === "system") return false;
  if ((a.type === "note" || a.type === "task") && (data.automated === true || data.automation_id)) return false;
  if (a.direction === "outbound" && FAILED.has(String(a.status || "").toLowerCase())) return false;
  return true;
}

export const lastActivityHandler = {
  name: "last_activity",
  topics: ["activity.created", "message.created"],
  async handle(ev, tx) {
    const a = ev.after || {};
    if (!countsAsLastActivity(a)) return;
    await tx.query(
      `UPDATE contacts SET last_activity_at = $3::timestamptz, last_activity_type = $4
        WHERE sub_account_id = $1 AND id = $2 AND (last_activity_at IS NULL OR last_activity_at < $3::timestamptz)`,
      [ev.sub_account_id, a.contact_id, a.created_at, a.type],
    );
  },
};

/** POSTs { id, topic, sub_account_id, entity_type, entity_id, changed, after } with X-Nirantar-Signature (HMAC-SHA256). */
export function forwardHandler({ url, secret, topics = ["contact.*", "company.*"], fetchImpl = fetch, timeoutMs = 10000 }) {
  return {
    name: "forward",
    topics,
    async handle(ev) {
      const body = JSON.stringify({ id: Number(ev.id), topic: ev.topic, sub_account_id: ev.sub_account_id, entity_type: ev.entity_type, entity_id: ev.entity_id, changed: ev.changed, after: ev.after });
      const sig = createHmac("sha256", secret).update(body).digest("hex");
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-nirantar-signature": sig, "x-nirantar-event-id": String(ev.id) },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`forward got HTTP ${res.status}`);
    },
  };
}

export function defaultHandlers(env = process.env) {
  const list = [auditHandler, lastActivityHandler, ...opportunityEventHandlers];
  if (env.FORWARD_EVENTS_URL && env.FORWARD_EVENTS_SECRET) list.push(forwardHandler({ url: env.FORWARD_EVENTS_URL, secret: env.FORWARD_EVENTS_SECRET }));
  return list;
}

/** Housekeeping the worker runs every hour: Recycle Bin older than 30 days, delivered outbox rows older than 7 days. */
export async function housekeeping(pool, { binDays = 30, outboxDays = 7 } = {}) {
  const purged = await pool.query("DELETE FROM contacts WHERE deleted_at < now() - make_interval(days => $1)", [binDays]);
  const pruned = await pool.query("DELETE FROM outbox WHERE processed_at < now() - make_interval(days => $1) AND last_error IS NULL", [outboxDays]);
  return { purgedContacts: purged.rowCount, prunedEvents: pruned.rowCount };
}
