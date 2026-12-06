/**
 * Cross-tenant test data (server/test/cross-tenant.test.js, server/test/rls.test.js).
 *
 * seedTenantRows(pool, tenant) puts ONE row into EVERY table that has a sub_account_id or agency_id column, for that
 * tenant, without knowing the tables: the schema is read from information_schema and each row is built from the column
 * types (NOT NULL columns get a value of their type, CHECK constraints with a list of allowed values get the first
 * one, foreign keys are retried in later rounds once their parent row exists). Every row of a tenant has the SAME id
 * (tenant.id) and every text column that looks like a reference (…_id, …_uid, …_key, key, uid) holds that id too, so
 * a URL like /accounts/S1/deals/<B's id> points at a real row of tenant B whatever the table behind the route is.
 * Every other text column holds the tenant's marker (tenant.marker): if that string shows up in a response to another
 * tenant, data leaked.
 *
 * snapshot(pool, tables, tenant) -> a digest of every row of the tenant (to prove a whole run changed nothing of it).
 * installWatch / readWatch: per-request write log (see installWatch).
 */

/** Tables seeded through the tenancy helpers (their rows ARE the tenants) or with no tenant meaning. */
const SKIP = new Set(["agencies", "sub_accounts", "users", "schema_migrations", "user_subaccount_access"]);
const REF = /(^|_)(id|uid|key|ids|uids|keys)$/;

export async function tenantTables(pool) {
  const { rows } = await pool.query(`
    SELECT c.table_name, c.column_name, c.data_type, c.udt_name, c.is_nullable = 'YES' AS nullable,
           c.column_default IS NOT NULL OR c.is_identity = 'YES' OR c.is_generated = 'ALWAYS' AS has_default,
           c.is_generated = 'ALWAYS' AS generated, c.ordinal_position
      FROM information_schema.columns c
      JOIN information_schema.tables t USING (table_schema, table_name)
     WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
     ORDER BY c.table_name, c.ordinal_position`);
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.table_name)) by.set(r.table_name, []);
    by.get(r.table_name).push(r);
  }
  const out = [];
  for (const [table, cols] of by) {
    if (SKIP.has(table)) continue;
    const names = cols.map((c) => c.column_name);
    if (!names.includes("sub_account_id") && !names.includes("agency_id")) continue;
    out.push({ table, cols, scope: names.includes("sub_account_id") ? "sub_account_id" : "agency_id" });
  }
  return out;
}

