/** API process: migrations, LISTEN hub, HTTP server. Configuration: server/.env.example. */
import pg from "pg";
import { loadConfig } from "./config.js";
import { migrate } from "./db/migrate.js";
import { createHub } from "./events/hub.js";
import { createFirebaseIdentity } from "./auth/firebase.js";
import { buildApp } from "./app.js";

const config = loadConfig();
for (const key of ["databaseUrl", "firebaseProjectId", "streamSecret"]) {
  if (!config[key]) {
    console.error(`Missing setting: ${key} (see server/.env.example)`);
    process.exit(1);
  }
}

const pool = new pg.Pool({ connectionString: config.databaseUrl, max: config.pgPoolMax, statement_timeout: 30000, idle_in_transaction_session_timeout: 60000 });
await migrate(pool, { log: (m) => console.log(m) });

const hub = createHub({
  pool,
  connect: async () => {
    const c = new pg.Client({ connectionString: config.databaseUrl });
    await c.connect();
    return c;
  },
  log: (m) => console.warn(`[hub] ${m}`),
});
await hub.start();

const app = buildApp({ pool, identity: createFirebaseIdentity(config, { pool }), hub, config });
await app.listen({ port: config.port, host: config.host });

const shutdown = async () => {
  await app.close().catch(() => {});
  await hub.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
