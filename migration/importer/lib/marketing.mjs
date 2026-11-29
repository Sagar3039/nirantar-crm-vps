/**
 * Importer step "marketing": Firestore EmailTemplate, Campaign, CampaignRecipient, MediaFolder, MediaFile, the
 * storage manifest (stored_files: content type / size / md5 of every mirrored object) and the email suppression list
 * -> the tables of server/migrations/501_files.sql and 502_email.sql. Pure mappers + one loader, same rules as
 * lib/map.mjs: ids stay the Firestore ids, Storage links rewritten to /api/v1/files/<path>, unknown fields in `extra`,
 * idempotent upserts (only changed rows are rewritten), no outbox events (the session has crm.suppress_outbox = on).
 *
 * Safety (the Firebase version keeps sending until a sub-account is cut over): a campaign that was "sending" or
 * "scheduled" in the export is loaded PAUSED (paused_reason "imported", the Firebase status in extra.imported_status),
 * and recipient rows that were "pending" / "sending" / "held_for_winner" are loaded "cancelled" / failed-interrupted,
 * so the VPS dispatcher never sends what Firebase may still send. Re-schedule on the VPS after the cutover.
 *
 * Suppressions (the Firebase version kept them on the contact): CampaignRecipient hard bounces / spam reports /
 * unsubscribes, and contacts with email_bounced / email_spam_reported_at / email_unsubscribed_at.
 */
import { cleanValue, toIso } from "./map.mjs";
import { upsertSql, runUpsert } from "./db.mjs";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v) => (typeof v === "string" ? (v.trim() === "" ? null : v.trim()) : typeof v === "number" || typeof v === "boolean" ? String(v) : null);
const num = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
const bool = (v) => v === true;
const time = (...c) => { for (const x of c) { const t = toIso(x); if (t) return t; } return null; };
const validId = (id) => typeof id === "string" && id.length > 0 && id.length <= 200 && !id.includes("/");
const emailKey = (v) => (typeof v === "string" ? v.trim().toLowerCase() : "");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function scope(doc, ctx) {
  const sub = text(doc.sub_account_id);
  if (!sub) return { reject: "missing sub_account_id" };
  if (ctx.onlySub && sub !== ctx.onlySub) return { skip: "other sub-account" };
  if (!ctx.subAccounts.has(sub) && !ctx.keepOrphans) return { reject: "sub-account not in the SubAccount export" };
  return { sub, agency: text(doc.agency_id) || ctx.subAccounts.get(sub)?.agency_id || null };
}

/** Takes the listed fields out of a copy of the document; the rest is `extra`. */
function split(doc, used) {
  const extra = {};
  for (const [k, v] of Object.entries(doc)) if (!used.includes(k)) extra[k] = v;
  return extra;
}

function prepare(rec, ctx, collection) {
  if (!rec || !isObj(rec.data) || !validId(rec.id) || rec.path !== `${collection}/${rec.id}`) return { reject: `path is not ${collection}/{id}` };
  const doc = cleanValue(rec.data, ctx);
  const s = scope(doc, ctx);
  if (s.reject || s.skip) return s;
  return { doc, s };
}

/* ---- email templates ---- */

export const TEMPLATE_COLUMNS = {
  id: "text", sub_account_id: "text", agency_id: "text", name: "text", subject: "text", body: "text", body_format: "text", from_name: "text", from_email: "text",
  extra: "jsonb", created_by: "text", created_at: "timestamptz", updated_at: "timestamptz",
};

export function mapEmailTemplate(rec, ctx) {
  const p = prepare(rec, ctx, "EmailTemplate");
  if (!p.doc) return p;
  const { doc, s } = p;
  const created = time(doc.created_at, doc.created_date, rec.createTime) || new Date(ctx.now).toISOString();
  return {
    row: {
      id: rec.id, sub_account_id: s.sub, agency_id: s.agency, name: text(doc.name) || "", subject: typeof doc.subject === "string" ? doc.subject : "",
      body: typeof doc.body === "string" ? doc.body : "", body_format: doc.body_format === "html" ? "html" : "plain", from_name: text(doc.from_name), from_email: text(doc.from_email),
      extra: split(doc, ["sub_account_id", "agency_id", "name", "subject", "body", "body_format", "from_name", "from_email", "created_by", "created_at", "updated_at"]),
      created_by: text(doc.created_by), created_at: created, updated_at: time(doc.updated_at, rec.updateTime) || created,
    },
  };
}

/* ---- campaigns ---- */

