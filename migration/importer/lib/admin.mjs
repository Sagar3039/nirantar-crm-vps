/**
 * The `admin` step of the loader (load.mjs): AuditLog, Notification, SubAccountInvitations, CustomValue of the
 * Firestore export -> audit_entries, staff_notifications, sub_account_invitations, custom_values
 * (server/migrations/801_admin.sql); then the report roll-ups are RECOMPUTED from the loaded contacts / activities /
 * appointments (server/src/admin/reports.js, the vendored Firebase rollup code) and compared with the exported
 * ReportRollup documents: per sub-account the all-time sums of every figure must be the same (report.reportsParity).
 * SystemSettings loads with the `tenancy` step. Idempotent (upsert by id); runs in the loader's session
 * (crm.suppress_outbox = on). With --sub-account only that sub-account's documents load.
 */
import { createRequire } from "node:module";
import { rowValues } from "../../../server/src/admin/audit.js";
import { rebuildRollups } from "../../../server/src/admin/reports.js";
import { toIso } from "../../../server/src/repo/tenancy.js";

const require = createRequire(import.meta.url);
const R = require("../../../server/src/admin/vendor/reportRollup.cjs");

const AUDIT_COLS = ["id", "agency_id", "sub_account_id", "module", "action", "action_label", "category", "document_id", "document_name", "target_type",
  "actor", "actor_key", "actor_type", "actor_uid", "actor_email", "summary", "changes", "links", "request", "metadata", "event_id", "created_at", "expires_at"];
const AUDIT_TYPES = { actor: "jsonb", changes: "jsonb", links: "jsonb", request: "jsonb", metadata: "jsonb", event_id: "bigint", created_at: "timestamptz", expires_at: "timestamptz" };
const AUDIT_SQL = `INSERT INTO audit_entries (${AUDIT_COLS.join(", ")})
  SELECT ${AUDIT_COLS.map((c) => `x.${c}`).join(", ")} FROM jsonb_to_recordset($1::jsonb) AS x(${AUDIT_COLS.map((c) => `${c} ${AUDIT_TYPES[c] || "text"}`).join(", ")})
  ON CONFLICT (id) DO UPDATE SET ${AUDIT_COLS.filter((c) => c !== "id").map((c) => `${c} = EXCLUDED.${c}`).join(", ")}`;

const str = (v) => (v === null || v === undefined || v === "" ? null : String(v));
const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };

/** AuditLog document -> audit_entries row object (older entries without module / actor_key get them like normalizeEntry). */
export function auditRow(id, d) {
  const created = toIso(d.created_at);
  if (!created) return null;
  const actor = d.actor && typeof d.actor === "object" ? d.actor : d.actor_uid ? { type: "user", id: d.actor_uid, name: d.actor_email ? String(d.actor_email).split("@")[0] : "Team member", email: d.actor_email || null, source: "web" } : { type: "system", id: "system", name: "System", source: "system" };
  const doc = {
    ...d,
    module: d.module || "settings",
    actor,
    actor_key: d.actor_key || `${actor.type === "platform_admin" ? "user" : actor.type || "system"}:${actor.id || "system"}`,
    document_id: d.document_id || d.target_id || null,
    created_at: created,
    expires_at: toIso(d.expires_at),
  };
  const vals = rowValues(id, doc, null);
  const row = {};
  AUDIT_COLS.forEach((c, i) => {
    const v = vals[i];
    row[c] = AUDIT_TYPES[c] === "jsonb" ? (v === null ? null : JSON.parse(v)) : v === null || v === undefined ? null : typeof v === "object" ? JSON.stringify(v) : v;
  });
  return row;
}

const NOTE_COLS = ["user_id", "sub_account_id", "sub_account_name", "agency_id", "type", "title", "body", "link", "record_id", "contact_id", "automation_id", "read", "read_at", "email_status", "created_at"];

export function notificationRow(id, d) {
  if (!str(d.user_id) || !str(d.type)) return null;
  const data = {};
  for (const [k, v] of Object.entries(d)) if (!NOTE_COLS.includes(k) && k !== "updated_at") data[k] = v;
  return {
    id, user_id: d.user_id, sub_account_id: str(d.sub_account_id), sub_account_name: String(d.sub_account_name || ""), agency_id: str(d.agency_id), type: d.type,
    title: String(d.title || ""), body: String(d.body || ""), link: str(d.link), record_id: str(d.record_id), contact_id: str(d.contact_id), automation_id: str(d.automation_id),
    read: d.read === true, read_at: toIso(d.read_at), email_status: null, created_at: toIso(d.created_at) || new Date().toISOString(), data,
  };
}

