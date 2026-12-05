/**
 * Row-level security switch (phase 1, docs/vps/DB_SAFETY.md "Row-level security"). The policies come with the
 * migrations (migrations/999zy_rls_phase1.sql); this turns them on / off. Run with the OWNER role (it is DDL):
 *
 *   docker compose -p nirantar run --rm migrate node src/db/rls.js status
 *   docker compose -p nirantar run --rm migrate node src/db/rls.js enable     # policies in force for nirantar_api
 *   docker compose -p nirantar run --rm migrate node src/db/rls.js disable    # back to off (the default)
 *   ... rls.js strict on|off   requests / jobs that set neither app.sub_account_id nor app.rls_system see no rows
 *
 * The API sets app.sub_account_id in every transaction of a request that passed guard() when RLS_SESSION=on
 * (src/db/tx.js); that part is harmless while the tables have RLS off.
 */
import { pathToFileURL } from "node:url";
import pg from "pg";

export const RLS_TABLES = ["contacts", "conversations", "activities", "deals"];

export async function rlsStatus(db) {
  const { rows } = await db.query(
    `SELECT c.relname AS table, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
            EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'crm_tenant_isolation') AS policy
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY ($1::text[]) ORDER BY c.relname`,
    [RLS_TABLES],
  );
  const { rows: [s] } = await db.query("SELECT coalesce(current_setting('crm.rls_strict', true), '') AS strict");
  return { tables: rows, strict: s.strict === "on" };
}

export async function setRls(db, on) {
  for (const t of RLS_TABLES) await db.query(`ALTER TABLE ${t} ${on ? "ENABLE" : "DISABLE"} ROW LEVEL SECURITY`);
  return rlsStatus(db);
}

/** Strict mode for the whole database (new sessions): unset app.sub_account_id = no rows. */
export async function setRlsStrict(db, on) {
  const { rows: [d] } = await db.query("SELECT current_database() AS name");
  await db.query(`ALTER DATABASE "${d.name.replace(/"/g, '""')}" ${on ? "SET crm.rls_strict = 'on'" : "RESET crm.rls_strict"}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const [cmd, arg] = process.argv.slice(2);
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const run = async () => {
    if (cmd === "enable") return setRls(pool, true);
    if (cmd === "disable") return setRls(pool, false);
    if (cmd === "strict") { await setRlsStrict(pool, arg === "on"); return rlsStatus(pool); }
    if (cmd === "status" || !cmd) return rlsStatus(pool);
    throw new Error("usage: node src/db/rls.js status | enable | disable | strict on|off");
  };
  run().then((r) => console.log(JSON.stringify(r, null, 2))).catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => pool.end());
}
