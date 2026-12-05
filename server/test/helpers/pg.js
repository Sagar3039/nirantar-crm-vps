/**
 * A REAL PostgreSQL for the tests, without Docker.
 *   - TEST_DATABASE_URL set (CI, the VPS, a local Docker postgres): a fresh database is created on that server.
 *   - otherwise the `embedded-postgres` package runs PostgreSQL 17 binaries from node_modules; the cluster lives in
 *     server/.pgtest (initialised once, reused) on a random port.
 * startPg() -> { url, pool, connect(), stop() }; every call gets its own new database (UTF8) with all migrations applied.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import net from "node:net";
import pg from "pg";
import { migrate } from "../../src/db/migrate.js";

// Usage metering (src/billing/hooks.js) is off for the suites that do not test it: their agencies have empty wallets.
// test/metering.test.js turns it on explicitly (billing: createBillingHooks(pool)).
process.env.BILLING_METERING ??= "off";

const DATA_DIR = fileURLToPath(new URL("../../.pgtest/data", import.meta.url));

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.listen(0, "127.0.0.1", () => {
    const { port } = srv.address();
    srv.close(() => resolve(port));
  });
  srv.on("error", reject);
});

async function startServer() {
  if (process.env.TEST_DATABASE_URL) return { adminUrl: process.env.TEST_DATABASE_URL, stop: async () => {} };
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const port = await freePort();
  const server = new EmbeddedPostgres({ databaseDir: DATA_DIR, user: "postgres", password: "postgres", port, persistent: true, onLog: () => {}, onError: () => {} });
  if (!existsSync(`${DATA_DIR}/PG_VERSION`)) await server.initialise();
  // A test run that was killed leaves postmaster.pid behind; PostgreSQL then refuses to start. Remove it when stale.
  const pidFile = `${DATA_DIR}/postmaster.pid`;
  if (existsSync(pidFile)) {
    const pid = Number(readFileSync(pidFile, "utf8").split("\n")[0]);
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch { alive = false; }
    if (!alive) rmSync(pidFile);
  }
  await server.start();
  return { adminUrl: `postgres://postgres:postgres@127.0.0.1:${port}/postgres`, stop: () => server.stop() };
}

/**
 * Every test database is UTF8 with the C locale by default, like the VPS (the embedded cluster on Windows initialises
 * as WIN1252, where characters outside that code page fail). `{ utf8: false }` keeps the cluster's default encoding.
 */
export async function startPg({ utf8 = true } = {}) {
  const { adminUrl, stop: stopServer } = await startServer();
  const name = `crm_test_${randomBytes(4).toString("hex")}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(utf8 ? `CREATE DATABASE ${name} ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0` : `CREATE DATABASE ${name}`);
  await admin.end();
  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  const url = u.toString();
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  await migrate(pool);
  return {
    url,
    pool,
    async connect() {
      const c = new pg.Client({ connectionString: url });
      await c.connect();
      return c;
    },
    async stop() {
      await pool.end();
      const a = new pg.Client({ connectionString: adminUrl });
      await a.connect();
      // Connections a suite's background work still holds usually close within moments; dropping WITH (FORCE) at once
      // kills them, and a client without an error listener then throws "terminating connection due to administrator
      // command" into the finished test (seen on CI). Wait up to 5 s for them, then force.
      for (let i = 0; i < 25; i++) {
        const { rows: [o] } = await a.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1", [name]);
        if (!o.n) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
      await stopServer();
    },
  };
}
