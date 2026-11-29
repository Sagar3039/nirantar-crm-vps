/**
 * Importer step "meta": WhatsApp Cloud API, Messenger / Instagram and the Social Planner (docs/vps/META.md) ->
 * the document-store tables of server/migrations/961_meta.sql, the documents as Firestore stored them (ids kept,
 * Storage links rewritten like every step). Idempotent: a row is rewritten only when its document changed. The session
 * has crm.suppress_outbox = on (no events). MetaConnection (Facebook Pages) is loaded by the `intake` step into
 * lead_ads_pages (its Page token sealed there).
 *
 * Safety (Firebase keeps running all of this until a sub-account is cut over, and its tokens are encrypted with a key
 * the VPS does not have):
 *   - SocialCredential / WhatsAppConnection load WITHOUT their Firebase-encrypted tokens and secrets (*_enc), status
 *     needs_reconnect (the Firebase status in imported_status): people reconnect after the cutover, like calendars.
 *   - SocialAccount loads as needs_reconnect too.
 *   - SocialPost that would still publish (scheduled / publishing / queued / recurring) loads as a draft
 *     (imported_status, due_ms / lease / next occurrence cleared), so the VPS never posts what Firebase posts.
 *   - SocialCategory / SocialRssFeed load switched off (imported_active), with no next slot / poll.
 * Not loaded (transient): SocialOAuthState, SocialPending, MetaPendingConnect, MetaSeen.
 */
import { cleanValue, toIso } from "./map.mjs";

export const META_COLLECTIONS = {
  WhatsAppConnection: "app_whatsapp_connections", WhatsAppTemplate: "app_whatsapp_templates", WhatsAppThread: "app_whatsapp_threads",
  MetaThread: "app_meta_threads",
  SocialAccount: "app_social_accounts", SocialCredential: "app_social_credentials", SocialPost: "app_social_posts", SocialInvite: "app_social_invites",
  SocialCategory: "app_social_categories", SocialRssFeed: "app_social_feeds", SocialRssItem: "app_social_feed_items",
};

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const validId = (id) => typeof id === "string" && id.length > 0 && id.length <= 200 && !id.includes("/");
const PUBLISHING = new Set(["scheduled", "publishing", "queued", "recurring"]);
const RECONNECT = "Reconnect this account: connections move to the new server without their sign-in.";
/** Firebase-encrypted fields (tokenCrypto "v1:..."): the VPS cannot open them, so they are never copied. */
export const FIREBASE_SECRET_FIELDS = ["access_token_enc", "refresh_token_enc", "secret_enc", "token_enc", "app_secret_enc"];

function needsReconnect(doc) {
  for (const f of FIREBASE_SECRET_FIELDS) if (f in doc) { delete doc[f]; doc.imported_tokens = true; }
  if (doc.status && doc.status !== "needs_reconnect") doc.imported_status = doc.status;
  doc.status = "needs_reconnect";
  doc.last_error = RECONNECT;
}

