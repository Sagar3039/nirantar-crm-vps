/**
 * The Firestore-shaped `db` the vendored snapshots service (vendor/snapshots.cjs = functions/src/snapshots.js, and its
 * customSchema/service.js) runs on: the PostgreSQL document store (src/apps/docStore.cjs) with
 *   AccountSnapshot     a document-store table (app_account_snapshots, 995_tenancy_extras.sql)
 *   every component     a "virtual" collection over its typed VPS table (pipelines, email_templates, booking_calendars,
 *                       calendar_groups, forms, sites, automations, custom_field_defs, custom_values, account_tags),
 *                       read as the Firestore document and written back through the same column split the module uses
 *   SubAccount / Agency the tenancy rows; Deal (stranded deals after a pipeline overwrite); Contact (tags fallback)
 *   CustomSchemaLock    a per-sub-account advisory lock (pg_advisory_xact_lock(hashtext('custom_schema:<id>'))) in
 *                       the transaction, instead of a lock document
 * Folder = custom field folders (custom_field_folders). Collections with no table on the VPS (SmsTemplate, Snippet,
 * TriggerLink, SmartList) read
 * as empty and their writes are counted in `notOnVps` instead of stored (the deploy result reports them).
 */
import { createRequire } from "node:module";
import { getSubAccountDoc, getAgencyDoc, upsertSubAccountDoc } from "../repo/tenancy.js";
import { pipelineDoc, dealDoc } from "../lib/dealModel.js";
import { contactDoc } from "../lib/contactModel.js";
import { calendarDoc, groupDoc } from "../calendars/model.js";
import { siteDoc } from "../sites/model.js";
import { upsertSiteDoc } from "../sites/repo.js";
import { automationDoc } from "../workflows/model.js";

const require = createRequire(import.meta.url);
const { createStore } = require("../apps/docStore.cjs");

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const byEq = (filters, field) => filters.find((f) => f.field === field && f.op === "==")?.value;
const DROP = new Set(["id", "sub_account_id", "created_at", "updated_at", "version", "backend"]);
const J = (v) => JSON.stringify(v ?? null);

/**
 * A typed table: `cols` maps a document field to [column, kind] (kind: text | bool | int | json | textarr), the rest of
 * the document goes into the jsonb `bag`. `notNull` gives defaults for NOT NULL text columns.
 */