const COUNTERS = ["total_recipients", "sent_count", "failed_count", "skipped_count", "delivered_count", "open_count", "click_count", "bounce_count", "hard_bounce_count", "spam_count", "unsubscribe_count"];

export const CAMPAIGN_COLUMNS = {
  id: "text", sub_account_id: "text", agency_id: "text", type: "text", name: "text", status: "text", subject: "text", preview_text: "text", from_name: "text", from_email: "text",
  content: "text", target: "jsonb", ab_test: "jsonb", ab_status: "text", scheduled_at: "timestamptz", owner_uid: "text", ...Object.fromEntries(COUNTERS.map((c) => [c, "integer"])),
  sending_started_at: "timestamptz", audience_at: "timestamptz", last_dispatched_at: "timestamptz", paused_reason: "text", last_error: "text", extra: "jsonb",
  created_at: "timestamptz", updated_at: "timestamptz",
};

export function mapCampaign(rec, ctx) {
  const p = prepare(rec, ctx, "Campaign");
  if (!p.doc) return p;
  const { doc, s } = p;
  const created = time(doc.created_at, doc.created_date, rec.createTime) || new Date(ctx.now).toISOString();
  const status = text(doc.status) || "draft";
  const live = status === "sending" || status === "scheduled";
  const used = ["sub_account_id", "agency_id", "type", "name", "status", "subject", "preview_text", "from_name", "from_email", "content", "target", "ab_test", "ab_status",
    "scheduled_at", "owner_uid", ...COUNTERS, "sending_started_at", "audience_at", "last_dispatched_at", "paused_reason", "last_error", "created_at", "updated_at", "lease_until", "ab_lease_until", "ab_decide_at"];
  const extra = split(doc, used);
  if (live) extra.imported_status = status;
  return {
    row: {
      id: rec.id, sub_account_id: s.sub, agency_id: s.agency, type: text(doc.type) || "email", name: text(doc.name) || "", status: live ? "paused" : status,
      subject: typeof doc.subject === "string" ? doc.subject : null, preview_text: text(doc.preview_text), from_name: text(doc.from_name), from_email: text(doc.from_email),
      content: typeof doc.content === "string" ? doc.content : null, target: isObj(doc.target) ? doc.target : { mode: "all" }, ab_test: isObj(doc.ab_test) ? doc.ab_test : null,
      ab_status: live && ["sending", "testing", "sending_winner"].includes(doc.ab_status) ? "paused" : text(doc.ab_status),
      scheduled_at: time(doc.scheduled_at), owner_uid: text(doc.owner_uid), ...Object.fromEntries(COUNTERS.map((c) => [c, num(doc[c])])),
      sending_started_at: time(doc.sending_started_at), audience_at: time(doc.audience_at), last_dispatched_at: time(doc.last_dispatched_at),
      paused_reason: live ? "imported" : text(doc.paused_reason), last_error: live ? "Moved from Firebase while it was being sent or scheduled: check it, then send or schedule it again." : text(doc.last_error),
      extra, created_at: created, updated_at: time(doc.updated_at, rec.updateTime) || created,
    },
  };
}

/* ---- recipients ---- */

const RECIPIENT_TIMES = ["accepted_at", "sent_at", "delivered_at", "delayed_at", "opened_at", "last_opened_at", "clicked_at", "last_clicked_at", "bounced_at", "spam_reported_at", "unsubscribed_at", "created_at", "updated_at"];
const RECIPIENT_BOOLS = ["interrupted", "rejected", "delivered", "opened", "clicked", "bounced", "hard_bounced", "spam_reported", "unsubscribed"];
const RECIPIENT_TEXT = ["channel", "email", "contact_name", "variant", "subject", "provider", "provider_message_id", "email_account", "automation_id", "error", "bounce_type", "bounce_sub_type", "bounce_reason"];

export const RECIPIENT_COLUMNS = {
  id: "text", campaign_id: "text", parent_collection: "text", sub_account_id: "text", contact_id: "text", status: "text", batch: "integer", unsub_token: "text", links: "jsonb",
  open_count: "integer", click_count: "integer", ...Object.fromEntries(RECIPIENT_TEXT.map((c) => [c, "text"])), ...Object.fromEntries(RECIPIENT_BOOLS.map((c) => [c, "boolean"])),
  ...Object.fromEntries(RECIPIENT_TIMES.map((c) => [c, "timestamptz"])), extra: "jsonb",
};

