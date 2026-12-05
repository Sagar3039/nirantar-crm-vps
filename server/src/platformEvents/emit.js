/**
 * emitPlatformEvent(db, type, payload, scope?): writes one platform_events row IN THE CALLER'S TRANSACTION (pass the
 * pg client of withTx), so the event exists exactly when the change it describes commits (999zz_platform_events.sql).
 * The worker (src/platformEvents/worker.js) runs the System workflows for it.
 *
 *   await emitPlatformEvent(db, "ticket.closed", { ticket: { id, subject, link } }, { agencyId, subAccountId, userId })
 *   // or the scope inside the payload: { agencyId, subAccountId, userId, dedupeKey, ...payload }
 *
 * `dedupeKey`: one event per key, ever (a sweep or a retried request that emits twice stays one event).
 * Like writeAudit, a failed write never aborts the change it records: inside a transaction it gets a SAVEPOINT and is
 * logged. An unknown type is a programming error and throws.
 */
import { EVENT_TYPES } from "./model.js";

const SCOPE_KEYS = ["agencyId", "subAccountId", "userId", "dedupeKey"];
const clip = (v) => (v === undefined || v === null || v === "" ? null : String(v).slice(0, 300));

export async function emitPlatformEvent(db, type, payload = {}, scope = null, { log = (m) => console.warn(m) } = {}) {
  if (!EVENT_TYPES.has(type)) throw new Error(`Unknown platform event type: ${type}`);
  const body = { ...(payload && typeof payload === "object" ? payload : {}) };
  const s = { ...(scope || {}) };
  for (const k of SCOPE_KEYS) {
    if (k in body) { if (s[k] === undefined) s[k] = body[k]; delete body[k]; }
  }
  const inTx = typeof db.totalCount !== "number"; // a pg.Pool has totalCount, a client does not
  let saved = false;
  try {
    if (inTx) { await db.query("SAVEPOINT platform_event"); saved = true; }
    const { rows } = await db.query("SELECT crm_platform_event($1, $2, $3, $4, $5::jsonb, $6) AS id",
      [type, clip(s.agencyId), clip(s.subAccountId), clip(s.userId), JSON.stringify(body), clip(s.dedupeKey)]);
    if (saved) await db.query("RELEASE SAVEPOINT platform_event");
    return rows[0]?.id == null ? null : Number(rows[0].id);
  } catch (err) {
    if (saved) await db.query("ROLLBACK TO SAVEPOINT platform_event").catch(() => {});
    log(`[platform-events] ${type} not recorded: ${err?.message || err}`);
    return null;
  }
}