function tableCollection({ table, cols, bag, toDoc, notNull = {}, order = "created_at", prepare = (d) => d }) {
  const colList = Object.values(cols).map(([c]) => c);
  const kindOf = Object.fromEntries(Object.values(cols).map(([c, k]) => [c, k]));
  const castOf = (k) => (k === "json" ? "::jsonb" : k === "bool" ? "::boolean" : k === "int" ? "::integer" : k === "textarr" ? "::text[]" : "");
  const valueOf = (k, v, col) => {
    if (k === "json") return J(v ?? (notNull[col] !== undefined ? notNull[col] : null));
    if (k === "bool") return v === undefined || v === null ? (notNull[col] ?? null) : Boolean(v);
    if (k === "int") return Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : (notNull[col] ?? null);
    if (k === "textarr") return Array.isArray(v) ? v.map(String) : (notNull[col] ?? []);
    return v === undefined || v === null ? (notNull[col] ?? null) : String(v);
  };
  async function readRow(db, id) {
    const { rows } = await db.query(`SELECT * FROM ${table} WHERE id = $1`, [id]);
    return rows[0] || null;
  }
  async function upsert(db, id, doc) {
    const values = {};
    const rest = {};
    const colOf = Object.fromEntries(Object.entries(cols).map(([f, [c]]) => [f, c]));
    for (const [k, v] of Object.entries(doc || {})) {
      if (v === undefined || DROP.has(k)) continue;
      if (colOf[k]) values[colOf[k]] = v;
      else rest[k] = v;
    }
    const names = ["id", "sub_account_id", ...colList, bag];
    const params = [id, doc.sub_account_id, ...colList.map((c) => valueOf(kindOf[c], values[c], c)), J(rest)];
    const casts = ["", "", ...colList.map((c) => castOf(kindOf[c])), "::jsonb"];
    const vals = names.map((_, i) => `$${i + 1}${casts[i]}`);
    const sets = [...colList, bag].map((c) => `${c} = EXCLUDED.${c}`).join(", ");
    await db.query(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${vals.join(", ")}) ON CONFLICT (id) DO UPDATE SET ${sets}, updated_at = now()`, params);
  }
  return {
    get: async (id, db) => toDoc(await readRow(db, id)),
    async query(filters, limit, db) {
      const sub = byEq(filters, "sub_account_id");
      if (!sub) return [];
      const n = Math.min(Number(limit) || 1000, 5000);
      const { rows } = await db.query(`SELECT * FROM ${table} WHERE sub_account_id = $1 ORDER BY ${order}, id LIMIT $2`, [String(sub), n]);
      return rows.map(toDoc);
    },
    async write(op, db) {
      if (op.type === "delete") { await db.query(`DELETE FROM ${table} WHERE id = $1`, [op.id]); return null; }
      const cur = await readRow(db, op.id);
      if (op.type === "update" && !cur) throw Object.assign(new Error(`No document to update: ${op.id}`), { code: 5 });
      const base = cur && (op.merge || op.type === "update") ? toDoc(cur) : {};
      const doc = { ...base, ...(op.data || {}) };
      if (!doc.sub_account_id) doc.sub_account_id = cur?.sub_account_id;
      if (!doc.sub_account_id) throw new Error(`A ${table} row needs sub_account_id.`);
      await upsert(db, op.id, prepare(doc));
      return null;
    },
  };
}

const formDoc = (r) => (r ? {
  ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id || null, name: r.name, kind: r.kind, status: r.status,
  archived: r.archived, steps: r.steps || [], settings: r.settings || {}, submission_count: r.submission_count, last_submission_at: iso(r.last_submission_at),
  created_at: iso(r.created_at), updated_at: iso(r.updated_at),
} : null);
const folderDoc = (r) => (r ? { ...(r.doc || {}), id: r.id, sub_account_id: r.sub_account_id, name: r.name, object_type: r.object_type, created_at: iso(r.created_at), updated_at: iso(r.updated_at) } : null);
const fieldDoc = (r) => (r ? { ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id } : null);
const valueDoc = (r) => (r ? { ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id, name: r.name, key: r.key, value: r.value, folder: r.folder,
  created_at: iso(r.created_at), updated_at: iso(r.updated_at) } : null);
const templateDoc = (r) => (r ? { ...(r.extra || {}), id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id, name: r.name, subject: r.subject, body: r.body,
  body_format: r.body_format, from_name: r.from_name, from_email: r.from_email, created_at: iso(r.created_at), updated_at: iso(r.updated_at) } : null);

/** custom_field_defs keeps the whole CustomField document in `data` (+ name / object_type / field_type columns). */
const customFields = {
  get: async (id, db) => fieldDoc((await db.query("SELECT * FROM custom_field_defs WHERE id = $1", [id])).rows[0]),
  async query(filters, limit, db) {
    const sub = byEq(filters, "sub_account_id");
    if (!sub) return [];
    const { rows } = await db.query("SELECT * FROM custom_field_defs WHERE sub_account_id = $1 ORDER BY id LIMIT $2", [String(sub), Math.min(Number(limit) || 2000, 5000)]);
    return rows.map(fieldDoc);
  },
  async write(op, db) {
    if (op.type === "delete") { await db.query("DELETE FROM custom_field_defs WHERE id = $1", [op.id]); return null; }
    const cur = (await db.query("SELECT * FROM custom_field_defs WHERE id = $1", [op.id])).rows[0];
    const base = cur && (op.merge || op.type === "update") ? fieldDoc(cur) : {};
    const { id: _id, ...doc } = { ...base, ...(op.data || {}) };
    await db.query(
      `INSERT INTO custom_field_defs (id, sub_account_id, object_type, name, field_type, data) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, object_type = EXCLUDED.object_type, name = EXCLUDED.name, field_type = EXCLUDED.field_type, data = EXCLUDED.data, updated_at = now()`,
      [op.id, doc.sub_account_id || cur?.sub_account_id || null, doc.object_type || doc.model || null, doc.field_name || doc.name || doc.label || null, doc.field_type || doc.type || null, J(doc)],
    );
    return null;
  },
};

/** The sub-account's tag list (account_tags): Tag documents without ids of their own (the id is the tag key). */
const tags = {
  get: async () => null,
  async query(filters, limit, db) {
    const sub = byEq(filters, "sub_account_id");
    if (!sub) return [];
    const { rows } = await db.query("SELECT tag_key, name, color FROM account_tags WHERE sub_account_id = $1 ORDER BY tag_key LIMIT $2", [String(sub), Math.min(Number(limit) || 1000, 5000)]);
    return rows.map((r) => ({ id: r.tag_key, sub_account_id: String(sub), name: r.name, color: r.color }));
  },
  async write(op, db) {
    if (op.type === "delete") return null;
    const d = op.data || {};
    if (!d.sub_account_id || !String(d.name || "").trim()) return null;
    await db.query(
      `INSERT INTO account_tags (sub_account_id, tag_key, name, color) VALUES ($1, crm_tag_key($2), $2, coalesce($3, '#64748B')) ON CONFLICT (sub_account_id, tag_key) DO NOTHING`,
      [d.sub_account_id, String(d.name).trim().slice(0, 100), /^#[0-9a-fA-F]{6}$/.test(String(d.color || "")) ? d.color : null],
    );
    return null;
  },
};

/** Deals of a pipeline (after an overwrite removed stages, the vendored deploy moves them to the first stage). */
const deals = {
  get: async (id, db) => { const { rows } = await db.query("SELECT * FROM deals WHERE id = $1", [id]); return rows[0] ? dealDoc(rows[0]) : null; },
  async query(filters, limit, db) {
    const sub = byEq(filters, "sub_account_id");
    const pipeline = byEq(filters, "pipeline_id");
    if (!sub || !pipeline) return [];
    const { rows } = await db.query("SELECT * FROM deals WHERE sub_account_id = $1 AND pipeline_id = $2 ORDER BY id LIMIT $3", [String(sub), String(pipeline), Math.min(Number(limit) || 5000, 5000)]);
    return rows.map(dealDoc);
  },
  async write(op, db) {
    if (op.type === "delete") throw new Error("Deals are deleted through the opportunities module.");
    const d = op.data || {};
    if (d.stage_id === undefined) return null;
    await db.query("UPDATE deals SET stage_id = $2, stage = coalesce($3, stage), last_stage_change = now(), updated_at = now() WHERE id = $1",
      [op.id, d.stage_id, d.stage ?? d.stage_name ?? null]);
    return null;
  },
};

const subAccounts = {
  get: (id, db) => getSubAccountDoc(db, id),
  query: async () => [],
  async write(op, db) {
    if (op.type === "delete") throw new Error("Sub-accounts are deleted through the lifecycle.");
    await db.query("SELECT id FROM sub_accounts WHERE id = $1 FOR UPDATE", [op.id]);
    const cur = await getSubAccountDoc(db, op.id);
    if (!cur) throw Object.assign(new Error(`No sub-account ${op.id}`), { code: 5 });
    const { id: _id, ...rest } = { ...cur, ...(op.data || {}) };
    await upsertSubAccountDoc(db, op.id, rest);
    return null;
  },
};

const contacts = {
  get: async () => null,
  async query(filters, limit, db) {
    const sub = byEq(filters, "sub_account_id");
    if (!sub) return [];
    const { rows } = await db.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL AND cardinality(tags) > 0 ORDER BY id LIMIT $2", [String(sub), Math.min(Number(limit) || 500, 500)]);
    return rows.map(contactDoc);
  },
};

/** No table on the VPS: reads are empty, writes are counted (notOnVps) and dropped. */
const missing = (name, counter) => ({
  get: async () => null,
  query: async () => [],
  async write(op) {
    if (op.type !== "delete") counter[name] = (counter[name] || 0) + 1;
    return null;
  },
});

/** The customSchema lock document: a transaction-scoped advisory lock per sub-account. */
const schemaLock = {
  async get(id, db) {
    if (typeof db.totalCount !== "number") await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`custom_schema:${id}`]);
    return null;
  },
  query: async () => [],
  write: async () => null,
};

export const NOT_ON_VPS = ["SmsTemplate", "Snippet", "TriggerLink", "SmartList"];

/** -> { db (Firestore-shaped), notOnVps: { collection: writes dropped } }. One per call: `actor` names who did it. */
export function snapshotStore(pool, { actor = { type: "system" } } = {}) {
  const notOnVps = {};
  const virtual = {
    SubAccount: subAccounts,
    Agency: { get: (id, db) => getAgencyDoc(db, id), query: async () => [] },
    Pipeline: tableCollection({
      table: "pipelines", bag: "extra", toDoc: pipelineDoc, notNull: { name: "", is_default: false, stages: [], lost_reasons: [] },
      cols: { name: ["name", "text"], is_default: ["is_default", "bool"], stages: ["stages", "json"], lost_reasons: ["lost_reasons", "json"], created_via: ["created_via", "text"], agency_id: ["agency_id", "text"] },
    }),
    EmailTemplate: tableCollection({
      table: "email_templates", bag: "extra", toDoc: templateDoc, notNull: { name: "", subject: "", body: "", body_format: "plain" },
      cols: { name: ["name", "text"], subject: ["subject", "text"], body: ["body", "text"], body_format: ["body_format", "text"], from_name: ["from_name", "text"], from_email: ["from_email", "text"], agency_id: ["agency_id", "text"] },
    }),
    BookingCalendar: tableCollection({
      table: "booking_calendars", bag: "doc", toDoc: calendarDoc, notNull: { name: "", active: true },
      cols: { name: ["name", "text"], slug: ["slug", "text"], active: ["active", "bool"], calendar_type: ["calendar_type", "text"], group: ["group_id", "text"], owner_uid: ["owner_uid", "text"], agency_id: ["agency_id", "text"] },
    }),
    CalendarGroup: tableCollection({
      table: "calendar_groups", bag: "doc", toDoc: groupDoc, notNull: { name: "", active: true },
      cols: { name: ["name", "text"], slug: ["slug", "text"], active: ["active", "bool"], agency_id: ["agency_id", "text"] },
    }),
    Form: tableCollection({
      table: "forms", bag: "data", toDoc: formDoc, notNull: { archived: false, steps: [], settings: {}, submission_count: 0 },
      cols: { name: ["name", "text"], kind: ["kind", "text"], status: ["status", "text"], archived: ["archived", "bool"], steps: ["steps", "json"], settings: ["settings", "json"], submission_count: ["submission_count", "int"], agency_id: ["agency_id", "text"] },
    }),
    Automation: tableCollection({
      table: "automations", bag: "doc", toDoc: automationDoc, order: "updated_at", notNull: { name: "", status: "draft", trigger_types: [], enrolled_total: 0, enrolled_active: 0, run_count: 0, completed_count: 0, failed_count: 0, stopped_count: 0, goal_count: 0 },
      cols: { name: ["name", "text"], status: ["status", "text"], folder_id: ["folder_id", "text"], owner_uid: ["owner_uid", "text"], trigger_types: ["trigger_types", "textarr"],
        enrolled_total: ["enrolled_total", "int"], enrolled_active: ["enrolled_active", "int"], run_count: ["run_count", "int"], completed_count: ["completed_count", "int"],
        failed_count: ["failed_count", "int"], stopped_count: ["stopped_count", "int"], goal_count: ["goal_count", "int"], created_by: ["created_by", "text"], updated_by: ["updated_by", "text"] },
    }),
    CustomValue: tableCollection({
      // The VPS merge tags read custom_values.key: a value saved with only unique_key (customSchema) keeps it there too.
      table: "custom_values", bag: "data", toDoc: valueDoc, notNull: { name: "", value: "" }, prepare: (d) => ({ ...d, key: d.key ?? d.unique_key ?? null }),
      cols: { name: ["name", "text"], key: ["key", "text"], value: ["value", "text"], folder: ["folder", "text"], agency_id: ["agency_id", "text"] },
    }),
    CustomField: customFields,
    // Folder: custom field folders (custom_field_folders, 995_tenancy_extras.sql); workflow folders have no table yet.
    Folder: tableCollection({
      table: "custom_field_folders", bag: "doc", toDoc: folderDoc, notNull: { name: "" },
      cols: { name: ["name", "text"], object_type: ["object_type", "text"] },
    }),
    Site: {
      get: async (id, db) => siteDoc((await db.query("SELECT * FROM sites WHERE id = $1", [id])).rows[0]),
      async query(filters, limit, db) {
        const sub = byEq(filters, "sub_account_id");
        if (!sub) return [];
        const { rows } = await db.query("SELECT * FROM sites WHERE sub_account_id = $1 ORDER BY created_at, id LIMIT $2", [String(sub), Math.min(Number(limit) || 100, 500)]);
        return rows.map(siteDoc);
      },
      async write(op, db) {
        if (op.type === "delete") { await db.query("DELETE FROM sites WHERE id = $1", [op.id]); return null; }
        const cur = (await db.query("SELECT * FROM sites WHERE id = $1", [op.id])).rows[0];
        const base = cur && (op.merge || op.type === "update") ? siteDoc(cur) : {};
        const { id: _id, ...doc } = { ...base, ...(op.data || {}) };
        await upsertSiteDoc(db, op.id, { ...doc, status: "draft" });
        return null;
      },
    },
    Tag: tags,
    Deal: deals,
    Contact: contacts,
    CustomSchemaLock: schemaLock,
  };
  for (const name of NOT_ON_VPS) virtual[name] = missing(name, notOnVps);
  const db = createStore(pool, { collections: { AccountSnapshot: "app_account_snapshots" }, virtual, actor });
  return { db, notOnVps };
}
