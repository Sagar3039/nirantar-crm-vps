/**
 * Contact queries. Everything is scoped by sub_account_id first (every index starts with it), lists use keyset
 * cursors (no OFFSET: page 4,000 of 160,000 contacts is as fast as page 1), search uses the pg_trgm index on
 * search_text. `db` is a pg Pool or a client inside withTx.
 */
import { decodeCursor, encodeCursor } from "../lib/cursor.js";
import { newId } from "../lib/ids.js";
import { tagKey, cleanTags } from "../lib/tags.js";
import { InputError } from "../lib/contactModel.js";
import { filtersSql, countConditions } from "../lib/contactFilterSql.js";
import { locationFill, subAccountLocation } from "../lib/contactLocation.js";
import { normalizePhoneWithDefault } from "../lib/phoneDefault.js";

export const MAX_PAGE = 200;

/** Sort key -> SQL expression and the cast its cursor value needs. */
const SORTS = {
  created_date: { expr: "c.created_at", cast: "timestamptz" },
  updated_at: { expr: "c.updated_at", cast: "timestamptz" },
  last_activity_at: { expr: "coalesce(c.last_activity_at, '1970-01-01 00:00:00+00'::timestamptz)", cast: "timestamptz" },
  first_name: { expr: "lower(coalesce(c.first_name, ''))", cast: "text" },
  last_name: { expr: "lower(coalesce(c.last_name, ''))", cast: "text" },
  email: { expr: "lower(coalesce(c.email, ''))", cast: "text" },
  company: { expr: "lower(coalesce(c.company_name, ''))", cast: "text" },
  phone: { expr: "coalesce(c.phone_tail, '')", cast: "text" },
  status: { expr: "lower(coalesce(c.status, ''))", cast: "text" },
  source: { expr: "lower(coalesce(c.source, ''))", cast: "text" },
  job_title: { expr: "lower(coalesce(c.job_title, ''))", cast: "text" },
  deleted_at: { expr: "c.deleted_at", cast: "timestamptz" },
  // Sort by any column of the list (GoHighLevel "Sort: any field"). Never NULL, so keyset paging stays exact.
  name: { expr: "lower(btrim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')))", cast: "text" },
  city: { expr: "lower(coalesce(c.address->>'city', ''))", cast: "text" },
  state: { expr: "lower(coalesce(c.address->>'state', ''))", cast: "text" },
  country: { expr: "lower(coalesce(c.address->>'country', ''))", cast: "text" },
  postal_code: { expr: "lower(coalesce(c.address->>'postal_code', c.address->>'zip', ''))", cast: "text" },
  address: { expr: "lower(coalesce(c.address->>'address1', c.address->>'address', ''))", cast: "text" },
  timezone: { expr: "lower(coalesce(c.address->>'timezone', c.extra->>'timezone', ''))", cast: "text" },
  website: { expr: "lower(coalesce(c.extra->>'website', ''))", cast: "text" },
  assigned_to: { expr: "coalesce(c.assigned_to, '')", cast: "text" },
  created_source: { expr: "lower(coalesce(c.created_source, ''))", cast: "text" },
  last_activity_type: { expr: "lower(coalesce(c.last_activity_type, ''))", cast: "text" },
  // As YYYY-MM-DD text (a date value would come back as a local-time Date and shift a day in the cursor).
  date_of_birth: { expr: "coalesce(to_char(crm_try_date(coalesce(c.extra->>'date_of_birth', c.extra->>'dob')), 'YYYY-MM-DD'), '')", cast: "text" },
  lead_score: { expr: "coalesce(crm_try_num(coalesce(c.extra->>'lead_score', c.extra->>'score')), -1e15)", cast: "numeric" },
  tags: { expr: "lower(coalesce(c.tags[1], ''))", cast: "text" },
};
// Contact fields kept in `extra` that the list can show as columns.
const EXTRA_SORTS = new Set(["middle_name", "suffix", "prefix", "nickname", "industry", "company_size", "annual_revenue", "linkedin_url", "twitter", "facebook",
  "secondary_phone", "secondary_email", "fax", "contact_method", "follow_up_date"]);