/** CHECK constraints of a table -> { column: first allowed value } for the `col = ANY (ARRAY[...])` / `IN (...)` kind. */
async function allowedValues(pool, table) {
  const { rows } = await pool.query(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'c'`,
    [`public.${table}`],
  );
  const out = {};
  for (const { def } of rows) {
    const m = /\(+\s*"?(\w+)"?\s*(?:\)::text)?\s*=\s*ANY\s*\(\s*\(?ARRAY\[\s*'([^']*)'/i.exec(def) || /\(+\s*"?(\w+)"?\s+IN\s+\(\s*'([^']*)'/i.exec(def);
    if (m && out[m[1]] === undefined) out[m[1]] = m[2];
  }
  return out;
}

function valueFor(col, tenant, allowed) {
  const n = col.column_name;
  if (n === "sub_account_id") return tenant.sub;
  if (n === "agency_id") return tenant.agency;
  if (n === "id") return col.udt_name === "text" ? tenant.id : undefined;
  if (allowed[n] !== undefined) return allowed[n];
  switch (col.udt_name) {
    case "text": case "varchar": case "citext": case "bpchar":
      // sealed secrets (lib/secretBox): CHECK (... LIKE 'v1.%') on email_sender_settings, lead_ads_pages, ...
      if (/_enc$/.test(n)) return `v1.${tenant.marker}`;
      if (/email/.test(n)) return `${tenant.marker.toLowerCase()}@example.test`;
      if (/phone|number|digits|_to$|_from$|^to$|^from$/.test(n)) return "+15550001111";
      return REF.test(n) ? tenant.id : tenant.marker;
    case "_text": case "_varchar": case "_citext":
      return REF.test(n) ? [tenant.id] : [tenant.marker];
    case "jsonb": case "json":
      return col.nullable && !col.has_default ? null : JSON.stringify({ note: tenant.marker });
    case "bool": return false;
    case "int2": case "int4": case "int8": case "numeric": case "float4": case "float8": return 0;
    case "timestamptz": case "timestamp": case "date": return new Date().toISOString();
    case "uuid": return undefined; // gen_random_uuid() default, or left null
    case "inet": return "127.0.0.1";
    case "bytea": return Buffer.from("x");
    case "interval": return "1 minute";
    default: return undefined;
  }
}

/**
 * tenant = { sub, agency, id, marker }. Inserts one row per tenant table. -> { seeded: [table], failed: { table: reason } }
 * Tables whose row cannot be built generically end up in `failed` (the test prints them; most are join tables whose key
 * is not text).
 */
/** Tables keyed by the sub-account itself (their id must equal sub_account_id). */
const ID_IS_SUB_ACCOUNT = new Set(["calendar_preferences"]);

export async function seedTenantRows(pool, tenant) {
  const tables = await tenantTables(pool);
  const plans = [];
  for (const t of tables) {
    const allowed = await allowedValues(pool, t.table);
    const row = {};
    for (const c of t.cols) {
      if (c.generated) continue;
      const v = valueFor(c, tenant, allowed);
      // Only NOT NULL columns without a default must be filled; nullable ones get the marker / the id when they are text
      // (so leaks show) and are left out otherwise.
      if (v === undefined) continue;
      if (c.nullable || c.has_default) {
        if (!["text", "varchar", "citext", "_text", "jsonb"].includes(c.udt_name) && c.column_name !== "sub_account_id" && c.column_name !== "agency_id") continue;
      }
      row[c.column_name] = v;
    }
    // calendar_preferences: one row per sub-account, CHECK (id = sub_account_id)
    if (ID_IS_SUB_ACCOUNT.has(t.table) && row.id !== undefined) row.id = tenant.sub;
    plans.push({ ...t, row });
  }
  const seeded = [];
  const failed = {};
  let pending = plans;
  for (let round = 0; round < 6 && pending.length; round++) {
    const next = [];
    for (const p of pending) {
      const err = await insertWithFixes(pool, p);
      if (!err) { seeded.push(p.table); delete failed[p.table]; } else { failed[p.table] = err; next.push(p); }
    }
    if (next.length === pending.length) break;
    pending = next;
  }
  return { seeded, failed };
}

/** Tries the insert; on a foreign key / check / format error drops (nullable) or adjusts the column and tries again. */
async function insertWithFixes(pool, p) {
  const row = { ...p.row };
  for (let i = 0; i < 12; i++) {
    const cols = Object.keys(row);
    const sql = `INSERT INTO ${p.table} (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${cols.map((_, k) => `$${k + 1}`).join(", ")}) ON CONFLICT DO NOTHING`;
    try {
      await pool.query(sql, cols.map((c) => row[c]));
      p.row = row;
      return null;
    } catch (e) {
      const col = e.column || columnOf(e, p) || null;
      const meta = col && p.cols.find((c) => c.column_name === col);
      if (e.code === "23503") {
        // a parent row that does not exist (yet): a nullable reference is left out; a required one waits for a later round
        const fkCols = await fkColumns(pool, p.table, e.constraint);
        const nullable = fkCols.filter((c) => p.cols.find((x) => x.column_name === c)?.nullable && c !== "sub_account_id" && c !== "agency_id");
        if (nullable.length) { for (const c of nullable) delete row[c]; continue; }
        return `foreign key ${e.constraint}`;
      }
      if (meta && meta.nullable && row[col] !== undefined) { delete row[col]; continue; }
      if (meta && e.code === "23514") { row[col] = typeof row[col] === "number" ? 1 : `${row[col]}`.slice(0, 1); continue; }
      if (meta && (e.code === "22P02" || e.code === "22007" || e.code === "42804")) { row[col] = meta.udt_name.startsWith("_") ? [] : 0; continue; }
      if (e.code === "23502" && col && meta) { const v = valueFor({ ...meta, nullable: false, has_default: false }, { sub: row.sub_account_id, agency: row.agency_id, id: "x", marker: "x" }, {}); if (v !== undefined && row[col] === undefined) { row[col] = v; continue; } }
      return `${e.code} ${e.message}`.slice(0, 200);
    }
  }
  return "gave up";
}

function columnOf(e, p) {
  const m = /column "(\w+)"/.exec(e.message || "") || /constraint "\w*?_(\w+)_check"/.exec(e.message || "");
  if (!m) return null;
  return p.cols.find((c) => c.column_name === m[1]) ? m[1] : null;
}

async function fkColumns(pool, table, constraint) {
  const { rows } = await pool.query(
    `SELECT a.attname FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
      WHERE k.conrelid = $1::regclass AND k.conname = $2`,
    [`public.${table}`, constraint],
  );
  return rows.map((r) => r.attname);
}

/** A digest per table of the tenant's rows (sub_account_id / agency_id = the tenant's). */
export async function snapshot(pool, tables, tenant) {
  const parts = tables.map((t, i) => `SELECT ${i} AS i, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t.table} x WHERE x.${t.scope} = $${t.scope === "sub_account_id" ? 1 : 2}`);
  const { rows } = await pool.query(parts.join(" UNION ALL "), [tenant.sub, tenant.agency]);
  const out = {};
  for (const r of rows) out[tables[r.i].table] = r.h;
  for (const extra of ["sub_accounts", "agencies", "users"]) {
    const where = extra === "sub_accounts" ? "id = $1" : "agency_id = $1";
    const { rows: [h] } = await pool.query(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${extra} x WHERE ${extra === "agencies" ? "id = $1" : where}`, [extra === "sub_accounts" ? tenant.sub : tenant.agency]);
    out[extra] = h.h;
  }
  return out;
}

