/**
 * Database side of the importer: connection (a URL from an env var, or a local embedded PostgreSQL kept OUTSIDE git),
 * safety checks on the target, and multi-row upserts through jsonb_to_recordset (one parameter per batch).
 * `pg` and `embedded-postgres` come from server/node_modules (run `npm install` in server/ once).
 */
import { createRequire } from "node:module";
import { existsSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SERVER = fileURLToPath(new URL("../../../server/", import.meta.url));
const require = createRequire(path.join(SERVER, "package.json"));
export const pg = require("pg");
export { migrate } from "../../../server/src/db/migrate.js";

/** Throws when `dir` is inside a git work tree (customer data must never land in a repository). */
export function assertOutsideGit(dir) {
  let d = path.resolve(dir);
  for (;;) {
    if (existsSync(path.join(d, ".git"))) throw new Error(`${dir} is inside the git repository ${d}; customer data must stay outside any repo.`);
    const p = path.dirname(d);
    if (p === d) return;
    d = p;
  }
}

/**
 * Starts (or reuses) a persistent embedded PostgreSQL 17 cluster in `dir` and returns { url, stop }.
 * Database `nirantar_local` is created on first use.
 */
export async function startLocalPg(dir, { port = 54329, database = "nirantar_local" } = {}) {
  assertOutsideGit(dir);
  const { default: EmbeddedPostgres } = await import(pathToFileURL(require.resolve("embedded-postgres")).href);
  const dataDir = path.resolve(dir, "data");
  mkdirSync(path.dirname(dataDir), { recursive: true });
  const server = new EmbeddedPostgres({ databaseDir: dataDir, user: "postgres", password: "postgres", port, persistent: true, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {}, onError: () => {} });
  if (!existsSync(path.join(dataDir, "PG_VERSION"))) await server.initialise();
  const pidFile = path.join(dataDir, "postmaster.pid");
  if (existsSync(pidFile)) {
    const pid = Number(readFileSync(pidFile, "utf8").split("\n")[0]);
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch { alive = false; }
    if (!alive) rmSync(pidFile);
  }
  await server.start();
  const admin = new pg.Client({ connectionString: `postgres://postgres:postgres@127.0.0.1:${port}/postgres` });
  await admin.connect();
  // UTF8 whatever the Windows code page the cluster was initialised with (WIN1252 cannot hold most customer names)
  const has = await admin.query("SELECT pg_encoding_to_char(encoding) AS enc FROM pg_database WHERE datname = $1", [database]);
  if (!has.rowCount) await admin.query(`CREATE DATABASE ${database} ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE 'C' LC_CTYPE 'C'`);
  else if (has.rows[0].enc !== "UTF8") { await admin.end(); await server.stop(); throw new Error(`Local database ${database} is ${has.rows[0].enc}, not UTF8; drop it and run again.`); }
  await admin.end();
  return { url: `postgres://postgres:postgres@127.0.0.1:${port}/${database}`, stop: () => server.stop() };
}

/**
 * Resolves the target from options: --local-pg <dir> | --database-url-env <VAR> (default IMPORT_DATABASE_URL), and
 * --via host:port (connect through an SSH tunnel instead of the host in the URL). Never logs the URL.
 */
export async function openTarget(opts) {
  let url;
  let stop = async () => {};
  if (opts.localPg) {
    const l = await startLocalPg(opts.localPg, { port: Number(opts.localPort || 54329) });
    url = l.url;
    stop = l.stop;
  } else {
    const envName = opts.databaseUrlEnv || "IMPORT_DATABASE_URL";
    url = process.env[envName];
    if (!url) throw new Error(`No database: pass --local-pg <dir> or set ${envName}.`);
  }
  if (opts.via) {
    const u = new URL(url);
    const [h, p] = String(opts.via).split(":");
    u.hostname = h;
    if (p) u.port = p;
    url = u.toString();
  }
  return { url, stop };
}

/** Connects one client (one session, so `SET crm.suppress_outbox = on` covers every statement) and checks the target. */
export async function connectChecked(url, { expectDb = null, allowProduction = false, needTables = [] } = {}) {
  const client = new pg.Client({ connectionString: url, application_name: "nirantar-importer" });
  await client.connect();
  const db = (await client.query("SELECT current_database() AS d")).rows[0].d;
  if (expectDb && db !== expectDb) { await client.end(); throw new Error(`Connected to database "${db}", expected "${expectDb}". Stopping.`); }
  if (db === "nirantar" && !allowProduction) { await client.end(); throw new Error('Refusing to touch the production database "nirantar" (not loaded yet; pass --allow-production only when the owner says so).'); }
  if (needTables.length) {
    const r = await client.query("SELECT array_agg(t) AS missing FROM unnest($1::text[]) t WHERE to_regclass(t) IS NULL", [needTables]);
    if (r.rows[0].missing?.length) { await client.end(); throw new Error(`Database "${db}" is missing tables ${r.rows[0].missing.join(", ")} (run the server migrations first, or --migrate).`); }
  }
  return { client, database: db };
}

const recordDef = (cols) => Object.entries(cols).map(([c, t]) => `${c} ${t}`).join(", ");

/**
 * INSERT ... SELECT FROM jsonb_to_recordset($1) ON CONFLICT (key) DO UPDATE only when something changed.
 * Returns { inserted, updated } (unchanged rows are neither). `bump` adds version = version + 1 on update.
 * `onlyWhere`: extra condition on the existing row for the update (e.g. only rows still in the Recycle Bin).
 */
export function upsertSql(table, cols, { key = ["id"], bump = false, onlyWhere = null, selectExpr = {} } = {}) {
  const names = Object.keys(cols);
  const upd = names.filter((c) => !key.includes(c));
  const set = upd.map((c) => `${c} = EXCLUDED.${c}`);
  if (bump) set.push(`version = ${table}.version + 1`);
  const changed = `(${upd.map((c) => `${table}.${c}`).join(", ")}) IS DISTINCT FROM (${upd.map((c) => `EXCLUDED.${c}`).join(", ")})`;
  const sel = names.map((c) => selectExpr[c] || `x.${c}`).join(", ");
  return `INSERT INTO ${table} (${names.join(", ")})
    SELECT ${sel} FROM jsonb_to_recordset($1::jsonb) AS x(${recordDef(cols)})
    ON CONFLICT (${key.join(", ")}) DO UPDATE SET ${set.join(", ")}
    WHERE ${changed}${onlyWhere ? ` AND ${onlyWhere}` : ""}
    RETURNING (xmax = 0) AS inserted`;
}

export async function runUpsert(client, sql, rows) {
  if (!rows.length) return { inserted: 0, updated: 0 };
  const r = await client.query(sql, [JSON.stringify(rows)]);
  let inserted = 0;
  for (const x of r.rows) if (x.inserted) inserted++;
  return { inserted, updated: r.rowCount - inserted };
}