for (const k of EXTRA_SORTS) SORTS[k] = { expr: `lower(coalesce(c.extra->>'${k}', ''))`, cast: "text" };
export const SORT_KEYS = Object.keys(SORTS);
const CUSTOM_SORT = /^custom\.([A-Za-z0-9_-]{1,128})$/;
/** A sort key -> { expr, cast }: a column above, or "custom.<field id>" (the value as text, any case). */
export function sortOf(sort) {
  if (Object.hasOwn(SORTS, sort)) return SORTS[sort];
  const m = CUSTOM_SORT.exec(String(sort || ""));
  // The id is checked by the pattern above (letters, digits, _ and -), so it is safe as a SQL literal.
  return m ? { expr: `lower(coalesce(crm_jsonb_text(c.custom_fields -> '${m[1]}'), ''))`, cast: "text" } : null;
}

const likeEscape = (s) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** Small helper that numbers parameters. */
function params() {
  const values = [];
  return { values, add: (v) => { values.push(v); return `$${values.length}`; } };
}

/** The phone forms a typed number may be stored in: as typed, and without a leading 91 / 0 / 1. */
function phoneDigitForms(q) {
  const d = q.replace(/\D/g, "");
  const forms = new Set([d]);
  if (d.length > 10) forms.add(d.slice(-10));
  for (const p of ["91", "0", "1"]) if (d.startsWith(p) && d.length - p.length >= 3) forms.add(d.slice(p.length));
  return [...forms].filter((x) => x.length >= 3);
}

export const isPhoneLike = (q) => /^[\d\s()+.-]+$/.test(q) && q.replace(/\D/g, "").length >= 3;

/** The additional emails / phones text (migration 999zd; its partial index needs this exact condition). */
const ADDITIONAL_TEXT = "(cardinality(c.additional_emails) + cardinality(c.additional_phones) > 0 AND crm_additional_text(c.additional_emails, c.additional_phones) LIKE ";
const like = (param) => `(c.search_text LIKE ${param} OR ${ADDITIONAL_TEXT}${param}))`;

/**
 * SQL conditions for a search text (each word must appear in name / email / company / phone digits, or in the
 * contact's additional emails / phones).
 */
function searchConds(q, p) {
  const t = String(q || "").trim().toLowerCase().slice(0, 200);
  if (!t) return [];
  if (isPhoneLike(t)) {
    const ors = phoneDigitForms(t).map((d) => like(p.add(`%${likeEscape(d)}%`)));
    return ors.length ? [`(${ors.join(" OR ")})`] : [];
  }
  return t.split(/\s+/).slice(0, 6).map((w) => like(p.add(`%${likeEscape(w)}%`)));
}

/**
 * WHERE clause for a list / count / bulk selection.
 * filters: { q, status, source, tags (any of), tagsAll, assignedTo ("none" = unassigned), companyId, importList,
 *            hasEmail, hasPhone, createdAfter, createdBefore, ids, deleted (Recycle Bin),
 *            conditions (smart-list condition groups, lib/contactFilterSql.js),
 *            list ({ ids?, importList?, conditions? }: a saved smart list - its import / chosen contacts OR its conditions),
 *            filterCtx ({ tz, now, customFields }: loadFilterContext) }
 * onlyAssignedUid: "only assigned data" in force for this caller.
 */
