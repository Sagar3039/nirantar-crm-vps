/**
 * Operations routes.
 *   GET /v1/public/backend-config   (no sign-in) which sub-accounts the web app serves from PostgreSQL, which are frozen
 *                                   for a cutover; read by src/lib/backendEnv.js at start-up and every minute
 *   GET /v1/admin/status            (platform admins) queues, lag, worker heartbeat, recent server errors, pool, DB,
 *                                   DB safety (role, timeouts, owned tables: src/db/safety.js)
 *   GET /v1/admin/watchdog          (platform admins) the newest production watchdog run (src/ops/watchdog.js) and the
 *                                   ok / failing count of the last 14 runs
 */
import { checkActiveUser, isPlatformAdmin } from "../auth/permissions.js";
import { problems, queueStatus } from "./status.js";
import { latestWatchdog } from "./watchdog.js";
import { dbSafety } from "../db/safety.js";

const STARTED = Date.now();

export function opsPublicRoutes(app, { backendConfig }) {
  app.get("/v1/public/backend-config", async (req, reply) => {
    const c = await backendConfig.get();
    reply.header("cache-control", "public, max-age=15");
    return { pgAccounts: c.pgAccounts, frozenAccounts: c.frozenAccounts, platformBilling: c.platformBilling, bornAccounts: c.bornAccounts || [], defaultBackend: c.defaultBackend || "postgres", defaultBackendSince: c.defaultBackendSince || null, updatedAt: c.updatedAt };
  });
}

export function opsAdminRoutes(api, { pool, identity, HttpError, hub, backendConfig, errorLog }) {
  const platformAdmin = async (req) => {
    const { profile } = await identity.loadAccess(req.uid, "-");
    const active = checkActiveUser(req.token, profile);
    if (!active.ok) throw new HttpError(active.status, active.code, active.message);
    if (!isPlatformAdmin(profile)) throw new HttpError(403, "permission-denied", "Only platform admins can see the status page.");
  };
  api.get("/admin/watchdog", async (req) => {
    await platformAdmin(req);
    const { rows } = await pool.query(
      "SELECT id, started_at, ok, failing, emailed_at FROM watchdog_runs WHERE finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 14");
    return { latest: await latestWatchdog(pool), recent: rows.map((r) => ({ id: Number(r.id), startedAt: r.started_at, ok: r.ok, failing: r.failing, emailedAt: r.emailed_at })) };
  });
  api.get("/admin/status", async (req) => {
    await platformAdmin(req);
    const queues = await queueStatus(pool);
    const mem = process.memoryUsage();
    return {
      at: new Date().toISOString(),
      problems: problems(queues),
      api: {
        uptimeS: Math.round((Date.now() - STARTED) / 1000),
        pid: process.pid,
        node: process.version,
        rssMb: Math.round(mem.rss / 1e6),
        heapMb: Math.round(mem.heapUsed / 1e6),
        pool: { total: pool.totalCount ?? 0, idle: pool.idleCount ?? 0, waiting: pool.waitingCount ?? 0 },
        sse: hub?.stats?.() || null,
        errors: { total: errorLog?.total?.() ?? 0, recent: errorLog?.recent?.() ?? [] },
      },
      ...queues,
      dbSafety: await dbSafety(pool).catch((e) => ({ error: e.message })),
      backend: await backendConfig.get(),
    };
  });
}