export const changedTables = (before, after) => Object.keys(after).filter((k) => before[k] !== after[k]);

/**
 * Write watch: a trigger on EVERY table logs each row written (insert / update / delete) that belongs to the victim
 * tenant (sub_account_id / agency_id / its own sub_accounts / agencies row), and each row of anyone else that mentions
 * the victim's record id (a link to another tenant's record). readWatch() returns and clears the log.
 */
export async function installWatch(pool, victim) {
  const lit = (v) => `'${String(v).replace(/'/g, "''")}'`;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS xt_watch_log (tbl text, op text, kind text, row_text text);
    CREATE OR REPLACE FUNCTION xt_watch() RETURNS trigger LANGUAGE plpgsql AS $f$
    DECLARE r jsonb; t text; kind text;
    BEGIN
      FOR r IN SELECT x FROM (VALUES (CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END), (CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END)) v(x) WHERE x IS NOT NULL LOOP
        t := r::text;
        kind := CASE
          WHEN r->>'sub_account_id' = ${lit(victim.sub)} OR r->>'agency_id' = ${lit(victim.agency)}
            OR (TG_TABLE_NAME = 'sub_accounts' AND r->>'id' = ${lit(victim.sub)}) OR (TG_TABLE_NAME = 'agencies' AND r->>'id' = ${lit(victim.agency)}) THEN 'victim'
          -- a top-level column holding the victim's record id (or a list with it): a link to another tenant's record.
          -- Free-form documents (jsonb copies of a request) and the outbox (copies of rows) are not links.
          WHEN TG_TABLE_NAME NOT IN ('outbox', 'outbox_deliveries') AND EXISTS (SELECT 1 FROM jsonb_each(r) e WHERE e.key <> 'id'
            AND (e.value = to_jsonb(${lit(victim.id)}::text) OR (jsonb_typeof(e.value) = 'array' AND e.value @> jsonb_build_array(${lit(victim.id)}::text)))) THEN 'ref'
        END;
        IF kind IS NOT NULL THEN INSERT INTO xt_watch_log VALUES (TG_TABLE_NAME, TG_OP, kind, left(t, 400)); END IF;
      END LOOP;
      RETURN NULL;
    END $f$;`);
  const { rows } = await pool.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name NOT IN ('xt_watch_log', 'schema_migrations')`);
  for (const { table_name: t } of rows) await pool.query(`CREATE TRIGGER xt_watch AFTER INSERT OR UPDATE OR DELETE ON "${t}" FOR EACH ROW EXECUTE FUNCTION xt_watch()`);
}

export async function readWatch(pool) {
  const { rows } = await pool.query("DELETE FROM xt_watch_log RETURNING tbl, op, kind, row_text");
  return rows;
}