export function mapCampaignRecipient(rec, ctx) {
  const p = prepare(rec, ctx, "CampaignRecipient");
  if (!p.doc) return p;
  const { doc, s } = p;
  const campaign = text(doc.campaign_id);
  if (!campaign) return { reject: "missing campaign_id" };
  let status = text(doc.status) || "pending";
  // never left for the VPS to send (see the header)
  if (status === "pending" || status === "held_for_winner") status = "cancelled";
  const interrupted = status === "sending" || bool(doc.interrupted);
  if (status === "sending") status = "failed";
  const created = time(doc.created_at, rec.createTime) || new Date(ctx.now).toISOString();
  const row = {
    id: rec.id, campaign_id: campaign, parent_collection: ["BulkAction", "Automation"].includes(doc.parent_collection) ? doc.parent_collection : "Campaign", sub_account_id: s.sub,
    contact_id: text(doc.contact_id), status, batch: num(doc.batch), unsub_token: /^[a-f0-9]{20,64}$/.test(String(doc.unsub_token || "")) ? doc.unsub_token : null,
    links: Array.isArray(doc.links) ? doc.links.filter((l) => typeof l === "string").slice(0, 50) : null, open_count: num(doc.open_count), click_count: num(doc.click_count),
    extra: split(doc, ["campaign_id", "parent_collection", "sub_account_id", "contact_id", "status", "batch", "unsub_token", "links", "open_count", "click_count", "bulk",
      ...RECIPIENT_TEXT, ...RECIPIENT_BOOLS, ...RECIPIENT_TIMES]),
  };
  for (const c of RECIPIENT_TEXT) row[c] = text(doc[c]);
  if (row.email) row.email = emailKey(row.email);
  row.channel ||= "email";
  for (const c of RECIPIENT_BOOLS) row[c] = bool(doc[c]);
  row.interrupted = interrupted;
  if (interrupted && !row.error) row.error = "Interrupted (server restart) - not retried to avoid a duplicate message.";
  for (const c of RECIPIENT_TIMES) row[c] = time(doc[c]);
  row.created_at = created;
  row.updated_at = row.updated_at || time(rec.updateTime) || created;
  if (doc.bounced && doc.hard_bounced === undefined) row.hard_bounced = String(doc.bounce_type || "") === "Permanent" || doc.bounce_type === "bounce";
  return { row };
}

/* ---- media ---- */

export const FOLDER_COLUMNS = { id: "text", sub_account_id: "text", agency_id: "text", name: "text", parent: "text", created_by: "text", extra: "jsonb", created_at: "timestamptz", updated_at: "timestamptz" };

export function mapMediaFolder(rec, ctx) {
  const p = prepare(rec, ctx, "MediaFolder");
  if (!p.doc) return p;
  const { doc, s } = p;
  const created = time(doc.created_at, rec.createTime) || new Date(ctx.now).toISOString();
  return {
    row: {
      id: rec.id, sub_account_id: s.sub, agency_id: s.agency, name: text(doc.name) || "Folder", parent: text(doc.parent) || "root", created_by: text(doc.created_by),
      extra: split(doc, ["sub_account_id", "agency_id", "name", "parent", "created_by", "created_at", "updated_at"]), created_at: created, updated_at: time(doc.updated_at, rec.updateTime) || created,
    },
  };
}

export const MEDIA_COLUMNS = {
  id: "text", sub_account_id: "text", agency_id: "text", name: "text", folder: "text", storage_path: "text", url: "text", content_type: "text", size: "bigint", width: "integer",
  height: "integer", duration: "integer", poster_path: "text", poster_url: "text", tags: "text[]", source: "text", uploaded_by: "text", uploaded_by_name: "text", extra: "jsonb",
  created_at: "timestamptz", updated_at: "timestamptz",
};

const intOrNull = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : null);