const INV_KNOWN = ["token", "sub_account_id", "agency_id", "role", "permissions", "status", "max_uses", "used_count", "used_by", "restrict_email", "expires_at", "kind", "label", "created_by_uid", "created_at", "updated_at"];
export function invitationRow(id, d) {
  if (!str(d.token) || !str(d.sub_account_id)) return null;
  const data = {};
  for (const [k, v] of Object.entries(d)) if (!INV_KNOWN.includes(k)) data[k] = v;
  return {
    id, token: d.token, sub_account_id: d.sub_account_id, agency_id: str(d.agency_id), role: String(d.role || "staff"), permissions: d.permissions && typeof d.permissions === "object" ? d.permissions : {},
    status: String(d.status || "active"), max_uses: Number.isFinite(Number(d.max_uses)) ? Math.floor(Number(d.max_uses)) : 1, used_count: Math.floor(Number(d.used_count) || 0),
    used_by: Array.isArray(d.used_by) ? d.used_by : [], restrict_email: str(d.restrict_email), expires_at: toIso(d.expires_at), kind: str(d.kind), label: str(d.label),
    created_by_uid: str(d.created_by_uid), data, created_at: toIso(d.created_at) || new Date().toISOString(), updated_at: toIso(d.updated_at) || toIso(d.created_at) || new Date().toISOString(),
  };
}

export function customValueRow(id, d, ctx) {
  const sub = str(d.sub_account_id);
  if (!sub) return null;
  const data = {};
  for (const [k, v] of Object.entries(d)) if (!["sub_account_id", "agency_id", "name", "key", "value", "folder", "created_at", "updated_at"].includes(k)) data[k] = v;
  return {
    id, sub_account_id: sub, agency_id: str(d.agency_id) || ctx.subAccounts.get(sub)?.agency_id || null, name: String(d.name || d.key || id), key: str(d.key),
    value: d.value === null || d.value === undefined ? "" : String(d.value), folder: str(d.folder), data,
    created_at: toIso(d.created_at) || new Date().toISOString(), updated_at: toIso(d.updated_at) || toIso(d.created_at) || new Date().toISOString(),
  };
}

async function upsertBatch(client, sql, rows) {
  if (client && rows.length) await client.query(sql, [JSON.stringify(rows)]);
}

const SQL = {
  notes: `INSERT INTO staff_notifications (id, user_id, sub_account_id, sub_account_name, agency_id, type, title, body, link, record_id, contact_id, automation_id, read, read_at, email_status, created_at, updated_at, data)
    SELECT x.id, x.user_id, x.sub_account_id, x.sub_account_name, x.agency_id, x.type, x.title, x.body, x.link, x.record_id, x.contact_id, x.automation_id, x.read, x.read_at, x.email_status, x.created_at, x.created_at, x.data
      FROM jsonb_to_recordset($1::jsonb) AS x(id text, user_id text, sub_account_id text, sub_account_name text, agency_id text, type text, title text, body text, link text, record_id text, contact_id text, automation_id text, read boolean, read_at timestamptz, email_status text, created_at timestamptz, data jsonb)
    ON CONFLICT (id) DO UPDATE SET read = EXCLUDED.read, read_at = EXCLUDED.read_at, title = EXCLUDED.title, body = EXCLUDED.body, link = EXCLUDED.link, data = EXCLUDED.data`,
  invites: `INSERT INTO sub_account_invitations (id, token, sub_account_id, agency_id, role, permissions, status, max_uses, used_count, used_by, restrict_email, expires_at, kind, label, created_by_uid, data, created_at, updated_at)
    SELECT x.id, x.token, x.sub_account_id, x.agency_id, x.role, x.permissions, x.status, x.max_uses, x.used_count, x.used_by, x.restrict_email, x.expires_at, x.kind, x.label, x.created_by_uid, x.data, x.created_at, x.updated_at
      FROM jsonb_to_recordset($1::jsonb) AS x(id text, token text, sub_account_id text, agency_id text, role text, permissions jsonb, status text, max_uses int, used_count int, used_by jsonb, restrict_email text, expires_at timestamptz, kind text, label text, created_by_uid text, data jsonb, created_at timestamptz, updated_at timestamptz)
    ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, used_count = EXCLUDED.used_count, used_by = EXCLUDED.used_by, expires_at = EXCLUDED.expires_at, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
  values: `INSERT INTO custom_values (id, sub_account_id, agency_id, name, key, value, folder, data, created_at, updated_at)
    SELECT x.id, x.sub_account_id, x.agency_id, x.name, x.key, x.value, x.folder, x.data, x.created_at, x.updated_at
      FROM jsonb_to_recordset($1::jsonb) AS x(id text, sub_account_id text, agency_id text, name text, key text, value text, folder text, data jsonb, created_at timestamptz, updated_at timestamptz)
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, key = EXCLUDED.key, value = EXCLUDED.value, folder = EXCLUDED.folder, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
};

/** Sums of figures that must match: the all-time sums of the day documents in UTC (contacts n / by status / source, calls, messages, appointments). */
export function parityFigures(dayDocs) {
  const s = R.addDocs(R.emptySums(), dayDocs, "UTC");
  return { contacts: s.contacts.n, status: s.contacts.status, source: s.contacts.source, calls: s.calls, messages: s.messages, appointments: Object.values(s.appointments).reduce((a, r) => a + r.n, 0) };
}

