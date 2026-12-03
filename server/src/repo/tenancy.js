/**
 * Tenancy rows <-> Firestore-shaped documents (migrations/003_tenancy.sql).
 *
 * Reads return plain objects shaped like the Firestore documents (Users/{uid}, SubAccount/{id}, Agency/{id}), so
 * src/auth/permissions.js and the browser (AuthContext buildUserObject, SubAccountSwitcher) see exactly what they saw
 * in Firebase: known fields come from columns, the rest from `data`, timestamps as ISO strings, and
 * Users.subaccount_access rebuilt as a map from user_subaccount_access.
 *
 * Writes (upsertUserDoc, upsertSubAccountDoc, upsertAgencyDoc, setTenantLock, upsertPlatformSetting) take a Firestore
 * document and are what the one-time export loader and the tests use. No HTTP route writes tenancy yet
 * (docs/vps/ROADMAP_STATUS.md lists the write endpoints still to build).
 */

/** Firestore timestamp in any export form (ISO string, ms number, {seconds} / {_seconds}, Date) -> ISO string or null. */
export function toIso(v) {
  if (v === null || v === undefined || v === "") return null;
  let d;
  if (v instanceof Date) d = v;
  else if (typeof v === "number") d = new Date(v);
  else if (typeof v === "string") d = new Date(v);
  else if (typeof v === "object") {
    const s = v.seconds ?? v._seconds;
    if (typeof s === "number") d = new Date(s * 1000 + Math.floor((v.nanoseconds ?? v._nanoseconds ?? 0) / 1e6));
  }
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
}

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const str = (v) => (v === null || v === undefined || v === "" ? null : String(v));
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : null);
const strList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : []);
const bool = (v) => (v === true ? true : v === false ? false : null);
const text = (v) => (v === null || v === undefined ? null : String(v));
const lower = (v) => (str(v) ? String(v).trim().toLowerCase() : null);

/** Splits a document into known column values and the rest (`data`). `cols` maps field -> converter. */
function split(doc, cols, rename = {}) {
  const row = {};
  const data = {};
  for (const [k, v] of Object.entries(doc || {})) {
    if (k === "id") continue;
    const col = rename[k] || k;
    if (Object.prototype.hasOwnProperty.call(cols, col)) row[col] = cols[col](v);
    else data[k] = v;
  }
  for (const col of Object.keys(cols)) if (!(col in row)) row[col] = cols[col](undefined);
  return { row, data };
}

/** Row -> document: data first, then the columns (columns win), timestamps as ISO, nulls of unset columns dropped. */
function join(r, columns, rename = {}) {
  const doc = { ...(r.data || {}) };
  for (const col of columns) {
    const v = r[col];
    const field = rename[col] || col;
    if (v === null || v === undefined) continue;
    doc[field] = iso(v);
  }
  doc.id = r.id;
  return doc;
}

/* ---- users ---------------------------------------------------------------------------------------------------- */

const USER_COLS = {
  email: lower, display_name: str, first_name: str, last_name: str, full_name: str, phone_number: str, photo_url: str,
  role: str, status: str, agency_id: str, assigned_subaccounts: strList, permissions: (v) => obj(v),
  restrict_assigned_data: bool, must_change_password: bool, onboarding_completed: bool,
  ui_theme: str, created_at: toIso, updated_at: toIso,
};
const USER_COLUMNS = Object.keys(USER_COLS);

const ACCESS_KEYS = new Set(["role", "status", "permissions", "assigned_at"]);

/** One subaccount_access entry -> row values. */
function accessRow(entry) {
  const e = obj(entry) || {};
  const extra = {};
  for (const [k, v] of Object.entries(e)) if (!ACCESS_KEYS.has(k)) extra[k] = v;
  return { role: str(e.role), status: str(e.status), permissions: obj(e.permissions), assigned_at: toIso(e.assigned_at), extra };
}

/** Row of user_subaccount_access -> the Firestore entry (unset keys omitted, as in Firestore). */
function accessEntry(a) {
  const e = { ...(a.extra || {}) };
  if (a.role !== null && a.role !== undefined) e.role = a.role;
  if (a.status !== null && a.status !== undefined) e.status = a.status;
  if (a.permissions !== null && a.permissions !== undefined) e.permissions = a.permissions;
  if (a.assigned_at) e.assigned_at = iso(a.assigned_at);
  return e;
}

