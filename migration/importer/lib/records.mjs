/**
 * Importer step "records": the small per-sub-account Firestore collections that had no VPS table
 * (server/migrations/998_account_records.sql, server/src/records/routes.js) -> account_records, the documents as
 * Firestore stored them (Storage links rewritten like every step, ids kept):
 *   SmartList, SmsTemplate, Snippet, SnippetFolder, Folder (workflow folders only: custom field folders belong to the
 *   custom-schema tables), Task, CountdownTimer, AdCampaign, Affiliate, VersionSnapshot, ContactFile (Document
 *   without blocks: a contact's uploaded files / links), BulkAction (finished records, as history), Payment (legacy
 *   payment history, read-only on the VPS)
 * Idempotent: a row is rewritten only when its document changed. The session has crm.suppress_outbox = on (no events).
 */
import { cleanValue, toIso } from "./map.mjs";
import { upsertRecordDoc, RECORD_COLLECTIONS } from "../../../server/src/records/routes.js";

export { RECORD_COLLECTIONS };

/** Records that come from another Firestore collection: ContactFile = Document without `blocks` (a contact's files). */
const SOURCE = { ContactFile: "Document" };
export const sourceOf = (collection) => SOURCE[collection] || collection;
const RUNNING = new Set(["queued", "preparing", "in_progress", "running", "scheduled", "paused"]);

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const validId = (id) => typeof id === "string" && id.length > 0 && id.length <= 128 && /^[A-Za-z0-9_-]+$/.test(id);

/** One export record -> { row } | { reject } | { skip }. */
export function mapRecordDoc(collection, rec, ctx) {
  if (!rec || !isObj(rec.data) || !validId(rec.id) || rec.path !== `${sourceOf(collection)}/${rec.id}`) return { reject: `path is not ${sourceOf(collection)}/{id}` };
  const doc = cleanValue(rec.data, ctx);
  const sub = typeof doc.sub_account_id === "string" && doc.sub_account_id.trim() ? doc.sub_account_id.trim() : null;
  if (!sub) return { reject: "missing sub_account_id" };
  if (ctx.onlySub && sub !== ctx.onlySub) return { skip: "other sub-account" };
  if (!ctx.subAccounts.has(sub) && !ctx.keepOrphans) return { reject: "sub-account not in the SubAccount export" };
  if (collection === "Folder" && doc.folder_type !== "workflow") return { skip: "custom field folder (custom-schema)" };
  if (collection === "ContactFile" && (Array.isArray(doc.blocks) || !doc.contact_id)) return { skip: "contract / not a contact file (apps step)" };
  if (collection === "BulkAction" && RUNNING.has(doc.status)) return { skip: "still running on Firebase (history only)" };
  const created = toIso(doc.created_at) || toIso(doc.created_date) || toIso(rec.createTime) || new Date(ctx.now).toISOString();
  const updated = toIso(doc.updated_at) || toIso(doc.updated_date) || toIso(rec.updateTime) || created;
  const agency = (typeof doc.agency_id === "string" && doc.agency_id) || ctx.subAccounts.get(sub)?.agency_id || null;
  return { row: { id: rec.id, doc: { ...doc, sub_account_id: sub, agency_id: agency }, created_at: created, updated_at: updated } };
}

export async function loadRecords({ dir, ctx, client, usable, readCollection, allowPartial, newStats, reject, finishStats, noteVersion, flushVersions, log = () => {}, report }) {
  const out = {};
  for (const collection of RECORD_COLLECTIONS) {
    const u = usable(sourceOf(collection));
    if (u !== "ok") { report.collections[collection] = { note: u === "missing" ? "not in the export" : "export not finished (not loaded)" }; continue; }
    const st = newStats();
    report.collections[collection] = st;
    for await (const rec of readCollection(dir, sourceOf(collection), { allowPartial })) {
      st.read++;
      const m = mapRecordDoc(collection, rec, ctx);
      if (m.reject) { reject(st, m.reject, rec?.id); continue; }
      if (m.skip) { st.skipped[m.skip] = (st.skipped[m.skip] || 0) + 1; continue; }
      st.accepted++;
      if (!client) continue;
      const r = await upsertRecordDoc(client, collection, m.row.id, m.row.doc, { createdAt: m.row.created_at, updatedAt: m.row.updated_at });
      st[r]++;
      if (noteVersion) noteVersion(collection, rec, m.row.doc.sub_account_id);
    }
    if (flushVersions && client) await flushVersions();
    if (finishStats) finishStats(st);
    out[collection] = st.accepted;
    log(`${collection}: read ${st.read}, loaded ${st.accepted} (inserted ${st.inserted}, updated ${st.updated}, unchanged ${st.unchanged})${Object.keys(st.rejected).length ? `, rejected ${JSON.stringify(st.rejected)}` : ""}${Object.keys(st.skipped).length ? `, skipped ${JSON.stringify(st.skipped)}` : ""}`);
  }
  return out;
}

/** verify.mjs: per collection and sub-account, export accepted vs rows in PostgreSQL. -> { ok, diffs, counts } */
export async function verifyRecords({ dir, ctx, client, usable, readCollection }) {
  const diffs = [];
  const counts = {};
  if ((await client.query("SELECT to_regclass('account_records') IS NULL AS missing")).rows[0].missing) return { ok: true, diffs, counts, note: "account_records missing (migration 998 not applied)" };
  for (const collection of RECORD_COLLECTIONS) {
    if (usable(sourceOf(collection)) !== "ok") continue;
    const want = new Map();
    for await (const rec of readCollection(dir, sourceOf(collection), {})) {
      const m = mapRecordDoc(collection, rec, ctx);
      if (m.row) want.set(m.row.doc.sub_account_id, (want.get(m.row.doc.sub_account_id) || 0) + 1);
    }
    const { rows } = await client.query(`SELECT sub_account_id, count(*)::int AS n FROM account_records WHERE collection = $1 ${ctx.onlySub ? "AND sub_account_id = $2" : ""} GROUP BY 1`, ctx.onlySub ? [collection, ctx.onlySub] : [collection]);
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