export async function loadAdmin({ dir, client, readCollection, usable, report, log = () => {}, onlySub = null, cleanValue, ctx, allowPartial = false, batchSize = 1000, rollups = true }) {
  const plan = [
    ["AuditLog", (id, d) => auditRow(id, d), AUDIT_SQL, (d) => d.sub_account_id || null],
    ["Notification", (id, d) => notificationRow(id, d), SQL.notes, (d) => d.sub_account_id || null],
    ["SubAccountInvitations", (id, d) => invitationRow(id, d), SQL.invites, (d) => d.sub_account_id || null],
    ["CustomValue", (id, d) => customValueRow(id, d, ctx), SQL.values, (d) => d.sub_account_id || null],
  ];
  for (const [key, map, sql, subOf] of plan) {
    const u = usable(key);
    if (u !== "ok") { report.collections[key] = { note: u === "missing" ? "not in the export" : "export not finished (not loaded)" }; continue; }
    const st = (report.collections[key] = { read: 0, accepted: 0, rejected: {}, skipped: {} });
    let batch = [];
    for await (const r of readCollection(dir, key, { allowPartial })) {
      st.read++;
      if (r._bad || !r.id || !r.data) { bump(st.rejected, r._bad || "no id / data"); continue; }
      const d = cleanValue(r.data, ctx);
      const sub = subOf(d);
      if (onlySub && sub !== onlySub) { bump(st.skipped, "other sub-account"); continue; }
      if (key === "CustomValue" && sub && !ctx.subAccounts.has(sub) && !ctx.keepOrphans) { bump(st.rejected, "sub-account not in the SubAccount export"); continue; }
      const row = map(r.id, d);
      if (!row) { bump(st.rejected, key === "AuditLog" ? "no created_at" : "missing required fields"); continue; }
      st.accepted++;
      batch.push(row);
      if (batch.length >= batchSize) {
        await upsertBatch(client, sql, batch);
        batch = [];
        if (key === "AuditLog" && st.accepted % 50000 === 0) log(`AuditLog: ${st.accepted} loaded`);
      }
    }
    await upsertBatch(client, sql, batch);
    log(`${key}: read ${st.read}, loaded ${st.accepted}${Object.keys(st.rejected).length ? `, rejected ${JSON.stringify(st.rejected)}` : ""}`);
  }
  if (client) await client.query("ANALYZE audit_entries; ANALYZE staff_notifications");

  /* ---- report roll-ups: recompute, then compare with the exported ReportRollup day documents ---- */
  if (!rollups) return;
  const subs = onlySub ? [onlySub] : [...ctx.subAccounts.keys()].sort();
  const parity = (report.reportsParity = { subAccounts: 0, same: 0, different: [], rebuilt: {} });
  if (client) {
    for (const id of subs) {
      const t0 = Date.now();
      const r = await rebuildRollups(client, id, { client });
      parity.rebuilt[id] = { ...r, ms: Date.now() - t0 };
    }
    log(`report roll-ups rebuilt for ${subs.length} sub-accounts`);
  }
  if (usable("ReportRollup") !== "ok") { parity.note = "ReportRollup not in the export: nothing to compare"; return; }
  const fsDays = new Map();
  let read = 0;
  for await (const r of readCollection(dir, "ReportRollup", { allowPartial })) {
    read++;
    const d = r.data;
    if (!d || d.grain !== "day" || !d.sub_account_id || (onlySub && d.sub_account_id !== onlySub)) continue;
    if (!fsDays.has(d.sub_account_id)) fsDays.set(d.sub_account_id, []);
    // Only the figures (counts per label) are kept in memory.
    fsDays.get(d.sub_account_id).push({ grain: "day", key: d.key, contacts: d.contacts, calls: d.calls, messages: d.messages, appointments: d.appointments });
  }
  parity.firestoreDocsRead = read;
  if (!client) return;
  for (const id of subs) {
    const fs = fsDays.get(id) || [];
    if (!fs.length) continue; // never opened the Reporting page on Firebase: nothing to compare
    parity.subAccounts++;
    const { rows } = await client.query("SELECT key, data FROM report_rollups WHERE sub_account_id = $1 AND grain = 'day'", [id]);
    const pg = parityFigures(rows.map((x) => ({ ...x.data, grain: "day", key: x.key })));
    const want = parityFigures(fs);
    const diffs = [];
    for (const k of Object.keys(want)) if (JSON.stringify(sortDeep(want[k])) !== JSON.stringify(sortDeep(pg[k]))) diffs.push(k);
    if (!diffs.length) parity.same++;
    else parity.different.push({ subAccount: id, figures: diffs, firestore: pick(want, diffs), postgres: pick(pg, diffs) });
  }
  log(`report parity: ${parity.same} of ${parity.subAccounts} sub-accounts with Firebase roll-ups match`);
}

const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== 0).map((k) => [k, sortDeep(v[k])]));
  return v;
}