export function whereFor(accountId, filters = {}, p = params(), { onlyAssignedUid = null } = {}) {
  // Duplicates removed by "Merge contacts" are not in the Recycle Bin (their history belongs to the contact kept).
  const conds = [`c.sub_account_id = ${p.add(accountId)}`, filters.deleted ? "c.deleted_at IS NOT NULL AND c.deleted_via IS DISTINCT FROM 'merge'" : "c.deleted_at IS NULL"];
  if (filters.status) conds.push(`c.status = ${p.add(String(filters.status))}`);
  if (filters.source) conds.push(`c.source = ${p.add(String(filters.source))}`);
  const anyTags = [].concat(filters.tags || []).map(tagKey).filter(Boolean);
  if (anyTags.length) conds.push(`c.tag_keys && ${p.add(anyTags)}::text[]`);
  const allTags = [].concat(filters.tagsAll || []).map(tagKey).filter(Boolean);
  if (allTags.length) conds.push(`c.tag_keys @> ${p.add(allTags)}::text[]`);
  if (filters.assignedTo === "none") conds.push("c.assigned_to IS NULL");
  else if (filters.assignedTo) conds.push(`c.assigned_to = ${p.add(String(filters.assignedTo))}`);
  if (filters.companyId) conds.push(`c.company_id = ${p.add(String(filters.companyId))}`);
  if (filters.importList) conds.push(`${p.add(String(filters.importList))} = ANY (c.import_lists)`);
  if (filters.hasEmail) conds.push("c.email IS NOT NULL");
  if (filters.hasPhone) conds.push("c.phone IS NOT NULL");
  if (filters.createdAfter) conds.push(`c.created_at >= ${p.add(filters.createdAfter)}::timestamptz`);
  if (filters.createdBefore) conds.push(`c.created_at < ${p.add(filters.createdBefore)}::timestamptz`);
  if (filters.deleteActionId) conds.push(`c.delete_action_id = ${p.add(String(filters.deleteActionId))}`);
  if (Array.isArray(filters.ids)) conds.push(`c.id = ANY (${p.add(filters.ids.map(String))}::text[])`);
  if (onlyAssignedUid) conds.push(`c.assigned_to = ${p.add(onlyAssignedUid)}`);
  const ctx = filters.filterCtx || {};
  if (filters.list) {
    const l = filters.list;
    const listConds = countConditions(l.conditions) > 0 ? filtersSql(l.conditions, p, ctx) : null;
    const members = [];
    if (Array.isArray(l.ids) && l.ids.length) members.push(`c.id = ANY (${p.add(l.ids.map(String))}::text[])`);
    if (l.importList) members.push(`${p.add(String(l.importList))} = ANY (c.import_lists)`);
    // A list made by an import holds those contacts plus anything its conditions match (smartListFilter.matchesSmartList).
    if (members.length) conds.push(`(${[...members, ...(listConds ? [listConds] : [])].join(" OR ")})`);
    else if (listConds) conds.push(listConds);
  }
  for (const set of [filters.conditions, filters.listConditions]) {
    const sql = set ? filtersSql(set, p, ctx) : null;
    if (sql) conds.push(sql);
  }
  conds.push(...searchConds(filters.q, p));
  return { sql: conds.join(" AND "), p };
}

/**
 * What the filter engine needs to know about a sub-account: its custom field types (by id, plus the name older values
 * may be kept under). -> { tz, now, customFields }
 */
export async function loadFilterContext(db, accountId, { tz = "UTC", now = new Date() } = {}) {
  const { rows } = await db.query(
    `SELECT id, name, field_type, data FROM custom_field_defs WHERE (sub_account_id = $1 OR sub_account_id IS NULL OR sub_account_id = '') LIMIT 2000`,
    [accountId],
  );
  const customFields = {};
  for (const r of rows) {
    const d = r.data || {};
    customFields[r.id] = { field_type: r.field_type || d.field_type || d.type || "text", options: Array.isArray(d.options) ? d.options : [], alt: d.field_name || r.name || null };
  }
  return { tz, now, customFields };
}

/** Does this filter set need loadFilterContext (custom fields, dates)? */
export const needsFilterContext = (filters = {}) => countConditions(filters.conditions) > 0 || countConditions(filters.listConditions) > 0 || countConditions(filters.list?.conditions) > 0;

