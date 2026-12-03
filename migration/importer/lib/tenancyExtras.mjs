/**
 * The `tenancyextras` step of the loader (load.mjs): every tenancy collection the `tenancy` (Users, Agency, SubAccount,
 * TenantLock, SystemSettings) and `admin` (Notification, SubAccountInvitations, AuditLog, CustomValue) steps do not
 * load, so Firebase holds nothing the VPS needs (branch firebase-zero-tenancy):
 *
 *   AccessRequest     -> access_requests          (995_tenancy_extras.sql)
 *   AccountSnapshot   -> app_account_snapshots    (agency snapshots, document-store table)
 *   BrandSettings     -> brand_settings
 *   SaasPlan          -> saas_plans               (999z1_firebase_zero_tenancy.sql)
 *   SaasSubscription  -> saas_subscriptions
 *   SaasSignup        -> saas_signups
 *   PushDevice        -> push_devices
 *   System/bootstrap  -> platform_settings "bootstrap" (the first-admin lock)
 *
 * Idempotent (upsert by the Firestore id). A collection missing from the export is reported and skipped. With
 * --sub-account only that sub-account's AccessRequest / BrandSettings / SaasSubscription rows load (the agency-level
 * ones always load whole).
 */
import { toIso, upsertPlatformSetting } from "../../../server/src/repo/tenancy.js";

const str = (v) => (v === null || v === undefined || v === "" ? null : String(v));
const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const now = () => new Date().toISOString();
const created = (d) => toIso(d.created_at || d.created_date) || now();
const updated = (d) => toIso(d.updated_at) || created(d);

/** Collection -> { table, row(id, d) -> row | null (rejected), sub(d), sql } */
export const PLAN = {
  AccessRequest: {
    sub: (d) => str(d.sub_account_id),
    row: (id, d) => (str(d.requester_uid) ? {
      id, sub_account_id: str(d.sub_account_id), agency_id: str(d.agency_id), requester_uid: String(d.requester_uid), status: String(d.status || "pending"),
      recipients: Array.isArray(d.recipients) ? d.recipients.map(String) : [], doc: d, created_at: created(d), updated_at: updated(d),
    } : null),
    sql: `INSERT INTO access_requests (id, sub_account_id, agency_id, requester_uid, status, recipients, doc, created_at, updated_at)
      SELECT x.id, x.sub_account_id, x.agency_id, x.requester_uid, x.status, ARRAY(SELECT jsonb_array_elements_text(x.recipients)), x.doc, x.created_at, x.updated_at
        FROM jsonb_to_recordset($1::jsonb) AS x(id text, sub_account_id text, agency_id text, requester_uid text, status text, recipients jsonb, doc jsonb, created_at timestamptz, updated_at timestamptz)
      ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, recipients = EXCLUDED.recipients, doc = EXCLUDED.doc, updated_at = EXCLUDED.updated_at`,
  },
  AccountSnapshot: {
    sub: () => null,
    row: (id, d) => ({ id, doc: d, created_at: created(d), updated_at: updated(d) }),
    sql: `INSERT INTO app_account_snapshots (parent_id, id, sub_account_id, doc, created_at, updated_at)
      SELECT '', x.id, NULL, x.doc, x.created_at, x.updated_at FROM jsonb_to_recordset($1::jsonb) AS x(id text, doc jsonb, created_at timestamptz, updated_at timestamptz)
      ON CONFLICT (parent_id, id) DO UPDATE SET doc = EXCLUDED.doc, updated_at = EXCLUDED.updated_at`,
  },
  BrandSettings: {
    sub: (d) => str(d.sub_account_id),
    row: (id, d) => ({ id, sub_account_id: str(d.sub_account_id) || id, doc: d, created_at: created(d), updated_at: updated(d) }),
    sql: `INSERT INTO brand_settings (id, sub_account_id, doc, created_at, updated_at)
      SELECT x.id, x.sub_account_id, x.doc, x.created_at, x.updated_at FROM jsonb_to_recordset($1::jsonb) AS x(id text, sub_account_id text, doc jsonb, created_at timestamptz, updated_at timestamptz)
      ON CONFLICT (id) DO UPDATE SET doc = EXCLUDED.doc, updated_at = EXCLUDED.updated_at`,
  },
  SaasPlan: {
    sub: () => null,
    row: (id, d) => (str(d.agency_id) ? { id, agency_id: String(d.agency_id), doc: d, created_at: created(d), updated_at: updated(d) } : null),
    sql: `INSERT INTO saas_plans (id, agency_id, doc, created_at, updated_at)
      SELECT x.id, x.agency_id, x.doc, x.created_at, x.updated_at FROM jsonb_to_recordset($1::jsonb) AS x(id text, agency_id text, doc jsonb, created_at timestamptz, updated_at timestamptz)
      ON CONFLICT (id) DO UPDATE SET agency_id = EXCLUDED.agency_id, doc = EXCLUDED.doc, updated_at = EXCLUDED.updated_at`,
  },
  SaasSubscription: {
    sub: (d) => str(d.sub_account_id),
    row: (id, d) => (str(d.agency_id) && str(d.sub_account_id) ? {
      id, agency_id: String(d.agency_id), sub_account_id: String(d.sub_account_id), saas_plan_id: str(d.saas_plan_id), status: String(d.status || "active"), doc: d, created_at: created(d), updated_at: updated(d),
    } : null),
    sql: `INSERT INTO saas_subscriptions (id, agency_id, sub_account_id, saas_plan_id, status, doc, created_at, updated_at)
      SELECT x.id, x.agency_id, x.sub_account_id, x.saas_plan_id, x.status, x.doc, x.created_at, x.updated_at
        FROM jsonb_to_recordset($1::jsonb) AS x(id text, agency_id text, sub_account_id text, saas_plan_id text, status text, doc jsonb, created_at timestamptz, updated_at timestamptz)
      ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, saas_plan_id = EXCLUDED.saas_plan_id, doc = EXCLUDED.doc, updated_at = EXCLUDED.updated_at`,
  },
  SaasSignup: {
    sub: () => null,
    row: (id, d) => (str(d.agency_id) ? { id, agency_id: String(d.agency_id), doc: d, created_at: created(d), updated_at: updated(d) } : null),
    sql: `INSERT INTO saas_signups (id, agency_id, doc, created_at, updated_at)
      SELECT x.id, x.agency_id, x.doc, x.created_at, x.updated_at FROM jsonb_to_recordset($1::jsonb) AS x(id text, agency_id text, doc jsonb, created_at timestamptz, updated_at timestamptz)
      ON CONFLICT (id) DO UPDATE SET doc = EXCLUDED.doc, updated_at = EXCLUDED.updated_at`,
  },
  PushDevice: {
    sub: () => null,
    row: (id, d) => (str(d.user_id) && str(d.token) ? {
      id, user_id: String(d.user_id), token: String(d.token), label: String(d.label || "Browser"), platform: String(d.platform || "other"), created_at: created(d), updated_at: updated(d),
    } : null),
    sql: `INSERT INTO push_devices (id, user_id, token, label, platform, created_at, updated_at)
      SELECT x.id, x.user_id, x.token, x.label, x.platform, x.created_at, x.updated_at
        FROM jsonb_to_recordset($1::jsonb) AS x(id text, user_id text, token text, label text, platform text, created_at timestamptz, updated_at timestamptz)
      ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id, token = EXCLUDED.token, label = EXCLUDED.label, platform = EXCLUDED.platform, updated_at = EXCLUDED.updated_at`,
  },
};