export function mapMediaFile(rec, ctx) {
  const p = prepare(rec, ctx, "MediaFile");
  if (!p.doc) return p;
  const { doc, s } = p;
  const path = text(doc.storage_path);
  if (path && !path.startsWith(`accounts/${s.sub}/`)) return { reject: "storage_path outside its sub-account" };
  const created = time(doc.created_at, rec.createTime) || new Date(ctx.now).toISOString();
  return {
    row: {
      id: rec.id, sub_account_id: s.sub, agency_id: s.agency, name: text(doc.name) || "file", folder: text(doc.folder) || "root", storage_path: path,
      url: path ? `${ctx.files?.base || "/api/v1/files/"}${path.split("/").map(encodeURIComponent).join("/")}` : text(doc.url),
      content_type: text(doc.content_type) || "application/octet-stream", size: num(doc.size ?? doc.size_bytes), width: intOrNull(doc.width), height: intOrNull(doc.height),
      duration: intOrNull(doc.duration), poster_path: text(doc.poster_path), poster_url: text(doc.poster_url), tags: Array.isArray(doc.tags) ? [...new Set(doc.tags.map(text).filter(Boolean))] : [],
      source: text(doc.source), uploaded_by: text(doc.uploaded_by), uploaded_by_name: text(doc.uploaded_by_name),
      extra: split(doc, ["sub_account_id", "agency_id", "name", "folder", "storage_path", "url", "content_type", "size", "size_bytes", "width", "height", "duration", "poster_path", "poster_url",
        "tags", "source", "uploaded_by", "uploaded_by_name", "created_at", "updated_at"]),
      created_at: created, updated_at: time(doc.updated_at, rec.updateTime) || created,
    },
  };
}

/* ---- stored files (storage manifest) ---- */

export const STORED_COLUMNS = { path: "text", sub_account_id: "text", content_type: "text", size: "bigint", md5: "text" };

/** One manifest line of migration/storage/sync.mjs ({ name, size, contentType, md5Hash, ... }) -> stored_files row. */
export function mapManifestLine(m) {
  const p = typeof m?.name === "string" ? m.name.replace(/^\/+/, "") : "";
  if (!p || p.split("/").some((s) => !s || s === "." || s === "..")) return null;
  const parts = p.split("/");
  return {
    path: p, sub_account_id: parts[0] === "accounts" || parts[0] === "exports" ? parts[1] || null : null,
    content_type: typeof m.contentType === "string" && m.contentType ? m.contentType.toLowerCase().split(";")[0].trim() : "application/octet-stream",
    size: num(m.size), md5: typeof m.md5Hash === "string" ? m.md5Hash : null,
  };
}

/* ---- suppressions ---- */

export const SUPPRESSION_COLUMNS = { sub_account_id: "text", email_key: "text", reason: "text", source: "text", detail: "text", contact_id: "text", created_at: "timestamptz" };

export function suppressionFromRecipient(row) {
  if (!row.email || !EMAIL.test(row.email)) return null;
  const reason = row.hard_bounced ? "hard_bounce" : row.spam_reported ? "complaint" : row.unsubscribed ? "unsubscribe" : null;
  if (!reason) return null;
  return { sub_account_id: row.sub_account_id, email_key: row.email, reason, source: "import", detail: reason === "hard_bounce" ? row.bounce_reason : null, contact_id: row.contact_id,
    created_at: row.bounced_at || row.spam_reported_at || row.unsubscribed_at || row.updated_at };
}

/** Contact documents with an email bounce / spam report / unsubscribe on them. */
export function suppressionFromContact(rec, ctx) {
  const d = rec?.data;
  if (!isObj(d)) return null;
  const sub = text(d.sub_account_id);
  const key = emailKey(d.email);
  if (!sub || !ctx.subAccounts.has(sub) || (ctx.onlySub && sub !== ctx.onlySub) || !EMAIL.test(key)) return null;
  const reason = d.email_bounced === true ? "hard_bounce" : d.email_spam_reported_at ? "complaint" : d.email_unsubscribed_at ? "unsubscribe" : null;
  if (!reason) return null;
  return { sub_account_id: sub, email_key: key, reason, source: "import", detail: null, contact_id: rec.id, created_at: time(d.email_bounced_at, d.email_spam_reported_at, d.email_unsubscribed_at, d.updated_at) || new Date(ctx.now).toISOString() };
}

/* ---- loader ---- */

const COLLECTIONS = [
  ["EmailTemplate", "email_templates", TEMPLATE_COLUMNS, mapEmailTemplate],
  ["Campaign", "campaigns", CAMPAIGN_COLUMNS, mapCampaign],
  ["CampaignRecipient", "campaign_recipients", RECIPIENT_COLUMNS, mapCampaignRecipient],
  ["MediaFolder", "media_folders", FOLDER_COLUMNS, mapMediaFolder],
  ["MediaFile", "media_files", MEDIA_COLUMNS, mapMediaFile],
];
export const MARKETING_TABLES = ["email_templates", "campaigns", "campaign_recipients", "media_folders", "media_files", "stored_files", "email_suppressions"];

/**
 * Loads the marketing collections. `h` = the loader's helpers: { dir, ctx, client (null on a dry run), usable(key),
 * readCollection, allowPartial, batchSize, newStats, reject, accept, finishStats, noteVersion, flushVersions,
 * manifestLines (iterable of manifest objects or null), log, report }
 */
