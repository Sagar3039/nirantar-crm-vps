/**
 * Contact queries. Everything is scoped by sub_account_id first (every index starts with it), lists use keyset
 * cursors (no OFFSET: page 4,000 of 160,000 contacts is as fast as page 1), search uses the pg_trgm index on
 * search_text. `db` is a pg Pool or a client inside withTx.
 */
import { decodeCursor, encodeCursor } from "../lib/cursor.js";
import { newId } from "../lib/ids.js";
import { tagKey, cleanTags } from "../lib/tags.js";
import { InputError } from "../lib/contactModel.js";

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
  deleted_at: { expr: "c.deleted_at", cast: "timestamptz" },
};
export const SORT_KEYS = Object.keys(SORTS);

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

/** SQL conditions for a search text (each word must appear in name / email / company / phone digits). */
function searchConds(q, p) {
  const t = String(q || "").trim().toLowerCase().slice(0, 200);
  if (!t) return [];
  if (isPhoneLike(t)) {
    const ors = phoneDigitForms(t).map((d) => `c.search_text LIKE ${p.add(`%${likeEscape(d)}%`)}`);
    return ors.length ? [`(${ors.join(" OR ")})`] : [];
  }
  return t.split(/\s+/).slice(0, 6).map((w) => `c.search_text LIKE ${p.add(`%${likeEscape(w)}%`)}`);
}

/**
 * WHERE clause for a list / count / bulk selection.
 * filters: { q, status, source, tags (any of), tagsAll, assignedTo ("none" = unassigned), companyId, importList,
 *            hasEmail, hasPhone, createdAfter, createdBefore, ids, deleted (Recycle Bin) }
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
  conds.push(...searchConds(filters.q, p));
  return { sql: conds.join(" AND "), p };
}

/** One page. -> { rows, nextCursor, total? } */
export async function listContacts(db, accountId, { filters = {}, sort = "created_date", direction = "desc", limit = 50, cursor = null, withTotal = false, onlyAssignedUid = null } = {}) {
  const s = SORTS[sort];
  if (!s) throw new InputError(`Contacts cannot be sorted by ${sort}.`);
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
  if (withTotal) out.total = await countContacts(db, accountId, filters, { onlyAssignedUid });
  return out;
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

export async function insertContact(db, { accountId, agencyId, actorUid, source = "web", input, id = null, createdAt = null }) {
  const { columns, address, extra, merges } = input;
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
  const { columns, address, extra, merges } = input;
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