/** One page. -> { rows, nextCursor, total? } */
export async function listContacts(db, accountId, { filters = {}, sort = "created_date", direction = "desc", limit = 50, cursor = null, withTotal = false, onlyAssignedUid = null, counter = countContacts } = {}) {
  const s = sortOf(sort);
  if (!s) throw new InputError(`Contacts cannot be sorted by ${String(sort).slice(0, 80)}.`);
  const dir = direction === "asc" ? "asc" : "desc";
  const size = Math.min(Math.max(Number(limit) || 50, 1), MAX_PAGE);
  const { sql: where, p } = whereFor(accountId, filters, params(), { onlyAssignedUid });
  let keyset = "";
  const after = decodeCursor(cursor, sort, dir);
  if (after?.error) throw new InputError(after.error);
  if (after) keyset = ` AND (${s.expr}, c.id) ${dir === "desc" ? "<" : ">"} (${p.add(after.value)}::${s.cast}, ${p.add(after.id)})`;
  const order = `${s.expr} ${dir.toUpperCase()}, c.id ${dir.toUpperCase()}`;
  const { rows } = await db.query(`SELECT c.*, ${s.expr} AS sort_value FROM contacts c WHERE ${where}${keyset} ORDER BY ${order} LIMIT ${size + 1}`, p.values);
  const page = rows.slice(0, size);
  const last = page[page.length - 1];
  const sv = (v) => (v instanceof Date ? v.toISOString() : v);
  const out = { rows: page, nextCursor: rows.length > size && last ? encodeCursor(sort, dir, sv(last.sort_value), last.id) : null };
  if (withTotal) out.total = await counter(db, accountId, filters, { onlyAssignedUid }); // counter: the API's 30 s cache (contactCountCache.js)
  return out;
}

/**
 * Rows (or only ids) of a filtered list in list order, `offset` / `limit` (select all, export, contactsQuery pages).
 * Ids are one narrow index-ordered read; at most 300,000 per call.
 */
export async function queryContacts(db, accountId, { filters = {}, sort = "created_date", direction = "desc", offset = 0, limit = 1000, idsOnly = false, onlyAssignedUid = null } = {}) {
  const s = sortOf(sort) || SORTS.created_date;
  const dir = direction === "asc" ? "ASC" : "DESC";
  const { sql: where, p } = whereFor(accountId, filters, params(), { onlyAssignedUid });
  const lim = Math.min(Math.max(Math.floor(Number(limit)) || 1, 1), 300000);
  const off = Math.max(Math.floor(Number(offset)) || 0, 0);
  const { rows } = await db.query(
    `SELECT ${idsOnly ? "c.id" : "c.*"} FROM contacts c WHERE ${where} ORDER BY ${s.expr} ${dir}, c.id ${dir} LIMIT ${lim} OFFSET ${off}`,
    p.values,
  );
  return rows;
}

/** Tag and source counts of a sub-account (filter drawer suggestions): [{ name, count }] by count. */
export async function contactFacets(db, accountId, { onlyAssignedUid = null } = {}) {
  const only = onlyAssignedUid ? " AND c.assigned_to = $2" : "";
  const args = onlyAssignedUid ? [accountId, onlyAssignedUid] : [accountId];
  const [tags, sources] = await Promise.all([
    db.query(`SELECT min(t) AS name, count(*)::int AS count FROM contacts c, unnest(c.tags) AS t
               WHERE c.sub_account_id = $1 AND c.deleted_at IS NULL${only} GROUP BY crm_tag_key(t) ORDER BY count(*) DESC, 1 LIMIT 1000`, args),
    db.query(`SELECT min(c.source) AS name, count(*)::int AS count FROM contacts c
               WHERE c.sub_account_id = $1 AND c.deleted_at IS NULL AND btrim(coalesce(c.source, '')) <> ''${only} GROUP BY lower(btrim(c.source)) ORDER BY count(*) DESC, 1 LIMIT 200`, args),
  ]);
  return { tags: tags.rows, sources: sources.rows };
}