export async function loadMarketing(h) {
  const { client, ctx, log, report } = h;
  const suppressions = new Map();
  const addSup = (s) => { if (s && !suppressions.has(`${s.sub_account_id}|${s.email_key}`)) suppressions.set(`${s.sub_account_id}|${s.email_key}`, s); };
  for (const [key, table, cols, mapper] of COLLECTIONS) {
    const u = h.usable(key);
    if (u !== "ok") { report.collections[key] = { note: u === "missing" ? "not in the export" : "export not finished (not loaded)" }; log(`${key}: ${report.collections[key].note}`); continue; }
    const st = (report.collections[key] = h.newStats());
    const sql = upsertSql(table, cols);
    let batch = [];
    const flush = async () => {
      if (client && batch.length) { const r = await runUpsert(client, sql, batch); st.inserted += r.inserted; st.updated += r.updated; await h.flushVersions(); }
      batch = [];
    };
    for await (const r of h.readCollection(h.dir, key, { allowPartial: h.allowPartial })) {
      st.read++;
      if (r._bad) { h.reject(st, r._bad); continue; }
      const m = mapper(r, ctx);
      if (m.skip) { st.skipped[m.skip] = (st.skipped[m.skip] || 0) + 1; continue; }
      if (m.reject) { h.reject(st, m.reject, r.id); continue; }
      h.accept(st, m, "extra");
      h.noteVersion(key, r, m.row.sub_account_id);
      if (key === "CampaignRecipient") addSup(suppressionFromRecipient(m.row));
      batch.push(m.row);
      if (batch.length >= h.batchSize) await flush();
    }
    await flush();
    h.finishStats(st);
    log(`${key}: read ${st.read}, accepted ${st.accepted}, inserted ${st.inserted}, updated ${st.updated}, rejected ${Object.values(st.rejected).reduce((a, b) => a + b, 0)}`);
  }

  if (h.usable("Contact") === "ok") {
    for await (const r of h.readCollection(h.dir, "Contact", { allowPartial: h.allowPartial })) if (!r._bad) addSup(suppressionFromContact(r, ctx));
  }
  const sup = (report.collections.email_suppressions = h.newStats());
  const supRows = [...suppressions.values()];
  sup.read = supRows.length;
  sup.accepted = supRows.length;
  sup.reasons = supRows.reduce((o, s) => ({ ...o, [s.reason]: (o[s.reason] || 0) + 1 }), {});
  if (client) {
    // an address already suppressed keeps its first reason (a later unsubscribe does not hide a hard bounce)
    const sql = `INSERT INTO email_suppressions (sub_account_id, email_key, reason, source, detail, contact_id, created_at)
      SELECT x.sub_account_id, x.email_key, x.reason, x.source, x.detail, x.contact_id, coalesce(x.created_at, now())
        FROM jsonb_to_recordset($1::jsonb) AS x(sub_account_id text, email_key text, reason text, source text, detail text, contact_id text, created_at timestamptz)
      ON CONFLICT (sub_account_id, email_key) DO NOTHING RETURNING true AS inserted`;
    for (let i = 0; i < supRows.length; i += 5000) { const r = await runUpsert(client, sql, supRows.slice(i, i + 5000)); sup.inserted += r.inserted; }
  }
  h.finishStats(sup);
  log(`email_suppressions: ${supRows.length} (${JSON.stringify(sup.reasons)}), inserted ${sup.inserted}`);

  if (h.manifestLines) {
    const st = (report.collections.stored_files = h.newStats());
    const sql = upsertSql("stored_files", STORED_COLUMNS, { key: ["path"] });
    let batch = [];
    const flush = async () => { if (client && batch.length) { const r = await runUpsert(client, sql, batch); st.inserted += r.inserted; st.updated += r.updated; } batch = []; };
    for (const m of h.manifestLines) {
      st.read++;
      const row = mapManifestLine(m);
      if (!row) { h.reject(st, "manifest line without a usable object name"); continue; }
      if (ctx.onlySub && row.sub_account_id !== ctx.onlySub) { st.skipped["other sub-account"] = (st.skipped["other sub-account"] || 0) + 1; continue; }
      st.accepted++;
      batch.push(row);
      if (batch.length >= 1000) await flush();
    }
    await flush();
    h.finishStats(st);
    log(`stored_files: ${st.accepted} objects from the storage manifest, inserted ${st.inserted}, updated ${st.updated}`);
  }
}