/** Replaces Users/{uid} (and its subaccount_access rows) with `doc`. Runs in the caller's transaction / client. */
export async function upsertUserDoc(db, uid, doc) {
  const { subaccount_access: access, ...rest } = doc || {};
  const { row, data } = split(rest, USER_COLS);
  const vals = USER_COLUMNS.map((c) => (c === "permissions" && row[c] !== null ? JSON.stringify(row[c]) : row[c]));
  await db.query(
    `INSERT INTO users (id, ${USER_COLUMNS.join(", ")}, data)
     VALUES ($1, ${USER_COLUMNS.map((_, i) => `$${i + 2}`).join(", ")}, $${USER_COLUMNS.length + 2})
     ON CONFLICT (id) DO UPDATE SET ${[...USER_COLUMNS, "data"].map((c) => `${c} = EXCLUDED.${c}`).join(", ")}`,
    [uid, ...vals, JSON.stringify(data)],
  );
  await db.query("DELETE FROM user_subaccount_access WHERE user_id = $1", [uid]);
  for (const [subId, entry] of Object.entries(obj(access) || {})) {
    const a = accessRow(entry);
    await db.query(
      `INSERT INTO user_subaccount_access (user_id, sub_account_id, role, status, permissions, assigned_at, extra)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [uid, subId, a.role, a.status, a.permissions === null ? null : JSON.stringify(a.permissions), a.assigned_at, JSON.stringify(a.extra)],
    );
  }
}

function userDoc(r, accessRows) {
  const doc = join(r, USER_COLUMNS);
  const map = {};
  for (const a of accessRows) map[a.sub_account_id] = accessEntry(a);
  if (accessRows.length) doc.subaccount_access = map;
  return doc;
}

/** Users/{uid} as the Firestore document, or null. */
export async function getUserDoc(db, uid) {
  const [u, a] = await Promise.all([
    db.query("SELECT * FROM users WHERE id = $1", [uid]),
    db.query("SELECT * FROM user_subaccount_access WHERE user_id = $1 ORDER BY sub_account_id", [uid]),
  ]);
  return u.rows[0] ? userDoc(u.rows[0], a.rows) : null;
}

/* ---- sub-accounts --------------------------------------------------------------------------------------------- */

const SUB_COLS = {
  agency_id: str, name: text, status: str, plan: str, owner_uid: str,
  owner_email: lower, email: lower, phone: str, timezone: str, currency: str, business_type: str, logo_url: str, city: str,
  country: str, lifecycle_status: str, billing_locked: bool, labs_features: obj,
  settings: obj, created_at: toIso, updated_at: toIso,
};
const SUB_COLUMNS = Object.keys(SUB_COLS);
const SUB_RENAME_IN = { created_date: "created_at" };
const SUB_RENAME_OUT = { created_at: "created_date" };
const JSON_COLS = new Set(["labs_features", "settings", "labs", "permissions"]);

function rowValues(row, columns) {
  return columns.map((c) => (JSON_COLS.has(c) && row[c] !== null ? JSON.stringify(row[c]) : row[c]));
}

async function upsertRow(db, table, id, row, data, columns) {
  await db.query(
    `INSERT INTO ${table} (id, ${columns.join(", ")}, data)
     VALUES ($1, ${columns.map((_, i) => `$${i + 2}`).join(", ")}, $${columns.length + 2})
     ON CONFLICT (id) DO UPDATE SET ${[...columns, "data"].map((c) => `${c} = EXCLUDED.${c}`).join(", ")}`,
    [id, ...rowValues(row, columns), JSON.stringify(data)],
  );
}

/** Replaces SubAccount/{id}. `email` / `owner_email` are stored lower-cased and trimmed (the rules compare them that way). */
export async function upsertSubAccountDoc(db, id, doc) {
  const { row, data } = split(doc, SUB_COLS, SUB_RENAME_IN);
  await upsertRow(db, "sub_accounts", id, row, data, SUB_COLUMNS);
}

export function subAccountDoc(r) {
  return join(r, SUB_COLUMNS, SUB_RENAME_OUT);
}

/** SubAccount/{id} as the Firestore document, or null. */
export async function getSubAccountDoc(db, id) {
  const r = await db.query("SELECT * FROM sub_accounts WHERE id = $1", [id]);
  return r.rows[0] ? subAccountDoc(r.rows[0]) : null;
}

/** What the sub-account switcher shows for each entry (no settings, no tags, no billing details). */
export const SUB_SUMMARY_FIELDS = ["id", "name", "agency_id", "owner_uid", "owner_email", "email", "status", "lifecycle_status", "plan",
  "business_type", "city", "country", "timezone", "logo_url"];
// + the lifecycle fields the agency Sub-Accounts page shows for a VPS sub-account (its Firestore copy may lag):
// "will be permanently deleted on <purge_at>", the paused banner, Date Added
const SUB_SUMMARY_DATA = ["friendly_business_name", "business_niche", "branded_domain", "purge_at", "deletion_requested_at", "deletion_scope", "paused_at", "created_date"];

export function subAccountSummary(r) {
  const out = {};
  for (const f of SUB_SUMMARY_FIELDS) if (r[f] !== null && r[f] !== undefined) out[f] = r[f];
  for (const f of SUB_SUMMARY_DATA) if (r.data?.[f] !== undefined) out[f] = r.data[f];
  if (out.name === undefined) out.name = "";
  return out;
}

/* ---- agencies ------------------------------------------------------------------------------------------------- */

const AGENCY_COLS = {
  name: text, status: str, owner_uid: str, owner_email: lower, owner_phone: str,
  phone: str, currency: str, timezone: str, referral_code: str, billing_locked: bool, billing_locked_at: toIso,
  labs: obj, created_at: toIso, updated_at: toIso,
};
const AGENCY_COLUMNS = Object.keys(AGENCY_COLS);

export async function upsertAgencyDoc(db, id, doc) {
  const { row, data } = split(doc, AGENCY_COLS);
  await upsertRow(db, "agencies", id, row, data, AGENCY_COLUMNS);
}

export function agencyDoc(r) {
  return join(r, AGENCY_COLUMNS);
}

export async function getAgencyDoc(db, id) {
  const r = await db.query("SELECT * FROM agencies WHERE id = $1", [id]);
  return r.rows[0] ? agencyDoc(r.rows[0]) : null;
}

/* ---- locks and platform settings ------------------------------------------------------------------------------ */

/** TenantLock/{id}: on = the marker exists. */
export async function setTenantLock(db, id, on, reason = null) {
  if (on) {
    await db.query(
      "INSERT INTO tenant_locks (id, reason, updated_at) VALUES ($1, $2, now()) ON CONFLICT (id) DO UPDATE SET reason = EXCLUDED.reason, updated_at = now()",
      [id, reason],
    );
  } else {
    await db.query("DELETE FROM tenant_locks WHERE id = $1", [id]);
  }
}

/** { users, all } for one sub-account: TenantLock/{id} and TenantLock/{id}__all exist. */
export async function getLocks(db, accountId) {
  const r = await db.query("SELECT id FROM tenant_locks WHERE id = ANY($1::text[])", [[accountId, `${accountId}__all`]]);
  const ids = new Set(r.rows.map((x) => x.id));
  return { users: ids.has(accountId), all: ids.has(`${accountId}__all`) };
}

/** SystemSettings/{id}. */
export async function upsertPlatformSetting(db, id, doc) {
  const { updated_at, updated_by, ...data } = doc || {};
  await db.query(
    `INSERT INTO platform_settings (id, data, updated_at, updated_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`,
    [id, JSON.stringify(data), toIso(updated_at), str(updated_by)],
  );
}

export async function getPlatformSetting(db, id) {
  const r = await db.query("SELECT * FROM platform_settings WHERE id = $1", [id]);
  const row = r.rows[0];
  if (!row) return null;
  return { ...row.data, ...(row.updated_at ? { updated_at: iso(row.updated_at) } : {}), ...(row.updated_by ? { updated_by: row.updated_by } : {}), id: row.id };
}

/* ---- lists for the switcher ----------------------------------------------------------------------------------- */

const SUMMARY_SQL = `SELECT id, name, agency_id, owner_uid, owner_email::text, email::text, status, lifecycle_status, plan,
  business_type, city, country, timezone, logo_url,
  jsonb_build_object('friendly_business_name', data->'friendly_business_name', 'business_niche', data->'business_niche',
                     'branded_domain', data->'branded_domain', 'purge_at', data->'purge_at', 'deletion_requested_at', data->'deletion_requested_at',
                     'deletion_scope', data->'deletion_scope', 'paused_at', data->'paused_at', 'created_date', to_jsonb(created_at)) AS data
  FROM sub_accounts`;

function cleanSummary(r) {
  const data = {};
  for (const [k, v] of Object.entries(r.data || {})) if (v !== null) data[k] = v;
  return subAccountSummary({ ...r, data });
}

/** Every sub-account (optionally of one agency), name order. Platform admins only. */
export async function listAllSubAccounts(db, { agencyId = null, limit = 2000 } = {}) {
  const r = agencyId
    ? await db.query(`${SUMMARY_SQL} WHERE agency_id = $1 ORDER BY lower(name), id LIMIT $2`, [agencyId, limit])
    : await db.query(`${SUMMARY_SQL} ORDER BY lower(name), id LIMIT $1`, [limit]);
  return r.rows.map(cleanSummary);
}

/**
 * Candidates for a non-platform-admin switcher (the four queries SubAccountSwitcher makes, in one): the agency's
 * sub-accounts (agency owners), the assigned / invited ones, the ones they own, and those whose owner_email is their
 * verified email. The caller still filters each with the access rule.
 */
export async function listCandidateSubAccounts(db, { agencyId, ids, uid, ownerEmail, limit = 2000 }) {
  const r = await db.query(
    `${SUMMARY_SQL}
      WHERE ($1::text IS NOT NULL AND agency_id = $1)
         OR id = ANY($2::text[])
         OR owner_uid = $3
         OR ($4::citext IS NOT NULL AND owner_email = $4::citext)
      ORDER BY lower(name), id LIMIT $5`,
    [agencyId || null, ids || [], uid, ownerEmail || null, limit],
  );
  return r.rows.map(cleanSummary);
}

export async function listAgencies(db, { ids = null, limit = 2000 } = {}) {
  const r = ids
    ? await db.query("SELECT * FROM agencies WHERE id = ANY($1::text[]) ORDER BY lower(name), id", [ids])
    : await db.query("SELECT * FROM agencies ORDER BY lower(name), id LIMIT $1", [limit]);
  return r.rows.map(agencyDoc);
}