export async function countContacts(db, accountId, filters = {}, { onlyAssignedUid = null } = {}) {
  const { sql, p } = whereFor(accountId, filters, params(), { onlyAssignedUid });
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM contacts c WHERE ${sql}`, p.values);
  return rows[0].n;
}

/** Best matches for a picker / the top-bar search: prefix of first / last name, email or company first. */
export async function searchContacts(db, accountId, q, { limit = 20, onlyAssignedUid = null } = {}) {
  const t = String(q || "").trim().toLowerCase();
  if (!t) return [];
  const size = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const { sql, p } = whereFor(accountId, { q: t }, params(), { onlyAssignedUid });
  const pre = p.add(`${likeEscape(t)}%`);
  const whole = p.add(t);
  const { rows } = await db.query(
    `SELECT c.* FROM contacts c WHERE ${sql}
      ORDER BY (lower(coalesce(c.first_name, '')) LIKE ${pre} OR lower(coalesce(c.last_name, '')) LIKE ${pre}
                OR c.email_key LIKE ${pre} OR lower(coalesce(c.company_name, '')) LIKE ${pre}) DESC,
               similarity(c.search_text, ${whole}) DESC, c.created_at DESC, c.id
      LIMIT ${size}`,
    p.values,
  );
  return rows;
}

export async function getContact(db, accountId, id, { includeDeleted = false } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2${includeDeleted ? "" : " AND deleted_at IS NULL"}`,
    [accountId, id],
  );
  return rows[0] || null;
}

/** Adds tags the sub-account's tag list does not have yet (Settings > Tags), first spelling kept. */
export async function rememberTags(db, accountId, tags) {
  const names = cleanTags(tags);
  if (!names.length) return;
  await db.query(
    `INSERT INTO account_tags (sub_account_id, tag_key, name)
     SELECT $1, crm_tag_key(t), t FROM unnest($2::text[]) AS t
     ON CONFLICT (sub_account_id, tag_key) DO NOTHING`,
    [accountId, names],
  );
}

const ADDRESS_COL = "address";

/** The sub-account's own country / time zone (lib/contactLocation.js subAccountLocation), for filling contact blanks. */
export async function loadSubAccountLocation(db, accountId) {
  const { rows } = await db.query("SELECT id, timezone, country, data, settings FROM sub_accounts WHERE id = $1", [accountId]);
  return subAccountLocation(rows[0] || null);
}

/**
 * A new contact's blank country / time zone get the effective values (lib/contactLocation.js: its state / phone, else
 * the sub-account's), so they are real data and never the viewer's locale. `location`: subAccountLocation, when the
 * caller already has it (imports: once per chunk).
 */
export async function withLocation(db, accountId, address, phone, location = null) {
  const loc = location || await loadSubAccountLocation(db, accountId);
  const fill = locationFill({ ...address, phone }, loc);
  const out = { ...address };
  if (fill.country) out.country = fill.country;
  if (fill.timezone) out.timezone = fill.timezone;
  return out;
}

/** The calling code a phone written without "+" is read with in this sub-account (lib/phoneDefault.js). */
export async function subAccountDialCodeFor(db, accountId) {
  return (await loadSubAccountLocation(db, accountId)).dialCode || "1";
}

const needsDefault = (v) => typeof v === "string" && v.trim() !== "" && !v.trim().startsWith("+");

/** Do these columns hold a phone written without "+" (phone / additional_phones)? */
export const hasPhoneWithoutCode = (columns = {}) => needsDefault(columns.phone) || (Array.isArray(columns.additional_phones) && columns.additional_phones.some(needsDefault));

