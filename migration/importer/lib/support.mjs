/**
 * Importer step "support": customer support and the suggestions board (server/src/support, 999_support_ideas.sql),
 * platform-wide collections, so always loaded whole (a --sub-account load does not narrow them):
 *   SupportRequest, SupportMessage, Idea, IdeaVote, IdeaTag, IdeaComment, IdeaNote -> app_support_* / app_idea_*
 * Documents as Firestore stored them (Storage links rewritten like every step, ids kept); sub_account_id is the
 * document's when that sub-account is in the export, else NULL. Idempotent; crm.suppress_outbox = on (no events).
 */
import { cleanValue, toIso } from "./map.mjs";

export const SUPPORT_COLLECTIONS = {
  SupportRequest: "app_support_requests", SupportMessage: "app_support_messages",
  Idea: "app_ideas", IdeaVote: "app_idea_votes", IdeaTag: "app_idea_tags", IdeaComment: "app_idea_comments", IdeaNote: "app_idea_notes",
};

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const validId = (id) => typeof id === "string" && id.length > 0 && id.length <= 300 && !id.includes("/");

/** One export record -> { row } | { reject }. */
export function mapSupportDoc(collection, rec, ctx) {
  if (!rec || !isObj(rec.data) || !validId(rec.id) || rec.path !== `${collection}/${rec.id}`) return { reject: `path is not ${collection}/{id}` };
  const doc = cleanValue(rec.data, ctx);
  const sub = typeof doc.sub_account_id === "string" && ctx.subAccounts.has(doc.sub_account_id) ? doc.sub_account_id : null;
  const created = toIso(doc.created_at) || toIso(rec.createTime) || new Date(ctx.now).toISOString();
  const updated = toIso(doc.updated_at) || toIso(rec.updateTime) || created;
  return { row: { id: rec.id, sub_account_id: sub, doc, created_at: created, updated_at: updated } };
}

export async function loadSupport({ dir, ctx, client, usable, readCollection, allowPartial, newStats, reject, finishStats, log = () => {}, report }) {
  const out = {};
  for (const [collection, table] of Object.entries(SUPPORT_COLLECTIONS)) {
    const u = usable(collection);
    if (u !== "ok") { report.collections[collection] = { note: u === "missing" ? "not in the export" : "export not finished (not loaded)" }; continue; }
    const st = newStats();
    report.collections[collection] = st;
    for await (const rec of readCollection(dir, collection, { allowPartial })) {
      st.read++;
      const m = mapSupportDoc(collection, rec, ctx);
      if (m.reject) { reject(st, m.reject, rec?.id); continue; }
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
    }
    if (finishStats) finishStats(st);
    out[collection] = st.accepted;
    log(`${collection}: read ${st.read}, loaded ${st.accepted} (inserted ${st.inserted}, updated ${st.updated}, unchanged ${st.unchanged})${Object.keys(st.rejected).length ? `, rejected ${JSON.stringify(st.rejected)}` : ""}`);
  }
  return out;
}

/** verify.mjs: per collection, export accepted vs rows in PostgreSQL. -> { ok, diffs, counts } */
export async function verifySupport({ dir, ctx, client, usable, readCollection }) {
  const diffs = [];
  const counts = {};
  if ((await client.query("SELECT to_regclass('app_support_requests') IS NULL AS missing")).rows[0].missing) return { ok: true, diffs, counts, note: "support tables missing (migration 999 not applied)" };
  for (const [collection, table] of Object.entries(SUPPORT_COLLECTIONS)) {
    if (usable(collection) !== "ok") continue;
    let want = 0;
    for await (const rec of readCollection(dir, collection, {})) if (mapSupportDoc(collection, rec, ctx).row) want++;
    const have = (await client.query(`SELECT count(*)::int AS n FROM ${table} WHERE parent_id = ''`)).rows[0].n;
    counts[collection] = { export: want, postgres: have };
    if (have < want) diffs.push(`${collection}: export ${want}, postgres ${have}`);
  }
  return { ok: diffs.length === 0, diffs, counts };
}