export async function loadTenancyExtras({ dir, client, readCollection, usable, report, log = () => {}, onlySub = null, cleanValue, ctx, allowPartial = false, batchSize = 500 }) {
  for (const [key, spec] of Object.entries(PLAN)) {
    const u = usable(key);
    if (u !== "ok") { report.collections[key] = { note: u === "missing" ? "not in the export" : "export not finished (not loaded)" }; continue; }
    const st = (report.collections[key] = { read: 0, accepted: 0, rejected: {}, skipped: {} });
    let batch = [];
    const flush = async () => { if (client && batch.length) await client.query(spec.sql, [JSON.stringify(batch)]); batch = []; };
    for await (const r of readCollection(dir, key, { allowPartial })) {
      st.read++;
      if (r._bad || !r.id || !r.data) { bump(st.rejected, r._bad || "no id / data"); continue; }
      const d = cleanValue(r.data, ctx);
      const sub = spec.sub(d);
      if (onlySub && sub && sub !== onlySub) { bump(st.skipped, "other sub-account"); continue; }
      const row = spec.row(r.id, d);
      if (!row) { bump(st.rejected, "missing required fields"); continue; }
      st.accepted++;
      batch.push(row);
      if (batch.length >= batchSize) await flush();
    }
    await flush();
    log(`${key}: read ${st.read}, ${client ? "loaded" : "valid"} ${st.accepted}${Object.keys(st.rejected).length ? `, rejected ${JSON.stringify(st.rejected)}` : ""}`);
  }
  // System/bootstrap: the first-admin lock (bootstrapFirstAdmin refuses once it exists)
  if (usable("System") === "ok") {
    const st = (report.collections.System = { read: 0, accepted: 0, rejected: {}, skipped: {} });
    for await (const r of readCollection(dir, "System", { allowPartial })) {
      st.read++;
      if (r.id !== "bootstrap" || !r.data) { bump(st.skipped, "not the bootstrap lock"); continue; }
      st.accepted++;
      if (client) await upsertPlatformSetting(client, "bootstrap", cleanValue(r.data, ctx));
    }
    log(`System: bootstrap lock ${st.accepted ? "found" : "not found"}`);
  } else {
    report.collections.System = { note: "not in the export" };
  }
}

/** The collections a Firebase-zero tenancy export must contain (tenancy-firebase-zero.mjs exports these). */
export const TENANCY_ZERO_COLLECTIONS = ["Users", "Agency", "SubAccount", "TenantLock", "SystemSettings", "System", "Notification", "SubAccountInvitations",
  "AuditLog", "CustomValue", ...Object.keys(PLAN)];