/**
 * phone / additional_phones written without "+" -> E.164 with the sub-account's calling code `dial` (owner: "if a
 * contact doesn't have the + in the front then it will use the sub account location"). "+..." values are never
 * changed; a value that can't be read stays as written.
 */
export function withPhoneDefault(columns, dial) {
  if (!hasPhoneWithoutCode(columns)) return columns;
  const fix = (v) => (needsDefault(v) ? normalizePhoneWithDefault(v, dial) || v : v);
  const out = { ...columns };
  if (needsDefault(out.phone)) out.phone = fix(out.phone);
  if (Array.isArray(out.additional_phones)) out.additional_phones = out.additional_phones.map(fix);
  return out;
}

export async function insertContact(db, { accountId, agencyId, actorUid, source = "web", input, id = null, createdAt = null, location = null }) {
  const { extra, merges } = input;
  const loc = location || await loadSubAccountLocation(db, accountId);
  const address = await withLocation(db, accountId, input.address || {}, input.columns.phone, loc);
  const columns = hasPhoneWithoutCode(input.columns)
    ? withPhoneDefault(input.columns, loc.dialCode || (location ? await subAccountDialCodeFor(db, accountId) : "1"))
    : input.columns;
  const cols = { ...columns };
  if (merges.custom_fields) cols.custom_fields = { ...(cols.custom_fields || {}), ...merges.custom_fields };
  if (merges.dnd_settings) cols.dnd_settings = { ...(cols.dnd_settings || {}), ...merges.dnd_settings };
  const names = ["id", "sub_account_id", "agency_id", "created_by", "updated_by", "updated_by_source", ADDRESS_COL, "extra"];
  const values = [id || newId(), accountId, agencyId || null, actorUid, actorUid, source, address, extra];
  // A date carried by the record itself (an imported file's "Created" column); the server's clock otherwise.
  if (createdAt && !Number.isNaN(Date.parse(createdAt))) {
    names.push("created_at");
    values.push(new Date(createdAt).toISOString());
  }
  for (const [k, v] of Object.entries(cols)) {
    names.push(k);
    values.push(v);
  }
  const ph = values.map((_, i) => `$${i + 1}`);
  const { rows } = await db.query(`INSERT INTO contacts (${names.join(", ")}) VALUES (${ph.join(", ")}) RETURNING *`, values);
  if (cols.tags?.length) await rememberTags(db, accountId, cols.tags);
  return rows[0];
}

/** Patch: only the given fields change; maps merge. `expectedVersion` -> null when someone else saved first. */
export async function updateContact(db, { accountId, id, actorUid, source = "web", input, expectedVersion = null }) {
  const { address, extra, merges } = input;
  const columns = hasPhoneWithoutCode(input.columns) ? withPhoneDefault(input.columns, await subAccountDialCodeFor(db, accountId)) : input.columns;
  const p = params();
  const sets = [];
  for (const [k, v] of Object.entries(columns)) sets.push(`${k} = ${p.add(v)}`);
  if (Object.keys(address).length) sets.push(`address = address || ${p.add(address)}::jsonb`);
  if (Object.keys(extra).length) sets.push(`extra = extra || ${p.add(extra)}::jsonb`);
  for (const [m, v] of Object.entries(merges)) sets.push(`${m} = ${m} || ${p.add(v)}::jsonb`);
  if (!sets.length) return getContact(db, accountId, id);
  sets.push("updated_at = now()", "version = version + 1", `updated_by = ${p.add(actorUid)}`, `updated_by_source = ${p.add(source)}`);
  let where = `sub_account_id = ${p.add(accountId)} AND id = ${p.add(id)} AND deleted_at IS NULL`;
  if (expectedVersion !== null) where += ` AND version = ${p.add(Number(expectedVersion))}`;
  const { rows } = await db.query(`UPDATE contacts SET ${sets.join(", ")} WHERE ${where} RETURNING *`, p.values);
  if (rows[0] && columns.tags?.length) await rememberTags(db, accountId, columns.tags);
  return rows[0] || null;
}

