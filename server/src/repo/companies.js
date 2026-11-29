/** Company queries (same rules as contacts: scoped by sub-account, keyset cursors, soft delete). */
import { decodeCursor, encodeCursor } from "../lib/cursor.js";
import { newId } from "../lib/ids.js";
import { InputError } from "../lib/contactModel.js";

const SORTS = {
  created_date: { expr: "co.created_at", cast: "timestamptz" },
  name: { expr: "co.name_key", cast: "text" },
};
const MAX_PAGE = 200;
const likeEscape = (s) => s.replace(/[\\%_]/g, (m) => `\\${m}`);
const COUNT = "(SELECT count(*) FROM contacts x WHERE x.sub_account_id = co.sub_account_id AND x.company_id = co.id AND x.deleted_at IS NULL) AS contact_count";

export async function listCompanies(db, accountId, { q = "", sort = "name", direction = "asc", limit = 50, cursor = null, withTotal = false } = {}) {
  const s = SORTS[sort];
  if (!s) throw new InputError(`Companies cannot be sorted by ${sort}.`);
  const dir = direction === "desc" ? "desc" : "asc";
  const size = Math.min(Math.max(Number(limit) || 50, 1), MAX_PAGE);
  const values = [accountId];
  const add = (v) => { values.push(v); return `$${values.length}`; };
  let where = "co.sub_account_id = $1 AND co.deleted_at IS NULL";
  const t = String(q || "").trim().toLowerCase();
  if (t) where += ` AND co.name_key LIKE ${add(`%${likeEscape(t)}%`)}`;
  const base = where;
  const baseValues = [...values];
  const after = decodeCursor(cursor, sort, dir);
  if (after?.error) throw new InputError(after.error);
  if (after) where += ` AND (${s.expr}, co.id) ${dir === "desc" ? "<" : ">"} (${add(after.value)}::${s.cast}, ${add(after.id)})`;
  const { rows } = await db.query(
    `SELECT co.*, ${s.expr} AS sort_value, ${COUNT} FROM companies co WHERE ${where} ORDER BY ${s.expr} ${dir}, co.id ${dir} LIMIT ${size + 1}`,
    values,
  );
  const page = rows.slice(0, size);
  const last = page[page.length - 1];
  const sv = (v) => (v instanceof Date ? v.toISOString() : v);
  const out = { rows: page, nextCursor: rows.length > size && last ? encodeCursor(sort, dir, sv(last.sort_value), last.id) : null };
  if (withTotal) out.total = (await db.query(`SELECT count(*)::int AS n FROM companies co WHERE ${base}`, baseValues)).rows[0].n;
  return out;
}

export async function getCompany(db, accountId, id) {
  const { rows } = await db.query(`SELECT co.*, ${COUNT} FROM companies co WHERE co.sub_account_id = $1 AND co.id = $2 AND co.deleted_at IS NULL`, [accountId, id]);
  return rows[0] || null;
}

export async function insertCompany(db, { accountId, agencyId, actorUid, input }) {
  const { columns, address, extra } = input;
  if (!columns.name) throw new InputError("The company needs a name.");
  const names = ["id", "sub_account_id", "agency_id", "created_by", "updated_by", "address", "extra"];
  const values = [newId(), accountId, agencyId || null, actorUid, actorUid, address, extra];
  for (const [k, v] of Object.entries(columns)) {
    names.push(k);
    values.push(v);
  }
  const { rows } = await db.query(`INSERT INTO companies (${names.join(", ")}) VALUES (${values.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING *`, values);
  return { ...rows[0], contact_count: 0 };
}

export async function updateCompany(db, { accountId, id, actorUid, input, expectedVersion = null }) {
  const { columns, address, extra } = input;
  if ("name" in columns && !columns.name) throw new InputError("The company needs a name.");
  const values = [];
  const add = (v) => { values.push(v); return `$${values.length}`; };
  const sets = Object.entries(columns).map(([k, v]) => `${k} = ${add(v)}`);
  if (Object.keys(address).length) sets.push(`address = address || ${add(address)}::jsonb`);
  if (Object.keys(extra).length) sets.push(`extra = extra || ${add(extra)}::jsonb`);
  if (!sets.length) return getCompany(db, accountId, id);
  sets.push("updated_at = now()", "version = version + 1", `updated_by = ${add(actorUid)}`);
  let where = `sub_account_id = ${add(accountId)} AND id = ${add(id)} AND deleted_at IS NULL`;
  if (expectedVersion !== null) where += ` AND version = ${add(Number(expectedVersion))}`;
  const { rows } = await db.query(`UPDATE companies SET ${sets.join(", ")} WHERE ${where} RETURNING id`, values);
  if (!rows[0]) return null;
  // Linked contacts show the company's name ("company" on the contact): keep it in step with a rename.
  if (columns.name) {
    await db.query(
      "UPDATE contacts SET company_name = $3, updated_at = now(), version = version + 1 WHERE sub_account_id = $1 AND company_id = $2 AND company_name IS DISTINCT FROM $3",
      [accountId, id, columns.name],
    );
  }
  return getCompany(db, accountId, id);
}

/** Soft delete; its contacts stay, unlinked (they keep the company name as text). */
export async function deleteCompany(db, accountId, id, actorUid) {
  const { rows } = await db.query(
    "UPDATE companies SET deleted_at = now(), deleted_by = $3, updated_at = now(), version = version + 1 WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING id",
    [accountId, id, actorUid],
  );
  if (!rows[0]) return false;
  await db.query("UPDATE contacts SET company_id = NULL, updated_at = now(), version = version + 1 WHERE sub_account_id = $1 AND company_id = $2", [accountId, id]);
  return true;
}

/** Links contacts (of the same sub-account) to the company. -> ids linked */
export async function linkContacts(db, accountId, company, contactIds, actorUid) {
  const { rows } = await db.query(
    `UPDATE contacts SET company_id = $3, company_name = $4, updated_at = now(), version = version + 1, updated_by = $5
      WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NULL AND company_id IS DISTINCT FROM $3 RETURNING id`,
    [accountId, contactIds, company.id, company.name, actorUid],
  );
  return rows.map((r) => r.id);
}

export async function unlinkContacts(db, accountId, companyId, contactIds, actorUid) {
  const { rows } = await db.query(
    `UPDATE contacts SET company_id = NULL, updated_at = now(), version = version + 1, updated_by = $4
      WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND company_id = $3 RETURNING id`,
    [accountId, contactIds, companyId, actorUid],
  );
  return rows.map((r) => r.id);
}
