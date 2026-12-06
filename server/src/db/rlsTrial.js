/**
 * RLS staging trial checks (deploy/vps/rls-trial.sh). Read-only except a rolled-back UPDATE probe. Run in the
 * staging-api container, as the runtime role (nirantar_staging_api), never with the owner role:
 *
 *   node src/db/rlsTrial.js whoami                 database, role, BYPASSRLS, textlike LEAKPROOF, RLS state
 *   node src/db/rlsTrial.js pick                   the two sub-accounts with the most contacts (A, B)
 *   node src/db/rlsTrial.js timing A               contact search as A: plan uses contacts_search? ms
 *   node src/db/rlsTrial.js isolation A B          as A: no row of another sub-account, B's rows cannot be updated
 *
 * Prints one JSON line; exit 1 when a check fails. Sub-account ids are passed as query parameters only.
 */
import { pathToFileURL } from "node:url";
import pg from "pg";
import { RLS_TABLES, rlsStatus } from "./rls.js";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const validId = (v, name) => { if (!ID.test(String(v || ""))) throw new Error(`${name}: not a sub-account id`); return v; };

/** Runs fn in a transaction that sees only sub-account `sub` (as the API does with RLS_SESSION=on); always rolled back. */
async function asTenant(db, sub, fn) {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.sub_account_id', $1, true)", [sub]);
    return await fn(c);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    c.release();
  }
}

export async function whoami(db) {
  const { rows: [r] } = await db.query(
    `SELECT current_database() AS database, current_user AS role, rolsuper AS superuser, rolbypassrls AS bypassrls,
            (SELECT proleakproof FROM pg_proc WHERE oid = 'pg_catalog.textlike(text, text)'::regprocedure) AS textlike_leakproof
       FROM pg_roles WHERE rolname = current_user`);
  const status = await rlsStatus(db);
  const rlsOn = status.tables.length === RLS_TABLES.length && status.tables.every((t) => t.enabled && t.policy);
  const rlsOff = status.tables.every((t) => !t.enabled);
  return { ...r, rls: rlsOn ? "on" : rlsOff ? "off" : "mixed", strict: status.strict };
}

export async function pick(db) {
  const { rows } = await db.query(
    "SELECT sub_account_id AS id, count(*)::int AS contacts FROM contacts WHERE deleted_at IS NULL GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 2");
  return { a: rows[0]?.id || null, b: rows[1]?.id || null, counts: rows };
}

/** The contact list search (repo/contacts.js shape) as `sub`, with a word from one of its own contacts. */
export async function timing(db, sub) {
  validId(sub, "A");
  return asTenant(db, sub, async (c) => {
    const { rows: [w] } = await c.query(
      `SELECT lower(split_part(trim(first_name), ' ', 1)) AS word FROM contacts
        WHERE sub_account_id = $1 AND deleted_at IS NULL AND length(trim(first_name)) >= 3 LIMIT 1`, [sub]);
    const word = w?.word || "a";
    const sql = `SELECT c.id FROM contacts c WHERE c.sub_account_id = $1 AND c.deleted_at IS NULL AND c.search_text LIKE $2
                  ORDER BY c.created_at DESC, c.id DESC LIMIT 50`;
    const params = [sub, `%${word}%`];
    await c.query(sql, params); // warm the cache once; the timed run is the second
    const { rows: [p] } = await c.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, params);
    const plan = p["QUERY PLAN"][0];
    const text = JSON.stringify(plan.Plan);
    return { word, ms: Math.round(plan["Execution Time"] * 10) / 10, usesIndex: text.includes("contacts_search"), seqScan: /"Seq Scan"/.test(text) };
  });
}

/** As A: every RLS table shows A's rows only, and an UPDATE aimed at B's rows changes none (rolled back). */
export async function isolation(db, a, b) {
  validId(a, "A"); validId(b, "B");
  if (a === b) throw new Error("A and B must differ");
  const problems = [];
  const tables = {};
  await asTenant(db, a, async (c) => {
    for (const t of RLS_TABLES) {
      const { rows: [r] } = await c.query(
        `SELECT EXISTS (SELECT 1 FROM ${t} WHERE sub_account_id = $1) AS own,
                EXISTS (SELECT 1 FROM ${t} WHERE sub_account_id IS DISTINCT FROM $1) AS others`, [a]);
      tables[t] = r;
      if (r.others) problems.push(`${t}: rows of another sub-account are visible to A`);
    }
    await c.query("SAVEPOINT probe");
    const upd = await c.query(
      "UPDATE contacts SET updated_at = updated_at WHERE id IN (SELECT id FROM contacts WHERE sub_account_id = $1 LIMIT 5)", [b]);
    await c.query("ROLLBACK TO SAVEPOINT probe");
    tables.updateOfB = upd.rowCount;
    if (upd.rowCount !== 0) problems.push(`contacts: A updated ${upd.rowCount} of B's rows (rolled back)`);
  });
  return { ok: problems.length === 0, problems, tables };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const [cmd, a, b] = process.argv.slice(2);
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const run = async () => {
    if (cmd === "whoami") return whoami(pool);
    if (cmd === "pick") return pick(pool);
    if (cmd === "timing") return timing(pool, a);
    if (cmd === "isolation") return isolation(pool, a, b);
    throw new Error("usage: node src/db/rlsTrial.js whoami | pick | timing A | isolation A B");
  };
  run()
    .then((r) => { console.log(JSON.stringify(r)); if (r && r.ok === false) process.exitCode = 1; })
    .catch((e) => { console.error(e.message); process.exitCode = 1; })
    .finally(() => pool.end());
}