/** Soft delete (Recycle Bin). */
export async function softDeleteContacts(db, accountId, ids, { actorUid, via = "manual", actionId = null }) {
  const { rows } = await db.query(
    `UPDATE contacts SET deleted_at = now(), deleted_by = $3, deleted_via = $4, delete_action_id = $5, updated_at = now(), version = version + 1
      WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NULL RETURNING id`,
    [accountId, ids, actorUid, via, actionId],
  );
  return rows.map((r) => r.id);
}

export async function restoreContacts(db, accountId, ids) {
  const { rows } = await db.query(
    `UPDATE contacts SET deleted_at = NULL, deleted_by = NULL, deleted_via = NULL, delete_action_id = NULL, updated_at = now(), version = version + 1
      WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NOT NULL RETURNING id`,
    [accountId, ids],
  );
  return rows.map((r) => r.id);
}

/** "Delete forever": only contacts already in the Recycle Bin. */
export async function purgeContacts(db, accountId, ids) {
  const { rows } = await db.query(
    "DELETE FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NOT NULL RETURNING id",
    [accountId, ids],
  );
  return rows.map((r) => r.id);
}

/**
 * Adds / removes tags on a selection, `chunk` contacts per statement (each statement its own short transaction via
 * `runChunk`), walking ids in order so a selection of 160,000 contacts never holds one long lock.
 * selection: { ids } or { filters }. -> { matched, changed }
 */
export async function bulkTags(runChunk, db, accountId, { op, tags, selection, onlyAssignedUid = null, actorUid, chunk = 2000 }) {
  const names = cleanTags(tags);
  const keys = names.map(tagKey);
  if (!names.length) throw new InputError("Choose at least one tag.");
  if (op !== "add" && op !== "remove") throw new InputError('op must be "add" or "remove".');
  const filters = selection.ids ? { ids: selection.ids } : { ...(selection.filters || {}) };
  let after = "";
  let matched = 0;
  let changed = 0;
  for (;;) {
    const { sql, p } = whereFor(accountId, filters, params(), { onlyAssignedUid });
    const { rows } = await db.query(`SELECT c.id FROM contacts c WHERE ${sql} AND c.id > ${p.add(after)} ORDER BY c.id LIMIT ${chunk}`, p.values);
    if (!rows.length) break;
    const ids = rows.map((r) => r.id);
    matched += ids.length;
    after = ids[ids.length - 1];
    changed += await runChunk(async (tx) => {
      const sql = op === "add"
        ? `UPDATE contacts c SET tags = c.tags || ARRAY(SELECT t FROM unnest($3::text[]) AS t WHERE NOT (crm_tag_key(t) = ANY (c.tag_keys))),
                  updated_at = now(), version = version + 1, updated_by = $5, updated_by_source = 'bulk'
            WHERE c.sub_account_id = $1 AND c.id = ANY ($2::text[]) AND c.deleted_at IS NULL AND NOT (c.tag_keys @> $4::text[])`
        : `UPDATE contacts c SET tags = ARRAY(SELECT t FROM unnest(c.tags) WITH ORDINALITY AS u(t, n) WHERE NOT (crm_tag_key(t) = ANY ($3::text[])) ORDER BY n),
                  updated_at = now(), version = version + 1, updated_by = $4, updated_by_source = 'bulk'
            WHERE c.sub_account_id = $1 AND c.id = ANY ($2::text[]) AND c.deleted_at IS NULL AND c.tag_keys && $3::text[]`;
      const r = await tx.query(sql, op === "add" ? [accountId, ids, names, keys, actorUid] : [accountId, ids, keys, actorUid]);
      if (op === "add") await rememberTags(tx, accountId, names);
      return r.rowCount;
    });
    if (rows.length < chunk) break;
  }
  return { matched, changed };
}
