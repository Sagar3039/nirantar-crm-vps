/** API process: migrations, LISTEN hub, HTTP server. Configuration: server/.env.example. */
import pg from "pg";
import { loadConfig } from "./config.js";
import { migrate } from "./db/migrate.js";
import { poolOptions } from "./db/poolOptions.js";
import { createHub } from "./events/hub.js";
import { createFirebaseIdentity } from "./auth/firebase.js";
import { buildApp } from "./app.js";
import { withStagingTestAuth } from "./auth/stagingTestAuth.js";
import { errorTracker, installCrashHandler } from "./ops/errorTracking.js";

const config = loadConfig();
installCrashHandler(errorTracker(), { label: "api" }); // GlitchTip when SENTRY_DSN is set (src/ops/errorTracking.js)
for (const key of ["databaseUrl", "firebaseProjectId", "streamSecret"]) {
  if (!config[key]) {
    console.error(`Missing setting: ${key} (see server/.env.example)`);
    process.exit(1);
  }
}

const pool = new pg.Pool(poolOptions("api", { connectionString: config.databaseUrl, max: config.pgPoolMax })); // timeouts: src/db/poolOptions.js
// Production runs migrations as a separate one-shot step with the owner role (deploy/vps/rollout.sh); the runtime role
// has no DDL rights, so it starts with MIGRATE_ON_START=false. Tests and local dev keep the default (true).
if (process.env.MIGRATE_ON_START !== "false") await migrate(pool, { log: (m) => console.log(m) });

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

// Staging-only test sign-in (load tests): refused on NODE_ENV=production and on the production database.
const dbName = (await pool.query("SELECT current_database() AS db")).rows[0].db;
const identity = withStagingTestAuth(createFirebaseIdentity(config, { pool }), { dbName, log: (m) => console.warn(m) });
const app = buildApp({ pool, identity, hub, config });
await app.listen({ port: config.port, host: config.host });

const shutdown = async () => {
  await app.close().catch(() => {});
  await hub.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
