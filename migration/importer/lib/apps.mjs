/**
 * Importer step "apps": the Firestore collections of the apps modules (docs/vps/APPS.md) -> the document-store tables
 * of server/migrations/95x_apps_*.sql, the documents as Firestore stored them (Storage links rewritten like every
 * step, ids kept). Idempotent: a row is rewritten only when its document changed. The session has
 * crm.suppress_outbox = on (no events).
 *
 * Safety (Firebase keeps running these until a sub-account is cut over):
 *   - open documents (sent / viewed / partially signed) load with automatic reminders off (reminders.enabled false,
 *     the Firebase setting in imported_reminders) and payment_pending false (imported_payment_pending), so the VPS
 *     sweep never reminds or invoices what Firebase still does. Signing links (token_hashes) keep working.
 *   - active AI agents load paused (imported_status "active"): switch them on after the cutover.
 * Not loaded: uploaded contact files of the Document collection (no `blocks`; contacts module), ChatSession messages
 * (a subcollection the export does not contain), PlatformSecret (server secrets: set on the VPS by the owner).
 */
import { cleanValue, toIso } from "./map.mjs";

export const APPS_COLLECTIONS = {
  Document: "app_documents", DocumentTemplate: "app_document_templates", DocumentEvent: "app_document_events",
  Review: "app_reviews", ReviewRequest: "app_review_requests", ReputationSettings: "app_reputation_settings",
  ChatWidget: "app_chat_widgets", ChatSession: "app_chat_sessions",
  AIAgent: "app_ai_agents", AISuggestion: "app_ai_suggestions", AIUsage: "app_ai_usage",
};

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const validId = (id) => typeof id === "string" && id.length > 0 && id.length <= 200 && !id.includes("/");
const OPEN = new Set(["sent", "viewed", "partially_signed"]);

/** One export record -> { row } | { reject } | { skip }. ReputationSettings: the id is the sub-account id. */
export function mapAppDoc(collection, rec, ctx) {
  if (!rec || !isObj(rec.data) || !validId(rec.id) || rec.path !== `${collection}/${rec.id}`) return { reject: `path is not ${collection}/{id}` };
  const doc = cleanValue(rec.data, ctx);
  const sub = typeof doc.sub_account_id === "string" && doc.sub_account_id.trim() ? doc.sub_account_id.trim() : collection === "ReputationSettings" ? rec.id : null;
  if (!sub) return { reject: "missing sub_account_id" };
  if (ctx.onlySub && sub !== ctx.onlySub) return { skip: "other sub-account" };
  if (!ctx.subAccounts.has(sub) && !ctx.keepOrphans) return { reject: "sub-account not in the SubAccount export" };
  if (collection === "Document" && !Array.isArray(doc.blocks)) return { skip: "contact file (contacts module)" };
  if (!doc.sub_account_id) doc.sub_account_id = sub;
  if (collection === "Document" && OPEN.has(doc.status)) {
    if (doc.reminders?.enabled) { doc.imported_reminders = doc.reminders; doc.reminders = { ...doc.reminders, enabled: false }; }
    if (doc.payment_pending) { doc.imported_payment_pending = true; doc.payment_pending = false; }
  }
  if (collection === "AIAgent" && doc.status === "active") { doc.imported_status = "active"; doc.status = "paused"; }
  const created = toIso(doc.created_at) || toIso(doc.created_date) || toIso(rec.createTime) || new Date(ctx.now).toISOString();
  const updated = toIso(doc.updated_at) || toIso(rec.updateTime) || created;
  return { row: { id: rec.id, sub_account_id: sub, doc, created_at: created, updated_at: updated } };
}

export async function loadApps({ dir, ctx, client, usable, readCollection, allowPartial, newStats, reject, finishStats, noteVersion, flushVersions, log = () => {}, report }) {
  const out = {};
  for (const [collection, table] of Object.entries(APPS_COLLECTIONS)) {
    const u = usable(collection);
    if (u !== "ok") { report.collections[collection] = { note: u === "missing" ? "not in the export" : "export not finished (not loaded)" }; continue; }
    const st = newStats();
    report.collections[collection] = st;
    for await (const rec of readCollection(dir, collection, { allowPartial })) {
      st.read++;
      const m = mapAppDoc(collection, rec, ctx);
      if (m.reject) { reject(st, m.reject, rec?.id); continue; }
      if (m.skip) { st.skipped[m.skip] = (st.skipped[m.skip] || 0) + 1; continue; }
      st.accepted++;
      if (!client) continue;
      const r = m.row;
      const { rows } = await client.query(
        `INSERT INTO ${table} (parent_id, id, sub_account_id, doc, created_at, updated_at) VALUES ('', $1, $2, $3, $4, $5)
         ON CONFLICT (parent_id, id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, doc = EXCLUDED.doc, updated_at = EXCLUDED.updated_at
           WHERE ${table}.doc IS DISTINCT FROM EXCLUDED.doc OR ${table}.sub_account_id IS DISTINCT FROM EXCLUDED.sub_account_id
         RETURNING (xmax = 0) AS inserted`,
        [r.id, r.sub_account_id, r.doc, r.created_at, r.updated_at],
      );
      if (!rows[0]) st.unchanged++;
      else if (rows[0].inserted) st.inserted++;
      else st.updated++;
      if (noteVersion) noteVersion(collection, rec, r.sub_account_id);
    }
    if (flushVersions && client) await flushVersions();
    if (finishStats) finishStats(st);
    out[collection] = st.accepted;
    log(`${collection}: read ${st.read}, loaded ${st.accepted} (inserted ${st.inserted}, updated ${st.updated}, unchanged ${st.unchanged})${Object.keys(st.rejected).length ? `, rejected ${JSON.stringify(st.rejected)}` : ""}${Object.keys(st.skipped).length ? `, skipped ${JSON.stringify(st.skipped)}` : ""}`);
  }
  return out;
}

/** verify.mjs: per collection, export accepted vs rows in PostgreSQL (per sub-account). -> { ok, diffs } */
export async function verifyApps({ dir, ctx, client, usable, readCollection }) {
  const diffs = [];
  const counts = {};
  for (const [collection, table] of Object.entries(APPS_COLLECTIONS)) {
    if (usable(collection) !== "ok") continue;
    const want = new Map();
    for await (const rec of readCollection(dir, collection, {})) {
      const m = mapAppDoc(collection, rec, ctx);
      if (m.row) want.set(m.row.sub_account_id, (want.get(m.row.sub_account_id) || 0) + 1);
    }
    const { rows } = await client.query(`SELECT sub_account_id, count(*)::int AS n FROM ${table} WHERE parent_id = '' ${ctx.onlySub ? "AND sub_account_id = $1" : ""} GROUP BY 1`, ctx.onlySub ? [ctx.onlySub] : []);
    const have = new Map(rows.map((r) => [r.sub_account_id, r.n]));
    let e = 0;
    let h = 0;
    for (const sub of new Set([...want.keys(), ...have.keys()])) {
      const a = want.get(sub) || 0;
      const b = have.get(sub) || 0;
      e += a;
      h += b;
      if (b < a) diffs.push(`${collection} ${sub}: export ${a}, postgres ${b}`);
    }
    counts[collection] = { export: e, postgres: h };
  }
  return { ok: diffs.length === 0, diffs, counts };
}