/** One export record -> { row } | { reject } | { skip }. WhatsAppConnection: the id is the sub-account id. */
export function mapMetaDoc(collection, rec, ctx) {
  if (!rec || !isObj(rec.data) || !validId(rec.id) || rec.path !== `${collection}/${rec.id}`) return { reject: `path is not ${collection}/{id}` };
  const doc = cleanValue(rec.data, ctx);
  const sub = typeof doc.sub_account_id === "string" && doc.sub_account_id.trim() ? doc.sub_account_id.trim() : collection === "WhatsAppConnection" ? rec.id : null;
  if (!sub) return { reject: "missing sub_account_id" };
  if (ctx.onlySub && sub !== ctx.onlySub) return { skip: "other sub-account" };
  if (!ctx.subAccounts.has(sub) && !ctx.keepOrphans) return { reject: "sub-account not in the SubAccount export" };
  if (!doc.sub_account_id) doc.sub_account_id = sub;
  if (collection === "SocialCredential" || collection === "WhatsAppConnection" || collection === "SocialAccount") {
    if (collection === "WhatsAppConnection" && !doc.phone_number_id) {
      for (const f of FIREBASE_SECRET_FIELDS) delete doc[f]; // provider choice only (Twilio): nothing to reconnect
    } else {
      needsReconnect(doc);
    }
  }
  if (collection === "SocialPost" && PUBLISHING.has(doc.status)) {
    doc.imported_status = doc.status;
    doc.status = "draft";
    doc.draft_note = "Moved from the previous server: schedule it again after the move.";
    doc.due_ms = null;
    doc.lease_until_ms = 0;
    doc.lease_owner = null;
    if (doc.recurrence_next_ms) { doc.imported_recurrence_next_ms = doc.recurrence_next_ms; doc.recurrence_next_ms = null; }
  }
  if ((collection === "SocialCategory" || collection === "SocialRssFeed") && doc.active !== false) {
    doc.imported_active = doc.active ?? true;
    doc.active = false;
    if ("next_slot_ms" in doc) doc.next_slot_ms = null;
    if ("next_poll_ms" in doc) doc.next_poll_ms = null;
  }
  const created = toIso(doc.created_at) || toIso(doc.connected_at) || toIso(rec.createTime) || new Date(ctx.now).toISOString();
  const updated = toIso(doc.updated_at) || toIso(rec.updateTime) || created;
  return { row: { id: rec.id, sub_account_id: sub, doc, created_at: created, updated_at: updated } };
}

export async function loadMeta({ dir, ctx, client, usable, readCollection, allowPartial, newStats, reject, finishStats, noteVersion, flushVersions, log = () => {}, report }) {
  const out = {};
  for (const [collection, table] of Object.entries(META_COLLECTIONS)) {
    const u = usable(collection);
    if (u !== "ok") { report.collections[collection] = { note: u === "missing" ? "not in the export" : "export not finished (not loaded)" }; continue; }
    const st = newStats();
    report.collections[collection] = st;
    for await (const rec of readCollection(dir, collection, { allowPartial })) {
      st.read++;
      const m = mapMetaDoc(collection, rec, ctx);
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

/**
 * verify.mjs: per collection, export accepted vs rows in PostgreSQL (per sub-account); no Firebase-encrypted token in
 * any loaded row; nothing loaded that would publish. -> { ok, diffs, counts }
 */
export async function verifyMeta({ dir, ctx, client, usable, readCollection }) {
  const diffs = [];
  const counts = {};
  for (const [collection, table] of Object.entries(META_COLLECTIONS)) {
    if (usable(collection) !== "ok") continue;
    const want = new Map();
    for await (const rec of readCollection(dir, collection, {})) {
      const m = mapMetaDoc(collection, rec, ctx);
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
  const leaks = await client.query(
    `SELECT 'social' AS t, count(*)::int AS n FROM app_social_credentials WHERE doc ?| $1::text[] AND (doc ->> 'access_token_enc' LIKE 'v1:%' OR doc ->> 'refresh_token_enc' LIKE 'v1:%' OR doc ->> 'secret_enc' LIKE 'v1:%')
     UNION ALL SELECT 'whatsapp', count(*)::int FROM app_whatsapp_connections WHERE doc ->> 'token_enc' LIKE 'v1:%' OR doc ->> 'app_secret_enc' LIKE 'v1:%'`,
    [FIREBASE_SECRET_FIELDS],
  );
  for (const r of leaks.rows) if (r.n) diffs.push(`${r.t}: ${r.n} row(s) hold a Firebase-encrypted token`);
  const due = await client.query("SELECT count(*)::int AS n FROM app_social_posts WHERE doc ->> 'imported_status' IS NOT NULL AND (doc ->> 'status' <> 'draft' OR doc ->> 'due_ms' IS NOT NULL)");
  if (due.rows[0].n) diffs.push(`social posts: ${due.rows[0].n} imported post(s) could still publish`);
  return { ok: diffs.length === 0, diffs, counts };
}
